BEGIN;

CREATE TABLE IF NOT EXISTS learning.engineering_runner_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  run_id uuid NOT NULL,
  task_id uuid NOT NULL,
  github_run_id bigint NOT NULL CHECK (github_run_id > 0),
  github_run_attempt integer NOT NULL CHECK (github_run_attempt >= 1),
  repository_id text NOT NULL CHECK (repository_id = '1480627544'),
  workflow_sha text NOT NULL CHECK (workflow_sha ~ '^[a-fA-F0-9]{40}  claim_jti text NOT NULL CHECK (length(claim_jti) BETWEEN 8 AND 256),
  finalize_jti text CHECK (finalize_jti IS NULL OR length(finalize_jti) BETWEEN 8 AND 256),
  base_head_sha text NOT NULL CHECK (base_head_sha ~ '^[a-fA-F0-9]{40}$'),
  patch_sha256 text NOT NULL CHECK (patch_sha256 ~ '^[a-fA-F0-9]{64}$'),
  status text NOT NULL DEFAULT 'claimed'
    CHECK (status IN ('claimed', 'running', 'finalizing', 'verified', 'failed', 'expired')),
  evidence_bundle_sha256 text
    CHECK (evidence_bundle_sha256 IS NULL OR evidence_bundle_sha256 ~ '^[a-fA-F0-9]{64}$'),
  expires_at timestamptz NOT NULL,
  finalized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT engineering_runner_sessions_run_owner_fkey
    FOREIGN KEY (run_id, owner_user_id)
    REFERENCES learning.engineering_runs(id, owner_user_id) ON DELETE CASCADE,
  CONSTRAINT engineering_runner_sessions_task_run_owner_fkey
    FOREIGN KEY (task_id, run_id, owner_user_id)
    REFERENCES learning.engineering_tasks(id, run_id, owner_user_id) ON DELETE CASCADE,
  CONSTRAINT engineering_runner_sessions_run_attempt_key
    UNIQUE (github_run_id, github_run_attempt),
  CONSTRAINT engineering_runner_sessions_claim_jti_key
    UNIQUE (claim_jti),
  CONSTRAINT engineering_runner_sessions_finalize_jti_key
    UNIQUE (finalize_jti),
  CONSTRAINT engineering_runner_sessions_expiry_check
    CHECK (expires_at > created_at AND expires_at <= created_at + interval '15 minutes'),
  CONSTRAINT engineering_runner_sessions_finalized_check
    CHECK (
      (status = 'verified'
        AND finalize_jti IS NOT NULL
        AND evidence_bundle_sha256 IS NOT NULL
        AND finalized_at IS NOT NULL)
      OR status <> 'verified'
    ),
  CONSTRAINT engineering_runner_sessions_finalizing_check
    CHECK (
      status <> 'finalizing'
      OR (finalize_jti IS NOT NULL AND evidence_bundle_sha256 IS NOT NULL AND finalized_at IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS engineering_runner_sessions_status_expiry_idx
  ON learning.engineering_runner_sessions(status, expires_at);

CREATE INDEX IF NOT EXISTS engineering_runner_sessions_task_idx
  ON learning.engineering_runner_sessions(run_id, task_id, created_at DESC);

REVOKE ALL ON TABLE learning.engineering_runner_sessions FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE learning.engineering_runner_sessions TO mantu_app;

COMMIT;
),
  source_sha text NOT NULL CHECK (source_sha ~ '^[a-fA-F0-9]{40}  claim_jti text NOT NULL CHECK (length(claim_jti) BETWEEN 8 AND 256),
  finalize_jti text CHECK (finalize_jti IS NULL OR length(finalize_jti) BETWEEN 8 AND 256),
  base_head_sha text NOT NULL CHECK (base_head_sha ~ '^[a-fA-F0-9]{40}$'),
  patch_sha256 text NOT NULL CHECK (patch_sha256 ~ '^[a-fA-F0-9]{64}$'),
  status text NOT NULL DEFAULT 'claimed'
    CHECK (status IN ('claimed', 'running', 'finalizing', 'verified', 'failed', 'expired')),
  evidence_bundle_sha256 text
    CHECK (evidence_bundle_sha256 IS NULL OR evidence_bundle_sha256 ~ '^[a-fA-F0-9]{64}$'),
  expires_at timestamptz NOT NULL,
  finalized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT engineering_runner_sessions_run_owner_fkey
    FOREIGN KEY (run_id, owner_user_id)
    REFERENCES learning.engineering_runs(id, owner_user_id) ON DELETE CASCADE,
  CONSTRAINT engineering_runner_sessions_task_run_owner_fkey
    FOREIGN KEY (task_id, run_id, owner_user_id)
    REFERENCES learning.engineering_tasks(id, run_id, owner_user_id) ON DELETE CASCADE,
  CONSTRAINT engineering_runner_sessions_run_attempt_key
    UNIQUE (github_run_id, github_run_attempt),
  CONSTRAINT engineering_runner_sessions_claim_jti_key
    UNIQUE (claim_jti),
  CONSTRAINT engineering_runner_sessions_finalize_jti_key
    UNIQUE (finalize_jti),
  CONSTRAINT engineering_runner_sessions_expiry_check
    CHECK (expires_at > created_at AND expires_at <= created_at + interval '15 minutes'),
  CONSTRAINT engineering_runner_sessions_finalized_check
    CHECK (
      (status = 'verified'
        AND finalize_jti IS NOT NULL
        AND evidence_bundle_sha256 IS NOT NULL
        AND finalized_at IS NOT NULL)
      OR status <> 'verified'
    ),
  CONSTRAINT engineering_runner_sessions_finalizing_check
    CHECK (
      status <> 'finalizing'
      OR (finalize_jti IS NOT NULL AND evidence_bundle_sha256 IS NOT NULL AND finalized_at IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS engineering_runner_sessions_status_expiry_idx
  ON learning.engineering_runner_sessions(status, expires_at);

CREATE INDEX IF NOT EXISTS engineering_runner_sessions_task_idx
  ON learning.engineering_runner_sessions(run_id, task_id, created_at DESC);

REVOKE ALL ON TABLE learning.engineering_runner_sessions FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE learning.engineering_runner_sessions TO mantu_app;

COMMIT;
),
  claim_jti text NOT NULL CHECK (length(claim_jti) BETWEEN 8 AND 256),
  finalize_jti text CHECK (finalize_jti IS NULL OR length(finalize_jti) BETWEEN 8 AND 256),
  base_head_sha text NOT NULL CHECK (base_head_sha ~ '^[a-fA-F0-9]{40}$'),
  patch_sha256 text NOT NULL CHECK (patch_sha256 ~ '^[a-fA-F0-9]{64}$'),
  status text NOT NULL DEFAULT 'claimed'
    CHECK (status IN ('claimed', 'running', 'finalizing', 'verified', 'failed', 'expired')),
  evidence_bundle_sha256 text
    CHECK (evidence_bundle_sha256 IS NULL OR evidence_bundle_sha256 ~ '^[a-fA-F0-9]{64}$'),
  expires_at timestamptz NOT NULL,
  finalized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT engineering_runner_sessions_run_owner_fkey
    FOREIGN KEY (run_id, owner_user_id)
    REFERENCES learning.engineering_runs(id, owner_user_id) ON DELETE CASCADE,
  CONSTRAINT engineering_runner_sessions_task_run_owner_fkey
    FOREIGN KEY (task_id, run_id, owner_user_id)
    REFERENCES learning.engineering_tasks(id, run_id, owner_user_id) ON DELETE CASCADE,
  CONSTRAINT engineering_runner_sessions_run_attempt_key
    UNIQUE (github_run_id, github_run_attempt),
  CONSTRAINT engineering_runner_sessions_claim_jti_key
    UNIQUE (claim_jti),
  CONSTRAINT engineering_runner_sessions_finalize_jti_key
    UNIQUE (finalize_jti),
  CONSTRAINT engineering_runner_sessions_expiry_check
    CHECK (expires_at > created_at AND expires_at <= created_at + interval '15 minutes'),
  CONSTRAINT engineering_runner_sessions_finalized_check
    CHECK (
      (status = 'verified'
        AND finalize_jti IS NOT NULL
        AND evidence_bundle_sha256 IS NOT NULL
        AND finalized_at IS NOT NULL)
      OR status <> 'verified'
    ),
  CONSTRAINT engineering_runner_sessions_finalizing_check
    CHECK (
      status <> 'finalizing'
      OR (finalize_jti IS NOT NULL AND evidence_bundle_sha256 IS NOT NULL AND finalized_at IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS engineering_runner_sessions_status_expiry_idx
  ON learning.engineering_runner_sessions(status, expires_at);

CREATE INDEX IF NOT EXISTS engineering_runner_sessions_task_idx
  ON learning.engineering_runner_sessions(run_id, task_id, created_at DESC);

REVOKE ALL ON TABLE learning.engineering_runner_sessions FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE learning.engineering_runner_sessions TO mantu_app;

COMMIT;
