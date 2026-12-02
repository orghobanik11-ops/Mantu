import { describe, expect, it } from "vitest";
import { canTransitionJob, summarizeDebate, transitionLearningJob, validateKnowledgeCandidate, type LearningJob } from "./index";

describe("learning job lifecycle", () => {
  const job: LearningJob = { id: "job-1", topic: "testing", status: "queued", attempts: 0, idempotencyKey: "topic:testing:v1" };
  it("allows resumable forward progress", () => {
    expect(canTransitionJob("queued", "claimed")).toBe(true);
    expect(transitionLearningJob(job, "claimed", "worker-lease").checkpoint).toBe("worker-lease");
  });
  it("rejects skipping verification and publication", () => {
    expect(canTransitionJob("collecting", "published")).toBe(false);
    expect(() => transitionLearningJob({ ...job, status: "collecting" }, "published")).toThrow(/Invalid learning job transition/);
  });
  it("increments attempts only when requeued after a failure stage", () => {
    expect(transitionLearningJob({ ...job, status: "failed" }, "queued").attempts).toBe(1);
  });
});

describe("knowledge verification gates", () => {
  const source = (id: string) => ({ id, kind: "documentation" as const, title: "Official docs", retrievedAt: "2026-12-02T00:00:00Z" });
  it("does not accept unverified teacher output", () => {
    const result = validateKnowledgeCandidate({ id: "k1", topic: "typescript", claim: "claim", explanation: "why", sources: [source("s1")], verification: "unverified", confidence: 0.9 });
    expect(result.accepted).toBe(false);
    expect(result.reasons).toContain("not_verified");
  });
  it("requires independent evidence for corroborated knowledge", () => {
    const result = validateKnowledgeCandidate({ id: "k1", topic: "typescript", claim: "claim", explanation: "why", sources: [source("s1")], verification: "corroborated", confidence: 0.8 });
    expect(result.reasons).toContain("needs_independent_corroboration");
  });
  it("requires practical evidence for tested knowledge", () => {
    const result = validateKnowledgeCandidate({ id: "k1", topic: "typescript", claim: "claim", explanation: "why", sources: [source("s1")], verification: "tested", confidence: 0.8 });
    expect(result.reasons).toContain("tested_claim_requires_test_evidence");
  });
  it("accepts corroborated knowledge with provenance", () => {
    const result = validateKnowledgeCandidate({ id: "k1", topic: "typescript", claim: "claim", explanation: "why", sources: [source("s1"), source("s2")], verification: "corroborated", confidence: 0.8 });
    expect(result.accepted).toBe(true);
  });
});

describe("debate evaluation", () => {
  it("tracks evidence and unresolved uncertainty instead of declaring a winner", () => {
    const summary = summarizeDebate([
      { participant: "Mantu", claim: "A", evidenceSourceIds: ["s1"], uncertainty: ["version-specific"] },
      { participant: "Teacher", claim: "B", evidenceSourceIds: [], uncertainty: [] },
    ]);
    expect(summary.distinctEvidenceCount).toBe(1);
    expect(summary.unsupportedParticipants).toEqual(["Teacher"]);
    expect(summary.requiresHumanReview).toBe(true);
  });
});
