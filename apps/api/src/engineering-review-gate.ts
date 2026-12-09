import { validateEngineeringPatchSet } from "./engineering-patch-policy.js";

export type EngineeringReviewerProvider = "gemini" | "xai" | "openrouter";
export type EngineeringReviewVerdict = "approve" | "revise" | "block";
export type EngineeringFindingSeverity = "info" | "low" | "major" | "critical";

export type EngineeringReviewEvidence = {
  runId: string;
  command: string;
  exitCode: number;
  evidenceSha256: string;
};

export type EngineeringReviewFinding = {
  severity: EngineeringFindingSeverity;
  resolved: boolean;
  summary: string;
};

export type EngineeringIndependentReview = {
  reviewerId: string;
  provider: EngineeringReviewerProvider;
  modelId: string;
  requestId: string;
  verdict: EngineeringReviewVerdict;
  acceptanceCriteriaCovered: boolean;
  patchSha256: string;
  testEvidence: readonly EngineeringReviewEvidence[];
  findings: readonly EngineeringReviewFinding[];
  unsupportedClaims: readonly string[];
};

export type EngineeringReviewDecision = {
  status: "approved" | "revision_required" | "blocked";
  reasons: string[];
  reviewers: number;
  evidenceCount: number;
};

const SHA256 = /^[a-f0-9]{64}$/i;
const REVIEW_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

