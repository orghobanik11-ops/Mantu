import { describe, expect, it } from "vitest";
import { parseWorkflowReview, WORKFLOW_REVIEWER_SYSTEM_PROMPT } from "./workflow-review.js";

describe("parseWorkflowReview", () => {
  it("requires the exact structured JSON decision contract", () => {
    expect(WORKFLOW_REVIEWER_SYSTEM_PROMPT).toContain("Return ONLY one valid JSON object");
    expect(WORKFLOW_REVIEWER_SYSTEM_PROMPT).toContain("decision, final_answer, concerns, unverified_claims");
    expect(WORKFLOW_REVIEWER_SYSTEM_PROMPT).toContain("needs_attention");
    expect(WORKFLOW_REVIEWER_SYSTEM_PROMPT).toContain("[role: task_name]");
    expect(WORKFLOW_REVIEWER_SYSTEM_PROMPT).toContain("Do not reveal private reasoning");
  });
  it("parses an approval with bounded concerns and unverified claims", () => {
    expect(parseWorkflowReview(JSON.stringify({
      decision: "approved", final_answer: "Final answer", concerns: [], unverified_claims: ["Claim not independently verified"],
    }), "draft")).toEqual({
      decision: "approved", finalAnswer: "Final answer", concerns: [], unverifiedClaims: ["Claim not independently verified"],
    });
  });

  it("parses a valid JSON reviewer contract wrapped in Markdown code fences", () => {
    const fenced = [
      "```json",
      "{",
      '  "decision": "revised",',
      '  "final_answer": "Corrected answer",',
      '  "concerns": ["One detail needed clarification"],',
      '  "unverified_claims": []',
      "}",
      "```",
    ].join("\n");
    const parsed = parseWorkflowReview(fenced, "draft");
    expect(parsed).toEqual({
      decision: "revised",
      finalAnswer: "Corrected answer",
      concerns: ["One detail needed clarification"],
      unverifiedClaims: [],
    });
  });

  it("preserves needs_attention instead of treating an incomplete review as approval", () => {
    const parsed = parseWorkflowReview(JSON.stringify({
      decision: "needs_attention",
      final_answer: "The draft needs manual verification before it can be relied on.",
      concerns: ["A required source is missing"],
      unverified_claims: ["The reported deployment status"],
    }), "draft");
    expect(parsed).toEqual({
      decision: "needs_attention",
      finalAnswer: "The draft needs manual verification before it can be relied on.",
      concerns: ["A required source is missing"],
      unverifiedClaims: ["The reported deployment status"],
    });
    expect(parsed.decision).not.toBe("approved");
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
