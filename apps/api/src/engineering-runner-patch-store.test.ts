import { describe, expect, it, vi } from "vitest";
import {
  persistEngineeringRunnerPatchCheckpoint,
  readEngineeringRunnerPatch,
  type EngineeringRunnerObjectStore,
} from "./engineering-runner-patch-store.js";

const task = {
  task_id: "11111111-1111-4111-8111-111111111111",
  run_id: "22222222-2222-4222-8222-222222222222",
  owner_user_id: "33333333-3333-4333-8333-333333333333",
  lease_token: "44444444-4444-4444-8444-444444444444",
  attempts: 1,
  lease_expires_at: "2026-12-09T13:00:00.000Z",
} as any;
const baseHeadSha = "a".repeat(40);
const patches = [{ path: "apps/api/src/example.ts", operation: "add", content: "export const ok = true;\n" }];

async function sha256Hex(bytes: Uint8Array) {
  const owned = new Uint8Array(bytes.byteLength);
  owned.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", owned.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function stream(bytes: Uint8Array) {
  return new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(bytes); controller.close(); },
  });
}

describe("Engineering runner patch object store", () => {
  it("stores a validated immutable patch and checkpoints its digest/key under the active lease", async () => {
    const sql = vi.fn(async () => [{ id: task.task_id }]) as any;
    const bucket: EngineeringRunnerObjectStore = {
      put: vi.fn(async () => ({ etag: "patch-etag" })),
      get: vi.fn(async () => null),
    };
    const checkpoint = await persistEngineeringRunnerPatchCheckpoint(sql, task, baseHeadSha, patches, bucket, Date.parse("2026-12-09T12:00:00.000Z"));
    expect(checkpoint.patchObjectKey).toMatch(/^runner-patches\//);
    expect(checkpoint.patchCount).toBe(1);
    expect(checkpoint.changedFiles).toEqual(["apps/api/src/example.ts"]);
    expect(bucket.put).toHaveBeenCalledOnce();
    expect(sql).toHaveBeenCalledOnce();
  });

  it("reads back and verifies the immutable object digest and patch manifest", async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(patches));
    const digest = await sha256Hex(bytes);
    const checkpoint = {
      baseHeadSha,
      patchSha256: digest,
      patchObjectKey: `runner-patches/${task.run_id}/${task.task_id}/${digest}.json`,
      patchCount: 1,
      changedFiles: ["apps/api/src/example.ts"],
      createdAt: "2026-12-09T12:00:00.000Z",
    };
    const bucket: EngineeringRunnerObjectStore = {
      put: vi.fn(async () => null),
      get: vi.fn(async () => ({ body: stream(bytes) })),
    };
    const result = await readEngineeringRunnerPatch(bucket, checkpoint);
    expect(result.patches).toEqual(patches);
    expect(result.bytes).toEqual(bytes);
  });

  it("rejects a changed stored object and protected paths", async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(patches));
    const checkpoint = {
      baseHeadSha,
      patchSha256: "b".repeat(64),
      patchObjectKey: `runner-patches/${task.run_id}/${task.task_id}/${"b".repeat(64)}.json`,
      patchCount: 1,
      changedFiles: ["apps/api/src/example.ts"],
      createdAt: "2026-12-09T12:00:00.000Z",
    };
    const bucket: EngineeringRunnerObjectStore = {
      put: vi.fn(async () => null),
      get: vi.fn(async () => ({ body: stream(bytes) })),
    };
    await expect(readEngineeringRunnerPatch(bucket, checkpoint)).rejects.toThrow("digest_mismatch");
    const sql = vi.fn(async () => [{ id: task.task_id }]) as any;
    await expect(persistEngineeringRunnerPatchCheckpoint(sql, task, baseHeadSha, [
      { path: "apps/api/src/secrets.ts", operation: "add", content: "secret" },
    ], bucket)).rejects.toThrow("protected");
  });

  it("fails if the task lease was lost before checkpointing", async () => {
    const sql = vi.fn(async () => []) as any;
    const bucket: EngineeringRunnerObjectStore = {
      put: vi.fn(async () => ({ etag: "patch-etag" })),
      get: vi.fn(async () => null),
    };
    await expect(persistEngineeringRunnerPatchCheckpoint(sql, task, baseHeadSha, patches, bucket))
      .rejects.toThrow("checkpoint_lease_invalid");
  });
});
