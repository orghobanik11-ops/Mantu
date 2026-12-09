-- Phase 2: owner-scoped, append-only workflow progress and evidence timeline.
create table if not exists public.workflow_events (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  workflow_run_id uuid not null references public.workflow_runs(id) on delete cascade,
  task_id uuid references public.agent_tasks(id) on delete cascade,
  event_type text not null check (event_type in (
    'workflow.created','workflow.started','workflow.completed','workflow.failed','workflow.cancelled',
    'task.queued','task.started','task.completed','task.failed','task.retrying','task.waiting_approval',
    'approval.requested','approval.approved','approval.rejected','approval.expired',
    'agent.handoff','review.completed'
  )),
  message text not null check (length(message) between 1 and 1200),
  payload jsonb not null default '{}'::jsonb,
  idempotency_key text,
  created_at timestamptz not null default now(),
  check (idempotency_key is null or length(idempotency_key) between 8 and 200)
);
create index if not exists idx_workflow_events_owner_run_created
  on public.workflow_events (owner_user_id, workflow_run_id, created_at desc);
create index if not exists idx_workflow_events_task_created
  on public.workflow_events (task_id, created_at desc);
create unique index if not exists idx_workflow_events_owner_idempotency
  on public.workflow_events (owner_user_id, idempotency_key)
  where idempotency_key is not null;
