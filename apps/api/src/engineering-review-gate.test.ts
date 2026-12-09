import { describe, expect, it } from "vitest";
import { computeEngineeringPatchSha256, evaluateEngineeringIndependentReview } from "./engineering-review-gate.js";

const patchSha = "a".repeat(64);
const testEvidence = [{
  runId: "ci-run-123",
  command: "npm test --workspace @mantu/api",
  exitCode: 0,
  evidenceSha256: "b".repeat(64),
}];
const reviewA = {
  reviewerId: "reviewer-gemini-1",
  provider: "gemini",
  modelId: "gemini-review",
  requestId: "request-gemini",
  verdict: "approve",
  acceptanceCriteriaCovered: true,
  patchSha256: patchSha,
  testEvidence,
  findings: [],
  unsupportedClaims: [],
};
const reviewB = {
  ...reviewA,
  reviewerId: "reviewer-openrouter-1",
  provider: "openrouter",
  modelId: "independent-review-model",
  requestId: "request-openrouter",
};

describe("fail-closed engineering independent review gate", () => {
  it("computes a deterministic digest for the validated patch set", async () => {
    const first = [
      { path: "apps/api/src/worker.ts", operation: "update", content: "export const safe = true;" },
      { path: "docs/worker.md", operation: "add", content: "# Worker" },
    ];
    const reordered = [...first].reverse();
    await expect(computeEngineeringPatchSha256(first)).resolves.toMatch(/^[a-f0-9]{64}$/);
    await expect(computeEngineeringPatchSha256(first)).resolves.toBe(await computeEngineeringPatchSha256(reordered));
    await expect(computeEngineeringPatchSha256(first, "1".repeat(40)))
      .resolves.not.toBe(await computeEngineeringPatchSha256(first, "2".repeat(40)));
    await expect(computeEngineeringPatchSha256([
      { ...first[0], content: "export const safe = false;" },
      first[1],
    ])).resolves.not.toBe(await computeEngineeringPatchSha256(first));
  });

  it("refuses to hash patches that violate repository write policy", async () => {
    await expect(computeEngineeringPatchSha256([
      { path: "apps/api/.env", operation: "add", content: "secret" },
    ])).rejects.toThrow("engineering_patch_path_invalid");
  });

  it("approves only two independent reviewers with matching patch and passing evidence", () => {
    expect(evaluateEngineeringIndependentReview([reviewA, reviewB], patchSha, testEvidence)).toEqual({
      status: "approved",
      reasons: [],
      reviewers: 2,
      evidenceCount: 2,
    });
  });

  it("blocks a single reviewer or an arbitrary number of reviewers", () => {
    expect(evaluateEngineeringIndependentReview([reviewA], patchSha, testEvidence).status).toBe("blocked");
    expect(evaluateEngineeringIndependentReview([reviewA, reviewB, reviewA], patchSha, testEvidence).status).toBe("blocked");
  });

  it("blocks duplicate reviewer identities or providers", () => {
    expect(evaluateEngineeringIndependentReview([reviewA, { ...reviewB, reviewerId: reviewA.reviewerId }], patchSha, testEvidence).reasons)
      .toContain("reviewers_not_independent");
    expect(evaluateEngineeringIndependentReview([reviewA, { ...reviewB, provider: "gemini" }], patchSha, testEvidence).reasons)
      .toContain("reviewers_not_independent");
  });

  it("requires distinct provider request IDs", () => {
    expect(evaluateEngineeringIndependentReview([
      reviewA,
      { ...reviewB, requestId: reviewA.requestId },
    ], patchSha, testEvidence).reasons).toContain("reviewers_not_independent");
  });

  it("requires distinct model IDs and rejects unexpected review fields", () => {
    expect(evaluateEngineeringIndependentReview([
      reviewA,
      { ...reviewB, modelId: reviewA.modelId },
    ], patchSha, testEvidence).reasons).toContain("reviewers_not_independent");
    expect(evaluateEngineeringIndependentReview([
      reviewA,
      { ...reviewB, internalPrompt: "untrusted extra data" },
    ], patchSha, testEvidence).status).toBe("blocked");
  });

  it("blocks reviews against a different patch digest", () => {
    const result = evaluateEngineeringIndependentReview(
      [reviewA, { ...reviewB, patchSha256: "c".repeat(64) }],
      patchSha,
      testEvidence,
    );
    expect(result.status).toBe("blocked");
    expect(result.reasons).toContain("review_patch_digest_mismatch");
  });

  it("requires both reviewers to confirm acceptance criteria and test evidence", () => {
    const result = evaluateEngineeringIndependentReview([
      reviewA,
      { ...reviewB, acceptanceCriteriaCovered: false, testEvidence: [] },
    ], patchSha, testEvidence);
    expect(result.status).toBe("blocked");
    expect(result.reasons).toContain("acceptance_criteria_not_covered");
    expect(result.reasons).toContain("test_evidence_missing");
  });

  it("blocks failed or malformed test evidence", () => {
    const result = evaluateEngineeringIndependentReview([
      reviewA,
      { ...reviewB, testEvidence: [{ ...testEvidence[0], exitCode: 1 }] },
    ], patchSha, testEvidence);
    expect(result.status).toBe("blocked");
    expect(result.reasons).toContain("test_evidence_missing_or_untrusted");
  });

  it("blocks any major/critical findings and unsupported claims", () => {
    const result = evaluateEngineeringIndependentReview([
      { ...reviewA, findings: [{ severity: "critical", resolved: true, summary: "Unsafe path write" }] },
      { ...reviewB, unsupportedClaims: ["Tests were run but no test log exists"] },
    ], patchSha, testEvidence);
    expect(result.status).toBe("blocked");
    expect(result.reasons).toContain("major_or_critical_findings_present");
    expect(result.reasons).toContain("unsupported_claims_present");
  });

  it("requires reviewer approval and treats revise/block as non-approval", () => {
    const revise = evaluateEngineeringIndependentReview([reviewA, { ...reviewB, verdict: "revise" }], patchSha, testEvidence);
    expect(revise.status).toBe("revision_required");
    const block = evaluateEngineeringIndependentReview([reviewA, { ...reviewB, verdict: "block" }], patchSha, testEvidence);
    expect(block.status).toBe("blocked");
  });

  it("does not trust evidence invented by reviewers", () => {
    const forged = [{ ...testEvidence[0], evidenceSha256: "c".repeat(64) }];
    const result = evaluateEngineeringIndependentReview([
      { ...reviewA, testEvidence: forged },
      { ...reviewB, testEvidence: forged },
    ], patchSha, testEvidence);
    expect(result.status).toBe("blocked");
    expect(result.reasons).toContain("test_evidence_missing_or_untrusted");
  });

  it("requires reviewers to cover every trusted test result", () => {
    const secondEvidence = {
      runId: "ci-run-lint",
      command: "npm run lint --workspace @mantu/api",
      exitCode: 0,
      evidenceSha256: "d".repeat(64),
    };
    const allEvidence = [...testEvidence, secondEvidence];
    const result = evaluateEngineeringIndependentReview([reviewA, reviewB], patchSha, allEvidence);
    expect(result.status).toBe("blocked");
    expect(result.reasons).toContain("test_evidence_incomplete");
  });

  it("blocks when trusted runner evidence is absent", () => {
    const result = evaluateEngineeringIndependentReview([reviewA, reviewB], patchSha, []);
    expect(result.status).toBe("blocked");
    expect(result.reasons).toContain("trusted_test_evidence_missing_or_invalid");
  });

  it("rejects an invalid expected patch digest", () => {
    expect(evaluateEngineeringIndependentReview([reviewA, reviewB], "bad", testEvidence).status).toBe("blocked");
  });
});
