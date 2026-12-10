import { describe, expect, it, vi } from "vitest";
import {
  beginEngineeringRunnerSessionFinalization,
  claimEngineeringRunnerSession,
  completeEngineeringRunnerSessionFinalization,
  loadEngineeringRunnerSessionForFinalization,
  loadEngineeringRunnerSignedAttestations,
} from "./engineering-runner-session-store.js";
import type { VerifiedEngineeringRunnerIdentity } from "./engineering-runner-oidc.js";
import { ENGINEERING_REQUIRED_RUNNER_COMMANDS } from "./engineering-runner-attestation.js";

const runId = "11111111-1111-4111-8111-111111111111";
const taskId = "22222222-2222-4222-8222-222222222222";
const ownerUserId = "33333333-3333-4333-8333-333333333333";
const leaseToken = "44444444-4444-4444-8444-444444444444";
const sessionId = "55555555-5555-4555-8555-555555555555";
const baseHeadSha = "a".repeat(40);
const patchSha256 = "b".repeat(64);
const evidenceSha256 = "c".repeat(64);
const patchCheckpoint = {
  baseHeadSha,
  patchSha256,
  patchObjectSha256: "c".repeat(64),
  patchObjectKey: `runner-patches/${runId}/${taskId}/${"c".repeat(64)}.json`,
  patchCount: 1,
  changedFiles: ["apps/api/src/example.ts"],
  createdAt: "2026-12-09T12:00:00.000Z",
};
const identity: VerifiedEngineeringRunnerIdentity = {
  repository: "orghobanik11-ops/Mantu",
  repositoryId: "1480627544",
  workflowRef: "orghobanik11-ops/Mantu/.github/workflows/engineering-runner.yml@refs/heads/main",
  workflowSha: "d".repeat(40),
  sourceSha: "e".repeat(40),
  ref: "refs/heads/main",
  eventName: "workflow_dispatch",
  environment: "mantu-engineering-runner",
  runnerEnvironment: "github-hosted",
  runId: 123456789,
  runAttempt: 1,
  jti: "github-oidc-token-jti-1234567890",
  actor: "orghobanik11",
  jobWorkflowRef: null,
};

const taskRow = {
  task_id: taskId,
  run_id: runId,
  owner_user_id: ownerUserId,
  lease_token: leaseToken,
  lease_expires_at: "2026-12-09T13:00:00.000Z",
  task_status: "testing",
  run_status: "running",
  attempts: 1,
  checkpoint: { runnerPatch: patchCheckpoint },
};
const sessionRow = {
  id: sessionId,
  owner_user_id: ownerUserId,
  expires_at: "2026-12-09T12:15:00.000Z",
  status: "claimed",
};

