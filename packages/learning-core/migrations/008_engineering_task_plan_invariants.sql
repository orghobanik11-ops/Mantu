-- Additive migration: enforce per-run task-count and dependency integrity.
-- Review and apply only on an isolated development branch; never auto-apply.

create or replace function learning.enforce_engineering_task_plan_invariants()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, learning
as $$
declare
  task_limit integer;
  existing_task learning.engineering_tasks%rowtype;
  existing_count integer;
  dependency_count integer;
  distinct_dependency_count integer;
  missing_dependency_count integer;
begin
  -- Update (not merely SELECT FOR UPDATE) the parent row to create a new
  -- row version. This also forces a serialization failure for a stale
  -- REPEATABLE READ planner instead of allowing it to count an old snapshot.
  update learning.engineering_runs r
    set updated_at = clock_timestamp()
  where r.id = new.run_id
    and r.owner_user_id = new.owner_user_id
  returning r.max_tasks into task_limit;

  if not found then
    raise exception 'engineering_task_run_not_found'
      using errcode = '23503';
  end if;

  if tg_op = 'UPDATE' then
    if new.run_id is distinct from old.run_id
      or new.owner_user_id is distinct from old.owner_user_id
      or new.sequence is distinct from old.sequence then
      raise exception 'engineering_task_plan_identity_immutable'
        using errcode = '23514';
    end if;
  end if;

  if tg_op = 'INSERT' then
    -- Stable task IDs and identical content make a retried plan idempotent.
    select t.*
      into existing_task
    from learning.engineering_tasks t
    where t.run_id = new.run_id
      and t.sequence = new.sequence;

    if found then
      if existing_task.id = new.id
        and existing_task.owner_user_id = new.owner_user_id
        and existing_task.title = new.title
        and existing_task.instructions = new.instructions
        and existing_task.acceptance_criteria = new.acceptance_criteria
        and existing_task.depends_on = new.depends_on
        and existing_task.max_attempts = new.max_attempts then
        -- Suppress this duplicate INSERT; callers can read the existing row.
        return null;
      end if;

      raise exception 'engineering_task_plan_sequence_conflict'
        using errcode = '23505';
    end if;

    select count(*)::integer
      into existing_count
    from learning.engineering_tasks t
    where t.run_id = new.run_id
      and t.owner_user_id = new.owner_user_id;

    if existing_count >= task_limit then
      raise exception 'engineering_task_budget_exceeded'
        using errcode = '23514';
    end if;
  end if;

  if new.id = any(new.depends_on) then
    raise exception 'engineering_task_self_dependency'
      using errcode = '23514';
  end if;

  select count(*)::integer, count(distinct dep.dependency_id)::integer
    into dependency_count, distinct_dependency_count
  from unnest(new.depends_on) as dep(dependency_id);

  if dependency_count <> distinct_dependency_count then
    raise exception 'engineering_task_duplicate_dependency'
      using errcode = '23514';
  end if;

  -- Dependencies must already exist in the same run. Planners therefore insert
  -- tasks in topological order and cannot smuggle cross-run or dangling IDs.
  select count(*)::integer
    into missing_dependency_count
  from unnest(new.depends_on) as dep(dependency_id)
  where not exists (
    select 1
    from learning.engineering_tasks dependency
    where dependency.id = dep.dependency_id
      and dependency.run_id = new.run_id
      and dependency.owner_user_id = new.owner_user_id
  );

  if missing_dependency_count > 0 then
    raise exception 'engineering_task_dependency_not_in_run'
      using errcode = '23503';
  end if;

  -- Updating an existing task's edges must not introduce a cycle.
  if exists (
    with recursive dependency_walk(dependency_id) as (
      select unnest(new.depends_on)
      union
      select unnest(parent.depends_on)
      from learning.engineering_tasks parent
      inner join dependency_walk walk on walk.dependency_id = parent.id
      where parent.run_id = new.run_id
        and parent.owner_user_id = new.owner_user_id
    )
    select 1 from dependency_walk where dependency_id = new.id
  ) then
    raise exception 'engineering_task_dependency_cycle'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

revoke all on function learning.enforce_engineering_task_plan_invariants() from public;

drop trigger if exists engineering_task_plan_invariants
  on learning.engineering_tasks;

create trigger engineering_task_plan_invariants
before insert or update of run_id, owner_user_id, sequence, depends_on
on learning.engineering_tasks
for each row
execute function learning.enforce_engineering_task_plan_invariants();

comment on function learning.enforce_engineering_task_plan_invariants() is
  'Serializes per-run task inserts, enforces max_tasks, requires stable identical plan retries, and validates same-run acyclic-edge prerequisites at insertion time.';


create or replace function learning.prevent_engineering_task_budget_reduction()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, learning
as $$
declare
  existing_count integer;
begin
  if new.max_tasks < old.max_tasks then
    select count(*)::integer
      into existing_count
    from learning.engineering_tasks t
    where t.run_id = new.id
      and t.owner_user_id = new.owner_user_id;

    if new.max_tasks < existing_count then
      raise exception 'engineering_task_budget_below_existing_plan'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function learning.prevent_engineering_task_budget_reduction() from public;

drop trigger if exists engineering_run_task_budget_floor
  on learning.engineering_runs;

create trigger engineering_run_task_budget_floor
before update of max_tasks on learning.engineering_runs
for each row
execute function learning.prevent_engineering_task_budget_reduction();

comment on function learning.prevent_engineering_task_budget_reduction() is
  'Prevents lowering max_tasks below the number of already planned task rows.';

-- Task rows are the durable accounting unit for max_tasks. The application role
-- must not delete rows and then refill the budget. Parent-run deletion still
-- cascades through the foreign key without granting direct task DELETE.
revoke delete on table learning.engineering_tasks from mantu_app;
