import { describe, expect, it, vi } from "vitest";
import { handleEngineeringRunnerSessionClaim } from "./engineering-runner-session-handler.js";

const identity = {
  repository: "orghobanik11-ops/Mantu",
  repositoryId: "1480627544",
  workflowRef: "orghobanik11-ops/Mantu/.github/workflows/engineering-runner.yml@refs/heads/main",
  workflowSha: "a".repeat(40),
  sourceSha: "b".repeat(40),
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
const runId = "11111111-1111-4111-8111-111111111111";
const taskId = "22222222-2222-4222-8222-222222222222";
const claim = {
  sessionId: "33333333-3333-4333-8333-333333333333",
  runId,
  taskId,
  ownerUserId: "44444444-4444-4444-8444-444444444444",
  baseHeadSha: "c".repeat(40),
  patchSha256: "d".repeat(64),
  patchCheckpoint: {
    baseHeadSha: "c".repeat(40),
    patchSha256: "d".repeat(64),
    patchObjectSha256: "e".repeat(64),
    patchObjectKey: `runner-patches/${runId}/${taskId}/${"e".repeat(64)}.json`,
    patchCount: 1,
    changedFiles: ["apps/api/src/example.ts"],
    createdAt: "2026-12-09T12:00:00.000Z",
  },
  expiresAt: "2026-12-09T12:15:00.000Z",
  status: "claimed",
};

function request(body: unknown, authorization = "Bearer test-oidc-token") {
  return new Request("https://api.example.test/engineering/runner/session/claim", {
    method: "POST",
    headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Engineering runner OIDC claim handler", () => {
  it("rejects requests without a bearer token and invalid OIDC identity", async () => {
    const deps: any = { sql: vi.fn(), bucket: {}, verifyToken: vi.fn(async () => null) };
    expect((await handleEngineeringRunnerSessionClaim(request({ runId, taskId }, ""), deps)).status).toBe(401);
    expect((await handleEngineeringRunnerSessionClaim(request({ runId, taskId }), deps)).status).toBe(401);
  });

  it("returns only the patch bound to the verified session", async () => {
    const claimSession = vi.fn(async () => claim);
    const readPatch = vi.fn(async () => ({ checkpoint: claim.patchCheckpoint, patches: [{ path: "apps/api/src/example.ts", operation: "add", content: "ok" }], bytes: new Uint8Array([1]) }));
    const response = await handleEngineeringRunnerSessionClaim(request({ runId, taskId }), {
      sql: vi.fn() as any,
      bucket: {} as any,
      completionQueueConfigured: true,
      reviewConsumerEnabled: true,
      dispatchEnabled: true,
      verifyToken: vi.fn(async () => identity) as any,
      claimSession: claimSession as any,
      readPatch: readPatch as any,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      session_id: claim.sessionId,
      base_head_sha: claim.baseHeadSha,
      patch_sha256: claim.patchSha256,
      patch_count: 1,
      patch_set: [{ path: "apps/api/src/example.ts", operation: "add", content: "ok" }],
    });
    expect(claimSession).toHaveBeenCalledOnce();
    expect(readPatch).toHaveBeenCalledOnce();
  });

  it("fails closed until the review queue is configured and enabled", async () => {
    const response = await handleEngineeringRunnerSessionClaim(request({ runId, taskId }), {
      sql: vi.fn() as any,
      bucket: {} as any,
      verifyToken: vi.fn(async () => identity) as any,
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "engineering_review_queue_not_ready" });
  });

  it("does not claim a runner session while engineering dispatch is paused", async () => {
    const claimSession = vi.fn();
    const response = await handleEngineeringRunnerSessionClaim(request({ runId, taskId }), {
      sql: vi.fn() as any, bucket: {} as any,
      completionQueueConfigured: true, reviewConsumerEnabled: true, dispatchEnabled: false,
      verifyToken: vi.fn(async () => identity) as any,
      claimSession: claimSession as any,
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "engineering_dispatch_disabled" });
    expect(claimSession).not.toHaveBeenCalled();
  });

  it("rejects malformed or extra request fields", async () => {
    const deps: any = { sql: vi.fn(), bucket: {}, completionQueueConfigured: true, reviewConsumerEnabled: true, dispatchEnabled: true, verifyToken: vi.fn(async () => identity) };
    expect((await handleEngineeringRunnerSessionClaim(request({ runId, taskId, ownerUserId: "spoof" }), deps)).status).toBe(400);
    expect((await handleEngineeringRunnerSessionClaim(request({ runId: "bad", taskId }), deps)).status).toBe(400);
  });

  it("maps inactive task/session claims to conflict", async () => {
    const deps: any = {
      sql: vi.fn(),
      bucket: {},
      completionQueueConfigured: true,
      reviewConsumerEnabled: true,
      dispatchEnabled: true,
      verifyToken: vi.fn(async () => identity),
      claimSession: vi.fn(async () => { throw new Error("engineering_runner_task_lease_expired"); }),
    };
    const response = await handleEngineeringRunnerSessionClaim(request({ runId, taskId }), deps);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "engineering_runner_task_lease_expired" });
  });
});
