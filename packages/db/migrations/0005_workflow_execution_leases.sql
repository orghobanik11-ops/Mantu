-- Phase 2: bounded execution deadlines, retry ceilings, and lease fencing.
alter table public.workflow_runs
  add column if not exists deadline_at timestamptz not null default (now() + interval '30 minutes');
alter table public.workflow_runs
  add column if not exists max_attempts integer not null default 3;
alter table public.workflow_runs
  add column if not exists max_total_tokens integer not null default 30000;
alter table public.workflow_runs
  add column if not exists tokens_used integer not null default 0;
alter table public.workflow_runs
  add column if not exists cancel_requested_at timestamptz;
alter table public.workflow_runs
  add column if not exists cancel_reason text;

alter table public.agent_tasks
  add column if not exists deadline_at timestamptz;
alter table public.agent_tasks
  add column if not exists max_attempts integer not null default 3;
alter table public.agent_tasks
  add column if not exists lease_token uuid;
alter table public.agent_tasks
  add column if not exists lease_expires_at timestamptz;
alter table public.agent_tasks
  add column if not exists input_tokens integer not null default 0;
alter table public.agent_tasks
  add column if not exists output_tokens integer not null default 0;

update public.agent_tasks t
set deadline_at = w.deadline_at
from public.workflow_runs w
where w.id = t.workflow_run_id and t.deadline_at is null;

create index if not exists idx_agent_tasks_expired_lease
  on public.agent_tasks (lease_expires_at)
  where status = 'running' and lease_expires_at is not null;
create index if not exists idx_workflow_runs_deadline
  on public.workflow_runs (deadline_at)
  where status in ('queued','running');
