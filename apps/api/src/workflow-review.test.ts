import { describe, expect, it } from "vitest";
import { parseWorkflowReview } from "./workflow-review.js";

describe("parseWorkflowReview", () => {
  it("parses an approval with bounded concerns and unverified claims", () => {
    expect(parseWorkflowReview(JSON.stringify({
      decision: "approved", final_answer: "Final answer", concerns: [], unverified_claims: ["Claim not independently verified"],
    }), "draft")).toEqual({
      decision: "approved", finalAnswer: "Final answer", concerns: [], unverifiedClaims: ["Claim not independently verified"],
    });
  });

  it("preserves a revision decision and corrected final answer", () => {
    const parsed = parseWorkflowReview(JSON.stringify({
      decision: "revised", final_answer: "Corrected answer", concerns: ["Missing one requirement"], unverified_claims: [],
    }), "draft");
    expect(parsed.decision).toBe("revised");
    expect(parsed.finalAnswer).toBe("Corrected answer");
  });

  it("fails closed to unstructured when the review contract is malformed", () => {
    const parsed = parseWorkflowReview("not-json", "safe draft");
    expect(parsed.decision).toBe("unstructured");
    expect(parsed.finalAnswer).toBe("not-json");
    expect(parsed.concerns.length).toBeGreaterThan(0);
  });
});
