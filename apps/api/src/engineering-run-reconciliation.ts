import type { createDatabase } from "@mantu/db";

type LearningSql = ReturnType<typeof createDatabase>["sql"];
const MAX_RECONCILE_BATCH = 25;

export type EngineeringRunBlockReason = "runtime_budget_exhausted" | "provider_budget_exhausted" | "task_budget_exhausted";

/**
 * Stops runs that can no longer safely claim more work. Active task leases are
 * fenced in the same transaction, so a worker cannot continue writing after
 * the run has crossed its configured budget.
 */
export async function reconcileEngineeringRunBudgets(
  sql: LearningSql,
  batchSize = MAX_RECONCILE_BATCH,
): Promise<{ runsBlocked: number; tasksBlocked: number }> {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_RECONCILE_BATCH) {
    throw new Error("engineering_run_reconcile_batch_invalid");
  }

  const rows = await sql`
    with candidate_runs as (
      select r.id, r.owner_user_id,
        case
          when r.started_at is not null
            and r.started_at <= now() - (r.max_runtime_seconds * interval '1 second')
            then 'runtime_budget_exhausted'
          when r.budget_used >= r.max_provider_cost then 'provider_budget_exhausted'
          else 'task_budget_exhausted'
        end as block_reason
      from learning.engineering_runs r
      where r.status in ('queued','running')
        and (
          (r.started_at is not null
            and r.started_at <= now() - (r.max_runtime_seconds * interval '1 second'))
          or r.budget_used >= r.max_provider_cost
          or r.tasks_completed + r.tasks_failed >= r.max_tasks
        )
      order by r.updated_at, r.id
      limit ${batchSize}
    ),
    locked_tasks as materialized (
      select t.id, t.run_id, t.owner_user_id
      from learning.engineering_tasks t
      inner join candidate_runs c on c.id = t.run_id and c.owner_user_id = t.owner_user_id
      order by t.run_id, t.id
      for update of t
    ),
    eligible_runs as materialized (
      select r.id, r.owner_user_id, c.block_reason
      from candidate_runs c
      inner join learning.engineering_runs r on r.id = c.id and r.owner_user_id = c.owner_user_id
      where r.status in ('queued','running')
        and (
          (r.started_at is not null
            and r.started_at <= now() - (r.max_runtime_seconds * interval '1 second'))
          or r.budget_used >= r.max_provider_cost
          or r.tasks_completed + r.tasks_failed >= r.max_tasks
        )
        and (select count(*) from locked_tasks) >= 0
      order by r.updated_at, r.id
      for update of r
    ),
    blocked_tasks as (
      update learning.engineering_tasks t
      set status = 'blocked',
          last_error = e.block_reason,
          lease_token = null,
          lease_expires_at = null,
          worker_id = null,
          updated_at = now()
      from eligible_runs e
      inner join locked_tasks l on l.run_id = e.id and l.owner_user_id = e.owner_user_id
      where t.id = l.id and t.run_id = e.id and t.owner_user_id = e.owner_user_id
        and t.status not in ('completed','failed','cancelled','blocked')
      returning t.run_id, t.owner_user_id
    ),
    task_counts as (
      select run_id, owner_user_id, count(*)::integer as blocked_count
      from blocked_tasks
      group by run_id, owner_user_id
    ),
    run_updates as (
      update learning.engineering_runs r
      set status = 'blocked', completed_at = null, updated_at = now()
      from eligible_runs e
      where r.id = e.id and r.owner_user_id = e.owner_user_id
      returning r.id, r.owner_user_id
    ),
    audit as (
      insert into learning.audit_events
        (owner_user_id, actor, action, resource_type, resource_id, details)
      select e.owner_user_id, 'engineering_reconciler', 'engineering_run.budget_blocked',
        'engineering_run', e.id::text,
        jsonb_build_object(
          'reason', e.block_reason,
          'tasks_blocked', coalesce(c.blocked_count, 0)
        )
      from eligible_runs e
      left join task_counts c on c.run_id = e.id and c.owner_user_id = e.owner_user_id
      inner join run_updates u on u.id = e.id
      returning id
    )
    select
      count(*)::integer as runs_blocked,
      coalesce(sum(coalesce(c.blocked_count, 0)), 0)::integer as tasks_blocked
    from eligible_runs e
    left join task_counts c on c.run_id = e.id and c.owner_user_id = e.owner_user_id
    where exists (select 1 from audit)
  `;

  return {
    runsBlocked: Number(rows[0]?.runs_blocked ?? 0),
    tasksBlocked: Number(rows[0]?.tasks_blocked ?? 0),
  };
}
