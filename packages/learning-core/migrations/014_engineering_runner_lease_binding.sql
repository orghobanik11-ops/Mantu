BEGIN;

-- Bind each trusted runner session to the exact task lease that authorized it.
-- Old sessions cannot be safely attributed to a lease, so they remain NULL and
-- fail closed; every new session insert must supply the current lease token.
ALTER TABLE learning.engineering_runner_sessions
  ADD COLUMN IF NOT EXISTS lease_token uuid;

ALTER TABLE learning.engineering_runner_sessions
  DROP CONSTRAINT IF EXISTS engineering_runner_sessions_lease_token_required;

ALTER TABLE learning.engineering_runner_sessions
  ADD CONSTRAINT engineering_runner_sessions_lease_token_required
  CHECK (lease_token IS NOT NULL) NOT VALID;

CREATE INDEX IF NOT EXISTS engineering_runner_sessions_lease_idx
  ON learning.engineering_runner_sessions(task_id, run_id, owner_user_id, lease_token, status);

COMMIT;
