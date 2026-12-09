export type PracticalRunState = "draft" | "ready" | "running" | "submitted" | "reviewing" | "verified" | "rejected" | "failed";
export type PracticalRun = {
  id: string; ownerId: string; challengeId: string; state: PracticalRunState;
  attempt: number; maxAttempts: number; createdAt: string; updatedAt: string;
};
export type SkillArtifact = {
  id: string; ownerId: string; skillId: string; version: number;
  artifactType: "text" | "code" | "url" | "repository_commit";
  locator: string; digest: string; createdAt: string;
};
export type SkillPackageManifest = {
  id: string; version: string; title: string; description: string;
  objectives: string[]; prerequisites: string[]; artifactIds: string[];
  evidenceIds: string[]; license: string; provenance: string[];
};
export type SkillVerification = {
  skillId: string; version: string; passed: boolean; score: number;
  checks: Array<{ id: string; passed: boolean; evidenceIds: string[]; detail: string }>;
  blockers: string[];
};
export type KnowledgePublication = {
  id: string; ownerId: string; candidateId: string; version: number;
  status: "pending" | "published" | "withdrawn" | "superseded";
  evidenceIds: string[]; reviewerIds: string[]; createdAt: string;
};
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const HASH = /^[a-f0-9]{64}$/i;
const CONTROL = /[\u0000-\u001f\u007f]/;
const text = (v: unknown, max: number) => typeof v === "string" && !!v.trim() && v.length <= max && !CONTROL.test(v);

export function validatePracticalRun(input: unknown): { valid: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, reasons: ["practical_run_invalid"] };
  const run = input as PracticalRun;
  if (!ID.test(run.id) || !ID.test(run.ownerId) || !ID.test(run.challengeId)) reasons.push("practical_run_identity_invalid");
  if (!["draft", "ready", "running", "submitted", "reviewing", "verified", "rejected", "failed"].includes(run.state)) reasons.push("practical_run_state_invalid");
  if (!Number.isInteger(run.attempt) || !Number.isInteger(run.maxAttempts) || run.maxAttempts < 1 || run.maxAttempts > 10 || run.attempt < 0 || run.attempt > run.maxAttempts) reasons.push("practical_run_attempt_invalid");
  if (!Number.isFinite(Date.parse(run.createdAt)) || !Number.isFinite(Date.parse(run.updatedAt)) || Date.parse(run.updatedAt) < Date.parse(run.createdAt)) reasons.push("practical_run_timestamp_invalid");
  return { valid: !reasons.length, reasons };
}

const transitions: Record<PracticalRunState, PracticalRunState[]> = {
  draft: ["ready", "failed"], ready: ["running", "failed"], running: ["submitted", "failed"],
  submitted: ["reviewing", "failed"], reviewing: ["verified", "rejected", "failed"],
  verified: [], rejected: ["ready"], failed: ["ready"],
};
export function transitionPracticalRun(run: PracticalRun, next: PracticalRunState, now = new Date()): PracticalRun {
  if (!validatePracticalRun(run).valid || !(now instanceof Date) || !Number.isFinite(now.getTime()) ||
    !transitions[run.state]?.includes(next)) throw new Error("practical_run_transition_invalid");
  const attempt = next === "ready" && (run.state === "rejected" || run.state === "failed") ? run.attempt + 1 : run.attempt;
  if (attempt > run.maxAttempts) throw new Error("practical_run_attempts_exhausted");
  return { ...run, state: next, attempt, updatedAt: now.toISOString() };
}

export function validateSkillArtifact(input: unknown): { valid: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, reasons: ["skill_artifact_invalid"] };
  const item = input as SkillArtifact;
  if (!ID.test(item.id) || !ID.test(item.ownerId) || !ID.test(item.skillId)) reasons.push("skill_artifact_identity_invalid");
  if (!Number.isInteger(item.version) || item.version < 1 || item.version > 100_000) reasons.push("skill_artifact_version_invalid");
  if (!["text", "code", "url", "repository_commit"].includes(item.artifactType)) reasons.push("skill_artifact_type_invalid");
  if (!text(item.locator, 2_000) || /[\u0000-\u001f\u007f]/.test(item.locator)) reasons.push("skill_artifact_locator_invalid");
  if (!HASH.test(item.digest)) reasons.push("skill_artifact_digest_invalid");
  if (!Number.isFinite(Date.parse(item.createdAt))) reasons.push("skill_artifact_timestamp_invalid");
  if (item.artifactType === "url") {
    try { const url = new URL(item.locator); if (url.protocol !== "https:" || url.username || url.password || url.port) reasons.push("skill_artifact_url_unsafe"); }
    catch { reasons.push("skill_artifact_url_unsafe"); }
  }
  if (item.artifactType === "repository_commit" && !/^[a-f0-9]{40,64}$/i.test(item.locator)) reasons.push("skill_artifact_commit_invalid");
  return { valid: !reasons.length, reasons };
}

