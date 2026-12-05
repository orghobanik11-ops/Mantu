import type { createDatabase } from "@mantu/db";

type LearningSql = ReturnType<typeof createDatabase>["sql"];
const MAX_PROPAGATION_BATCH = 100;

/**
 * Terminal dependency failures make queued descendants permanently un-runnable.
 * A bounded pass locks every task in each candidate run before locking its run
 * row. This matches the task-then-run order used by worker and recovery writes.
 */
export async function propagateEngineeringDependencyFailures(
  sql: LearningSql,
  batchSize = MAX_PROPAGATION_BATCH,
): Promise<{ tasksBlocked: number }> {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_PROPAGATION_BATCH) {
    throw new Error("engineering_dependency_propagation_batch_invalid");
  }

  const rows = await sql`
    with recursive candidate_runs as materialized (
      select run.id, run.owner_user_id
      from learning.engineering_runs run
      where run.status in ('queued','running','blocked')
        and exists (
        select 1
        from learning.engineering_tasks task
        where task.run_id = run.id and task.owner_user_id = run.owner_user_id
          and task.status in ('queued','retry_wait')
          and exists (
            select 1
            from unnest(task.depends_on) dep(dependency_id)
            left join learning.engineering_tasks dependency
              on dependency.id = dep.dependency_id and dependency.run_id = task.run_id
                and dependency.owner_user_id = task.owner_user_id
            where dependency.id is null
               or dependency.status in ('failed','cancelled','blocked')
          )
      )
      order by run.updated_at, run.id
      limit ${batchSize}
    ),
    locked_tasks as materialized (
      select task.id, task.run_id, task.owner_user_id, task.status,
        task.depends_on, task.next_run_at, task.lease_expires_at
      from learning.engineering_tasks task
      inner join candidate_runs candidate
        on candidate.id = task.run_id and candidate.owner_user_id = task.owner_user_id
      order by task.run_id, task.id
      for update of task
    ),
    locked_runs as materialized (
      select run.id, run.owner_user_id, run.status
      from learning.engineering_runs run
      inner join (
        select distinct run_id, owner_user_id from locked_tasks
      ) task_runs on task_runs.run_id = run.id and task_runs.owner_user_id = run.owner_user_id
      where run.status in ('queued','running','blocked')
      order by run.id
      for update of run
    ),
    roots as materialized (
      select task.id, task.run_id, task.owner_user_id
      from locked_tasks task
      inner join locked_runs run
        on run.id = task.run_id and run.owner_user_id = task.owner_user_id
      where run.status in ('queued','running','blocked')
        and task.status in ('queued','retry_wait')
        and exists (
          select 1
          from unnest(task.depends_on) dep(dependency_id)
          left join locked_tasks dependency
            on dependency.id = dep.dependency_id and dependency.run_id = task.run_id
              and dependency.owner_user_id = task.owner_user_id
          where dependency.id is null
             or dependency.status in ('failed','cancelled','blocked')
        )
    ),
    blocked_tree(id, run_id, owner_user_id) as (
      select id, run_id, owner_user_id from roots
      union
      select child.id, child.run_id, child.owner_user_id
      from locked_tasks child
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
            select 1 from locked_tasks task
            where task.run_id = run.id and task.owner_user_id = run.owner_user_id
              and task.status in ('claimed','implementing','testing','reviewing')
              and task.lease_expires_at > clock_timestamp()
          ) then 'running'
          when exists (
            select 1 from locked_tasks task
            where task.run_id = run.id and task.owner_user_id = run.owner_user_id
              and task.status = 'queued' and task.next_run_at <= now()
              and not exists (
                select 1 from blocked_tree self_blocked
                where self_blocked.id = task.id and self_blocked.run_id = task.run_id
                  and self_blocked.owner_user_id = task.owner_user_id
              )
              and not exists (
                select 1 from unnest(task.depends_on) dep(dependency_id)
                left join locked_tasks dependency
                  on dependency.id = dep.dependency_id and dependency.run_id = task.run_id
                    and dependency.owner_user_id = task.owner_user_id
                where dependency.id is null or (
                  dependency.status <> 'completed'
                  and not exists (
                    select 1 from blocked_tree blocked
                    where blocked.id = dependency.id and blocked.run_id = dependency.run_id
                      and blocked.owner_user_id = dependency.owner_user_id
                  )
                )
              )
          ) then 'queued'
          when exists (
            select 1 from locked_tasks task
            where task.run_id = run.id and task.owner_user_id = run.owner_user_id
              and task.status = 'retry_wait'
              and not exists (
                select 1 from blocked_tree blocked
                where blocked.id = task.id and blocked.run_id = task.run_id
                  and blocked.owner_user_id = task.owner_user_id
              )
          ) then 'queued'
          when exists (
            select 1 from locked_tasks task
            where task.run_id = run.id and task.owner_user_id = run.owner_user_id
              and task.status not in ('completed','failed','cancelled','blocked')
              and not exists (
                select 1 from blocked_tree blocked
                where blocked.id = task.id and blocked.run_id = task.run_id
                  and blocked.owner_user_id = task.owner_user_id
              )
          ) then 'blocked'
          when exists (
            select 1 from locked_tasks task
            where task.run_id = run.id and task.owner_user_id = run.owner_user_id
              and (task.status = 'blocked' or exists (
                select 1 from blocked_tree blocked
                where blocked.id = task.id and blocked.run_id = task.run_id
                  and blocked.owner_user_id = task.owner_user_id
              ))
          ) then 'blocked'
          when exists (
            select 1 from locked_tasks task
            where task.run_id = run.id and task.owner_user_id = run.owner_user_id
              and task.status = 'failed'
          ) then 'failed'
          else 'completed'
        end,
        completed_at = case
          when not exists (
            select 1 from locked_tasks task
            where task.run_id = run.id and task.owner_user_id = run.owner_user_id
              and task.status not in ('completed','failed','cancelled','blocked')
              and not exists (
                select 1 from blocked_tree blocked
                where blocked.id = task.id and blocked.run_id = task.run_id
                  and blocked.owner_user_id = task.owner_user_id
              )
          ) then now()
          else null
        end,
        updated_at = now()
      where run.status in ('queued','running','blocked')
        and exists (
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
