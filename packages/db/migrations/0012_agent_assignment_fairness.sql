-- Phase 2: expose queue-aware agent load and fair reservation ordering.
alter table public.agents
  add column if not exists last_assigned_at timestamptz;

update public.agents agent
set last_assigned_at = task_load.last_assigned_at
from (
  select agent_id, max(created_at) as last_assigned_at
  from public.agent_tasks
  where agent_id is not null
  group by agent_id
) task_load
where agent.id = task_load.agent_id
  and agent.last_assigned_at is null;

create index if not exists agents_assignment_fairness_idx
  on public.agents (agent_type, enabled, user_id, active_task_count, last_assigned_at);
