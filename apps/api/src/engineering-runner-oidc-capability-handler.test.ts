import { describe, expect, it, vi } from "vitest";
import { handleEngineeringRunnerOidcCapabilityRequest } from "./engineering-runner-oidc-capability-handler.js";

const identity = {
  repository: "orghobanik11-ops/Mantu", repositoryId: "1480627544",
  workflowRef: "orghobanik11-ops/Mantu/.github/workflows/engineering-runner.yml@refs/heads/main",
  workflowSha: "a".repeat(40), sourceSha: "b".repeat(40), ref: "refs/heads/main",
  eventName: "workflow_dispatch" as const, environment: "mantu-engineering-runner-upload",
  runnerEnvironment: "github-hosted", runId: 1234, runAttempt: 1,
  jti: "github-oidc-jti-123456789", actor: "owner", jobWorkflowRef: null,
};
const requestBody = {
  runId: "11111111-1111-4111-8111-111111111111",
  taskId: "22222222-2222-4222-8222-222222222222",
  attestationId: "33333333-3333-4333-8333-333333333333",
  objectKey: "runner-evidence/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222/evidence.bin",
  sha256: "c".repeat(64), sizeBytes: 1024,
};
const dependencies = () => ({
  sql: vi.fn() as any,
  uploadHmacSecret: "h".repeat(48),
  verifyToken: vi.fn(async () => identity),
  loadSession: vi.fn(async () => ({
    session: { id: "44444444-4444-4444-8444-444444444444" },
    task: { task_id: requestBody.taskId, run_id: requestBody.runId, owner_user_id: "55555555-5555-4555-8555-555555555555", lease_token: "66666666-6666-4666-8666-666666666666" },
    patchCheckpoint: {},
  })),
  issueToken: vi.fn(async () => ({ token: "short-lived-capability", expiresAt: 123456, objectKey: requestBody.objectKey })),
});

function post(body: unknown, token = "x".repeat(200)) {
  return new Request("https://worker.example/engineering/runner/artifacts/capability/oidc", {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

describe("OIDC-bound engineering artifact capability", () => {
  it("derives owner and lease from the verified task session, not caller-supplied fields", async () => {
    const deps = dependencies();
    const response = await handleEngineeringRunnerOidcCapabilityRequest(post(requestBody), deps);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ token: "short-lived-capability", object_key: requestBody.objectKey });
    expect(deps.loadSession).toHaveBeenCalledWith(deps.sql, identity, requestBody.runId, requestBody.taskId);
    expect(deps.verifyToken).toHaveBeenCalledWith("x".repeat(200), { purpose: "upload" });
    expect(deps.issueToken).toHaveBeenCalledWith(deps.sql, expect.objectContaining({
      task_id: requestBody.taskId, run_id: requestBody.runId,
    }), expect.objectContaining({ attestationId: requestBody.attestationId, objectKey: requestBody.objectKey }), deps.uploadHmacSecret, undefined);
  });
  it("rejects an invalid OIDC token before touching the database", async () => {
    const deps = dependencies(); deps.verifyToken = vi.fn(async () => null);
    const response = await handleEngineeringRunnerOidcCapabilityRequest(post(requestBody), deps);
    expect(response.status).toBe(401);
    expect(deps.loadSession).not.toHaveBeenCalled();
  });
  it("rejects caller attempts to provide owner or lease identity", async () => {
    const deps = dependencies();
    const response = await handleEngineeringRunnerOidcCapabilityRequest(post({ ...requestBody, ownerUserId: "55555555-5555-4555-8555-555555555555" }), deps);
    expect(response.status).toBe(400);
    expect(deps.loadSession).not.toHaveBeenCalled();
  });
  it("rejects oversized and malformed requests", async () => {
    const deps = dependencies();
    const tooLarge = new Request("https://worker.example", { method: "POST", headers: { authorization: `Bearer ${"x".repeat(200)}`, "content-type": "application/json", "content-length": "9000" }, body: "{}" });
    expect((await handleEngineeringRunnerOidcCapabilityRequest(tooLarge, deps)).status).toBe(413);
    expect((await handleEngineeringRunnerOidcCapabilityRequest(post({ ...requestBody, sizeBytes: 0 }), deps)).status).toBe(400);
  });
});
