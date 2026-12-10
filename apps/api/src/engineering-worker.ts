import type { createDatabase } from "@mantu/db";

export type LearningSql = ReturnType<typeof createDatabase>["sql"];

export type EngineeringQueueEnvelope = {
  outbox_id: string; owner_user_id: string; run_id: string; task_id: string; idempotency_key: string;
  stage?: "execute" | "runner-completed";
};
export type ClaimedEngineeringTask = { task_id: string; run_id: string; owner_user_id: string; lease_token: string; attempts: number; lease_expires_at: string };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validateLeaseIdentity(task: Pick<ClaimedEngineeringTask, "task_id" | "owner_user_id" | "lease_token">): void {
  if (!task || typeof task !== "object" || !UUID_RE.test(task.task_id) || !UUID_RE.test(task.owner_user_id) || !UUID_RE.test(task.lease_token)) {
    throw new Error("engineering_lease_identity_invalid");
  }
}


export type EngineeringProviderUsage = {
  provider: "gemini" | "xai" | "openrouter";
  modelId: string;
  requestId: string;
  costUsd: number;
  inputTokens?: number;
  outputTokens?: number;
};

/**
 * Records provider cost exactly once for a live task lease and increments the
 * owning run's budget in the same transaction. Replayed provider callbacks
 * are harmless because requestId is unique per run.
 */
export async function recordEngineeringProviderUsage(
  sql: LearningSql,
  task: Pick<ClaimedEngineeringTask, "task_id" | "run_id" | "owner_user_id" | "lease_token">,
  usage: EngineeringProviderUsage,
): Promise<{ recorded: boolean; budgetUsed: number }> {
  validateLeaseIdentity(task);
  if (!task.run_id || !UUID_RE.test(task.run_id)) throw new Error("engineering_usage_run_id_invalid");
  if (!usage || typeof usage !== "object") throw new Error("engineering_usage_invalid");
  if (!["gemini", "xai", "openrouter"].includes(usage.provider)) throw new Error("engineering_usage_provider_invalid");
  if (typeof usage.modelId !== "string" || !usage.modelId.trim() || usage.modelId.length > 160 || /[\u0000-\u001f\u007f]/.test(usage.modelId)) {
    throw new Error("engineering_usage_model_invalid");
  }
  if (typeof usage.requestId !== "string" || !usage.requestId.trim() || usage.requestId.length > 200 || /[\u0000-\u001f\u007f]/.test(usage.requestId)) {
    throw new Error("engineering_usage_request_id_invalid");
  }
  if (!Number.isFinite(usage.costUsd) || usage.costUsd < 0 || usage.costUsd > 1000) throw new Error("engineering_usage_cost_invalid");
  for (const [name, value] of [["input_tokens", usage.inputTokens], ["output_tokens", usage.outputTokens]] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < 0 || value > 100_000_000)) {
      throw new Error(`engineering_usage_${name}_invalid`);
    }
  }
  const cost = usage.costUsd.toFixed(8);
  const rows = await sql`
    with locked_task as materialized (
      select t.id, t.run_id, t.owner_user_id
      from learning.engineering_tasks t
      where t.id = ${task.task_id}::uuid and t.run_id = ${task.run_id}::uuid
        and t.owner_user_id = ${task.owner_user_id}::uuid
        and t.lease_token = ${task.lease_token}::uuid and t.lease_expires_at > clock_timestamp()
        and t.status in ('claimed','implementing','testing','reviewing')
      for update of t
    ),
    valid_lease as materialized (
      select t.id, t.run_id, t.owner_user_id
      from locked_task t
      inner join learning.engineering_runs r on r.id = t.run_id and r.owner_user_id = t.owner_user_id
      where r.status in ('queued','running')
      for update of r
    ),
    usage_insert as (
      insert into learning.engineering_provider_usage
        (owner_user_id, run_id, task_id, provider, model_id, request_id, cost_usd, input_tokens, output_tokens)
      select v.owner_user_id, v.run_id, v.id, ${usage.provider}, ${usage.modelId}, ${usage.requestId},
        ${cost}::numeric, ${usage.inputTokens ?? null}, ${usage.outputTokens ?? null}
      from valid_lease v
      on conflict (run_id, request_id) do nothing
      returning run_id, owner_user_id, cost_usd
    ),
    idempotent_match as (
      select u.run_id
      from valid_lease v
      inner join learning.engineering_provider_usage u
        on u.run_id = v.run_id and u.owner_user_id = v.owner_user_id and u.task_id = v.id
      where u.provider = ${usage.provider} and u.model_id = ${usage.modelId}
        and u.request_id = ${usage.requestId} and u.cost_usd = ${cost}::numeric
        and u.input_tokens is not distinct from ${usage.inputTokens ?? null}::integer
        and u.output_tokens is not distinct from ${usage.outputTokens ?? null}::integer
    ),
    budget_update as (
      update learning.engineering_runs r
      set budget_used = r.budget_used + u.cost_usd, updated_at = now()
      from usage_insert u
      where r.id = u.run_id and r.owner_user_id = u.owner_user_id
      returning r.budget_used
    )
    select (exists(select 1 from usage_insert) or exists(select 1 from idempotent_match)) as recorded,
      coalesce((select budget_used from budget_update),
        (select r.budget_used from learning.engineering_runs r
          where r.id = ${task.run_id}::uuid and r.owner_user_id = ${task.owner_user_id}::uuid),
        0)::numeric as budget_used
  `;
  if (!rows.length) return { recorded: false, budgetUsed: 0 };
  return { recorded: rows[0].recorded === true, budgetUsed: Number(rows[0].budget_used ?? 0) };
}

