import type { VerifiedEngineeringRunnerIdentity } from "./engineering-runner-oidc.js";
import { ENGINEERING_REQUIRED_RUNNER_COMMANDS, type EngineeringRunnerAttestation } from "./engineering-runner-attestation.js";
import type { ClaimedEngineeringTask, LearningSql } from "./engineering-worker.js";
import {
  validateEngineeringRunnerPatchCheckpoint,
  type EngineeringRunnerPatchCheckpoint,
} from "./engineering-runner-patch-store.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const TASK_STATUSES = ["implementing", "testing"] as const;
const FINALIZATION_TASK_STATUSES = ["implementing", "testing", "reviewing"] as const;

type RunnerTaskRow = {
  task_id: string;
  run_id: string;
  owner_user_id: string;
  lease_token: string;
  lease_expires_at: string;
  task_status: string;
  run_status: string;
  attempts: number;
  checkpoint: unknown;
};

type RunnerSessionRow = {
  id: string;
  owner_user_id: string;
  expires_at: string;
  status: string;
  lease_token?: string;
  base_head_sha?: string;
  patch_sha256?: string;
};

export type EngineeringRunnerSessionClaim = {
  sessionId: string;
  runId: string;
  taskId: string;
  ownerUserId: string;
  baseHeadSha: string;
  patchSha256: string;
  patchCheckpoint: EngineeringRunnerPatchCheckpoint;
  expiresAt: string;
  status: string;
};

export type EngineeringRunnerSessionContext = {
  session: {
    id: string;
    owner_user_id: string;
    run_id: string;
    task_id: string;
    github_run_id: number;
    github_run_attempt: number;
    repository_id: string;
    workflow_sha: string;
    source_sha: string;
    base_head_sha: string;
    patch_sha256: string;
    status: string;
    expires_at: string;
    finalize_jti: string | null;
    evidence_bundle_sha256: string | null;
    signed_attestations: EngineeringRunnerAttestation[];
  };
  task: ClaimedEngineeringTask;
  patchCheckpoint: EngineeringRunnerPatchCheckpoint;
};

function assertIdentity(identity: VerifiedEngineeringRunnerIdentity): void {
  if (!identity || identity.repositoryId !== "1480627544"
    || !Number.isSafeInteger(identity.runId) || identity.runId < 1
    || !Number.isSafeInteger(identity.runAttempt) || identity.runAttempt < 1
    || typeof identity.jti !== "string" || identity.jti.length < 8 || identity.jti.length > 256
    || !/^[a-f0-9]{40}$/i.test(identity.workflowSha)
    || !/^[a-f0-9]{40}$/i.test(identity.sourceSha)) {
    throw new Error("engineering_runner_identity_invalid");
  }
}

function parseRunnerPatch(checkpoint: unknown): EngineeringRunnerPatchCheckpoint {
  let value = checkpoint;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { throw new Error("engineering_runner_checkpoint_invalid"); }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("engineering_runner_checkpoint_invalid");
  }
  return validateEngineeringRunnerPatchCheckpoint((value as Record<string, unknown>).runnerPatch);
}

function rowToClaim(
  session: RunnerSessionRow,
  runId: string,
  taskId: string,
  patchCheckpoint: EngineeringRunnerPatchCheckpoint,
): EngineeringRunnerSessionClaim {
  return {
    sessionId: session.id,
    runId,
    taskId,
    ownerUserId: session.owner_user_id,
    baseHeadSha: patchCheckpoint.baseHeadSha,
    patchSha256: patchCheckpoint.patchSha256,
    patchCheckpoint,
    expiresAt: session.expires_at,
    status: session.status,
  };
}

