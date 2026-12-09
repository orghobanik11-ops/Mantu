BEGIN;

ALTER TABLE learning.engineering_runner_sessions
  DROP CONSTRAINT IF EXISTS engineering_runner_sessions_expiry_check;

ALTER TABLE learning.engineering_runner_sessions
  ADD CONSTRAINT engineering_runner_sessions_expiry_check
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '30 minutes');

COMMIT;