export function parseEngineeringQueueEnvelope(value: unknown): EngineeringQueueEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("engineering_queue_message_invalid");
  const row = value as Record<string, unknown>;
  if (typeof row.outbox_id !== "string" || !/^[1-9][0-9]{0,17}$/.test(row.outbox_id)) throw new Error("engineering_queue_outbox_id_invalid");
  for (const key of ["owner_user_id", "run_id", "task_id"] as const) {
    if (typeof row[key] !== "string" || !UUID_RE.test(row[key] as string)) throw new Error(`engineering_queue_${key}_invalid`);
  }
  if (typeof row.idempotency_key !== "string" || !row.idempotency_key.trim() || row.idempotency_key.length > 300 || /[\u0000-\u001f\u007f]/.test(row.idempotency_key)) throw new Error("engineering_queue_idempotency_key_invalid");
  if (row.stage !== undefined && row.stage !== "execute" && row.stage !== "runner-completed") {
    throw new Error("engineering_queue_stage_invalid");
  }
  return {
    outbox_id: row.outbox_id,
    owner_user_id: row.owner_user_id as string,
    run_id: row.run_id as string,
    task_id: row.task_id as string,
    idempotency_key: row.idempotency_key,
    ...(row.stage === undefined ? {} : { stage: row.stage as "execute" | "runner-completed" }),
  };
}