describe("OIDC-bound engineering runner sessions", () => {
  it("claims a task lease and binds the immutable patch to a GitHub run attempt", async () => {
    const sql = vi.fn() as any;
    sql.mockResolvedValueOnce([taskRow]);
    sql.mockResolvedValueOnce([{ lease_expires_at: "2026-12-09T12:15:00.000Z" }]);
    sql.mockResolvedValueOnce([sessionRow]);
    const result = await claimEngineeringRunnerSession(sql, identity, runId, taskId, Date.parse("2026-12-09T12:00:00.000Z"));
    expect(result.sessionId).toBe(sessionId);
    expect(result.baseHeadSha).toBe(baseHeadSha);
    expect(result.patchSha256).toBe(patchSha256);
    expect(result.patchCheckpoint.patchObjectKey).toContain("runner-patches/");
    expect(sql).toHaveBeenCalledTimes(3);
    expect(sql.mock.calls[2][0].join(" ")).toContain("interval '30 minutes'");
    expect(sql.mock.calls[2][0].join(" ")).toContain("t.lease_token");
  });

  it("rejects missing tasks, expired leases, and missing patch checkpoints", async () => {
    const missing = vi.fn() as any;
    missing.mockResolvedValueOnce([]);
    await expect(claimEngineeringRunnerSession(missing, identity, runId, taskId)).rejects.toThrow("task_not_found");

    const expired = vi.fn() as any;
    expired.mockResolvedValueOnce([{ ...taskRow, lease_expires_at: "2026-12-09T11:00:00.000Z" }]);
    await expect(claimEngineeringRunnerSession(expired, identity, runId, taskId, Date.parse("2026-12-09T12:00:00.000Z")))
      .rejects.toThrow("lease_expired");

    const noPatch = vi.fn() as any;
    noPatch.mockResolvedValueOnce([{ ...taskRow, checkpoint: {} }]);
    await expect(claimEngineeringRunnerSession(noPatch, identity, runId, taskId, Date.parse("2026-12-09T12:00:00.000Z")))
      .rejects.toThrow("checkpoint_invalid");
  });

  it("rejects a patch object key scoped to another task", async () => {
    const sql = vi.fn() as any;
    sql.mockResolvedValueOnce([{
      ...taskRow,
      checkpoint: { runnerPatch: { ...patchCheckpoint, patchObjectKey: `runner-patches/${runId}/${ownerUserId}/${patchSha256}.json` } },
    }]);
    await expect(claimEngineeringRunnerSession(sql, identity, runId, taskId, Date.parse("2026-12-09T12:00:00.000Z")))
      .rejects.toThrow("patch_key_mismatch");
    expect(sql).toHaveBeenCalledOnce();
  });

  it("returns an existing matching session on an idempotent claim", async () => {
    const sql = vi.fn() as any;
    sql.mockResolvedValueOnce([taskRow]);
    sql.mockResolvedValueOnce([{ lease_expires_at: "2026-12-09T12:15:00.000Z" }]);
    sql.mockResolvedValueOnce([]);
    sql.mockResolvedValueOnce([{ ...sessionRow, base_head_sha: baseHeadSha, patch_sha256: patchSha256 }]);
    const result = await claimEngineeringRunnerSession(sql, identity, runId, taskId, Date.parse("2026-12-09T12:00:00.000Z"));
    expect(result.sessionId).toBe(sessionId);
    expect(sql).toHaveBeenCalledTimes(4);
    expect(sql.mock.calls[3][0].join(" ")).toContain("lease_token = ");
  });

  it("loads a session only when the task still owns the same base and patch", async () => {
    const sql = vi.fn(async () => [{
      session_id: sessionId,
      owner_user_id: ownerUserId,
      run_id: runId,
      task_id: taskId,
      github_run_id: identity.runId,
      github_run_attempt: identity.runAttempt,
      repository_id: identity.repositoryId,
      workflow_sha: identity.workflowSha,
      source_sha: identity.sourceSha,
      base_head_sha: baseHeadSha,
      patch_sha256: patchSha256,
      session_status: "claimed",
      session_expires_at: "2026-12-09T12:15:00.000Z",
      finalize_jti: null,
      evidence_bundle_sha256: null,
      lease_token: leaseToken,
      lease_expires_at: "2026-12-09T12:15:00.000Z",
      attempts: 1,
      task_status: "testing",
      checkpoint: { runnerPatch: patchCheckpoint },
      run_status: "running",
    }]) as any;
    const result = await loadEngineeringRunnerSessionForFinalization(sql, identity, runId, taskId);
    expect(result.session.id).toBe(sessionId);
    expect(result.task.lease_token).toBe(leaseToken);
    expect(sql.mock.calls[0][0].join(" ")).toContain("s.lease_token = t.lease_token");
  });

  it("loads verified signed attestations only for the current task patch", async () => {
    const signed = ENGINEERING_REQUIRED_RUNNER_COMMANDS.map((command, index) => ({
      payload: { command, attestationId: `66666666-6666-4666-8666-${String(index + 1).padStart(12, "0")}` },
      signature: "trusted-signature",
    }));
    const sql = vi.fn(async () => [{ signed_attestations: signed }]) as any;
    await expect(loadEngineeringRunnerSignedAttestations(sql, {
      task_id: taskId, run_id: runId, owner_user_id: ownerUserId, lease_token: leaseToken,
    })).resolves.toHaveLength(ENGINEERING_REQUIRED_RUNNER_COMMANDS.length);
    const statement = sql.mock.calls[0][0].join(" ");
    expect(statement).toContain("s.lease_token IS NOT NULL");
    expect(statement).toContain("s.base_head_sha = t.checkpoint");
    expect(statement).toContain("s.patch_sha256 = t.checkpoint");
  });

  it("begins and completes finalization idempotently", async () => {
    const signedAttestations = ENGINEERING_REQUIRED_RUNNER_COMMANDS.map((command, index) => ({
      payload: { command, attestationId: `66666666-6666-4666-8666-${String(index + 1).padStart(12, "0")}` },
      signature: "trusted-signature",
    })) as any;
    const beginSql = vi.fn() as any;
    beginSql.mockResolvedValueOnce([{ id: sessionId, finalize_jti: identity.jti }]);
    const begun = await beginEngineeringRunnerSessionFinalization(beginSql, sessionId, identity, evidenceSha256);
    expect(begun.alreadyVerified).toBe(false);
    expect(beginSql.mock.calls[0][0].join(" ")).toContain("t.lease_token = s.lease_token");

    const completeSql = vi.fn(async () => [{ id: sessionId }]) as any;
    await expect(completeEngineeringRunnerSessionFinalization(completeSql, sessionId, identity, evidenceSha256, signedAttestations)).resolves.toBeUndefined();
    expect(completeSql.mock.calls[0][0].join(" ")).toContain("t.lease_token = s.lease_token");

    const retrySql = vi.fn() as any;
    retrySql.mockResolvedValueOnce([]);
    retrySql.mockResolvedValueOnce([{ status: "verified", evidence_bundle_sha256: evidenceSha256, finalize_jti: identity.jti, signed_attestations: signedAttestations }]);
    const retry = await beginEngineeringRunnerSessionFinalization(retrySql, sessionId, identity, evidenceSha256);
    expect(retry.alreadyVerified).toBe(true);
  });
});
