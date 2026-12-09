BEGIN;

ALTER TABLE learning.engineering_runner_sessions
  ADD COLUMN IF NOT EXISTS signed_attestations jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE learning.engineering_runner_sessions
  DROP CONSTRAINT IF EXISTS engineering_runner_sessions_signed_attestations_check;

ALTER TABLE learning.engineering_runner_sessions
  ADD CONSTRAINT engineering_runner_sessions_signed_attestations_check
  CHECK (CASE
    WHEN jsonb_typeof(signed_attestations) = 'array'
      THEN jsonb_array_length(signed_attestations) <= 20
    ELSE false
  END);

ALTER TABLE learning.engineering_runner_sessions
  DROP CONSTRAINT IF EXISTS engineering_runner_sessions_finalized_check;

ALTER TABLE learning.engineering_runner_sessions
  ADD CONSTRAINT engineering_runner_sessions_finalized_check
  CHECK (
    status <> 'verified'
    OR (
      finalize_jti IS NOT NULL
      AND evidence_bundle_sha256 IS NOT NULL
      AND CASE
        WHEN jsonb_typeof(signed_attestations) = 'array'
          THEN jsonb_array_length(signed_attestations) = 7
        ELSE false
      END
      AND finalized_at IS NOT NULL
    )
  );

COMMIT;
