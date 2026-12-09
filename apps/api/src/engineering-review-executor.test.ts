import { describe, expect, it, vi } from "vitest";
import { executeAndPersistEngineeringReviews } from "./engineering-review-executor.js";

const context = {
  task: {
    task_id: "33333333-3333-4333-8333-333333333333",
    run_id: "22222222-2222-4222-8222-222222222222",
    owner_user_id: "11111111-1111-4111-8111-111111111111",
    lease_token: "44444444-4444-4444-8444-444444444444",
    attempts: 1,
    lease_expires_at: "2026-12-03T00:05:00Z",
  },
  renewLease: vi.fn(async () => true),
  saveCheckpoint: vi.fn(async () => true),
  recordUsage: vi.fn(async () => ({ recorded: true, budgetUsed: 0.001 })),
  persistReview: vi.fn()
    .mockResolvedValueOnce({ recorded: true, reviewId: "review-gemini" })
    .mockResolvedValueOnce({ recorded: true, reviewId: "review-openrouter" }),
};
const patches = [{ path: "apps/api/src/example.ts", operation: "update", content: "export const ok = true;" }];
const evidence = [{ runId: "ci-run-1", command: "npm test", exitCode: 0, evidenceSha256: "b".repeat(64) }];
const output = JSON.stringify({
  verdict: "approve", acceptanceCriteriaCovered: true,
  findings: [], unsupportedClaims: [],
});
function model(provider: "gemini" | "openrouter") {
  return {
    provider, model: provider + "-model", request_id: "request-" + provider,
    content: output, usage: { input_tokens: 10, output_tokens: 20, cost_usd: 0.001 },
    fallback_count: 0, failed_keys: [],
  };
}

describe("Engineering independent review executor", () => {
  it("meters both provider calls and persists both reviews through the active lease context", async () => {
    const callModel = vi.fn(async (_env: any, input: { provider: "gemini" | "openrouter" }) => model(input.provider));
    const result = await executeAndPersistEngineeringReviews(
      context as any, {}, patches, "a".repeat(40), ["feature works"], evidence, callModel as any,
    );
    expect(result.reviews).toHaveLength(2);
    expect(result.persisted).toEqual([
      { provider: "gemini", reviewId: "review-gemini" },
      { provider: "openrouter", reviewId: "review-openrouter" },
    ]);
    expect(context.recordUsage).toHaveBeenCalledTimes(2);
    expect(context.renewLease).toHaveBeenCalledTimes(4);
    expect(context.persistReview).toHaveBeenCalledTimes(2);
    expect(context.persistReview).toHaveBeenNthCalledWith(1, "a".repeat(40), expect.objectContaining({
      provider: "gemini", requestId: "request-gemini",
    }));
    expect(context.persistReview).toHaveBeenNthCalledWith(2, "a".repeat(40), expect.objectContaining({
      provider: "openrouter", requestId: "request-openrouter",
    }));
    expect(callModel).toHaveBeenCalledTimes(2);
  });

  it("does not return reviews if lease-fenced durable review persistence is rejected", async () => {
    const persistReview = vi.fn().mockResolvedValueOnce({ recorded: false, reviewId: null });
    const failingContext = { ...context, persistReview };
    const callModel = vi.fn(async (_env: any, input: { provider: "gemini" | "openrouter" }) => model(input.provider));
    await expect(executeAndPersistEngineeringReviews(
      failingContext as any, {}, patches, "a".repeat(40), ["feature works"], evidence, callModel as any,
    )).rejects.toThrow("engineering_reviewer_record_persistence_failed");
  });
});
