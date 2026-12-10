import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ENGINEERING_REQUIRED_RUNNER_COMMANDS } from "./engineering-runner-attestation.js";
import { handleEngineeringRunnerSessionFinalization } from "./engineering-runner-finalization-handler.js";

const runId = "11111111-1111-4111-8111-111111111111";
const taskId = "22222222-2222-4222-8222-222222222222";
const sessionId = "33333333-3333-4333-8333-333333333333";
const ownerUserId = "44444444-4444-4444-8444-444444444444";
const identity = {
  repository: "orghobanik11-ops/Mantu", repositoryId: "1480627544",
  workflowRef: "orghobanik11-ops/Mantu/.github/workflows/engineering-runner.yml@refs/heads/main",
  workflowSha: "a".repeat(40), sourceSha: "b".repeat(40), ref: "refs/heads/main",
  eventName: "workflow_dispatch" as const, environment: "mantu-engineering-runner-upload",
  runnerEnvironment: "github-hosted", runId: 1234, runAttempt: 1,
  jti: "github-oidc-jti-123456789", actor: "owner", jobWorkflowRef: null,
};
const session = {
  id: sessionId, owner_user_id: ownerUserId, run_id: runId, task_id: taskId,
  github_run_id: 1234, github_run_attempt: 1, repository_id: "1480627544",
  workflow_sha: "a".repeat(40), source_sha: "b".repeat(40), base_head_sha: "c".repeat(40),
  patch_sha256: "d".repeat(64), status: "claimed", expires_at: "2026-12-09T18:30:00.000Z",
  finalize_jti: null, evidence_bundle_sha256: null, signed_attestations: [],
};
const task = { task_id: taskId, run_id: runId, owner_user_id: ownerUserId, lease_token: "55555555-5555-4555-8555-555555555555", attempts: 1, lease_expires_at: "2026-12-09T18:30:00.000Z" };
const privateKey = "a".repeat(128);
const publicKey = "b".repeat(44);

function artifacts() {
  return ENGINEERING_REQUIRED_RUNNER_COMMANDS.map((command, index) => {
    const attestationId = `66666666-6666-4666-8666-${String(index + 1).padStart(12, "0")}`;
    const objectKey = `runner-evidence/${runId}/${taskId}/${attestationId}.json`;
    const evidence = {
      schema_version: 1, run_id: runId, task_id: taskId, base_head_sha: session.base_head_sha,
      command, exit_code: 0, runner_container_image: "node:22.23.5-bookworm@sha256:452a97b71465cc1dfb61eddf8e5f3b6f156bab7de21f37d25d8a61eaccc24844", node_version: "v22.23.5",
      started_at: "2026-12-09T18:00:00.000Z", completed_at: "2026-12-09T18:01:00.000Z",
    };
    const bytes = new TextEncoder().encode(JSON.stringify(evidence));
    return { attestationId, objectKey, sha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.byteLength, command, bytes };
  });
}
function makeRequest(list = artifacts().map(({ bytes, ...item }) => item), token = "x".repeat(200)) {
  return new Request("https://worker.example/engineering/runner/session/finalize", {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ sessionId, runId, taskId, evidenceArtifacts: list }),
  });
}
function deps() {
  const list = artifacts();
  return {
    sql: vi.fn() as any,
    artifactReader: { readArtifact: vi.fn(async ({ attestationId }: { attestationId: string }) => list.find(x => x.attestationId === attestationId)?.bytes ?? null) },
    privateKeyPkcs8Base64: privateKey, publicKeyBase64: publicKey,
    verifyToken: vi.fn(async () => identity),
    loadSession: vi.fn(async () => ({ session, task, patchCheckpoint: {} })),
    beginFinalization: vi.fn(async () => ({ alreadyVerified: false, finalizeJti: identity.jti })),
    completeFinalization: vi.fn(async () => undefined),
    completionQueue: { send: vi.fn(async () => undefined) },
    completionQueueConfigured: true,
    reviewConsumerEnabled: true,
    signAttestation: vi.fn(async (payload: any) => ({ payload, signature: "sig" })),
    verifyAttestation: vi.fn(async (attestation: any) => attestation.payload),
    nowMs: Date.parse("2026-12-09T18:02:00.000Z"),
  };
}