/** Atomically claims a ready task. Every later write must use the returned lease token. */
export async function claimEngineeringTask(sql: LearningSql, message: EngineeringQueueEnvelope, workerId: string, leaseSeconds = 300): Promise<ClaimedEngineeringTask | null> {
  const envelope = parseEngineeringQueueEnvelope(message);
  if (typeof workerId !== "string" || !workerId.trim() || workerId.length > 128 || /[\u0000-\u001f\u007f]/.test(workerId)) throw new Error("engineering_worker_id_invalid");
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 1800) throw new Error("engineering_lease_duration_invalid");
  const rows = await sql`
    with candidate as materialized (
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
      limit 1
      for update of t skip locked
    ),
    locked_run as materialized (
      select r.id, r.owner_user_id, r.status
      from learning.engineering_runs r
      inner join candidate c on c.run_id = r.id and c.owner_user_id = r.owner_user_id
      where r.status in ('queued','running')
        and r.budget_used < r.max_provider_cost
        and (r.started_at is null or r.started_at > now() - (r.max_runtime_seconds * interval '1 second'))
        and r.tasks_completed + r.tasks_failed < r.max_tasks
      order by r.id
      for update of r
    ),
    claimable as materialized (
      select c.id, c.run_id, c.owner_user_id
      from candidate c
      inner join locked_run r on r.id = c.run_id and r.owner_user_id = c.owner_user_id
    ),
    claimed as (
      update learning.engineering_tasks t
      set status = 'claimed', attempts = t.attempts + 1, worker_id = ${workerId}, lease_token = gen_random_uuid(),
          lease_expires_at = clock_timestamp() + (${leaseSeconds}::text || ' seconds')::interval, updated_at = now(), last_error = null
      from claimable c where t.id = c.id and t.run_id = c.run_id and t.owner_user_id = c.owner_user_id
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

/** Claims the completion callback for a task whose OIDC runner evidence is verified. */
export async function claimVerifiedEngineeringTaskForReview(
  sql: LearningSql,
  message: EngineeringQueueEnvelope,
  workerId: string,
  leaseSeconds = 300,
): Promise<ClaimedEngineeringTask | null> {
  const envelope = parseEngineeringQueueEnvelope(message);
  if (envelope.stage !== "runner-completed") throw new Error("engineering_runner_review_stage_required");
  if (typeof workerId !== "string" || !workerId.trim() || workerId.length > 128
    || /[\\u0000-\\u001f\\u007f]/.test(workerId)) throw new Error("engineering_worker_id_invalid");
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 1800) {
    throw new Error("engineering_lease_duration_invalid");
  }
  const rows = await sql`
    UPDATE learning.engineering_tasks t
    SET status = 'reviewing',
        worker_id = ${workerId},
        attempts = CASE WHEN t.status = 'retry_wait' THEN t.attempts + 1 ELSE t.attempts END,
        lease_token = COALESCE(t.lease_token, gen_random_uuid()),
        lease_expires_at = clock_timestamp() + (${leaseSeconds}::text || ' seconds')::interval,
        next_run_at = NULL,
        updated_at = now()
    FROM learning.engineering_runs r
    WHERE t.id = ${envelope.task_id}::uuid
      AND t.run_id = ${envelope.run_id}::uuid
      AND t.owner_user_id = ${envelope.owner_user_id}::uuid
      AND (
        (t.status IN ('implementing', 'testing') AND t.lease_token IS NOT NULL
          AND t.lease_expires_at > clock_timestamp()
          AND EXISTS (
            SELECT 1 FROM learning.engineering_runner_sessions active_session
            WHERE active_session.task_id = t.id AND active_session.run_id = t.run_id
              AND active_session.owner_user_id = t.owner_user_id
              AND active_session.github_run_id = ${envelope.outbox_id}::bigint
              AND active_session.lease_token = t.lease_token
              AND active_session.status = 'verified'
              AND active_session.expires_at > clock_timestamp()
          ))
        OR (t.status = 'retry_wait' AND t.lease_token IS NULL
          AND t.next_run_at <= clock_timestamp() AND t.attempts < t.max_attempts)
      )
      AND r.id = t.run_id AND r.owner_user_id = t.owner_user_id AND r.status = 'running'
      AND EXISTS (
        SELECT 1 FROM learning.engineering_runner_sessions s
        WHERE s.task_id = t.id AND s.run_id = t.run_id AND s.owner_user_id = t.owner_user_id
          AND s.github_run_id = ${envelope.outbox_id}::bigint
          AND s.lease_token IS NOT NULL
          AND s.base_head_sha = t.checkpoint->'runnerPatch'->>'baseHeadSha'
          AND s.patch_sha256 = t.checkpoint->'runnerPatch'->>'patchSha256'
          AND s.status = 'verified' AND s.expires_at > clock_timestamp()
          AND jsonb_typeof(s.signed_attestations) = 'array'
          AND jsonb_array_length(s.signed_attestations) = 7
      )
    RETURNING t.id AS task_id, t.run_id, t.owner_user_id, t.lease_token, t.attempts, t.lease_expires_at
  `;
  if (!rows.length) return null;
  return {
    task_id: String(rows[0].task_id),
    run_id: String(rows[0].run_id),
    owner_user_id: String(rows[0].owner_user_id),
    lease_token: String(rows[0].lease_token),
    attempts: Number(rows[0].attempts),
    lease_expires_at: String(rows[0].lease_expires_at),
  };
}

/** Moves a claimed task into the isolated runner stage under its current lease. */
export async function startEngineeringTaskImplementation(
  sql: LearningSql,
  task: Pick<ClaimedEngineeringTask, "task_id" | "run_id" | "owner_user_id" | "lease_token">,
): Promise<boolean> {
  validateLeaseIdentity(task);
  if (!UUID_RE.test(task.run_id)) throw new Error("engineering_lease_run_identity_invalid");
  const rows = await sql`
    UPDATE learning.engineering_tasks t
    SET status = 'implementing', updated_at = now()
    WHERE t.id = ${task.task_id}::uuid
      AND t.run_id = ${task.run_id}::uuid
      AND t.owner_user_id = ${task.owner_user_id}::uuid
      AND t.lease_token = ${task.lease_token}::uuid
      AND t.lease_expires_at > clock_timestamp()
      AND t.status IN ('claimed', 'implementing')
      AND EXISTS (
        SELECT 1 FROM learning.engineering_runs r
        WHERE r.id = t.run_id AND r.owner_user_id = t.owner_user_id AND r.status = 'running'
      )
    RETURNING t.id
  `;
  return rows.length > 0;
}

/** Extends a lease only while the current worker still owns an unexpired lease. */
export async function renewEngineeringTaskLease(sql: LearningSql, task: Pick<ClaimedEngineeringTask, "task_id" | "owner_user_id" | "lease_token">, leaseSeconds = 300): Promise<boolean> {
  validateLeaseIdentity(task);
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 1800) throw new Error("engineering_lease_duration_invalid");
  const rows = await sql`
    with locked_task as materialized (
      select t.id, t.run_id, t.owner_user_id
      from learning.engineering_tasks t
      where t.id = ${task.task_id}::uuid and t.owner_user_id = ${task.owner_user_id}::uuid
        and t.lease_token = ${task.lease_token}::uuid
        and t.status in ('claimed','implementing','testing','reviewing')
      for update of t
    ),
    locked_run as materialized (
      select r.id, r.owner_user_id
      from learning.engineering_runs r
      inner join locked_task t on t.run_id = r.id and t.owner_user_id = r.owner_user_id
      where r.status in ('queued','running')
      for update of r
    ),
    renewed as (
      update learning.engineering_tasks t
      set lease_expires_at = clock_timestamp() + (${leaseSeconds}::text || ' seconds')::interval, updated_at = now()
      from locked_task lt
      inner join locked_run lr on lr.id = lt.run_id and lr.owner_user_id = lt.owner_user_id
      where t.id = lt.id and t.run_id = lt.run_id and t.owner_user_id = lt.owner_user_id
        and t.lease_token = ${task.lease_token}::uuid and t.lease_expires_at > clock_timestamp()
        and t.status in ('claimed','implementing','testing','reviewing')
      returning t.id
    )
    select id from renewed
  `;
  return rows.length > 0;
}

/** Saves bounded checkpoints only for the current, unexpired lease owner. */
export async function saveEngineeringCheckpoint(sql: LearningSql, task: Pick<ClaimedEngineeringTask, "task_id" | "owner_user_id" | "lease_token">, checkpoint: Record<string, unknown>): Promise<boolean> {
  validateLeaseIdentity(task);
  if (!checkpoint || typeof checkpoint !== "object" || Array.isArray(checkpoint)) throw new Error("engineering_checkpoint_invalid");
  let serialized: string;
  try { serialized = JSON.stringify(checkpoint); } catch { throw new Error("engineering_checkpoint_invalid"); }
  if (serialized.length > 30_000) throw new Error("engineering_checkpoint_too_large");
  const rows = await sql`
    with locked_task as materialized (
      select t.id, t.run_id, t.owner_user_id
      from learning.engineering_tasks t
      where t.id = ${task.task_id}::uuid and t.owner_user_id = ${task.owner_user_id}::uuid
        and t.lease_token = ${task.lease_token}::uuid
        and t.status in ('claimed','implementing','testing','reviewing')
      for update of t
    ),
    locked_run as materialized (
      select r.id, r.owner_user_id
      from learning.engineering_runs r
      inner join locked_task t on t.run_id = r.id and t.owner_user_id = r.owner_user_id
      where r.status in ('queued','running')
      for update of r
    ),
    checkpoint_saved as (
      update learning.engineering_tasks t
      set checkpoint = ${serialized}::jsonb, updated_at = now()
      from locked_task lt
      inner join locked_run lr on lr.id = lt.run_id and lr.owner_user_id = lt.owner_user_id
      where t.id = lt.id and t.run_id = lt.run_id and t.owner_user_id = lt.owner_user_id
        and t.lease_token = ${task.lease_token}::uuid and t.lease_expires_at > clock_timestamp()
        and t.status in ('claimed','implementing','testing','reviewing')
      returning t.id
    )
    select id from checkpoint_saved
  `;
  return rows.length > 0;
}

/** Completes a task, releases newly-ready dependents to the outbox, and updates the run atomically. */
export async function completeEngineeringTask(
  sql: LearningSql, task: Pick<ClaimedEngineeringTask, "task_id" | "owner_user_id" | "lease_token">,
  result: Record<string, unknown>, commitSha?: string,
): Promise<boolean> {
  validateLeaseIdentity(task);
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("engineering_result_invalid");
  let serialized: string;
  try { serialized = JSON.stringify(result); } catch { throw new Error("engineering_result_invalid"); }
  if (serialized.length > 30_000) throw new Error("engineering_result_too_large");
  if (commitSha !== undefined && !/^[a-f0-9]{7,64}$/i.test(commitSha)) throw new Error("engineering_commit_sha_invalid");
  const rows = await sql`
    with candidate as materialized (
      select t.id, t.run_id, t.owner_user_id
      from learning.engineering_tasks t
      where t.id = ${task.task_id}::uuid and t.owner_user_id = ${task.owner_user_id}::uuid
        and t.lease_token = ${task.lease_token}::uuid and t.lease_expires_at > clock_timestamp()
        and t.status in ('claimed','implementing','testing','reviewing')
      for update of t
    ),
    locked_run as materialized (
      select r.id, r.owner_user_id
      from learning.engineering_runs r
      inner join candidate c on c.run_id = r.id and c.owner_user_id = r.owner_user_id
      where r.status in ('queued','running')
      for update of r
    ),
    task_done as (
      update learning.engineering_tasks t
      set status = 'completed', result = ${serialized}::jsonb, commit_sha = ${commitSha ?? null},
          lease_token = null, lease_expires_at = null, worker_id = null,
          completed_at = now(), updated_at = now(), last_error = null
      from candidate c
      inner join locked_run r on r.id = c.run_id and r.owner_user_id = c.owner_user_id
      where t.id = c.id and t.run_id = c.run_id and t.owner_user_id = c.owner_user_id
      returning t.id, t.run_id, t.owner_user_id
    ),
    ready_tasks as (
      select t.id, t.run_id, t.owner_user_id, t.attempts
      from learning.engineering_tasks t
      where t.run_id = (select run_id from task_done) and t.owner_user_id = (select owner_user_id from task_done)
        and t.status = 'queued' and t.next_run_at <= now()
        and not exists (select 1 from unnest(t.depends_on) dep(dependency_id)
          left join learning.engineering_tasks dependency on dependency.id = dep.dependency_id and dependency.run_id = t.run_id
          where dependency.id is null or (dependency.status <> 'completed' and dependency.id <> (select id from task_done)))
    ),
    outbox_insert as (
      insert into learning.engineering_task_outbox (owner_user_id, run_id, task_id, idempotency_key, payload)
      select owner_user_id, run_id, id, 'engineering:' || run_id::text || ':' || id::text || ':attempt:' || (attempts + 1)::text,
        jsonb_build_object('owner_user_id', owner_user_id, 'run_id', run_id, 'task_id', id)
      from ready_tasks on conflict (idempotency_key) do nothing returning id
    ),
    run_finalize as (
      update learning.engineering_runs r set
        tasks_completed = r.tasks_completed + 1,
        status = case
          when not exists (select 1 from learning.engineering_tasks t where t.run_id = r.id and t.owner_user_id = r.owner_user_id and t.id <> (select id from task_done) and t.status not in ('completed','failed','cancelled'))
            then case when exists (select 1 from learning.engineering_tasks t where t.run_id = r.id and t.owner_user_id = r.owner_user_id and t.status = 'failed') then 'failed' else 'completed' end
          when exists (select 1 from learning.engineering_tasks t where t.run_id = r.id and t.owner_user_id = r.owner_user_id and t.id <> (select id from task_done) and t.status in ('claimed','implementing','testing','reviewing')) then 'running'
          when exists (select 1 from learning.engineering_tasks t where t.run_id = r.id and t.owner_user_id = r.owner_user_id and t.status = 'queued' and t.next_run_at <= now()
            and not exists (select 1 from unnest(t.depends_on) dep(dependency_id)
              left join learning.engineering_tasks dependency on dependency.id = dep.dependency_id and dependency.run_id = t.run_id
              where dependency.id is null or (dependency.status <> 'completed' and dependency.id <> (select id from task_done)))) then 'queued'
          when exists (select 1 from learning.engineering_tasks t where t.run_id = r.id and t.owner_user_id = r.owner_user_id and t.status = 'retry_wait') then 'queued'
          else 'blocked' end,
        completed_at = case when not exists (select 1 from learning.engineering_tasks t where t.run_id = r.id and t.owner_user_id = r.owner_user_id and t.id <> (select id from task_done) and t.status not in ('completed','failed','cancelled')) then now() else null end,
        updated_at = now()
      where r.id = (select run_id from task_done) and r.owner_user_id = (select owner_user_id from task_done)
        and r.status in ('queued','running')
      returning r.id
    ),
    audit as (
      insert into learning.audit_events (owner_user_id, actor, action, resource_type, resource_id, details)
      select d.owner_user_id, 'engineering_worker', 'engineering_task.completed', 'engineering_task', d.id::text,
        jsonb_build_object('commit_sha', ${commitSha ?? null}, 'ready_dependents_dispatched', (select count(*) from outbox_insert))
      from task_done d returning id
    )
    select d.id from task_done d inner join run_finalize r on r.id = d.run_id where exists (select 1 from audit)
  `;
  return rows.length > 0;
}
/** Releases a failed task with bounded delay and creates its next idempotent outbox event. */
export type EngineeringRetryOptions = {
  stage?: "execute" | "runner-completed";
  outboxId?: string;
};

/** Releases a failed task with bounded delay and preserves the runner-review stage when retrying review work. */
export async function retryEngineeringTask(
  sql: LearningSql,
  task: Pick<ClaimedEngineeringTask, "task_id" | "owner_user_id" | "lease_token">,
  reason: string,
  delaySeconds = 30,
  options: EngineeringRetryOptions = {},
): Promise<"retry_wait" | "failed" | null> {
  validateLeaseIdentity(task);
  if (typeof reason !== "string" || !reason.trim() || reason.length > 1000 || /[\u0000-\u001f\u007f]/.test(reason)) throw new Error("engineering_task_error_invalid");
  if (!Number.isInteger(delaySeconds) || delaySeconds < 1 || delaySeconds > 1800) throw new Error("engineering_retry_delay_invalid");
  const retryStage = options.stage ?? "execute";
  if (retryStage !== "execute" && retryStage !== "runner-completed") throw new Error("engineering_retry_stage_invalid");
  if (retryStage === "runner-completed") {
    if (typeof options.outboxId !== "string" || !/^[1-9]\d{0,19}$/.test(options.outboxId)) {
      throw new Error("engineering_retry_outbox_id_invalid");
    }
  } else if (options.outboxId !== undefined) {
    throw new Error("engineering_retry_outbox_id_invalid");
  }
  const retryOutboxId = options.outboxId ?? null;
  const rows = await sql`
    with candidate as materialized (
      select t.id, t.run_id, t.owner_user_id
      from learning.engineering_tasks t
      where t.id = ${task.task_id}::uuid and t.owner_user_id = ${task.owner_user_id}::uuid
        and t.lease_token = ${task.lease_token}::uuid and t.lease_expires_at > clock_timestamp()
        and t.status in ('claimed','implementing','testing','reviewing')
      for update of t
    ),
    locked_run as materialized (
      select r.id, r.owner_user_id
      from learning.engineering_runs r
      inner join candidate c on c.run_id = r.id and c.owner_user_id = r.owner_user_id
      where r.status in ('queued','running')
      for update of r
    ),
    task_update as (
      update learning.engineering_tasks t
      set status = case when t.attempts >= t.max_attempts then 'failed' else 'retry_wait' end,
          next_run_at = now() + (${delaySeconds}::text || ' seconds')::interval,
          last_error = ${reason}, lease_token = null, lease_expires_at = null, worker_id = null,
          completed_at = case when t.attempts >= t.max_attempts then now() else null end, updated_at = now()
      from candidate c
      inner join locked_run r on r.id = c.run_id and r.owner_user_id = c.owner_user_id
      where t.id = c.id and t.run_id = c.run_id and t.owner_user_id = c.owner_user_id
      returning t.id, t.run_id, t.owner_user_id, t.attempts, t.status
    ),
    retry_outbox as (
      insert into learning.engineering_task_outbox (owner_user_id, run_id, task_id, idempotency_key, payload, next_attempt_at)
      select owner_user_id, run_id, id,
        'engineering:' || run_id::text || ':' || id::text || ':attempt:' || (attempts + 1)::text
          || case when ${retryStage} = 'runner-completed' then ':review:' || ${retryOutboxId} else '' end,
        jsonb_build_object('owner_user_id', owner_user_id, 'run_id', run_id, 'task_id', id)
          || case when ${retryStage} = 'runner-completed'
            then jsonb_build_object('stage', 'runner-completed', 'outbox_id', ${retryOutboxId})
            else '{}'::jsonb end,
        now() + (${delaySeconds}::text || ' seconds')::interval
      from task_update where status = 'retry_wait'
      on conflict (idempotency_key) do nothing returning id
    ),
    run_update as (
      update learning.engineering_runs r set status = case
        when exists (select 1 from learning.engineering_tasks t where t.run_id = r.id and t.owner_user_id = r.owner_user_id and t.id <> (select id from task_update) and t.status in ('claimed','implementing','testing','reviewing')) then 'running'
        when exists (select 1 from learning.engineering_tasks t where t.run_id = r.id and t.owner_user_id = r.owner_user_id and t.status = 'queued' and t.next_run_at <= now()
          and not exists (select 1 from unnest(t.depends_on) dep(dependency_id)
            left join learning.engineering_tasks dependency on dependency.id = dep.dependency_id and dependency.run_id = t.run_id
            where dependency.id is null or dependency.status <> 'completed')) then 'queued'
        when (select status from task_update) = 'retry_wait'
          or exists (select 1 from learning.engineering_tasks t where t.run_id = r.id and t.owner_user_id = r.owner_user_id and t.status = 'retry_wait') then 'queued'
        when not exists (select 1 from learning.engineering_tasks t where t.run_id = r.id and t.owner_user_id = r.owner_user_id and t.id <> (select id from task_update) and t.status not in ('completed','failed','cancelled'))
          then case when (select status from task_update) = 'failed' or exists (select 1 from learning.engineering_tasks t where t.run_id = r.id and t.owner_user_id = r.owner_user_id and t.status = 'failed') then 'failed' else 'completed' end
        else 'blocked' end,
        tasks_failed = r.tasks_failed + case when (select status from task_update) = 'failed' then 1 else 0 end,
        completed_at = case when (select status from task_update) = 'failed' and not exists (select 1 from learning.engineering_tasks t where t.run_id = r.id and t.owner_user_id = r.owner_user_id and t.id <> (select id from task_update) and t.status not in ('completed','failed','cancelled')) then now() else r.completed_at end,
        updated_at = now()
      from task_update t where r.id = t.run_id and r.owner_user_id = t.owner_user_id
        and r.status in ('queued','running') returning r.id
    ),
    audit as (
      insert into learning.audit_events (owner_user_id, actor, action, resource_type, resource_id, details)
      select t.owner_user_id, 'engineering_worker', 'engineering_task.retry_scheduled', 'engineering_task', t.id::text,
        jsonb_build_object('status', t.status, 'attempts', t.attempts, 'delay_seconds', ${delaySeconds},
          'retry_stage', ${retryStage}, 'outbox_id', ${retryOutboxId})
      from task_update t returning id
    )
    select t.status from task_update t inner join run_update r on r.id = t.run_id where exists (select 1 from audit)
  `;
  return rows.length ? rows[0].status as "retry_wait" | "failed" : null;
}

export type EngineeringTaskSpecification = {
  title: string;
  instructions: string;
  acceptanceCriteria: string[];
};

/** Reads the complete JSON checkpoint for an active task without trusting caller-supplied state. */
export async function loadEngineeringTaskCheckpoint(
  sql: LearningSql,
  task: Pick<ClaimedEngineeringTask, "task_id" | "run_id" | "owner_user_id" | "lease_token">,
): Promise<Record<string, unknown>> {
  validateLeaseIdentity(task);
  if (!UUID_RE.test(task.run_id)) throw new Error("engineering_lease_run_identity_invalid");
  const rows = await sql`
    SELECT t.checkpoint
    FROM learning.engineering_tasks t
    INNER JOIN learning.engineering_runs r
      ON r.id = t.run_id AND r.owner_user_id = t.owner_user_id
    WHERE t.id = ${task.task_id}::uuid
      AND t.run_id = ${task.run_id}::uuid
      AND t.owner_user_id = ${task.owner_user_id}::uuid
      AND t.lease_token = ${task.lease_token}::uuid
      AND t.lease_expires_at > clock_timestamp()
      AND t.status IN ('implementing', 'testing', 'reviewing')
      AND r.status = 'running'
    LIMIT 1
  `;
  if (rows.length !== 1) throw new Error("engineering_task_checkpoint_not_found");
  let checkpoint: unknown = rows[0].checkpoint;
  if (typeof checkpoint === "string") {
    try { checkpoint = JSON.parse(checkpoint); } catch { throw new Error("engineering_task_checkpoint_invalid"); }
  }
  if (!checkpoint || typeof checkpoint !== "object" || Array.isArray(checkpoint)) {
    throw new Error("engineering_task_checkpoint_invalid");
  }
  return checkpoint as Record<string, unknown>;
}

/** Loads only the owner-scoped task specification while the current lease is live. */
export async function loadEngineeringTaskSpecification(
  sql: LearningSql,
  task: Pick<ClaimedEngineeringTask, "task_id" | "run_id" | "owner_user_id" | "lease_token">,
): Promise<EngineeringTaskSpecification> {
  validateLeaseIdentity(task);
  if (!UUID_RE.test(task.run_id)) throw new Error("engineering_lease_run_identity_invalid");
  const rows = await sql`
    SELECT t.title, t.instructions, t.acceptance_criteria
    FROM learning.engineering_tasks t
    INNER JOIN learning.engineering_runs r
      ON r.id = t.run_id AND r.owner_user_id = t.owner_user_id
    WHERE t.id = ${task.task_id}::uuid
      AND t.run_id = ${task.run_id}::uuid
      AND t.owner_user_id = ${task.owner_user_id}::uuid
      AND t.lease_token = ${task.lease_token}::uuid
      AND t.lease_expires_at > clock_timestamp()
      AND t.status IN ('implementing', 'testing', 'reviewing')
      AND r.status = 'running'
    LIMIT 1
  `;
  if (rows.length !== 1 || typeof rows[0].title !== "string"
    || !rows[0].title.trim() || rows[0].title.length > 200
    || typeof rows[0].instructions !== "string" || !rows[0].instructions.trim()
    || rows[0].instructions.length > 12_000) {
    throw new Error("engineering_task_specification_not_found");
  }
  let acceptanceCriteria: unknown = rows[0].acceptance_criteria;
  if (typeof acceptanceCriteria === "string") {
    try { acceptanceCriteria = JSON.parse(acceptanceCriteria); } catch {
      throw new Error("engineering_task_acceptance_criteria_invalid");
    }
  }
  if (!Array.isArray(acceptanceCriteria) || acceptanceCriteria.length > 30
    || acceptanceCriteria.some((item) => typeof item !== "string" || !item.trim() || item.length > 1000)) {
    throw new Error("engineering_task_acceptance_criteria_invalid");
  }
  return {
    title: rows[0].title,
    instructions: rows[0].instructions,
    acceptanceCriteria: acceptanceCriteria as string[],
  };
}