export async function claimEngineeringRunnerSession(
  sql: LearningSql,
  identity: VerifiedEngineeringRunnerIdentity,
  runId: string,
  taskId: string,
  nowMs = Date.now(),
): Promise<EngineeringRunnerSessionClaim> {
  assertIdentity(identity);
  if (!UUID.test(runId) || !UUID.test(taskId) || !Number.isFinite(nowMs)) {
    throw new Error("engineering_runner_session_request_invalid");
  }
  const taskRows = await sql`
    SELECT t.id::text AS task_id,
      t.run_id::text AS run_id,
      t.owner_user_id::text AS owner_user_id,
      t.lease_token::text AS lease_token,
      t.lease_expires_at::text AS lease_expires_at,
      t.status AS task_status,
      t.attempts,
      t.checkpoint,
      r.status AS run_status
    FROM learning.engineering_tasks t
    JOIN learning.engineering_runs r
      ON r.id = t.run_id AND r.owner_user_id = t.owner_user_id
    WHERE t.id = ${taskId} AND t.run_id = ${runId}
    LIMIT 1
  `;
  const task = taskRows[0] as RunnerTaskRow | undefined;
  if (!task) throw new Error("engineering_runner_task_not_found");
  if (task.run_status !== "running" || !(TASK_STATUSES as readonly string[]).includes(task.task_status)) {
    throw new Error("engineering_runner_task_not_active");
  }
  if (!UUID.test(task.lease_token) || Date.parse(task.lease_expires_at) <= nowMs) {
    throw new Error("engineering_runner_task_lease_expired");
  }
  const patchCheckpoint = parseRunnerPatch(task.checkpoint);
  if (patchCheckpoint.patchObjectKey !== `runner-patches/${runId}/${taskId}/${patchCheckpoint.patchObjectSha256}.json`) {
    throw new Error("engineering_runner_patch_key_mismatch");
  }

  const renewed = await sql`
    UPDATE learning.engineering_tasks t
    SET lease_expires_at = GREATEST(t.lease_expires_at, now() + interval '30 minutes'),
        updated_at = now()
    WHERE t.id = ${taskId}
      AND t.run_id = ${runId}
      AND t.owner_user_id = ${task.owner_user_id}
      AND t.lease_token = ${task.lease_token}
      AND t.lease_expires_at > now()
      AND t.status IN ('implementing', 'testing')
      AND t.checkpoint->'runnerPatch'->>'baseHeadSha' = ${patchCheckpoint.baseHeadSha}
      AND t.checkpoint->'runnerPatch'->>'patchSha256' = ${patchCheckpoint.patchSha256}
      AND t.checkpoint->'runnerPatch'->>'patchObjectKey' = ${patchCheckpoint.patchObjectKey}
      AND EXISTS (
        SELECT 1 FROM learning.engineering_runs r
        WHERE r.id = t.run_id AND r.owner_user_id = t.owner_user_id AND r.status = 'running'
      )
    RETURNING t.lease_expires_at::text
  `;
  if (!renewed.length) throw new Error("engineering_runner_task_lease_lost");

  const inserted = await sql`
    INSERT INTO learning.engineering_runner_sessions (
      owner_user_id, run_id, task_id, lease_token, github_run_id, github_run_attempt,
      repository_id, workflow_sha, source_sha, claim_jti,
      base_head_sha, patch_sha256, status, expires_at
    )
    SELECT t.owner_user_id, t.run_id, t.id, t.lease_token,
      ${identity.runId}, ${identity.runAttempt},
      ${identity.repositoryId}, ${identity.workflowSha}, ${identity.sourceSha}, ${identity.jti},
      ${patchCheckpoint.baseHeadSha}, ${patchCheckpoint.patchSha256},
      'claimed', LEAST(t.lease_expires_at, now() + interval '30 minutes')
    FROM learning.engineering_tasks t
    JOIN learning.engineering_runs r
      ON r.id = t.run_id AND r.owner_user_id = t.owner_user_id
    WHERE t.id = ${taskId}
      AND t.run_id = ${runId}
      AND t.owner_user_id = ${task.owner_user_id}
      AND t.lease_token = ${task.lease_token}
      AND t.lease_expires_at > now()
      AND t.status IN ('implementing', 'testing')
      AND r.status = 'running'
      AND t.checkpoint->'runnerPatch'->>'baseHeadSha' = ${patchCheckpoint.baseHeadSha}
      AND t.checkpoint->'runnerPatch'->>'patchSha256' = ${patchCheckpoint.patchSha256}
      AND t.checkpoint->'runnerPatch'->>'patchObjectKey' = ${patchCheckpoint.patchObjectKey}
    ON CONFLICT (github_run_id, github_run_attempt) DO NOTHING
    RETURNING id::text, owner_user_id::text, lease_token::text, expires_at::text, status
  `;
  let session = inserted[0] as RunnerSessionRow | undefined;
  if (!session) {
    const existing = await sql`
      SELECT id::text, owner_user_id::text, lease_token::text, expires_at::text, status,
        base_head_sha, patch_sha256
      FROM learning.engineering_runner_sessions
      WHERE github_run_id = ${identity.runId}
        AND github_run_attempt = ${identity.runAttempt}
        AND run_id = ${runId}
        AND task_id = ${taskId}
        AND repository_id = ${identity.repositoryId}
        AND workflow_sha = ${identity.workflowSha}
        AND source_sha = ${identity.sourceSha}
        AND lease_token = ${task.lease_token}::uuid
        AND base_head_sha = ${patchCheckpoint.baseHeadSha}
        AND patch_sha256 = ${patchCheckpoint.patchSha256}
        AND status IN ('claimed', 'running', 'finalizing', 'verified')
        AND expires_at > now()
      LIMIT 1
    `;
    session = existing[0] as RunnerSessionRow | undefined;
  }
  if (!session) throw new Error("engineering_runner_session_conflict");
  return rowToClaim(session, runId, taskId, patchCheckpoint);
}