describe("OIDC runner session finalization", () => {
  it("fails closed when the review queue is not configured", async () => {
    const d = deps();
    d.completionQueueConfigured = false;
    const response = await handleEngineeringRunnerSessionFinalization(makeRequest(), d as any);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "engineering_review_queue_not_ready" });
    expect(d.loadSession).not.toHaveBeenCalled();
  });

  it("verifies every immutable artifact and persists a complete signed attestation set", async () => {
    const d = deps();
    const response = await handleEngineeringRunnerSessionFinalization(makeRequest(), d as any);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "verified", attestation_count: 7 });
    expect(d.artifactReader.readArtifact).toHaveBeenCalledTimes(7);
    expect(d.verifyToken).toHaveBeenCalledWith("x".repeat(200), { purpose: "upload" });
    expect(d.signAttestation).toHaveBeenCalledTimes(7);
    expect(d.completeFinalization).toHaveBeenCalledWith(d.sql, sessionId, identity, expect.any(String), expect.any(Array));
    expect(d.completionQueue.send).toHaveBeenCalledWith(expect.objectContaining({
      stage: "runner-completed", run_id: runId, task_id: taskId, outbox_id: String(identity.runId),
    }));
  });
  it("rejects invalid OIDC before database access", async () => {
    const d = deps(); d.verifyToken = vi.fn(async () => null) as any;
    const response = await handleEngineeringRunnerSessionFinalization(makeRequest(), d as any);
    expect(response.status).toBe(401);
    expect(d.loadSession).not.toHaveBeenCalled();
  });
  it("rejects incomplete, duplicate, or caller-substituted evidence manifests", async () => {
    const d = deps();
    const incomplete = await handleEngineeringRunnerSessionFinalization(makeRequest(artifacts().slice(0, 6).map(({ bytes, ...x }) => x)), d as any);
    expect(incomplete.status).toBe(400);
    const invalid = artifacts().map(({ bytes, ...x }) => x);
    invalid[0].objectKey = "runner-evidence/other/task/attacker.json";
    const bad = await handleEngineeringRunnerSessionFinalization(makeRequest(invalid), d as any);
    expect(bad.status).toBe(400);
    expect(d.loadSession).not.toHaveBeenCalled();
  });
  it("rejects evidence bytes that do not match the manifest digest", async () => {
    const d = deps();
    d.artifactReader.readArtifact = vi.fn(async () => new TextEncoder().encode("tampered"));
    const response = await handleEngineeringRunnerSessionFinalization(makeRequest(), d as any);
    expect(response.status).toBe(409);
    expect(d.completeFinalization).not.toHaveBeenCalled();
  });
  it("rejects evidence that does not identify the pinned runner image", async () => {
    const d = deps();
    const list = artifacts();
    const first = list[0];
    const evidence = JSON.parse(new TextDecoder().decode(first.bytes));
    evidence.runner_container_image = "node:latest";
    const bytes = new TextEncoder().encode(JSON.stringify(evidence));
    first.bytes = bytes;
    first.sha256 = createHash("sha256").update(bytes).digest("hex");
    first.sizeBytes = bytes.byteLength;
    d.artifactReader.readArtifact = vi.fn(async ({ attestationId }: { attestationId: string }) =>
      list.find(item => item.attestationId === attestationId)?.bytes ?? null);
    const manifest = list.map(({ bytes: _bytes, ...item }) => item);
    const response = await handleEngineeringRunnerSessionFinalization(makeRequest(manifest), d as any);
    expect(response.status).toBe(400);
    expect(d.completeFinalization).not.toHaveBeenCalled();
  });

  it("re-enqueues the idempotent review handoff when a concurrent finalizer already verified the session", async () => {
    const d = deps();
    const manifest = artifacts().map(({ attestationId, objectKey, sha256, sizeBytes, command }) => ({
      attestationId, objectKey, sha256, sizeBytes, command,
    }));
    const bundleSha256 = createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
    const verifiedSession = {
      ...session,
      status: "verified",
      evidence_bundle_sha256: bundleSha256,
      signed_attestations: Array.from({ length: ENGINEERING_REQUIRED_RUNNER_COMMANDS.length }, () => ({
        payload: {}, signature: "sig",
      })),
    };
    d.beginFinalization = vi.fn(async () => ({ alreadyVerified: true, finalizeJti: identity.jti })) as any;
    d.loadSession = vi.fn()
      .mockResolvedValueOnce({ session, task, patchCheckpoint: {} })
      .mockResolvedValueOnce({ session: verifiedSession, task, patchCheckpoint: {} }) as any;

    const response = await handleEngineeringRunnerSessionFinalization(makeRequest(), d as any);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "verified",
      review_queued: true,
      attestation_count: ENGINEERING_REQUIRED_RUNNER_COMMANDS.length,
    });
    expect(d.completionQueue.send).toHaveBeenCalledTimes(1);
    expect(d.completionQueue.send).toHaveBeenCalledWith(expect.objectContaining({
      stage: "runner-completed",
      run_id: runId,
      task_id: taskId,
      outbox_id: String(identity.runId),
    }));
  });

});
