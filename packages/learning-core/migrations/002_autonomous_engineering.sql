-- Additive migration: resumable autonomous engineering runs.
-- Apply to the dedicated Neon development branch only after reviewing this file.
-- Does not touch production tables, Platform workflows, or Learning Master records.

create table if not exists learning.engineering_runs (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  goal text not null check (length(goal) between 1 and 8000),
  repository text not null check (length(repository) between 1 and 240),
  base_ref text not null check (length(base_ref) between 1 and 160),
  work_branch text not null check (length(work_branch) between 1 and 200),
  status text not null default 'draft'
    check (status in ('draft','queued','running','paused','blocked','completed','failed','cancelled')),
  max_tasks integer not null default 20 check (max_tasks between 1 and 500),
  max_attempts_per_task integer not null default 3 check (max_attempts_per_task between 1 and 10),
  max_runtime_seconds integer not null default 3600 check (max_runtime_seconds between 60 and 86400),
  max_provider_cost numeric(12,4) not null default 5.0000 check (max_provider_cost between 0 and 10000),
  tasks_completed integer not null default 0 check (tasks_completed >= 0),
  tasks_failed integer not null default 0 check (tasks_failed >= 0),
  budget_used numeric(12,4) not null default 0 check (budget_used >= 0),
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_user_id)
);

create index if not exists learning_engineering_runs_owner_idx
  on learning.engineering_runs(owner_user_id, created_at desc);

create index if not exists learning_engineering_runs_active_idx
  on learning.engineering_runs(status, updated_at)
  where status in ('queued','running','paused','blocked');

create table if not exists learning.engineering_tasks (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null,
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  sequence integer not null check (sequence >= 0),
  title text not null check (length(title) between 1 and 240),
  instructions text not null check (length(instructions) between 1 and 12000),
  acceptance_criteria jsonb not null default '[]'::jsonb
    check (case when jsonb_typeof(acceptance_criteria) = 'array' then jsonb_array_length(acceptance_criteria) <= 30 else false end),
  depends_on uuid[] not null default '{}'
    check (cardinality(depends_on) <= 50),
  status text not null default 'queued'
    check (status in ('queued','claimed','implementing','testing','reviewing','retry_wait','blocked','completed','failed','cancelled')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 10),
  next_run_at timestamptz not null default now(),
  worker_id text,
  lease_token uuid,
  lease_expires_at timestamptz,
  checkpoint jsonb not null default '{}'::jsonb
    check (pg_column_size(checkpoint) <= 32768),
  result jsonb not null default '{}'::jsonb
    check (pg_column_size(result) <= 32768),
  last_error text check (last_error is null or length(last_error) <= 1000),
  commit_sha text check (commit_sha is null or length(commit_sha) <= 80),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (run_id, sequence),
  unique (id, run_id, owner_user_id),
  foreign key (run_id, owner_user_id)
    references learning.engineering_runs(id, owner_user_id) on delete cascade
);

create index if not exists learning_engineering_tasks_claim_idx
  on learning.engineering_tasks(status, next_run_at, run_id, sequence)
  where status in ('queued','retry_wait','claimed','implementing','testing','reviewing');

create index if not exists learning_engineering_tasks_owner_idx
  on learning.engineering_tasks(owner_user_id, run_id, sequence);

create table if not exists learning.engineering_task_outbox (
  id bigserial primary key,
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  run_id uuid not null,
  task_id uuid not null,
  event_type text not null default 'engineering_task.dispatch'
    check (event_type in ('engineering_task.dispatch','engineering_task.reconcile')),
  idempotency_key text not null unique check (length(idempotency_key) between 1 and 300),
  payload jsonb not null check (pg_column_size(payload) <= 4096),
  status text not null default 'pending'
    check (status in ('pending','dispatching','sent','failed')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  lease_expires_at timestamptz,
  last_error text check (last_error is null or length(last_error) <= 500),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  foreign key (run_id, owner_user_id)
    references learning.engineering_runs(id, owner_user_id) on delete cascade,
  foreign key (task_id, run_id, owner_user_id)
    references learning.engineering_tasks(id, run_id, owner_user_id) on delete cascade
);

create index if not exists learning_engineering_outbox_dispatch_idx
  on learning.engineering_task_outbox(status, next_attempt_at, id)
  where status in ('pending','dispatching','failed');

-- The existing learning.audit_events table is reused for owner-scoped append-only audit records.
-- All new tables remain server-only; no client grants or permissive RLS policies are added.
grant select, insert, update, delete on
  learning.engineering_runs,
  learning.engineering_tasks,
  learning.engineering_task_outbox
to mantu_app;
grant usage, select on sequence learning.engineering_task_outbox_id_seq to mantu_app;

-- Queue delivery is at-least-once. Consumers must claim tasks conditionally with a fresh
-- lease_token, and every subsequent write must include that exact token and an unexpired lease.
-- The outbox row is inserted in the same transaction as task creation/state changes.
