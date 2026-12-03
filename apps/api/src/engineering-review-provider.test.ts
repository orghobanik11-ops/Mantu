import { describe, expect, it, vi } from "vitest";
import { requestEngineeringIndependentReviews } from "./engineering-review-provider.js";
import { evaluateEngineeringIndependentReview, type EngineeringReviewEvidence } from "./engineering-review-gate.js";

const patches = [
  { path: "apps/api/src/worker.ts", operation: "update", content: "export const safe = true;" },
  { path: "docs/worker.md", operation: "add", content: "# Worker" },
];
const evidence: EngineeringReviewEvidence[] = [{
  runId: "ci-run-123",
  command: "npm test --workspace @mantu/api",
  exitCode: 0,
  evidenceSha256: "a".repeat(64),
}];
const validOutput = {
  verdict: "approve",
  acceptanceCriteriaCovered: true,
  findings: [{ severity: "low", resolved: true, summary: "Minor naming suggestion" }],
  unsupportedClaims: [],
};

function modelResponse(provider: "gemini" | "openrouter", content = JSON.stringify(validOutput)) {
  return {
    provider,
    model: provider === "gemini" ? "gemini-review-model" : "openrouter/reviewer-model",
    request_id: `request-${provider}`,
    content,
    usage: { input_tokens: 100, output_tokens: 80, cost_usd: 0.001 },
    fallback_count: 0,
    failed_keys: [],
  };
}

