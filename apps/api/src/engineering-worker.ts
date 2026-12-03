import type { createDatabase } from "@mantu/db";

type LearningSql = ReturnType<typeof createDatabase>["sql"];

export type EngineeringQueueEnvelope = { outbox_id: string; owner_user_id: string; run_id: string; task_id: string; idempotency_key: string };
export type ClaimedEngineeringTask = { task_id: string; run_id: string; owner_user_id: string; lease_token: string; attempts: number; lease_expires_at: string };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseEngineeringQueueEnvelope(value: unknown): EngineeringQueueEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("engineering_queue_message_invalid");
  const row = value as Record<string, unknown>;
  if (typeof row.outbox_id !== "string" || !/^[1-9][0-9]{0,17}$/.test(row.outbox_id)) throw new Error("engineering_queue_outbox_id_invalid");
  for (const key of ["owner_user_id", "run_id", "task_id"] as const) {
    if (typeof row[key] !== "string" || !UUID_RE.test(row[key] as string)) throw new Error(`engineering_queue_${key}_invalid`);
  }
  if (typeof row.idempotency_key !== "string" || row.idempotency_key.length < 1 || row.idempotency_key.length > 300) throw new Error("engineering_queue_idempotency_key_invalid");
  return { outbox_id: row.outbox_id, owner_user_id: row.owner_user_id as string, run_id: row.run_id as string, task_id: row.task_id as string, idempotency_key: row.idempotency_key };
}

/** Atomically claims a ready task. Every later write must use the returned lease token. */
export async function claimEngineeringTask(sql: LearningSql, message: EngineeringQueueEnvelope, workerId: string, leaseSeconds = 300): Promise<ClaimedEngineeringTask | null> {
  const envelope = parseEngineeringQueueEnvelope(message);
  if (!workerId.trim() || workerId.length > 128) throw new Error("engineering_worker_id_invalid");
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 900) throw new Error("engineering_lease_duration_invalid");
  const rows = await sql`
    with candidate as (
      select t.id, t.run_id, t.owner_user_id
      from learning.engineering_tasks t
      inner join learning.engineering_runs r on r.id = t.run_id and r.owner_user_id = t.owner_user_id
      where t.id = ${envelope.task_id}::uuid and t.run_id = ${envelope.run_id}::uuid
        and t.owner_user_id = ${envelope.owner_user_id}::uuid
        and t.status in ('queued','retry_wait') and t.next_run_at <= now()
        and t.attempts < t.max_attempts and r.status in ('queued','running')
        and r.budget_used < r.max_provider_cost
        and (r.started_at is null or r.started_at > now() - (r.max_runtime_seconds * interval '1 second'))
        and r.tasks_completed + r.tasks_failed < r.max_tasks
        and exists (select 1 from learning.engineering_task_outbox o
          where o.id = ${envelope.outbox_id}::bigint and o.run_id = t.run_id and o.task_id = t.id
            and o.owner_user_id = t.owner_user_id and o.idempotency_key = ${envelope.idempotency_key}
            and o.status in ('dispatching','sent'))
        and not exists (select 1 from unnest(t.depends_on) as dep(dependency_id)
          left join learning.engineering_tasks dependency on dependency.id = dep.dependency_id and dependency.run_id = t.run_id
          where dependency.id is null or dependency.status <> 'completed')
      for update of t skip locked limit 1
    ),
    claimed as (
      update learning.engineering_tasks t
      set status = 'claimed', attempts = t.attempts + 1, worker_id = ${workerId}, lease_token = gen_random_uuid(),
          lease_expires_at = now() + (${leaseSeconds}::text || ' seconds')::interval, updated_at = now(), last_error = null
      from candidate c where t.id = c.id and t.run_id = c.run_id and t.owner_user_id = c.owner_user_id
      returning t.id, t.run_id, t.owner_user_id, t.lease_token, t.attempts, t.lease_expires_at
    ),
    run_update as (
      update learning.engineering_runs r set status = 'running', started_at = coalesce(r.started_at, now()), updated_at = now()
      from claimed c where r.id = c.run_id and r.owner_user_id = c.owner_user_id returning r.id
    )
    select c.id as task_id, c.run_id, c.owner_user_id, c.lease_token, c.attempts, c.lease_expires_at
    from claimed c inner join run_update r on r.id = c.run_id
  `;
  if (!rows.length) return null;
  return { task_id: String(rows[0].task_id), run_id: String(rows[0].run_id), owner_user_id: String(rows[0].owner_user_id), lease_token: String(rows[0].lease_token), attempts: Number(rows[0].attempts), lease_expires_at: String(rows[0].lease_expires_at) };
}

/** Extends a lease only while the current worker still owns an unexpired lease. */
export async function renewEngineeringTaskLease(sql: LearningSql, task: Pick<ClaimedEngineeringTask, "task_id" | "owner_user_id" | "lease_token">, leaseSeconds = 300): Promise<boolean> {
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 900) throw new Error("engineering_lease_duration_invalid");
  const rows = await sql`
    update learning.engineering_tasks t
    set lease_expires_at = now() + (${leaseSeconds}::text || ' seconds')::interval, updated_at = now()
    from learning.engineering_runs r
    where t.id = ${task.task_id}::uuid and t.owner_user_id = ${task.owner_user_id}::uuid
      and t.run_id = r.id and r.owner_user_id = t.owner_user_id and r.status = 'running'
      and t.lease_token = ${task.lease_token}::uuid and t.lease_expires_at > now()
      and t.status in ('claimed','implementing','testing','reviewing')
    returning t.id
  `;
  return rows.length > 0;
}

/** Saves bounded checkpoints only for the current, unexpired lease owner. */
export async function saveEngineeringCheckpoint(sql: LearningSql, task: Pick<ClaimedEngineeringTask, "task_id" | "owner_user_id" | "lease_token">, checkpoint: Record<string, unknown>): Promise<boolean> {
  const serialized = JSON.stringify(checkpoint);
  if (serialized.length > 30_000) throw new Error("engineering_checkpoint_too_large");
  const rows = await sql`
    update learning.engineering_tasks t
    set checkpoint = ${serialized}::jsonb, updated_at = now()
    from learning.engineering_runs r
    where t.id = ${task.task_id}::uuid and t.owner_user_id = ${task.owner_user_id}::uuid
      and t.run_id = r.id and r.owner_user_id = t.owner_user_id and r.status = 'running'
      and t.lease_token = ${task.lease_token}::uuid and t.lease_expires_at > now()
      and t.status in ('claimed','implementing','testing','reviewing')
    returning t.id
  `;
  return rows.length > 0;
}
