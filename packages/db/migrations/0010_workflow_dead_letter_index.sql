-- Phase 2: bounded owner-requested recovery for terminal workflow tasks.
alter table public.workflow_runs
  add column if not exists manual_retry_count integer not null default 0
  check (manual_retry_count between 0 and 2);

-- Efficient owner-scoped inspection of failed workflow tasks.
create index if not exists idx_agent_tasks_failed_dlq
  on public.agent_tasks (workflow_run_id, completed_at desc, id)
  where status = 'failed';