export async function loadEngineeringRunnerSessionForFinalization(
  sql: LearningSql,
  identity: VerifiedEngineeringRunnerIdentity,
  runId: string,
  taskId: string,
  nowMs = Date.now(),
): Promise<EngineeringRunnerSessionContext> {
  assertIdentity(identity);
  if (!UUID.test(runId) || !UUID.test(taskId) || !Number.isFinite(nowMs)) {
    throw new Error("engineering_runner_session_request_invalid");
  }
  const rows = await sql`
    SELECT s.id::text AS session_id,
      s.owner_user_id::text AS owner_user_id,
      s.run_id::text AS run_id,
      s.task_id::text AS task_id,
      s.github_run_id,
      s.github_run_attempt,
      s.repository_id,
      s.workflow_sha,
      s.source_sha,
      s.base_head_sha,
      s.patch_sha256,
      s.status AS session_status,
      s.expires_at::text AS session_expires_at,
      s.finalize_jti,
      s.evidence_bundle_sha256,
      s.signed_attestations,
      t.lease_token::text AS lease_token,
      t.lease_expires_at::text AS lease_expires_at,
      t.attempts,
      t.status AS task_status,
      t.checkpoint,
      r.status AS run_status
    FROM learning.engineering_runner_sessions s
    JOIN learning.engineering_tasks t
      ON t.id = s.task_id AND t.run_id = s.run_id AND t.owner_user_id = s.owner_user_id
    JOIN learning.engineering_runs r
      ON r.id = s.run_id AND r.owner_user_id = s.owner_user_id
    WHERE s.github_run_id = ${identity.runId}
      AND s.github_run_attempt = ${identity.runAttempt}
      AND s.run_id = ${runId}
      AND s.task_id = ${taskId}
      AND s.repository_id = ${identity.repositoryId}
      AND s.workflow_sha = ${identity.workflowSha}
      AND s.source_sha = ${identity.sourceSha}
      AND s.lease_token = t.lease_token
      AND s.status IN ('claimed', 'running', 'finalizing', 'verified')
      AND s.expires_at > now()
      AND t.lease_expires_at > now()
      AND t.status IN ('implementing', 'testing', 'reviewing')
      AND r.status = 'running'
    LIMIT 1
  `;
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) throw new Error("engineering_runner_session_not_found");
  const patchCheckpoint = parseRunnerPatch(row.checkpoint);
  if (patchCheckpoint.patchObjectKey !== `runner-patches/${runId}/${taskId}/${patchCheckpoint.patchObjectSha256}.json`) {
    throw new Error("engineering_runner_patch_key_mismatch");
  }
  if (patchCheckpoint.baseHeadSha !== row.base_head_sha || patchCheckpoint.patchSha256 !== row.patch_sha256) {
    throw new Error("engineering_runner_session_patch_mismatch");
  }
  const session = {
    id: String(row.session_id),
    owner_user_id: String(row.owner_user_id),
    run_id: String(row.run_id),
    task_id: String(row.task_id),
    github_run_id: Number(row.github_run_id),
    github_run_attempt: Number(row.github_run_attempt),
    repository_id: String(row.repository_id),
    workflow_sha: String(row.workflow_sha),
    source_sha: String(row.source_sha),
    base_head_sha: String(row.base_head_sha),
    patch_sha256: String(row.patch_sha256),
    status: String(row.session_status),
    expires_at: String(row.session_expires_at),
    finalize_jti: typeof row.finalize_jti === "string" ? row.finalize_jti : null,
    evidence_bundle_sha256: typeof row.evidence_bundle_sha256 === "string" ? row.evidence_bundle_sha256 : null,
    signed_attestations: Array.isArray(row.signed_attestations)
      ? row.signed_attestations as EngineeringRunnerAttestation[]
      : typeof row.signed_attestations === "string"
        ? JSON.parse(row.signed_attestations) as EngineeringRunnerAttestation[]
        : [],
  };
  const task: ClaimedEngineeringTask = {
    task_id: String(row.task_id),
    run_id: String(row.run_id),
    owner_user_id: String(row.owner_user_id),
    lease_token: String(row.lease_token),
    attempts: Number(row.attempts),
    lease_expires_at: String(row.lease_expires_at),
  };
  return { session, task, patchCheckpoint };
}

