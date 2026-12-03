import { describe, expect, it, vi } from "vitest";
import { executeAndPersistEngineeringReviews } from "./engineering-review-executor.js";

const task = {
  task_id: "33333333-3333-4333-8333-333333333333",
  run_id: "22222222-2222-4222-8222-222222222222",
  owner_user_id: "11111111-1111-4111-8111-111111111111",
  lease_token: "44444444-4444-4444-8444-444444444444",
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
function mockSql(rows: unknown[][]) { return vi.fn(async () => rows.shift() ?? []) as any; }

describe("Engineering independent review executor", () => {
  it("meters both provider calls before persisting both lease-bound review records", async () => {
    const sql = mockSql([
      [{ recorded: true, budget_used: "0.001" }],
      [{ recorded: true, budget_used: "0.002" }],
      [{ id: "review-gemini", recorded: true }],
      [{ id: "review-openrouter", recorded: true }],
    ]);
    const callModel = vi.fn(async (_env: any, input: { provider: "gemini" | "openrouter" }) => model(input.provider));
    const result = await executeAndPersistEngineeringReviews(
      sql, task, {}, patches, "a".repeat(40), ["feature works"], evidence, callModel as any,
    );
    expect(result.reviews).toHaveLength(2);
    expect(result.persisted).toEqual([
      { provider: "gemini", reviewId: "review-gemini" },
      { provider: "openrouter", reviewId: "review-openrouter" },
    ]);
    expect(sql).toHaveBeenCalledTimes(4);
    expect(callModel).toHaveBeenCalledTimes(2);
  });

  it("does not return reviews if durable review persistence is rejected", async () => {
    const sql = mockSql([
      [{ recorded: true, budget_used: "0.001" }],
      [{ recorded: true, budget_used: "0.002" }],
      [],
    ]);
    const callModel = vi.fn(async (_env: any, input: { provider: "gemini" | "openrouter" }) => model(input.provider));
    await expect(executeAndPersistEngineeringReviews(
      sql, task, {}, patches, "a".repeat(40), ["feature works"], evidence, callModel as any,
    )).rejects.toThrow("engineering_reviewer_record_persistence_failed");
  });
});
