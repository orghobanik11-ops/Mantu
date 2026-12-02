export type LearningJobStatus = "queued" | "claimed" | "collecting" | "verifying" | "assessing" | "published" | "rejected" | "failed";
export type EvidenceKind = "documentation" | "research" | "repository" | "educational_media" | "teacher_model" | "practical_test";
export type VerificationStatus = "unverified" | "corroborated" | "tested" | "rejected";

export type EvidenceSource = {
  id: string;
  kind: EvidenceKind;
  uri?: string;
  title: string;
  publisher?: string;
  retrievedAt: string;
  license?: string;
  contentHash?: string;
};

export type KnowledgeCandidate = {
  id: string;
  topic: string;
  claim: string;
  explanation: string;
  sources: EvidenceSource[];
  verification: VerificationStatus;
  confidence: number;
  reviewedAt?: string;
};

export type DebatePosition = {
  participant: string;
  claim: string;
  evidenceSourceIds: string[];
  uncertainty: string[];
};

export type LearningJob = {
  id: string;
  topic: string;
  status: LearningJobStatus;
  attempts: number;
  checkpoint?: string;
  idempotencyKey: string;
};

const transitions: Record<LearningJobStatus, LearningJobStatus[]> = {
  queued: ["claimed", "failed"],
  claimed: ["collecting", "queued", "failed"],
  collecting: ["verifying", "queued", "failed"],
  verifying: ["assessing", "queued", "failed"],
  assessing: ["published", "rejected", "queued", "failed"],
  published: [],
  rejected: [],
  failed: ["queued"],
};

export function canTransitionJob(from: LearningJobStatus, to: LearningJobStatus): boolean {
  return transitions[from].includes(to);
}

export function transitionLearningJob(job: LearningJob, next: LearningJobStatus, checkpoint?: string): LearningJob {
  if (!canTransitionJob(job.status, next)) {
    throw new Error(`Invalid learning job transition: ${job.status} -> ${next}`);
  }
  return {
    ...job,
    status: next,
    attempts: next === "queued" && job.status !== "queued" ? job.attempts + 1 : job.attempts,
    ...(checkpoint ? { checkpoint } : {}),
  };
}

export function validateKnowledgeCandidate(candidate: KnowledgeCandidate): { accepted: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!candidate.topic.trim()) reasons.push("missing_topic");
  if (!candidate.claim.trim()) reasons.push("missing_claim");
  if (!candidate.explanation.trim()) reasons.push("missing_explanation");
  if (candidate.sources.length === 0) reasons.push("missing_provenance");
  if (!Number.isFinite(candidate.confidence) || candidate.confidence < 0 || candidate.confidence > 1) {
    reasons.push("confidence_out_of_range");
  }
  if (candidate.verification === "unverified" || candidate.verification === "rejected") {
    reasons.push("not_verified");
  }
  if (candidate.verification === "corroborated" && candidate.sources.length < 2) {
    reasons.push("needs_independent_corroboration");
  }
  if (candidate.verification === "tested" && !candidate.sources.some(source => source.kind === "practical_test")) {
    reasons.push("tested_claim_requires_test_evidence");
  }
  if (candidate.sources.some(source => !source.title.trim() || !source.retrievedAt.trim())) {
    reasons.push("incomplete_source_metadata");
  }
  return { accepted: reasons.length === 0, reasons };
}

export function summarizeDebate(positions: DebatePosition[]) {
  const evidenceIds = new Set(positions.flatMap(position => position.evidenceSourceIds));
  const unsupported = positions.filter(position => position.evidenceSourceIds.length === 0).map(position => position.participant);
  const uncertainties = [...new Set(positions.flatMap(position => position.uncertainty))];
  return {
    participantCount: positions.length,
    distinctEvidenceCount: evidenceIds.size,
    unsupportedParticipants: unsupported,
    unresolvedUncertainties: uncertainties,
    requiresHumanReview: positions.length > 1 && (unsupported.length > 0 || uncertainties.length > 0),
  };
}
