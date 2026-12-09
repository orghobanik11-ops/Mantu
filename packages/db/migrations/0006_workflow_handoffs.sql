-- Phase 2: typed, expiring, durable agent-to-agent handoff envelopes.
create table if not exists public.workflow_handoffs (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  workflow_run_id uuid not null references public.workflow_runs(id) on delete cascade,
  source_task_id uuid not null references public.agent_tasks(id) on delete cascade,
  target_task_id uuid not null references public.agent_tasks(id) on delete cascade,
  source_agent_type text not null,
  target_agent_type text not null,
  handoff_id text not null,
  idempotency_key text not null,
  payload jsonb not null,
  payload_digest text not null check (payload_digest ~ '^[a-f0-9]{64}$'),
  result jsonb,
  status text not null default 'pending' check (status in ('pending','dispatched','completed','failed','expired')),
  expires_at timestamptz not null,
  target_dispatched_at timestamptz,
  source_dispatched_at timestamptz,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (owner_user_id, idempotency_key),
  unique (owner_user_id, handoff_id),
  check (source_agent_type <> target_agent_type),
  check (length(idempotency_key) between 8 and 160),
  check (length(handoff_id) between 8 and 128)
);
create index if not exists idx_workflow_handoffs_pending
  on public.workflow_handoffs (status, expires_at)
  where status in ('pending','dispatched');
create index if not exists idx_workflow_handoffs_owner_run
  on public.workflow_handoffs (owner_user_id, workflow_run_id, created_at desc);
