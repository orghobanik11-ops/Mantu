import { describe, expect, it } from "vitest";
import {
  buildSkillExecutionContext, buildSkillRollbackPlan, canPublishKnowledge,
  consumeSkillStep, nextSkillVersion, transitionPracticalRun,
  validateKnowledgePublication, validatePracticalRun, validateSkillArtifact,
  validateSkillPackage, verifySkillPackage,
} from "./skill-publication";

const manifest = {
  id: "basic-skill", version: "1.0.0", title: "Basic skill", description: "A verified skill package.",
  objectives: ["explain basics"], prerequisites: [], artifactIds: ["artifact-1"],
  evidenceIds: ["evidence-1"], license: "MIT", provenance: ["https://example.org/docs"],
};
const checks = [
  { id: "build", passed: true, evidenceIds: ["e1"], detail: "Build passed" },
  { id: "tests", passed: true, evidenceIds: ["e2"], detail: "Tests passed" },
  { id: "review", passed: true, evidenceIds: ["e3"], detail: "Independent review passed" },
];
const run = {
  id: "run-1", ownerId: "owner-1", challengeId: "challenge-1", state: "draft" as const,
  attempt: 0, maxAttempts: 3, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
};

describe("Learning Master practical skills and publication gates", () => {
  it("validates a practical run record", () => { expect(validatePracticalRun(run).valid).toBe(true); });
  it("rejects invalid practical run owner identity", () => { expect(validatePracticalRun({ ...run, ownerId: "bad id" }).valid).toBe(false); });
  it("transitions practical work through allowed states", () => { expect(transitionPracticalRun(run, "ready").state).toBe("ready"); });
  it("rejects skipping practical execution states", () => { expect(() => transitionPracticalRun(run, "verified")).toThrow("practical_run_transition_invalid"); });
  it("increments bounded retry attempt after rejection", () => {
    const rejected = { ...run, state: "rejected" as const };
    expect(transitionPracticalRun(rejected, "ready").attempt).toBe(1);
  });
  it("rejects retry beyond maximum attempts", () => {
    expect(() => transitionPracticalRun({ ...run, state: "failed", attempt: 3 }, "ready")).toThrow("practical_run_attempts_exhausted");
  });
  it("validates a content-addressed text artifact", () => {
    expect(validateSkillArtifact({ id: "a1", ownerId: "o1", skillId: "s1", version: 1, artifactType: "text", locator: "library://artifact/a1", digest: "a".repeat(64), createdAt: "2026-12-01T00:00:00Z" }).valid).toBe(true);
  });
  it("rejects non-HTTPS skill artifact URLs", () => {
    expect(validateSkillArtifact({ id: "a1", ownerId: "o1", skillId: "s1", version: 1, artifactType: "url", locator: "http://example.org", digest: "a".repeat(64), createdAt: "2026-12-01T00:00:00Z" }).reasons).toContain("skill_artifact_url_unsafe");
  });
  it("rejects repository artifacts without commit identity", () => {
    expect(validateSkillArtifact({ id: "a1", ownerId: "o1", skillId: "s1", version: 1, artifactType: "repository_commit", locator: "main", digest: "a".repeat(64), createdAt: "2026-12-01T00:00:00Z" }).valid).toBe(false);
  });
  it("validates a versioned skill manifest", () => { expect(validateSkillPackage(manifest).valid).toBe(true); });
  it("rejects unlicensed skill packages", () => { expect(validateSkillPackage({ ...manifest, license: "unknown" }).reasons).toContain("skill_license_unverified"); });
  it("rejects duplicate skill objective declarations", () => { expect(validateSkillPackage({ ...manifest, objectives: ["same", "same"] }).valid).toBe(false); });
  it("rejects self-dependent skill manifests", () => { expect(validateSkillPackage({ ...manifest, prerequisites: ["basic-skill"] }).valid).toBe(false); });
  it("verifies all acceptance checks against trusted evidence", () => {
    expect(verifySkillPackage(manifest, checks, ["e1", "e2", "e3"]).passed).toBe(true);
  });
  it("blocks passing checks without trusted evidence", () => {
    expect(verifySkillPackage(manifest, checks, ["e1"]).blockers).toContain("skill_check_missing_trusted_evidence");
  });
  it("blocks any failed acceptance criterion", () => {
    expect(verifySkillPackage(manifest, checks.map((c, i) => i ? c : { ...c, passed: false }), ["e1", "e2", "e3"]).passed).toBe(false);
  });
  it("requires corroboration, practical evidence, human review and license clearance to publish", () => {
    expect(canPublishKnowledge({ ownerId: "o1", candidateId: "c1", verification: "tested", confidence: 0.95,
      evidenceIds: ["e1", "e2"], reviewerIds: ["human-1", "human-2"], hasPracticalEvidence: true,
      hasHumanReview: true, hasLicenseClearance: true }).allowed).toBe(true);
  });
  it("blocks knowledge publication without a human review", () => {
    expect(canPublishKnowledge({ ownerId: "o1", candidateId: "c1", verification: "tested", confidence: 0.95,
      evidenceIds: ["e1", "e2"], reviewerIds: ["human-1", "human-2"], hasPracticalEvidence: true,
      hasHumanReview: false, hasLicenseClearance: true }).reasons).toContain("publication_human_review_missing");
  });
  it("blocks publication with a single reviewer", () => {
    expect(canPublishKnowledge({ ownerId: "o1", candidateId: "c1", verification: "tested", confidence: 0.95,
      evidenceIds: ["e1", "e2"], reviewerIds: ["human-1"], hasPracticalEvidence: true,
      hasHumanReview: true, hasLicenseClearance: true }).allowed).toBe(false);
  });
  it("validates published knowledge records require independent reviewers", () => {
    expect(validateKnowledgePublication({ id: "p1", ownerId: "o1", candidateId: "c1", version: 1,
      status: "published", evidenceIds: ["e1"], reviewerIds: ["r1", "r2"], createdAt: "2026-12-01T00:00:00Z" }).valid).toBe(true);
  });
  it("rejects published records with insufficient reviewers", () => {
    expect(validateKnowledgePublication({ id: "p1", ownerId: "o1", candidateId: "c1", version: 1,
      status: "published", evidenceIds: ["e1"], reviewerIds: ["r1"], createdAt: "2026-12-01T00:00:00Z" }).valid).toBe(false);
  });
  it("increments semantic version for compatible skill evolution", () => { expect(nextSkillVersion("1.2.3", false)).toBe("1.3.0"); });
  it("increments major version for breaking skill changes", () => { expect(nextSkillVersion("1.2.3", true)).toBe("2.0.0"); });
  it("allows rollback only after active runs drain", () => {
    expect(buildSkillRollbackPlan("2.0.0", "1.3.0", 0).allowed).toBe(true);
    expect(buildSkillRollbackPlan("2.0.0", "1.3.0", 2).requiresDrain).toBe(true);
  });
  it("builds owner-scoped bounded skill execution context", () => {
    expect(buildSkillExecutionContext({ ownerId: "o1", runId: "r1", skillId: "s1", skillVersion: "1.0.0",
      allowedArtifactIds: ["a1"], maxSteps: 4, deadlineAt: "2027-01-01T00:00:00Z" }).remainingSteps).toBe(4);
  });
  it("rejects invalid skill execution budget", () => {
    expect(() => buildSkillExecutionContext({ ownerId: "o1", runId: "r1", skillId: "s1", skillVersion: "1.0.0",
      allowedArtifactIds: [], maxSteps: 101, deadlineAt: "2027-01-01T00:00:00Z" })).toThrow("skill_execution_context_invalid");
  });
  it("consumes execution steps until exhausted", () => {
    const context = buildSkillExecutionContext({ ownerId: "o1", runId: "r1", skillId: "s1", skillVersion: "1.0.0",
      allowedArtifactIds: [], maxSteps: 1, deadlineAt: "2027-01-01T00:00:00Z" });
    expect(consumeSkillStep(context, new Date("2026-12-01T00:00:00Z")).remainingSteps).toBe(0);
    expect(() => consumeSkillStep({ ...context, remainingSteps: 0 }, new Date("2026-12-01T00:00:00Z"))).toThrow("skill_execution_budget_exhausted");
  });
  it("rejects expired skill execution context", () => {
    const context = buildSkillExecutionContext({ ownerId: "o1", runId: "r1", skillId: "s1", skillVersion: "1.0.0",
      allowedArtifactIds: [], maxSteps: 1, deadlineAt: "2026-12-01T00:00:00Z" });
    expect(() => consumeSkillStep(context, new Date("2026-12-02T00:00:00Z"))).toThrow("skill_execution_budget_exhausted");
  });
});