export function validateSkillPackage(input: unknown): { valid: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, reasons: ["skill_manifest_invalid"] };
  const item = input as SkillPackageManifest;
  if (!ID.test(item.id) || !/^\d+\.\d+\.\d+$/.test(item.version)) reasons.push("skill_manifest_identity_invalid");
  if (!text(item.title, 180) || !text(item.description, 1200)) reasons.push("skill_manifest_metadata_invalid");
  const lists: Array<[unknown, number, string]> = [
    [item.objectives, 30, "skill_objectives_invalid"], [item.prerequisites, 30, "skill_prerequisites_invalid"],
    [item.artifactIds, 100, "skill_artifacts_invalid"], [item.evidenceIds, 100, "skill_evidence_invalid"],
    [item.provenance, 30, "skill_provenance_invalid"],
  ];
  for (const [value, max, code] of lists) {
    if (!Array.isArray(value) || value.length < (code === "skill_objectives_invalid" ? 1 : 0) || value.length > max ||
      value.some(v => !text(v, 300))) reasons.push(code);
    else if (new Set((value as string[]).map(v => v.trim().toLowerCase())).size !== value.length) reasons.push(code);
  }
  if (!text(item.license, 100) || /^(unknown|none|unlicensed)$/i.test(item.license)) reasons.push("skill_license_unverified");
  if (Array.isArray(item.prerequisites) && item.prerequisites.includes(item.id)) reasons.push("skill_self_dependency");
  return { valid: !reasons.length, reasons: [...new Set(reasons)] };
}

/** Verification is evidence-based; a score alone cannot publish a skill. */
export function verifySkillPackage(
  manifest: SkillPackageManifest,
  checks: SkillVerification["checks"],
  trustedEvidenceIds: string[],
  threshold = 85,
): SkillVerification {
  const reasons = validateSkillPackage(manifest).reasons;
  if (!Array.isArray(checks) || checks.length < 3 || checks.length > 20 ||
    checks.some(check => !check || !ID.test(check.id) || typeof check.passed !== "boolean" ||
      !Array.isArray(check.evidenceIds) || check.evidenceIds.length > 30 ||
      check.evidenceIds.some(id => !text(id, 160)) || !text(check.detail, 500)) ||
    new Set(checks.map(check => check.id)).size !== checks.length) reasons.push("skill_checks_invalid");
  if (!Array.isArray(trustedEvidenceIds) || trustedEvidenceIds.length > 200) reasons.push("trusted_evidence_invalid");
  if (!Number.isFinite(threshold) || threshold < 50 || threshold > 100) reasons.push("skill_threshold_invalid");
  const trusted = new Set(Array.isArray(trustedEvidenceIds) ? trustedEvidenceIds : []);
  const safeChecks = Array.isArray(checks) ? checks : [];
  const unsupported = safeChecks.some(check => !check || !Array.isArray(check.evidenceIds) ||
    !check.evidenceIds.length || check.evidenceIds.some(id => !trusted.has(id)));
  if (unsupported) reasons.push("skill_check_missing_trusted_evidence");
  const passedCount = safeChecks.filter(check => check?.passed === true).length;
  const score = safeChecks.length ? Math.round(passedCount / safeChecks.length * 10000) / 100 : 0;
  if (passedCount !== safeChecks.length) reasons.push("skill_acceptance_check_failed");
  if (score < threshold) reasons.push("skill_score_below_threshold");
  const blockers = [...new Set(reasons)];
  return { skillId: manifest?.id ?? "invalid", version: manifest?.version ?? "0.0.0", passed: blockers.length === 0, score, checks: safeChecks, blockers };
}

export function canPublishKnowledge(input: {
  ownerId: string; candidateId: string; verification: "unverified" | "corroborated" | "tested" | "rejected";
  confidence: number; evidenceIds: string[]; reviewerIds: string[]; hasPracticalEvidence: boolean;
  hasHumanReview: boolean; hasLicenseClearance: boolean;
}): { allowed: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!input || !ID.test(input.ownerId) || !ID.test(input.candidateId)) reasons.push("publication_identity_invalid");
  if (!input || !["corroborated", "tested"].includes(input.verification)) reasons.push("publication_not_verified");
  if (!input || !Number.isFinite(input.confidence) || input.confidence < 0.85 || input.confidence > 1) reasons.push("publication_confidence_insufficient");
  if (!input || !Array.isArray(input.evidenceIds) || input.evidenceIds.length < 2 || input.evidenceIds.length > 20 ||
    new Set(input.evidenceIds).size !== input.evidenceIds.length || input.evidenceIds.some(id => !text(id, 160))) reasons.push("publication_evidence_insufficient");
  if (!input || !Array.isArray(input.reviewerIds) || input.reviewerIds.length < 2 || input.reviewerIds.length > 10 ||
    new Set(input.reviewerIds).size !== input.reviewerIds.length || input.reviewerIds.some(id => !ID.test(id))) reasons.push("publication_reviewers_not_independent");
  if (!input?.hasPracticalEvidence) reasons.push("publication_practical_evidence_missing");
  if (!input?.hasHumanReview) reasons.push("publication_human_review_missing");
  if (!input?.hasLicenseClearance) reasons.push("publication_license_not_cleared");
  return { allowed: reasons.length === 0, reasons };
}

