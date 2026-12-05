import type { createDatabase } from "@mantu/db";

type LearningSql = ReturnType<typeof createDatabase>["sql"];
const MAX_PROPAGATION_BATCH = 100;

/**
 * Terminal dependency failures make queued descendants permanently un-runnable.
 * This bounded maintenance pass marks those descendants blocked, clears leases,
 * and writes an audit event for every task changed. Independent branches remain
 * eligible for dispatch.
 */
export async function propagateEngineeringDependencyFailures(
  sql: LearningSql,
  batchSize = MAX_PROPAGATION_BATCH,
): Promise<{ tasksBlocked: number }> {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_PROPAGATION_BATCH) {
    throw new Error("engineering_dependency_propagation_batch_invalid");
  }

  const rows = await sql`
    with recursive roots as materialized (
      select t.id, t.run_id, t.owner_user_id
      from learning.engineering_tasks t
      where t.status in ('queued','retry_wait')
        and exists (
          select 1
          from unnest(t.depends_on) dep(dependency_id)
          left join learning.engineering_tasks dependency
            on dependency.id = dep.dependency_id and dependency.run_id = t.run_id
              and dependency.owner_user_id = t.owner_user_id
          where dependency.id is null
             or dependency.status in ('failed','cancelled','blocked')
        )
      order by t.updated_at, t.id
      for update of t skip locked
      limit ${batchSize}
    ),
    blocked_tree(id, run_id, owner_user_id) as (
      select id, run_id, owner_user_id from roots
      union
      select child.id, child.run_id, child.owner_user_id
      from learning.engineering_tasks child
      inner join blocked_tree parent
        on parent.run_id = child.run_id
        and parent.owner_user_id = child.owner_user_id
        and parent.id = any(child.depends_on)
      where child.status in ('queued','retry_wait')
    ),
    blocked_tasks as (
      update learning.engineering_tasks task
      set status = 'blocked',
          last_error = 'engineering_dependency_terminal_unavailable',
          lease_token = null,
          lease_expires_at = null,
          worker_id = null,
          completed_at = now(),
          updated_at = now()
      from (
        select distinct id, run_id, owner_user_id from blocked_tree
      ) candidate
      where task.id = candidate.id
        and task.run_id = candidate.run_id
        and task.owner_user_id = candidate.owner_user_id
        and task.status in ('queued','retry_wait')
      returning task.id, task.run_id, task.owner_user_id
    ),
    run_updates as (
      update learning.engineering_runs run
      set status = case
          when exists (
            select 1 from learning.engineering_tasks task
            where task.run_id = run.id and task.owner_user_id = run.owner_user_id
              and task.status in ('claimed','implementing','testing','reviewing')
              and task.lease_expires_at > clock_timestamp()
          ) then 'running'
          when exists (
            select 1 from learning.engineering_tasks task
            where task.run_id = run.id and task.owner_user_id = run.owner_user_id
              and task.status = 'queued' and task.next_run_at <= now()
              and not exists (
                select 1 from unnest(task.depends_on) dep(dependency_id)
                left join learning.engineering_tasks dependency
                  on dependency.id = dep.dependency_id and dependency.run_id = task.run_id
                    and dependency.owner_user_id = task.owner_user_id
                where dependency.id is null or dependency.status <> 'completed'
              )
          ) then 'queued'
          when exists (
            select 1 from learning.engineering_tasks task
            where task.run_id = run.id and task.owner_user_id = run.owner_user_id
              and task.status = 'retry_wait'
          ) then 'queued'
          when exists (
            select 1 from learning.engineering_tasks task
            where task.run_id = run.id and task.owner_user_id = run.owner_user_id
              and task.status not in ('completed','failed','cancelled','blocked')
          ) then 'blocked'
          when exists (
            select 1 from learning.engineering_tasks task
            where task.run_id = run.id and task.owner_user_id = run.owner_user_id
              and task.status = 'blocked'
          ) then 'blocked'
          when exists (
            select 1 from learning.engineering_tasks task
            where task.run_id = run.id and task.owner_user_id = run.owner_user_id
              and task.status = 'failed'
          ) then 'failed'
          else 'completed'
        end,
        completed_at = case
          when not exists (
            select 1 from learning.engineering_tasks task
            where task.run_id = run.id and task.owner_user_id = run.owner_user_id
              and task.status not in ('completed','failed','cancelled','blocked')
          ) then now()
          else null
        end,
        updated_at = now()
      where exists (
        select 1 from blocked_tasks blocked
        where blocked.run_id = run.id and blocked.owner_user_id = run.owner_user_id
      )
      returning run.id, run.owner_user_id
    ),
    audit as (
      insert into learning.audit_events
        (owner_user_id, actor, action, resource_type, resource_id, details)
      select blocked.owner_user_id, 'engineering_dependency_propagator',
        'engineering_task.blocked_by_dependency', 'engineering_task', blocked.id::text,
        jsonb_build_object('reason','engineering_dependency_terminal_unavailable')
      from blocked_tasks blocked
      inner join run_updates run
        on run.id = blocked.run_id and run.owner_user_id = blocked.owner_user_id
      returning id
    )
    select count(*)::integer as tasks_blocked
    from blocked_tasks
    where exists (select 1 from audit)
  `;

  return { tasksBlocked: Number(rows[0]?.tasks_blocked ?? 0) };
}