export async function beginEngineeringRunnerSessionFinalization(
  sql: LearningSql,
  sessionId: string,
  identity: VerifiedEngineeringRunnerIdentity,
  evidenceBundleSha256: string,
): Promise<{ alreadyVerified: boolean; finalizeJti: string | null }> {
  assertIdentity(identity);
  if (!UUID.test(sessionId) || !SHA256.test(evidenceBundleSha256)) {
    throw new Error("engineering_runner_finalization_request_invalid");
  }
  const rows = await sql`
    UPDATE learning.engineering_runner_sessions s
    SET status = 'finalizing',
        finalize_jti = COALESCE(s.finalize_jti, ${identity.jti}),
        evidence_bundle_sha256 = COALESCE(s.evidence_bundle_sha256, ${evidenceBundleSha256}),
        updated_at = now()
    WHERE s.id = ${sessionId}
      AND s.github_run_id = ${identity.runId}
      AND s.github_run_attempt = ${identity.runAttempt}
      AND s.repository_id = ${identity.repositoryId}
      AND s.workflow_sha = ${identity.workflowSha}
      AND s.source_sha = ${identity.sourceSha}
      AND s.status IN ('claimed', 'running', 'finalizing')
      AND s.expires_at > now()
      AND (s.evidence_bundle_sha256 IS NULL OR s.evidence_bundle_sha256 = ${evidenceBundleSha256})
      AND EXISTS (
        SELECT 1
        FROM learning.engineering_tasks t
        JOIN learning.engineering_runs r ON r.id = t.run_id AND r.owner_user_id = t.owner_user_id
        WHERE t.id = s.task_id AND t.run_id = s.run_id AND t.owner_user_id = s.owner_user_id
          AND t.lease_token = s.lease_token
          AND t.lease_expires_at > now() AND r.status = 'running'
      )
    RETURNING s.id::text, s.finalize_jti
  `;
  if (rows.length) {
    return { alreadyVerified: false, finalizeJti: typeof rows[0].finalize_jti === "string" ? rows[0].finalize_jti : null };
  }
  const existing = await sql`
    SELECT s.status, s.evidence_bundle_sha256, s.finalize_jti, s.signed_attestations
    FROM learning.engineering_runner_sessions s
    JOIN learning.engineering_tasks t
      ON t.id = s.task_id AND t.run_id = s.run_id AND t.owner_user_id = s.owner_user_id
    WHERE s.id = ${sessionId}
      AND s.github_run_id = ${identity.runId}
      AND s.github_run_attempt = ${identity.runAttempt}
      AND s.repository_id = ${identity.repositoryId}
      AND s.workflow_sha = ${identity.workflowSha}
      AND s.source_sha = ${identity.sourceSha}
      AND s.lease_token = t.lease_token
      AND t.lease_expires_at > now()
    LIMIT 1
  `;
  const existingAttestations = Array.isArray(existing[0]?.signed_attestations)
    ? existing[0].signed_attestations
    : typeof existing[0]?.signed_attestations === "string"
      ? JSON.parse(existing[0].signed_attestations)
      : [];
  if (existing[0]?.status === "verified" && existing[0]?.evidence_bundle_sha256 === evidenceBundleSha256
    && Array.isArray(existingAttestations) && existingAttestations.length === ENGINEERING_REQUIRED_RUNNER_COMMANDS.length) {
    return { alreadyVerified: true, finalizeJti: typeof existing[0].finalize_jti === "string" ? existing[0].finalize_jti : null };
  }
  throw new Error("engineering_runner_session_finalization_conflict");
}