/** Computes a deterministic digest over the exact validated patch set being reviewed. */
export async function computeEngineeringPatchSha256(patches: unknown, baseHeadSha?: string): Promise<string> {
  if (baseHeadSha !== undefined && !/^[a-f0-9]{40}$/i.test(baseHeadSha)) {
    throw new Error("engineering_review_base_head_invalid");
  }
  const validated = validateEngineeringPatchSet(patches)
    .map((patch) => ({
      path: patch.path,
      operation: patch.operation,
      content: patch.content ?? null,
    }))
    .sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const canonical = JSON.stringify({ baseHeadSha: baseHeadSha?.toLowerCase() ?? null, patches: validated });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Fail-closed independent review gate. Model verdicts are not trusted alone:
 * approval requires two distinct providers, identical patch digests, complete
 * acceptance coverage, successful hashed test evidence, and no unresolved
 * major/critical findings or unsupported claims.
 */
export function evaluateEngineeringIndependentReview(
  value: unknown,
  expectedPatchSha256: string,
  trustedTestEvidence: readonly EngineeringReviewEvidence[],
): EngineeringReviewDecision {
  const reasons: string[] = [];
  if (!SHA256.test(expectedPatchSha256)) {
    return { status: "blocked", reasons: ["expected_patch_digest_invalid"], reviewers: 0, evidenceCount: 0 };
  }
  if (!Array.isArray(trustedTestEvidence) || trustedTestEvidence.length === 0
    || !trustedTestEvidence.every((item) => isRecord(item)
      && typeof item.runId === "string" && REVIEW_ID.test(item.runId)
      && typeof item.command === "string" && item.command.trim().length > 0 && item.command.length <= 500
      && !/[\u0000-\u001f\u007f]/.test(item.command)
      && item.exitCode === 0
      && typeof item.evidenceSha256 === "string" && SHA256.test(item.evidenceSha256))) {
    return { status: "blocked", reasons: ["trusted_test_evidence_missing_or_invalid"], reviewers: 0, evidenceCount: 0 };
  }
  if (!Array.isArray(value) || value.length !== 2) {
    return { status: "blocked", reasons: ["exactly_two_independent_reviews_required"], reviewers: 0, evidenceCount: 0 };
  }

  const trustedEvidenceKeys = new Set(trustedTestEvidence.map((item) =>
    JSON.stringify([item.runId, item.command, item.exitCode, item.evidenceSha256.toLowerCase()])));
  if (trustedEvidenceKeys.size !== trustedTestEvidence.length) {
    return { status: "blocked", reasons: ["trusted_test_evidence_duplicate"], reviewers: 0, evidenceCount: 0 };
  }
  const reviews: EngineeringIndependentReview[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate)
      || Object.keys(candidate).some((key) => ![
        "reviewerId", "provider", "modelId", "requestId", "verdict", "acceptanceCriteriaCovered",
        "patchSha256", "testEvidence", "findings", "unsupportedClaims",
      ].includes(key))
      || typeof candidate.reviewerId !== "string" || !REVIEW_ID.test(candidate.reviewerId)
      || (candidate.provider !== "gemini" && candidate.provider !== "xai" && candidate.provider !== "openrouter")
      || typeof candidate.modelId !== "string" || !candidate.modelId.trim() || candidate.modelId.length > 160
      || /[\u0000-\u001f\u007f]/.test(candidate.modelId)
      || typeof candidate.requestId !== "string" || !candidate.requestId.trim() || candidate.requestId.length > 200
      || /[\u0000-\u001f\u007f]/.test(candidate.requestId)
      || (candidate.verdict !== "approve" && candidate.verdict !== "revise" && candidate.verdict !== "block")
      || typeof candidate.acceptanceCriteriaCovered !== "boolean"
      || typeof candidate.patchSha256 !== "string" || !SHA256.test(candidate.patchSha256)
      || !Array.isArray(candidate.testEvidence) || candidate.testEvidence.length > 50
      || !Array.isArray(candidate.findings) || candidate.findings.length > 50
      || !Array.isArray(candidate.unsupportedClaims) || candidate.unsupportedClaims.length > 50) {
      return { status: "blocked", reasons: ["review_record_invalid"], reviewers: reviews.length, evidenceCount: 0 };
    }
    if (!candidate.testEvidence.every((item) => isRecord(item)
      && typeof item.runId === "string" && REVIEW_ID.test(item.runId)
      && typeof item.command === "string" && item.command.trim().length > 0 && item.command.length <= 500
      && !/[\u0000-\u001f\u007f]/.test(item.command)
      && item.exitCode === 0
      && typeof item.evidenceSha256 === "string" && SHA256.test(item.evidenceSha256)
      && trustedEvidenceKeys.has(JSON.stringify([item.runId, item.command, item.exitCode, item.evidenceSha256.toLowerCase()])))) {
      reasons.push("test_evidence_missing_or_untrusted");
    }
    if (!candidate.findings.every((item) => isRecord(item)
      && (item.severity === "info" || item.severity === "low" || item.severity === "major" || item.severity === "critical")
      && typeof item.resolved === "boolean"
      && typeof item.summary === "string" && item.summary.trim().length > 0 && item.summary.length <= 1000)) {
      return { status: "blocked", reasons: ["review_findings_invalid"], reviewers: reviews.length, evidenceCount: 0 };
    }
    if (!candidate.unsupportedClaims.every((claim) => typeof claim === "string" && claim.trim().length > 0 && claim.length <= 500)) {
      return { status: "blocked", reasons: ["unsupported_claim_record_invalid"], reviewers: reviews.length, evidenceCount: 0 };
    }
    reviews.push(candidate as unknown as EngineeringIndependentReview);
  }

  if (new Set(reviews.map((review) => review.reviewerId)).size !== 2
    || new Set(reviews.map((review) => review.provider)).size !== 2
    || new Set(reviews.map((review) => review.modelId.trim().toLowerCase())).size !== 2
    || new Set(reviews.map((review) => review.requestId)).size !== 2) {
    reasons.push("reviewers_not_independent");
  }
  if (reviews.some((review) => review.patchSha256.toLowerCase() !== expectedPatchSha256.toLowerCase())) {
    reasons.push("review_patch_digest_mismatch");
  }
  if (reviews.some((review) => review.verdict === "block")) reasons.push("reviewer_blocked");
  if (reviews.some((review) => review.verdict === "revise")) reasons.push("revision_requested");
  if (reviews.some((review) => !review.acceptanceCriteriaCovered)) reasons.push("acceptance_criteria_not_covered");
  if (reviews.some((review) => review.testEvidence.length === 0)) reasons.push("test_evidence_missing");
  if (reviews.some((review) => {
    const cited = new Set(review.testEvidence.map((item) =>
      JSON.stringify([item.runId, item.command, item.exitCode, item.evidenceSha256.toLowerCase()])));
    return cited.size !== trustedEvidenceKeys.size
      || [...trustedEvidenceKeys].some((evidenceKey) => !cited.has(evidenceKey));
  })) reasons.push("test_evidence_incomplete");
  if (reviews.some((review) => review.unsupportedClaims.length > 0)) reasons.push("unsupported_claims_present");
  if (reviews.some((review) => review.findings.some((finding) =>
    finding.severity === "major" || finding.severity === "critical"))) {
    reasons.push("major_or_critical_findings_present");
  }

  const evidenceCount = reviews.reduce((sum, review) => sum + review.testEvidence.length, 0);
  const uniqueReasons = [...new Set(reasons)];
  if (uniqueReasons.length > 0) {
    const blocked = uniqueReasons.some((reason) => [
      "reviewers_not_independent",
      "review_patch_digest_mismatch",
      "reviewer_blocked",
      "unsupported_claims_present",
      "major_or_critical_findings_present",
      "test_evidence_missing_or_untrusted",
      "test_evidence_missing",
      "test_evidence_incomplete",
    ].includes(reason));
    return {
      status: blocked ? "blocked" : "revision_required",
      reasons: uniqueReasons,
      reviewers: reviews.length,
      evidenceCount,
    };
  }
  return { status: "approved", reasons: [], reviewers: 2, evidenceCount };
}
