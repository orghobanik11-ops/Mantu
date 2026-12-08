export type WorkflowReviewDecision = "approved" | "revised" | "needs_attention" | "unstructured";
export type WorkflowReview = {
  decision: WorkflowReviewDecision;
  finalAnswer: string;
  concerns: string[];
  unverifiedClaims: string[];
};

function boundedStringList(value: unknown, maximum: number): string[] | null {
  if (!Array.isArray(value) || value.length > maximum
    || value.some(item => typeof item !== "string" || item.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(item))) return null;
  return value.map(item => (item as string).trim()).filter(Boolean);
}

/** Parses a bounded reviewer contract without exposing or storing private reasoning. */
export function parseWorkflowReview(content: string, fallbackDraft: string): WorkflowReview {
  if (typeof content !== "string" || content.length > 24_000) {
    return {
      decision: "unstructured",
      finalAnswer: fallbackDraft,
      concerns: ["Reviewer response was empty or exceeded the allowed size; manual validation is required."],
      unverifiedClaims: [],
    };
  }
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    const decisions = new Set(["approved", "revised", "needs_attention"]);
    const concerns = boundedStringList(parsed.concerns, 12);
    const unverifiedClaims = boundedStringList(parsed.unverified_claims, 12);
    if (!decisions.has(String(parsed.decision)) || typeof parsed.final_answer !== "string"
      || !parsed.final_answer.trim() || parsed.final_answer.length > 16_000
      || !concerns || !unverifiedClaims) throw new Error("review_contract_invalid");
    return {
      decision: parsed.decision as WorkflowReviewDecision,
      finalAnswer: parsed.final_answer.trim(),
      concerns,
      unverifiedClaims,
    };
  } catch {
    return {
      decision: "unstructured",
      finalAnswer: content.trim() || fallbackDraft,
      concerns: ["Reviewer did not return the required structured decision; treat its validation as incomplete."],
      unverifiedClaims: [],
    };
  }
}