export async function completeEngineeringRunnerSessionFinalization(
  sql: LearningSql,
  sessionId: string,
  identity: VerifiedEngineeringRunnerIdentity,
  evidenceBundleSha256: string,
  signedAttestations: readonly EngineeringRunnerAttestation[],
): Promise<void> {
  assertIdentity(identity);
  if (!UUID.test(sessionId) || !SHA256.test(evidenceBundleSha256)
    || !Array.isArray(signedAttestations) || signedAttestations.length !== ENGINEERING_REQUIRED_RUNNER_COMMANDS.length
    || new Set(signedAttestations.map((item) => item?.payload?.command)).size !== ENGINEERING_REQUIRED_RUNNER_COMMANDS.length
    || ENGINEERING_REQUIRED_RUNNER_COMMANDS.some((command) => !signedAttestations.some((item) => item?.payload?.command === command))) {
    throw new Error("engineering_runner_finalization_request_invalid");
  }
  const rows = await sql`
    UPDATE learning.engineering_runner_sessions s
    SET status = 'verified',
        signed_attestations = ${JSON.stringify(signedAttestations)}::jsonb,
        finalized_at = COALESCE(s.finalized_at, now()),
        updated_at = now()
    WHERE s.id = ${sessionId}
      AND s.github_run_id = ${identity.runId}
      AND s.github_run_attempt = ${identity.runAttempt}
      AND s.repository_id = ${identity.repositoryId}
      AND s.workflow_sha = ${identity.workflowSha}
      AND s.source_sha = ${identity.sourceSha}
      AND s.status = 'finalizing'
      AND s.evidence_bundle_sha256 = ${evidenceBundleSha256}
      AND s.finalize_jti IS NOT NULL
      AND s.expires_at > now()
      AND EXISTS (
        SELECT 1 FROM learning.engineering_tasks t
        WHERE t.id = s.task_id AND t.run_id = s.run_id
          AND t.owner_user_id = s.owner_user_id AND t.lease_token = s.lease_token
          AND t.lease_expires_at > now()
      )
    RETURNING s.id
  `;
  if (rows.length) return;
  const existing = await sql`
    SELECT s.status, s.evidence_bundle_sha256, s.signed_attestations
    FROM learning.engineering_runner_sessions s
    JOIN learning.engineering_tasks t
      ON t.id = s.task_id AND t.run_id = s.run_id AND t.owner_user_id = s.owner_user_id
    WHERE s.id = ${sessionId}
      AND s.github_run_id = ${identity.runId}
      AND s.github_run_attempt = ${identity.runAttempt}
      AND s.repository_id = ${identity.repositoryId}
      AND s.workflow_sha = ${identity.workflowSha}
      AND s.source_sha = ${identity.sourceSha}
      AND s.lease_token = t.lease_token
      AND t.lease_expires_at > now()
    LIMIT 1
  `;
  const saved = Array.isArray(existing[0]?.signed_attestations)
    ? existing[0].signed_attestations
    : typeof existing[0]?.signed_attestations === "string"
      ? JSON.parse(existing[0].signed_attestations)
      : [];
  if (existing[0]?.status === "verified" && existing[0]?.evidence_bundle_sha256 === evidenceBundleSha256
    && Array.isArray(saved) && saved.length === ENGINEERING_REQUIRED_RUNNER_COMMANDS.length) return;
  throw new Error("engineering_runner_session_complete_conflict");
}


