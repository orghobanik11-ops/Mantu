-- Phase 2: maintain agent concurrency counters transactionally.
alter table public.agents
  add column if not exists active_task_count integer not null default 0
  check (active_task_count >= 0);

alter table public.agent_tasks
  add column if not exists capacity_reserved boolean not null default false;

update public.agents agent
set active_task_count = (
  select count(*)::int
  from public.agent_tasks task
  where task.agent_id = agent.id
    and task.status in ('queued','running','reviewing','waiting_approval','waiting_handoff')
);

create or replace function public.maintain_agent_active_task_count()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  old_active boolean := false;
  new_active boolean := false;
begin
  if tg_op = 'DELETE' then
    old_active := old.status in ('queued','running','reviewing','waiting_approval','waiting_handoff');
    if old_active and old.agent_id is not null then
      update public.agents
      set active_task_count = greatest(active_task_count - 1, 0)
      where id = old.agent_id;
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    old_active := old.status in ('queued','running','reviewing','waiting_approval','waiting_handoff');
  end if;
  new_active := new.status in ('queued','running','reviewing','waiting_approval','waiting_handoff');

  if tg_op = 'INSERT' then
    if new_active and new.agent_id is not null and not new.capacity_reserved then
      update public.agents set active_task_count = active_task_count + 1 where id = new.agent_id;
    end if;
    return new;
  end if;

  if old_active and not new_active then
    if old.agent_id is not null then
      update public.agents set active_task_count = greatest(active_task_count - 1, 0) where id = old.agent_id;
    end if;
    new.capacity_reserved := false;
  elsif not old_active and new_active then
    if new.agent_id is not null and not new.capacity_reserved then
      update public.agents set active_task_count = active_task_count + 1 where id = new.agent_id;
    end if;
  elsif old_active and new_active and old.agent_id is distinct from new.agent_id then
    if old.agent_id is not null then
      update public.agents set active_task_count = greatest(active_task_count - 1, 0) where id = old.agent_id;
    end if;
    if new.agent_id is not null and not new.capacity_reserved then
      update public.agents set active_task_count = active_task_count + 1 where id = new.agent_id;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists agent_tasks_active_capacity on public.agent_tasks;
create trigger agent_tasks_active_capacity
before insert or update or delete on public.agent_tasks
for each row execute function public.maintain_agent_active_task_count();

revoke all on function public.maintain_agent_active_task_count() from public;
