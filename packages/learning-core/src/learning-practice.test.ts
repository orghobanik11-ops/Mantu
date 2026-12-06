import { describe, expect, it } from "vitest";
import {
  adjustPracticeDifficulty, buildPracticeFeedback, buildPracticeQueue, buildPracticeSessionSummary,
  buildReflectionPrompt, buildRemediationPlan, calculateLearningWorkload, calculateObjectiveCoverage,
  calculatePracticeScore, calculateSkillTrend, comparePracticeEvaluations, createPracticeAttempt,
  createPracticeEvidence, detectPracticeAnomalies, detectRepeatedPracticeError, estimatePracticeConfidence,
  identifyPracticeGaps, selectNextPracticeAction, summarizePracticeProgress, transitionPracticeAttempt,
  validateCriterionResults, validatePracticeEvaluation, validatePracticeExercise, validatePracticePlan,
  validatePracticeResponse, verifyPracticeEvidenceLink,
} from "./learning-practice";

const exercise = {
  id: "exercise-1", objectiveId: "objective-1", title: "Build a small feature",
  instructions: "Implement the described feature and explain your approach.",
  difficulty: 2 as const, estimatedMinutes: 30, prerequisites: [],
  criteria: [
    { id: "correctness", description: "The solution works", weight: 60, required: true },
    { id: "explanation", description: "The learner explains the approach", weight: 40, required: false },
  ],
};
const results = [
  { criterionId: "correctness", score: 90, evidence: "The test output demonstrates the expected result.", passed: true },
  { criterionId: "explanation", score: 80, evidence: "The learner explains the key decisions.", passed: true },
];
const attempt = {
  id: "attempt-1", ownerId: "owner-1", exerciseId: "exercise-1", state: "assigned" as const,
  attemptNumber: 1, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
};
const review = (evaluatorId: string, providerId: string, score = 86) => ({
  evaluatorId, providerId, modelId: "model-1", results: results.map(r => ({ ...r, score })),
  overallScore: score, majorConcerns: [], limitations: [],
});