export function validateKnowledgePublication(input: unknown): { valid: boolean; reasons: string[] } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, reasons: ["publication_record_invalid"] };
  const item = input as KnowledgePublication;
  const reasons: string[] = [];
  if (!ID.test(item.id) || !ID.test(item.ownerId) || !ID.test(item.candidateId)) reasons.push("publication_identity_invalid");
  if (!Number.isInteger(item.version) || item.version < 1) reasons.push("publication_version_invalid");
  if (!["pending", "published", "withdrawn", "superseded"].includes(item.status)) reasons.push("publication_status_invalid");
  if (!Array.isArray(item.evidenceIds) || item.evidenceIds.length < 1 || item.evidenceIds.length > 20 ||
    item.evidenceIds.some(id => !text(id, 160)) || new Set(item.evidenceIds).size !== item.evidenceIds.length) reasons.push("publication_evidence_invalid");
  if (!Array.isArray(item.reviewerIds) || item.reviewerIds.length > 10 ||
    item.reviewerIds.some(id => !ID.test(id)) || new Set(item.reviewerIds).size !== item.reviewerIds.length) reasons.push("publication_reviewers_invalid");
  if (!Number.isFinite(Date.parse(item.createdAt))) reasons.push("publication_timestamp_invalid");
  if (item.status === "published" && item.reviewerIds.length < 2) reasons.push("published_without_independent_review");
  return { valid: !reasons.length, reasons };
}

export function nextSkillVersion(previous: string, breaking: boolean): string {
  if (typeof previous !== "string" || !/^\d+\.\d+\.\d+$/.test(previous)) throw new Error("skill_version_invalid");
  const [major, minor, patch] = previous.split(".").map(Number);
  if (breaking) return `${major + 1}.0.0`;
  return `${major}.${minor + 1}.0`;
}

export function buildSkillRollbackPlan(current: string, previous: string, activeRuns: number): {
  allowed: boolean; targetVersion: string; requiresDrain: boolean; reason: string;
} {
  if (![current, previous].every(value => typeof value === "string" && /^\d+\.\d+\.\d+$/.test(value)) ||
    !Number.isInteger(activeRuns) || activeRuns < 0 || activeRuns > 10_000 || current === previous) throw new Error("skill_rollback_input_invalid");
  return { allowed: activeRuns === 0, targetVersion: previous, requiresDrain: activeRuns > 0,
    reason: activeRuns > 0 ? "wait_for_active_runs_to_drain" : "rollback_target_ready_for_owner_approval" };
}

export function buildSkillExecutionContext(input: {
  ownerId: string; runId: string; skillId: string; skillVersion: string;
  allowedArtifactIds: string[]; maxSteps: number; deadlineAt: string;
}): { ownerId: string; runId: string; skillId: string; skillVersion: string; allowedArtifactIds: string[]; remainingSteps: number; deadlineAt: string } {
  if (!input || !ID.test(input.ownerId) || !ID.test(input.runId) || !ID.test(input.skillId) ||
    !/^\d+\.\d+\.\d+$/.test(input.skillVersion) || !Array.isArray(input.allowedArtifactIds) ||
    input.allowedArtifactIds.length > 100 || input.allowedArtifactIds.some(id => !ID.test(id)) ||
    new Set(input.allowedArtifactIds).size !== input.allowedArtifactIds.length ||
    !Number.isInteger(input.maxSteps) || input.maxSteps < 1 || input.maxSteps > 100 ||
    !Number.isFinite(Date.parse(input.deadlineAt))) throw new Error("skill_execution_context_invalid");
  return { ownerId: input.ownerId, runId: input.runId, skillId: input.skillId, skillVersion: input.skillVersion,
    allowedArtifactIds: [...input.allowedArtifactIds], remainingSteps: input.maxSteps, deadlineAt: new Date(input.deadlineAt).toISOString() };
}

export function consumeSkillStep(context: ReturnType<typeof buildSkillExecutionContext>, now = new Date()) {
  if (!context || !Number.isInteger(context.remainingSteps) || context.remainingSteps < 0 ||
    !(now instanceof Date) || !Number.isFinite(now.getTime()) || Date.parse(context.deadlineAt) <= now.getTime()) {
    throw new Error("skill_execution_budget_exhausted");
  }
  if (context.remainingSteps === 0) throw new Error("skill_execution_budget_exhausted");
  return { ...context, remainingSteps: context.remainingSteps - 1 };
}