describe("independent engineering provider reviews", () => {
  it("requests two distinct providers and attaches trusted patch/evidence metadata", async () => {
    const callModel = vi.fn(async (_env: any, input: { provider?: "gemini" | "openrouter" }) =>
      modelResponse(input.provider!));
    const recordUsage = vi.fn(async () => ({ recorded: true }));
    const reviews = await requestEngineeringIndependentReviews(
      {}, patches, "1".repeat(40), ["feature works", "tests pass"], evidence, recordUsage, callModel as any,
    );
    expect(callModel).toHaveBeenCalledTimes(2);
    expect(recordUsage).toHaveBeenCalledTimes(2);
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ provider: "gemini", costUsd: 0.001 }));
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ provider: "openrouter", costUsd: 0.001 }));
    expect(callModel.mock.calls.map((call) => call[1].provider)).toEqual(["gemini", "openrouter"]);
    expect(reviews).toHaveLength(2);
    expect(reviews[0].reviewerId).not.toBe(reviews[1].reviewerId);
    for (const review of reviews) {
      expect(review.requestId).toMatch(/^request-/);
      expect(review.patchSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(review.testEvidence).toEqual(evidence);
      expect(review.verdict).toBe("approve");
    }
    expect(evaluateEngineeringIndependentReview(reviews, reviews[0].patchSha256, evidence).status)
      .toBe("approved");
  });

  it("fails closed when a provider omits cost and never records an unpriced review", async () => {
    const callModel = vi.fn(async (_env: any, input: { provider?: "gemini" | "openrouter" }) => ({
      ...modelResponse(input.provider!), usage: { input_tokens: 100, output_tokens: 80, cost_usd: null },
    }));
    const recordUsage = vi.fn(async () => ({ recorded: true }));
    await expect(requestEngineeringIndependentReviews(
      {}, patches, "1".repeat(40), ["feature works"], evidence, recordUsage, callModel as any,
    )).rejects.toThrow("engineering_reviewer_cost_unavailable");
    expect(recordUsage).not.toHaveBeenCalled();
  });

  it("fails closed when the lease-bound usage recorder rejects a stale lease", async () => {
    const callModel = vi.fn(async (_env: any, input: { provider?: "gemini" | "openrouter" }) => modelResponse(input.provider!));
    await expect(requestEngineeringIndependentReviews(
      {}, patches, "1".repeat(40), ["feature works"], evidence,
      async () => ({ recorded: false }), callModel as any,
    )).rejects.toThrow("engineering_reviewer_usage_persistence_failed");
  });

  it("fails closed when usage persistence fails", async () => {
    const callModel = vi.fn(async (_env: any, input: { provider?: "gemini" | "openrouter" }) => modelResponse(input.provider!));
    await expect(requestEngineeringIndependentReviews(
      {}, patches, "1".repeat(40), ["feature works"], evidence,
      async () => { throw new Error("db failure"); }, callModel as any,
    )).rejects.toThrow("engineering_reviewer_usage_persistence_failed");
  });

  it("fails closed when either provider is unavailable", async () => {
    const callModel = vi.fn(async (_env: any, input: { provider?: "gemini" | "openrouter" }) => {
      if (input.provider === "openrouter") throw new Error("private provider error");
      return modelResponse("gemini");
    });
    await expect(requestEngineeringIndependentReviews(
      {}, patches, "1".repeat(40), ["feature works", "tests pass"], evidence, async () => ({ recorded: true }), callModel as any,
    )).rejects.toThrow("engineering_independent_reviewer_unavailable");
  });

  it("rejects malformed JSON and unexpected reviewer fields", async () => {
    const malformed = vi.fn(async (_env: any, input: { provider?: "gemini" | "openrouter" }) =>
      modelResponse(input.provider!, JSON.stringify({ ...validOutput, reviewerId: "model-chosen-id" })));
    await expect(requestEngineeringIndependentReviews(
      {}, patches, "1".repeat(40), ["feature works", "tests pass"], evidence, async () => ({ recorded: true }), malformed as any,
    )).rejects.toThrow("engineering_reviewer_output_schema_invalid");
  });

  it("rejects oversized, malformed, or non-JSON provider output", async () => {
    const nonJson = vi.fn(async (_env: any, input: { provider?: "gemini" | "openrouter" }) =>
      modelResponse(input.provider!, "I approve this patch."));
    await expect(requestEngineeringIndependentReviews(
      {}, patches, "1".repeat(40), ["feature works", "tests pass"], evidence, async () => ({ recorded: true }), nonJson as any,
    )).rejects.toThrow("engineering_reviewer_output_not_json");
    const oversized = vi.fn(async (_env: any, input: { provider?: "gemini" | "openrouter" }) =>
      modelResponse(input.provider!, "x".repeat(24_001)));
    await expect(requestEngineeringIndependentReviews(
      {}, patches, "1".repeat(40), ["feature works", "tests pass"], evidence, async () => ({ recorded: true }), oversized as any,
    )).rejects.toThrow("engineering_reviewer_output_size_invalid");
  });

  it("rejects invalid patches and invalid trusted evidence before calling providers", async () => {
    const callModel = vi.fn();
    await expect(requestEngineeringIndependentReviews(
      {}, [{ path: "apps/api/.env", operation: "add", content: "secret" }],
      "1".repeat(40), ["feature works"], evidence, async () => ({ recorded: true }), callModel as any,
    )).rejects.toThrow();
    await expect(requestEngineeringIndependentReviews(
      {}, patches, "1".repeat(40), ["feature works"], [], callModel as any,
    )).rejects.toThrow("engineering_reviewer_trusted_evidence_invalid");
    await expect(requestEngineeringIndependentReviews(
      {}, patches, "1".repeat(40), [" "], evidence, async () => ({ recorded: true }), callModel as any,
    )).rejects.toThrow("engineering_reviewer_acceptance_criteria_invalid");
    await expect(requestEngineeringIndependentReviews(
      {}, patches, "1".repeat(40), ["feature works"], [
        { ...evidence[0], command: "npm test" + String.fromCharCode(10) + "--force" },
      ], callModel as any,
    )).rejects.toThrow("engineering_reviewer_trusted_evidence_invalid");
    await expect(requestEngineeringIndependentReviews(
      {}, patches, "1".repeat(40), ["feature works"], [...evidence, evidence[0]], callModel as any,
    )).rejects.toThrow("engineering_reviewer_trusted_evidence_invalid");
    expect(callModel).not.toHaveBeenCalled();
  });
});
