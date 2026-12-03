-- Durable independent Engineering Agent reviewer records.
-- Apply to the isolated Neon development branch only after review.
-- Each review is tied to the exact task, base commit, patch digest, and metered provider request.

do $engineering_review_constraint$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'engineering_provider_usage_run_request_provider_unique'
      and conrelid = 'learning.engineering_provider_usage'::regclass
  ) then
    alter table learning.engineering_provider_usage
      add constraint engineering_provider_usage_run_request_provider_unique
      unique (run_id, request_id, provider);
  end if;
end
$engineering_review_constraint$;

create table if not exists learning.engineering_reviews (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  run_id uuid not null,
  task_id uuid not null,
  provider text not null check (provider in ('gemini','xai','openrouter')),
  model_id text not null check (length(model_id) between 1 and 160),
  request_id text not null check (length(request_id) between 1 and 200),
  reviewer_id text not null check (length(reviewer_id) between 1 and 128),
  base_head_sha text not null check (base_head_sha ~ '^[a-fA-F0-9]{40}$'),
  patch_sha256 text not null check (patch_sha256 ~ '^[a-fA-F0-9]{64}$'),
  verdict text not null check (verdict in ('approve','revise','block')),
  acceptance_criteria_covered boolean not null,
  findings jsonb not null check (
    jsonb_typeof(findings) = 'array' and jsonb_array_length(findings) <= 50
  ),
  unsupported_claims jsonb not null check (
    jsonb_typeof(unsupported_claims) = 'array' and jsonb_array_length(unsupported_claims) <= 50
  ),
  test_evidence jsonb not null check (
    jsonb_typeof(test_evidence) = 'array' and jsonb_array_length(test_evidence) between 1 and 50
  ),
  response_sha256 text not null check (response_sha256 ~ '^[a-fA-F0-9]{64}$'),
  created_at timestamptz not null default now(),
  unique (task_id, patch_sha256, provider),
  unique (task_id, patch_sha256, reviewer_id),
  unique (run_id, request_id),
  foreign key (run_id, owner_user_id)
    references learning.engineering_runs(id, owner_user_id) on delete cascade,
  foreign key (task_id, run_id, owner_user_id)
    references learning.engineering_tasks(id, run_id, owner_user_id) on delete cascade,
  foreign key (run_id, request_id, provider)
    references learning.engineering_provider_usage(run_id, request_id, provider)
    on delete cascade
);

create index if not exists learning_engineering_reviews_task_digest_idx
  on learning.engineering_reviews(owner_user_id, task_id, patch_sha256, created_at desc);

-- Reviewer evidence is append-only for the application role. Ownership deletion
-- still cascades through the foreign keys, but normal app requests cannot rewrite
-- or erase an already persisted independent review.
revoke update, delete on learning.engineering_reviews from mantu_app;
grant select, insert on learning.engineering_reviews to mantu_app;

-- A durable review is not an approval by itself. The application must still
-- recompute the independent-review gate for this exact patch/base pair and
-- require the current task lease before the guarded GitHub executor may commit.