/** Load the Worker-signed evidence set for the task's current live lease. */
export async function loadEngineeringRunnerSignedAttestations(
  sql: LearningSql,
  task: Pick<ClaimedEngineeringTask, "task_id" | "run_id" | "owner_user_id" | "lease_token">,
): Promise<EngineeringRunnerAttestation[]> {
  if (!UUID.test(task.task_id) || !UUID.test(task.run_id)
    || !UUID.test(task.owner_user_id) || !UUID.test(task.lease_token)) {
    throw new Error("engineering_runner_attestation_load_identity_invalid");
  }
  const rows = await sql`
    SELECT s.signed_attestations
    FROM learning.engineering_runner_sessions s
    JOIN learning.engineering_tasks t
      ON t.id = s.task_id AND t.run_id = s.run_id AND t.owner_user_id = s.owner_user_id
    JOIN learning.engineering_runs r
      ON r.id = s.run_id AND r.owner_user_id = s.owner_user_id
    WHERE s.task_id = ${task.task_id}::uuid
      AND s.run_id = ${task.run_id}::uuid
      AND s.owner_user_id = ${task.owner_user_id}::uuid
      AND s.status = 'verified'
      AND s.expires_at > now()
      AND t.lease_token = ${task.lease_token}::uuid
      AND s.lease_token IS NOT NULL
      AND s.base_head_sha = t.checkpoint->'runnerPatch'->>'baseHeadSha'
      AND s.patch_sha256 = t.checkpoint->'runnerPatch'->>'patchSha256'
      AND t.lease_expires_at > now()
      AND t.status IN ('implementing', 'testing', 'reviewing')
      AND r.status = 'running'
    ORDER BY s.created_at DESC
    LIMIT 1
  `;
  if (rows.length !== 1) throw new Error("engineering_runner_verified_attestations_not_found");
  const raw = rows[0].signed_attestations;
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try { parsed = JSON.parse(raw); } catch { throw new Error("engineering_runner_signed_attestations_invalid"); }
  }
  if (!Array.isArray(parsed) || parsed.length !== ENGINEERING_REQUIRED_RUNNER_COMMANDS.length) {
    throw new Error("engineering_runner_signed_attestations_invalid");
  }
  const commands = new Set<string>();
  for (const item of parsed) {
    if (!item || typeof item !== "object" || Array.isArray(item)
      || !item.payload || typeof item.payload !== "object" || typeof item.signature !== "string"
      || !(ENGINEERING_REQUIRED_RUNNER_COMMANDS as readonly string[]).includes(item.payload.command)
      || commands.has(item.payload.command)) {
      throw new Error("engineering_runner_signed_attestations_invalid");
    }
    commands.add(item.payload.command);
  }
  if (commands.size !== ENGINEERING_REQUIRED_RUNNER_COMMANDS.length
    || ENGINEERING_REQUIRED_RUNNER_COMMANDS.some((command) => !commands.has(command))) {
    throw new Error("engineering_runner_signed_attestations_incomplete");
  }
  return parsed as EngineeringRunnerAttestation[];
}
