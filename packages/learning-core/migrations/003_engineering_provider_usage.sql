-- Additive migration: idempotent provider cost metering for Engineering Agent runs.
-- Apply only to the isolated Neon development branch after review.

create table if not exists learning.engineering_provider_usage (
  id bigserial primary key,
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  run_id uuid not null,
  task_id uuid not null,
  provider text not null check (provider in ('gemini','xai','openrouter')),
  model_id text not null check (length(model_id) between 1 and 160),
  request_id text not null check (length(request_id) between 1 and 200),
  cost_usd numeric(12,4) not null check (cost_usd >= 0 and cost_usd <= 1000),
  input_tokens integer check (input_tokens is null or input_tokens between 0 and 100000000),
  output_tokens integer check (output_tokens is null or output_tokens between 0 and 100000000),
  created_at timestamptz not null default now(),
  unique (run_id, request_id),
  foreign key (run_id, owner_user_id)
    references learning.engineering_runs(id, owner_user_id) on delete cascade,
  foreign key (task_id, run_id, owner_user_id)
    references learning.engineering_tasks(id, run_id, owner_user_id) on delete cascade
);

create index if not exists learning_engineering_provider_usage_run_idx
  on learning.engineering_provider_usage(owner_user_id, run_id, created_at desc);

revoke update, delete on learning.engineering_provider_usage from mantu_app;
grant select, insert on learning.engineering_provider_usage to mantu_app;
grant usage, select on sequence learning.engineering_provider_usage_id_seq to mantu_app;

-- The worker inserts one row per provider request and increments run.budget_used
-- atomically. Duplicate request IDs do not increment the budget a second time.
