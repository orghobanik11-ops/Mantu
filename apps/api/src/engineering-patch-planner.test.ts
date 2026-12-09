import { describe, expect, it, vi } from "vitest";
import { planEngineeringPatchSet } from "./engineering-patch-planner.js";

const task = {
  task_id: "11111111-1111-4111-8111-111111111111",
  run_id: "22222222-2222-4222-8222-222222222222",
  owner_user_id: "33333333-3333-4333-8333-333333333333",
  lease_token: "44444444-4444-4444-8444-444444444444",
  attempts: 1,
  lease_expires_at: "2026-12-09T19:00:00.000Z",
};
const taskSpec = {
  title: "Add a health helper",
  instructions: "Add a small helper that validates a health status response.",
  acceptanceCriteria: ["The helper rejects malformed status responses", "Add focused tests"],
};
function modelResult(content: string) {
  return {
    content, provider: "gemini" as const, model: "gemini-3.5-flash-lite",
    usage: { input_tokens: 100, output_tokens: 50, cost_usd: 0 },
    fallback_count: 0, failed_keys: [],
  };
}

describe("planEngineeringPatchSet", () => {
  it("selects bounded source context, generates a policy-valid patch, and persists both hashes", async () => {
    const callModel = vi.fn()
      .mockResolvedValueOnce(modelResult(JSON.stringify({ paths: ["apps/api/src/index.ts"] })))
      .mockResolvedValueOnce(modelResult(JSON.stringify({
        patches: [{ path: "apps/api/src/health-helper.ts", operation: "add", content: "export function isHealthy(value: unknown) { return value === true; }\n" }],
      })));
    const adapter = {
      readDefaultBranchHead: vi.fn(async () => ({ commitSha: "a".repeat(40), treeSha: "b".repeat(40) })),
      readRecursiveTree: vi.fn(async () => ({
        sha: "b".repeat(40), truncated: false,
        entries: [{ path: "apps/api/src/index.ts", mode: "100644", type: "blob", sha: "c".repeat(40) }],
      })),
      readBlob: vi.fn(async () => "export const api = true;\n"),
    };
    const context = {
      task, stage: "execute" as const,
      renewLease: vi.fn(async () => true),
      recordUsage: vi.fn(async () => ({ recorded: true, budgetUsed: 0 })),
    };
    const sql = vi.fn(async () => [{ id: task.task_id }]) as any;
    const patchBucket = { put: vi.fn(async () => ({ etag: "etag" })) };
    const result = await planEngineeringPatchSet({
      adapter: adapter as any, task: taskSpec, context: context as any,
      routerEnv: {} as any, sql, patchBucket: patchBucket as any, callModel: callModel as any,
    });
    expect(result.baseHeadSha).toBe("a".repeat(40));
    expect(result.patches).toHaveLength(1);
    expect(result.checkpoint.patchSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.checkpoint.patchObjectSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.checkpoint.patchSha256).not.toBe(result.checkpoint.patchObjectSha256);
    expect(patchBucket.put).toHaveBeenCalledOnce();
    expect(context.recordUsage).toHaveBeenCalledTimes(2);
    expect(sql).toHaveBeenCalledOnce();
  });

  it("rejects a model-selected path outside the safe repository context", async () => {
    const callModel = vi.fn().mockResolvedValueOnce(modelResult(JSON.stringify({ paths: ["apps/api/wrangler.toml"] })));
    const adapter = {
      readDefaultBranchHead: vi.fn(async () => ({ commitSha: "a".repeat(40), treeSha: "b".repeat(40) })),
      readRecursiveTree: vi.fn(async () => ({
        sha: "b".repeat(40), truncated: false,
        entries: [{ path: "apps/api/wrangler.toml", mode: "100644", type: "blob", sha: "c".repeat(40) }],
      })),
    };
    const context = { task, stage: "execute" as const, renewLease: vi.fn(async () => true), recordUsage: vi.fn(async () => ({ recorded: true, budgetUsed: 0 })) };
    await expect(planEngineeringPatchSet({
      adapter: adapter as any, task: taskSpec, context: context as any,
      routerEnv: {} as any, sql: vi.fn() as any, patchBucket: { put: vi.fn() } as any,
      callModel: callModel as any,
    })).rejects.toThrow("engineering_patch_context_selection_invalid");
  });
});