describe("Learning Master practical practice and feedback engine", () => {
  it("validates a bounded exercise and 100-point rubric", () => { expect(validatePracticeExercise(exercise).valid).toBe(true); });
  it("rejects invalid rubric totals", () => { expect(validatePracticeExercise({ ...exercise, criteria: exercise.criteria.map(c => ({ ...c, weight: 40 })) }).valid).toBe(false); });
  it("rejects missing identifiers instead of coercing undefined to text", () => { expect(validatePracticeExercise({ ...exercise, id: undefined }).valid).toBe(false); });
  it("rejects self-referential objective prerequisites", () => { expect(validatePracticeExercise({ ...exercise, prerequisites: ["objective-1"] }).valid).toBe(false); });
  it("creates an owner-scoped attempt with a default attempt number", () => {
    expect(createPracticeAttempt({ ...attempt })).toMatchObject({ state: "assigned", attemptNumber: 1 });
  });
  it("rejects an invalid attempt identity", () => { expect(() => createPracticeAttempt({ ...attempt, ownerId: "bad owner" })).toThrow("practice_attempt_invalid"); });
  it("allows only declared practice lifecycle transitions", () => { expect(transitionPracticeAttempt(attempt, "in_progress").state).toBe("in_progress"); });
  it("rejects skipping directly to accepted", () => { expect(() => transitionPracticeAttempt(attempt, "accepted")).toThrow("practice_transition_invalid"); });
  it("validates a response with unique criterion answers", () => {
    expect(validatePracticeResponse({ attemptId: "attempt-1", exerciseId: "exercise-1", answers: [
      { criterionId: "correctness", response: "A sufficiently detailed code response is included here.", artifactType: "code" },
      { criterionId: "explanation", response: "A sufficiently detailed explanation is included here.", artifactType: "text" },
    ] }).valid).toBe(true);
  });
  it("rejects insecure artifact URLs", () => {
    expect(validatePracticeResponse({ attemptId: "attempt-1", exerciseId: "exercise-1", answers: [
      { criterionId: "correctness", response: "http://example.org", artifactType: "url" },
    ] }).reasons).toContain("practice_answer_url_unsafe");
  });
  it("validates complete criterion evidence", () => { expect(validateCriterionResults(exercise, results).valid).toBe(true); });
  it("rejects missing criterion results", () => { expect(validateCriterionResults(exercise, results.slice(0, 1)).valid).toBe(false); });
  it("calculates a weighted rubric score", () => {
    expect(calculatePracticeScore(exercise, results)).toMatchObject({ score: 86, passed: true, requiredCriteriaPassed: true });
  });
  it("does not pass when a required criterion fails", () => {
    expect(calculatePracticeScore(exercise, results.map(r => r.criterionId === "correctness" ? { ...r, passed: false } : r)).passed).toBe(false);
  });
  it("validates evaluator score against the rubric calculation", () => { expect(validatePracticeEvaluation(review("reviewer-1", "provider-a"), exercise).valid).toBe(true); });
  it("rejects evaluator score manipulation", () => { expect(validatePracticeEvaluation({ ...review("reviewer-1", "provider-a"), overallScore: 100 }, exercise).reasons).toContain("practice_score_mismatch"); });
  it("requires independent reviewers and providers", () => {
    expect(comparePracticeEvaluations([review("reviewer-1", "provider-a"), review("reviewer-2", "provider-b")], exercise).agreed).toBe(true);
  });
  it("detects disagreement between independent evaluations", () => {
    expect(comparePracticeEvaluations([review("reviewer-1", "provider-a", 95), review("reviewer-2", "provider-b", 60)], exercise).agreed).toBe(false);
  });
  it("builds bounded actionable feedback", () => {
    expect(buildPracticeFeedback({ score: 87.456, strengths: ["clear"], improvements: ["testing"], nextAction: "Try a new task", confidence: 0.87654 })).toMatchObject({ score: 87.46, confidence: 0.877 });
  });
  it("identifies criteria requiring remediation", () => {
    expect(identifyPracticeGaps(exercise, results.map(r => r.criterionId === "correctness" ? { ...r, score: 50, passed: false } : r))).toEqual(["correctness"]);
  });
  it("builds a time-bounded remediation plan", () => {
    expect(buildRemediationPlan({ exerciseId: "exercise-1", gaps: ["correctness", "explanation"], availableMinutes: 30 }).totalMinutes).toBe(30);
  });
  it("adapts difficulty only after sufficient evidence", () => {
    expect(adjustPracticeDifficulty(2, [95, 92, 96]).difficulty).toBe(3);
    expect(adjustPracticeDifficulty(2, [90, 90]).reason).toBe("need_more_evidence");
  });
  it("detects repeated error categories", () => {
    expect(detectRepeatedPracticeError(["syntax", "syntax", "syntax"].map((code, i) => ({ code, observedAt: `2026-12-0${i + 1}T00:00:00Z` })))).toEqual(["syntax"]);
  });
  it("builds reflection prompts from gaps and low scores", () => {
    expect(buildReflectionPrompt({ score: 45, gaps: ["correctness"], strengths: [] })).toHaveLength(4);
  });
  it("creates verifiable practice evidence with artifact digest", () => {
    expect(createPracticeEvidence({ id: "e1", ownerId: "o1", objectiveId: "obj1", exerciseId: "ex1", attemptId: "a1",
      score: 90, confidence: 0.8, observedAt: "2026-12-01T00:00:00Z", artifactDigest: "a".repeat(64) }).score).toBe(90);
  });
  it("calculates a conservative skill trend", () => { expect(calculateSkillTrend([50, 52, 70, 75]).trend).toBe("improving"); });
  it("keeps confidence low without independent reviews", () => { expect(estimatePracticeConfidence({ reviewCount: 1, providerCount: 1, scoreSpread: 0, evidenceCount: 1 })).toBe(0.25); });
  it("prioritizes overdue practice in the queue", () => {
    expect(buildPracticeQueue([
      { exerciseId: "future", dueAt: "2026-12-10T00:00:00Z", priority: 100 },
      { exerciseId: "overdue", dueAt: "2026-12-01T00:00:00Z", priority: 1 },
    ], new Date("2026-12-06T00:00:00Z"))[0]).toBe("overdue");
  });
  it("validates objective and time budgets for practice plans", () => {
    expect(validatePracticePlan({ objectiveIds: ["o1"], exerciseIds: ["e1"], totalMinutes: 90, dailyMinutes: 30 })).toMatchObject({ valid: true, estimatedDays: 3 });
  });
  it("summarizes accepted practice progress transparently", () => {
    expect(summarizePracticeProgress([{ state: "accepted", score: 90 }, { state: "needs_revision", score: 60 }])).toMatchObject({ accepted: 1, needsRevision: 1, averageScore: 75, completionPercent: 50 });
  });
  it("selects a safe next action based on practice state", () => {
    expect(selectNextPracticeAction({ state: "needs_revision", attemptsRemaining: 2 }).action).toBe("revise");
  });
  it("flags repeated identical artifacts without claiming misconduct", () => {
    expect(detectPracticeAnomalies({ attemptCount: 3, submissionCount: 3, identicalDigestCount: 3, elapsedSeconds: 100 })).toContain("repeated_identical_artifact");
  });
  it("builds a learner-facing practice session summary", () => {
    expect(buildPracticeSessionSummary({ exerciseId: "ex1", attemptNumber: 1, score: 80, gaps: ["g1"], strengths: ["clear reasoning"], nextAction: "Review" }).score).toBe(80);
  });
  it("calculates total workload and difficulty", () => {
    expect(calculateLearningWorkload({ exercises: [{ estimatedMinutes: 20, difficulty: 2 }, { estimatedMinutes: 40, difficulty: 4 }], maxMinutes: 70 })).toMatchObject({ totalMinutes: 60, withinBudget: true, averageDifficulty: 3 });
  });
  it("binds practice evidence to the same owner and exercise", () => {
    expect(verifyPracticeEvidenceLink({ ownerId: "o1", attemptOwnerId: "o1", exerciseId: "ex1", attemptExerciseId: "ex1", digest: "a".repeat(64) })).toBe(true);
    expect(verifyPracticeEvidenceLink({ ownerId: "o1", attemptOwnerId: "o2", exerciseId: "ex1", attemptExerciseId: "ex1", digest: "a".repeat(64) })).toBe(false);
  });
  it("measures coverage across curriculum objectives", () => {
    expect(calculateObjectiveCoverage([exercise], ["objective-1", "objective-2"])).toMatchObject({ covered: ["objective-1"], uncovered: ["objective-2"], coveragePercent: 50 });
  });
});
