-- Phase 2: durable, owner-scoped human approval requests.
-- Apply to staging first; production migration requires explicit owner approval.
create table if not exists public.workflow_approvals (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  workflow_run_id uuid not null references public.workflow_runs(id) on delete cascade,
  task_id uuid not null references public.agent_tasks(id) on delete cascade,
  requester_agent_id uuid references public.agents(id) on delete set null,
  tool_id text not null check (length(tool_id) between 2 and 96),
  risk text not null check (risk in ('high','critical')),
  action_summary text not null check (length(action_summary) between 1 and 1200),
  action_digest text not null check (action_digest ~ '^[a-f0-9]{64}$'),
  idempotency_key text not null check (length(idempotency_key) between 8 and 160),
  status text not null default 'pending' check (status in ('pending','approved','rejected','expired','cancelled')),
  decision_note text,
  decided_by uuid references public.app_users(id) on delete set null,
  decided_at timestamptz,
  expires_at timestamptz not null,
  dispatch_attempts integer not null default 0 check (dispatch_attempts >= 0),
  dispatched_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_user_id, idempotency_key),
  check ((status = 'pending' and decided_at is null and decided_by is null)
      or (status <> 'pending' and decided_at is not null))
);

create index if not exists idx_workflow_approvals_owner_status_created
  on public.workflow_approvals (owner_user_id, status, created_at desc);

create index if not exists idx_workflow_approvals_task_status
  on public.workflow_approvals (task_id, status);

alter table public.workflow_approvals
  add column if not exists dispatch_attempts integer not null default 0;
alter table public.workflow_approvals
  add column if not exists dispatched_at timestamptz;
