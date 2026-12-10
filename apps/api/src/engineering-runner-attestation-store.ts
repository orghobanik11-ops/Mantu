import type { ClaimedEngineeringTask, LearningSql } from "./engineering-worker.js";
import { ENGINEERING_REQUIRED_RUNNER_COMMANDS, type VerifiedEngineeringRunnerEvidence } from "./engineering-runner-attestation.js";

export type RecordRunnerAttestationResult = { recorded: boolean };

/**
 * Consumes a verified attestation exactly once, fenced by the current task lease.
 * A duplicate ID, stale lease, or context mismatch fails closed.
 */
export async function recordVerifiedEngineeringRunnerAttestation(
  sql: LearningSql,
  task: Pick<ClaimedEngineeringTask, "task_id" | "run_id" | "owner_user_id" | "lease_token">,
  evidence: VerifiedEngineeringRunnerEvidence,
): Promise<RecordRunnerAttestationResult> {
  if (evidence.runId !== task.run_id || evidence.taskId !== task.task_id
    || evidence.ownerUserId !== task.owner_user_id || evidence.exitCode !== 0
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(evidence.attestationId)
    || !/^[a-f0-9]{40}$/i.test(evidence.baseHeadSha)
    || !/^[a-f0-9]{64}$/i.test(evidence.patchSha256)
    || !/^[a-f0-9]{64}$/i.test(evidence.evidenceSha256)
    || !(ENGINEERING_REQUIRED_RUNNER_COMMANDS as readonly string[]).includes(evidence.command)
    || !evidence.command.trim() || evidence.command.length > 500
    || /[\u0000-\u001f\u007f]/.test(evidence.command)
    || !Number.isFinite(Date.parse(evidence.issuedAt))
    || !Number.isFinite(Date.parse(evidence.expiresAt))
    || new Date(Date.parse(evidence.issuedAt)).toISOString() !== evidence.issuedAt
    || new Date(Date.parse(evidence.expiresAt)).toISOString() !== evidence.expiresAt
    || Date.parse(evidence.issuedAt) > Date.now() + 60_000
    || Date.parse(evidence.expiresAt) <= Date.now()
    || Date.parse(evidence.expiresAt) <= Date.parse(evidence.issuedAt)
    || Date.parse(evidence.expiresAt) - Date.parse(evidence.issuedAt) > 15 * 60_000) {
    throw new Error("engineering_runner_attestation_context_invalid");
  }
  const rows = await sql`
    with locked_task as materialized (
      select t.id, t.run_id, t.owner_user_id
      from learning.engineering_tasks t
      where t.id = ${task.task_id}::uuid and t.run_id = ${task.run_id}::uuid
        and t.owner_user_id = ${task.owner_user_id}::uuid
        and t.lease_token = ${task.lease_token}::uuid
        and t.lease_expires_at > clock_timestamp()
        and t.status in ('claimed','implementing','testing','reviewing')
        and t.id = ${evidence.taskId}::uuid
        and t.run_id = ${evidence.runId}::uuid
        and t.owner_user_id = ${evidence.ownerUserId}::uuid
      for update of t
    ),
    live_lease as materialized (
      select t.id, t.run_id, t.owner_user_id
      from locked_task t
      inner join learning.engineering_runs r
        on r.id = t.run_id and r.owner_user_id = t.owner_user_id
      where r.status in ('queued','running')
      for update of r
    ),
    inserted as (
      insert into learning.engineering_runner_attestations (
        attestation_id, owner_user_id, run_id, task_id, base_head_sha,
        patch_sha256, command, exit_code, evidence_sha256, issued_at, expires_at
      )
      select ${evidence.attestationId}::uuid, l.owner_user_id, l.run_id, l.id,
        ${evidence.baseHeadSha.toLowerCase()}, ${evidence.patchSha256.toLowerCase()},
        ${evidence.command}, ${evidence.exitCode}, ${evidence.evidenceSha256.toLowerCase()},
        ${evidence.issuedAt}::timestamptz, ${evidence.expiresAt}::timestamptz
      from live_lease l
      where ${evidence.expiresAt}::timestamptz > clock_timestamp()
      on conflict do nothing
      returning attestation_id
    )
    select attestation_id from inserted
  `;
  if (rows.length === 1) return { recorded: true };
  const existing = await sql`
    SELECT attestation_id
    FROM learning.engineering_runner_attestations
    WHERE attestation_id = ${evidence.attestationId}::uuid
      AND owner_user_id = ${task.owner_user_id}::uuid
      AND run_id = ${task.run_id}::uuid
      AND task_id = ${task.task_id}::uuid
      AND base_head_sha = ${evidence.baseHeadSha.toLowerCase()}
      AND patch_sha256 = ${evidence.patchSha256.toLowerCase()}
      AND command = ${evidence.command}
      AND exit_code = ${evidence.exitCode}
      AND evidence_sha256 = ${evidence.evidenceSha256.toLowerCase()}
      AND issued_at = ${evidence.issuedAt}::timestamptz
      AND expires_at = ${evidence.expiresAt}::timestamptz
      AND expires_at > clock_timestamp()
    LIMIT 1
  `;
  // A retry of the exact same signed evidence for the same task/patch is
  // idempotent; any altered context or expired evidence remains a rejection.
  return { recorded: existing.length === 1 };
}
