import { createDatabase } from "@mantu/db";

type EngineeringQueue = { send(message: unknown, options?: { contentType?: "json" | "text" | "bytes" | "v8" }): Promise<void> };
type DispatcherEnv = { LEARNING_DATABASE_URL?: string; ENGINEERING_QUEUE?: EngineeringQueue };

const MAX_BATCH = 10;
const LEASE_SECONDS = 120;
const MAX_BACKOFF_SECONDS = 1800;
const MAX_DISPATCH_ATTEMPTS = 10;

export function calculateEngineeringOutboxRetryDelay(attempts: number): number {
  if (!Number.isInteger(attempts) || attempts < 1) throw new Error("engineering_dispatch_attempt_invalid");
  return Math.min(MAX_BACKOFF_SECONDS, 15 * (2 ** Math.min(7, attempts - 1)));
}

/** Publishes durable engineering outbox records at-least-once. Consumers must deduplicate by idempotency_key and claim task leases. */
export async function processEngineeringOutbox(env: DispatcherEnv): Promise<{ sent: number; deferred: number }> {
  if (!env.LEARNING_DATABASE_URL || !env.ENGINEERING_QUEUE) return { sent: 0, deferred: 0 };
  const { sql } = createDatabase(env.LEARNING_DATABASE_URL);
  let sent = 0;
  let deferred = 0;
  await sql`
    with candidate_tasks as materialized (
      select task.id, task.owner_user_id, task.run_id
      from learning.engineering_tasks task
      where exists (
        select 1 from learning.engineering_task_outbox outbox
        where outbox.task_id = task.id and outbox.run_id = task.run_id
          and outbox.owner_user_id = task.owner_user_id
          and outbox.attempts >= ${MAX_DISPATCH_ATTEMPTS}
          and (outbox.status in ('pending','failed')
            or (outbox.status = 'dispatching' and outbox.lease_expires_at < clock_timestamp()))
      )
      and exists (
        select 1 from learning.engineering_runs run
        where run.id = task.run_id and run.owner_user_id = task.owner_user_id
          and run.status in ('queued','running')
      )
      order by task.run_id, task.id
      limit 100
      for update of task skip locked
    ),
    locked_runs as materialized (
      select run.id, run.owner_user_id
      from learning.engineering_runs run
      inner join (
        select distinct run_id, owner_user_id from candidate_tasks
      ) candidates on candidates.run_id = run.id and candidates.owner_user_id = run.owner_user_id
      where run.status in ('queued','running')
      order by run.id
      for update of run
    ),
    exhausted_outbox as (
      update learning.engineering_task_outbox outbox
      set status = 'failed', lease_expires_at = null,
          last_error = coalesce(last_error, 'engineering_dispatch_attempts_exhausted')
      from candidate_tasks candidate
      inner join locked_runs run
        on run.id = candidate.run_id and run.owner_user_id = candidate.owner_user_id
      where outbox.task_id = candidate.id
        and outbox.run_id = candidate.run_id
        and outbox.owner_user_id = candidate.owner_user_id
        and outbox.attempts >= ${MAX_DISPATCH_ATTEMPTS}
        and (outbox.status in ('pending','failed')
          or (outbox.status = 'dispatching' and outbox.lease_expires_at < clock_timestamp()))
      returning outbox.id, outbox.owner_user_id, outbox.run_id, outbox.task_id
    ),
    failed_tasks as (
      update learning.engineering_tasks task
      set status = 'failed', last_error = 'engineering_dispatch_attempts_exhausted',
          lease_token = null, lease_expires_at = null, worker_id = null,
          completed_at = now(), updated_at = now()
      from exhausted_outbox outbox
      where task.id = outbox.task_id and task.run_id = outbox.run_id
        and task.owner_user_id = outbox.owner_user_id
        and task.status in ('queued','retry_wait')
      returning task.id, task.run_id, task.owner_user_id
    ),
    run_counts as (
      select run_id, owner_user_id, count(*)::integer as failed_count
      from failed_tasks group by run_id, owner_user_id
    ),
    run_updates as (
      update learning.engineering_runs run
      set tasks_failed = run.tasks_failed + counts.failed_count,
          status = case
            when exists (
              select 1 from learning.engineering_tasks task
              where task.run_id = run.id and task.owner_user_id = run.owner_user_id
                and task.status in ('claimed','implementing','testing','reviewing')
                and task.lease_expires_at > clock_timestamp()
            ) then 'running'
            when exists (
              select 1 from learning.engineering_tasks task
              where task.run_id = run.id and task.owner_user_id = run.owner_user_id
                and task.status = 'retry_wait'
            ) then 'queued'
            when exists (
              select 1 from learning.engineering_tasks task
              where task.run_id = run.id and task.owner_user_id = run.owner_user_id
                and task.status = 'queued'
                and not exists (
                  select 1 from unnest(task.depends_on) dep(dependency_id)
                  left join learning.engineering_tasks dependency
                    on dependency.id = dep.dependency_id and dependency.run_id = task.run_id
                  where dependency.id is null or dependency.status <> 'completed'
                )
            ) then 'queued'
            when exists (
              select 1 from learning.engineering_tasks task
              where task.run_id = run.id and task.owner_user_id = run.owner_user_id
                and task.status not in ('completed','failed','cancelled')
            ) then 'blocked'
            when exists (
              select 1 from learning.engineering_tasks task
              where task.run_id = run.id and task.owner_user_id = run.owner_user_id
                and task.status = 'failed'
            ) then 'failed'
            else run.status
          end,
          completed_at = case
            when not exists (
              select 1 from learning.engineering_tasks task
              where task.run_id = run.id and task.owner_user_id = run.owner_user_id
                and task.status not in ('completed','failed','cancelled')
            ) then now() else null end,
          updated_at = now()
      from run_counts counts
      where run.id = counts.run_id and run.owner_user_id = counts.owner_user_id
        and run.status in ('queued','running')
      returning run.id, run.owner_user_id
    )
    insert into learning.audit_events
      (owner_user_id, actor, action, resource_type, resource_id, details)
    select failed.owner_user_id, 'engineering_dispatcher', 'engineering_task.dispatch_exhausted',
      'engineering_task', failed.id::text,
      jsonb_build_object('reason','engineering_dispatch_attempts_exhausted')
    from failed_tasks failed
    where exists (
      select 1 from run_updates updated
      where updated.id = failed.run_id and updated.owner_user_id = failed.owner_user_id
    )
  `;
  for (let index = 0; index < MAX_BATCH; index += 1) {
    const claimed = await sql`
      with candidate as (
        select outbox.id from learning.engineering_task_outbox outbox
        inner join learning.engineering_tasks task
          on task.id = outbox.task_id and task.run_id = outbox.run_id and task.owner_user_id = outbox.owner_user_id
        inner join learning.engineering_runs eng_run
          on eng_run.id = outbox.run_id and eng_run.owner_user_id = outbox.owner_user_id
        where outbox.attempts < ${MAX_DISPATCH_ATTEMPTS}
          and task.status in ('queued','retry_wait') and task.next_run_at <= now() and eng_run.status in ('queued','running')
          and not exists (
            select 1 from unnest(task.depends_on) dep(dependency_id)
            left join learning.engineering_tasks dependency
              on dependency.id = dep.dependency_id and dependency.run_id = task.run_id
            where dependency.id is null or dependency.status <> 'completed'
          )
          and ((outbox.status in ('pending','failed') and outbox.next_attempt_at <= now())
            or (outbox.status = 'dispatching' and outbox.lease_expires_at < clock_timestamp()))
        order by outbox.id limit 1 for update of outbox skip locked
      )
      update learning.engineering_task_outbox outbox
      set status = 'dispatching', attempts = attempts + 1,
          lease_expires_at = clock_timestamp() + (${LEASE_SECONDS}::text || ' seconds')::interval, last_error = null
      from candidate where outbox.id = candidate.id
      returning outbox.id, outbox.owner_user_id, outbox.run_id, outbox.task_id,
        outbox.idempotency_key, outbox.payload, outbox.attempts, outbox.lease_expires_at
    `;
    if (!claimed.length) break;
    const row = claimed[0];
    const payload = typeof row.payload === "string" ? JSON.parse(row.payload) as Record<string, unknown> : row.payload as Record<string, unknown>;
    const message = { ...payload, outbox_id: String(row.id), owner_user_id: String(row.owner_user_id), run_id: String(row.run_id), task_id: String(row.task_id), idempotency_key: String(row.idempotency_key) };
    try {
      await env.ENGINEERING_QUEUE.send(message, { contentType: "json" });
    } catch {
      const attempts = Number(row.attempts ?? 1);
      const delaySeconds = calculateEngineeringOutboxRetryDelay(Math.max(1, attempts));
      const reason = "engineering_queue_send_failed";
      await sql`
        update learning.engineering_task_outbox set status = 'failed',
          next_attempt_at = now() + (${delaySeconds}::text || ' seconds')::interval,
          lease_expires_at = null, last_error = ${reason}
        where id = ${row.id} and status = 'dispatching'
          and lease_expires_at = ${row.lease_expires_at}::timestamptz
          and lease_expires_at > clock_timestamp()
      `;
      deferred += 1;
      continue;
    }

    // A successful queue send followed by a database error is an uncertain
    // acknowledgement, not a queue-send failure. Let the lease expire so the
    // idempotent outbox delivery can be retried safely.
    const updated = await sql`
      update learning.engineering_task_outbox
      set status = 'sent', sent_at = now(), lease_expires_at = null, last_error = null
      where id = ${row.id} and status = 'dispatching'
        and lease_expires_at = ${row.lease_expires_at}::timestamptz
        and lease_expires_at > clock_timestamp()
      returning id
    `;
    if (updated.length) sent += 1; else deferred += 1;
  }
  return { sent, deferred };
}
