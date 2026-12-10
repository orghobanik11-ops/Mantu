-- Durable, one-time consumption of signed runner attestations.
-- Apply to the dedicated Neon development branch only after reviewing this file.
-- This migration is additive and does not apply itself to any database.

create table if not exists learning.engineering_runner_attestations (
  attestation_id uuid primary key,
  owner_user_id uuid not null references public.app_users(id) on delete cascade,
  run_id uuid not null,
  task_id uuid not null,
  base_head_sha text not null check (base_head_sha ~ '^[a-fA-F0-9]{40}$'),
  patch_sha256 text not null check (patch_sha256 ~ '^[a-fA-F0-9]{64}$'),
  command text not null check (command in (
    'node --check apps/storage-function/src/index.mjs',
    'npm run typecheck --workspace @mantu/api',
    'npm run build --workspace @mantu/api',
    'npm run build --workspace @mantu/web',
    'npm run typecheck --workspace @mantu/learning-core',
    'npm test',
    'node --test .mantu-runner-tools/scripts/apply-engineering-runner-patch.node-test.mjs'
  )),
  exit_code integer not null check (exit_code = 0),
  evidence_sha256 text not null check (evidence_sha256 ~ '^[a-fA-F0-9]{64}$'),
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  consumed_at timestamptz not null default now(),
  check (expires_at > issued_at),
  check (expires_at <= issued_at + interval '15 minutes'),
  unique (attestation_id, run_id, task_id, owner_user_id),
  foreign key (run_id, owner_user_id)
    references learning.engineering_runs(id, owner_user_id) on delete cascade,
  foreign key (task_id, run_id, owner_user_id)
    references learning.engineering_tasks(id, run_id, owner_user_id) on delete cascade
);

-- One evidence digest may back only one required command per task, even across retries.
create unique index if not exists learning_engineering_runner_attestations_task_evidence_uidx
  on learning.engineering_runner_attestations(task_id, evidence_sha256);

create index if not exists learning_engineering_runner_attestations_task_idx
  on learning.engineering_runner_attestations(owner_user_id, task_id, consumed_at desc);

revoke all on learning.engineering_runner_attestations from mantu_app;
grant select, insert on learning.engineering_runner_attestations to mantu_app;

-- The primary key makes every attestation ID single-use across all runs.
-- Application code must insert only after signature and lease-context verification.
