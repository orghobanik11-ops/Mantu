-- Phase 2: efficient owner-scoped inspection of failed workflow tasks.
create index if not exists idx_agent_tasks_failed_dlq
  on public.agent_tasks (workflow_run_id, completed_at desc, id)
  where status = 'failed';
