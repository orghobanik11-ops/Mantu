import type { createDatabase } from "@mantu/db";

type LearningSql = ReturnType<typeof createDatabase>["sql"];

const MAX_RECOVERY_BATCH = 25;
const MAX_RETRY_DELAY_SECONDS = 1800;

export function calculateEngineeringLeaseRetryDelay(attempts: number): number {
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 1_000_000) throw new Error("engineering_lease_attempt_invalid");
  return Math.min(MAX_RETRY_DELAY_SECONDS, 15 * (2 ** Math.min(7, attempts - 1)));
}

/**
 * Reclaims expired worker leases in bounded batches. A stale worker is fenced
 * by clearing its lease token before a retry is published.
 */
export async function recoverExpiredEngineeringLeases(
  sql: LearningSql,
  batchSize = MAX_RECOVERY_BATCH,
): Promise<{ retried: number; failed: number }> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > MAX_RECOVERY_BATCH) {
    throw new Error("engineering_lease_recovery_batch_invalid");
  }
  const rows = await sql`
    with expired as (
      select t.id, t.run_id, t.owner_user_id, t.attempts, t.max_attempts
      from learning.engineering_tasks t
      inner join learning.engineering_runs r
        on r.id = t.run_id and r.owner_user_id = t.owner_user_id
      where t.status in ('claimed','implementing','testing','reviewing')
        and t.lease_expires_at is not null and t.lease_expires_at <= clock_timestamp()
        and r.status in ('running','queued')
      order by t.run_id, t.id
      limit ${batchSize}
      for update of t skip locked
    ),
    recovered as (
      update learning.engineering_tasks t
      set status = case when e.attempts >= e.max_attempts then 'failed' else 'retry_wait' end,
          next_run_at = now() + (
            least(1800, 15 * power(2, least(7, greatest(0, e.attempts - 1))))::text || ' seconds'
          )::interval,
          last_error = 'engineering_worker_lease_expired',
          lease_token = null, lease_expires_at = null, worker_id = null,
          completed_at = case when e.attempts >= e.max_attempts then now() else null end,
          updated_at = now()
      from expired e
      where t.id = e.id and t.run_id = e.run_id and t.owner_user_id = e.owner_user_id
      returning t.id, t.run_id, t.owner_user_id, t.attempts, t.status, t.next_run_at
    ),
    retry_events as (
      insert into learning.engineering_task_outbox
        (owner_user_id, run_id, task_id, idempotency_key, payload, next_attempt_at)
      select owner_user_id, run_id, id,
        'engineering:' || run_id::text || ':' || id::text || ':attempt:' || (attempts + 1)::text,
        jsonb_build_object('owner_user_id', owner_user_id, 'run_id', run_id, 'task_id', id),
        next_run_at
      from recovered where status = 'retry_wait'
      on conflict (idempotency_key) do nothing
      returning id
    ),
    run_counts as (
      select run_id, owner_user_id,
        count(*) filter (where status = 'failed')::integer as failed_count,
        count(*) filter (where status = 'retry_wait')::integer as retry_count
      from recovered group by run_id, owner_user_id
    ),
    locked_runs as materialized (
      select r.id, r.owner_user_id, c.failed_count, c.retry_count
      from learning.engineering_runs r
      inner join run_counts c on c.run_id = r.id and c.owner_user_id = r.owner_user_id
      where r.status in ('running','queued')
      order by r.id
      for update of r
    ),
    run_updates as (
      update learning.engineering_runs r
      set tasks_failed = r.tasks_failed + c.failed_count,
          status = case
            when exists (
              select 1 from learning.engineering_tasks t
              where t.run_id = r.id and t.owner_user_id = r.owner_user_id
                and t.status in ('claimed','implementing','testing','reviewing')
                and t.lease_expires_at > clock_timestamp()
            ) then 'running'
            when c.retry_count > 0 then 'queued'
            when exists (
              select 1 from learning.engineering_tasks t
              where t.run_id = r.id and t.owner_user_id = r.owner_user_id
                and t.status = 'retry_wait'
            ) then 'queued'
            when exists (
              select 1 from learning.engineering_tasks t
              where t.run_id = r.id and t.owner_user_id = r.owner_user_id
                and t.status = 'queued'
                and not exists (
                  select 1 from unnest(t.depends_on) dep(dependency_id)
                  left join learning.engineering_tasks dependency
                    on dependency.id = dep.dependency_id and dependency.run_id = t.run_id
                  where dependency.id is null or dependency.status <> 'completed'
                )
            ) then 'queued'
            when exists (
              select 1 from learning.engineering_tasks t
              where t.run_id = r.id and t.owner_user_id = r.owner_user_id
                and t.status not in ('completed','failed','cancelled')
            ) then 'blocked'
            when c.failed_count > 0 and not exists (
              select 1 from learning.engineering_tasks t
              where t.run_id = r.id and t.owner_user_id = r.owner_user_id
                and t.status not in ('completed','failed','cancelled')
            ) then 'failed'
            else r.status
          end,
          completed_at = case
            when c.failed_count > 0 and not exists (
              select 1 from learning.engineering_tasks t
              where t.run_id = r.id and t.owner_user_id = r.owner_user_id
                and t.status not in ('completed','failed','cancelled')
            ) then now()
            else r.completed_at
          end,
          updated_at = now()
      from locked_runs c
      where r.id = c.id and r.owner_user_id = c.owner_user_id
      returning r.id
    ),
    audit as (
      insert into learning.audit_events
        (owner_user_id, actor, action, resource_type, resource_id, details)
      select owner_user_id, 'engineering_recovery', 'engineering_task.lease_recovered',
        'engineering_task', id::text,
        jsonb_build_object('status', status, 'attempts', attempts,
          'reason', 'engineering_worker_lease_expired')
      from recovered
      returning id
    )
    select
      count(*) filter (where recovered.status = 'retry_wait')::integer as retried,
      count(*) filter (where recovered.status = 'failed')::integer as failed
    from recovered
    where exists (select 1 from audit)
      and exists (select 1 from run_updates)
  `;
  return { retried: Number(rows[0]?.retried ?? 0), failed: Number(rows[0]?.failed ?? 0) };
}
