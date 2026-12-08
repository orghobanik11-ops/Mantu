import { describe, expect, it } from "vitest";
import {
  buildAssessmentBlueprint, buildLearningFeedback, calculateCurriculumProgress,
  calculateObjectiveMastery, compareMasterySnapshots, detectLearningStagnation,
  nextLearningAction, normalizeLearningEvidence, prerequisitesSatisfied,
  requireHumanReviewForMastery, updateSpacedReview, validateAssessmentItemQuality,
  validateCurriculumGraph, validateLearningPlanBudget,
} from "./learning-progression";

const curriculum = [
  { id: "basics", title: "Basics", objective: "Know terms", prerequisites: [], level: 0, estimatedMinutes: 20, tags: ["intro"] },
  { id: "practice", title: "Practice", objective: "Apply terms", prerequisites: ["basics"], level: 1, estimatedMinutes: 30, tags: ["apply"] },
];
const evidence = (id: string, score = 95, reviewer: "system" | "teacher" | "human" = "human", kind: "quiz" | "practical" | "explanation" | "review" = "practical") => ({
  id, objectiveId: "basics", kind, score, reliability: 1, observedAt: "2026-12-01T00:00:00.000Z", reviewer,
});

describe("Learning Master adaptive progression", () => {
  it("validates a curriculum and returns prerequisite-first order", () => {
    expect(validateCurriculumGraph(curriculum)).toMatchObject({ valid: true, topologicalOrder: ["basics", "practice"] });
  });
  it("rejects duplicate curriculum IDs", () => {
    expect(validateCurriculumGraph([curriculum[0], { ...curriculum[1], id: "BASICS" }]).errors).toContain("curriculum_node_id_invalid");
  });
  it("rejects missing prerequisites", () => {
    expect(validateCurriculumGraph([{ ...curriculum[1], prerequisites: ["missing"] }]).errors).toContain("curriculum_prerequisite_missing");
  });
  it("rejects curriculum cycles", () => {
    const cycle = [{ ...curriculum[0], prerequisites: ["practice"] }, curriculum[1]];
    expect(validateCurriculumGraph(cycle).errors).toContain("curriculum_cycle_detected");
  });
  it("rejects unsafe objective text", () => {
    expect(validateCurriculumGraph([{ ...curriculum[0], objective: "bad\u0000text" }]).valid).toBe(false);
  });
  it("normalizes valid evidence timestamps and objective IDs", () => {
    expect(normalizeLearningEvidence(evidence("ev-1"))).toMatchObject({ objectiveId: "basics", observedAt: "2026-12-01T00:00:00.000Z" });
  });
  it("rejects invalid evidence scores", () => {
    expect(() => normalizeLearningEvidence({ ...evidence("ev"), score: 101 })).toThrow("learning_evidence_invalid");
  });
  it("ignores duplicate evidence IDs", () => {
    const result = calculateObjectiveMastery("basics", [evidence("same"), evidence("same", 10)], new Date("2026-12-06T00:00:00Z"));
    expect(result.evidenceCount).toBe(1);
    expect(result.score).toBe(95);
  });
  it("does not mark a learner mastered from a single high score", () => {
    expect(calculateObjectiveMastery("basics", [evidence("one")]).status).toBe("developing");
  });
  it("requires multiple reliable evidence items for mastery", () => {
    const items = Array.from({ length: 5 }, (_, i) => evidence(`ev-${i}`));
    expect(calculateObjectiveMastery("basics", items, new Date("2026-12-06T00:00:00Z")).status).toBe("mastered");
  });
  it("marks old evidence stale", () => {
    expect(calculateObjectiveMastery("basics", [evidence("old")], new Date("2027-12-01T00:00:00Z"), 180).status).toBe("stale");
  });
  it("requires mastered prerequisite confidence", () => {
    const state = { basics: { objectiveId: "basics", score: 95, confidence: 0.8, evidenceCount: 5, lastObservedAt: null, status: "mastered" as const } };
    expect(prerequisitesSatisfied(curriculum[1], state)).toBe(true);
    expect(prerequisitesSatisfied(curriculum[1], { basics: { ...state.basics, confidence: 0.2 } })).toBe(false);
  });
  it("starts with the first prerequisite-ready objective", () => {
    expect(nextLearningAction(curriculum, {}, new Date("2026-12-06T00:00:00Z"))).toMatchObject({ type: "learn", objectiveId: "basics" });
  });
  it("schedules overdue retrieval before new content", () => {
    const state = { basics: { objectiveId: "basics", score: 90, confidence: 0.8, evidenceCount: 4, lastObservedAt: null, status: "mastered" as const, reviewDueAt: "2026-12-05T00:00:00Z" } };
    expect(nextLearningAction(curriculum, state, new Date("2026-12-06T00:00:00Z"))?.type).toBe("review");
  });
  it("routes low scores to remediation", () => {
    const state = { basics: { objectiveId: "basics", score: 40, confidence: 0.5, evidenceCount: 2, lastObservedAt: null, status: "developing" as const } };
    expect(nextLearningAction([curriculum[0]], state)?.type).toBe("remediate");
  });
  it("resets spaced repetition after a failed recall", () => {
    const schedule = updateSpacedReview({ dueAt: "2026-12-01T00:00:00Z", intervalDays: 20, ease: 2.5, repetitions: 4 }, 1, new Date("2026-12-06T00:00:00Z"));
    expect(schedule).toMatchObject({ intervalDays: 1, repetitions: 0 });
  });
  it("increases interval after successful recall", () => {
    expect(updateSpacedReview(null, 5, new Date("2026-12-06T00:00:00Z")).intervalDays).toBe(1);
  });
  it("rejects invalid recall quality", () => {
    expect(() => updateSpacedReview(null, 8)).toThrow("review_quality_invalid");
  });
  it("sanitizes and bounds learner feedback", () => {
    expect(buildLearningFeedback({ score: 89.456, strengths: [" clear "], gaps: [" gap "], nextStep: " Practice " })).toEqual({
      score: 89.46, strengths: ["clear"], gaps: ["gap"], nextStep: "Practice",
    });
  });
  it("rejects control characters in feedback", () => {
    expect(() => buildLearningFeedback({ score: 80, strengths: ["bad\u0000"], gaps: [], nextStep: "next" })).toThrow("learning_feedback_invalid");
  });
  it("compares mastery snapshots with conservative thresholds", () => {
    expect(compareMasterySnapshots(
      { objectiveId: "x", score: 60, confidence: 0.5, evidenceCount: 2, lastObservedAt: null, status: "developing" },
      { objectiveId: "x", score: 65, confidence: 0.7, evidenceCount: 3, lastObservedAt: null, status: "provisional" },
    )).toMatchObject({ delta: 5, improved: true, regressed: false });
  });
  it("requires human and practical evidence for a mastery claim", () => {
    const state = calculateObjectiveMastery("basics", Array.from({ length: 5 }, (_, i) => evidence(`e-${i}`)));
    expect(requireHumanReviewForMastery(state, [evidence("one")])).toBe(true);
    expect(requireHumanReviewForMastery(state, Array.from({ length: 5 }, (_, i) => evidence(`h-${i}`)))).toBe(false);
  });
  it("allocates an assessment blueprint across all objectives", () => {
    expect(buildAssessmentBlueprint({ objectives: ["a", "b", "c"], questionCount: 8, minimumPerObjective: 2, passThreshold: 80 })).toEqual({ a: 3, b: 3, c: 2 });
  });
  it("rejects assessment blueprints that omit objectives", () => {
    expect(() => buildAssessmentBlueprint({ objectives: ["a", "b"], questionCount: 1, minimumPerObjective: 1, passThreshold: 80 })).toThrow("assessment_blueprint_invalid");
  });
  it("checks assessment item quality and objective mapping", () => {
    expect(validateAssessmentItemQuality({ prompt: "Question?", options: ["A", "B"], correctOptionIndex: 0, explanation: "Because.", objectiveId: "basics", difficulty: 3 }).valid).toBe(true);
  });
  it("detects stagnant learning without declaring inability", () => {
    expect(detectLearningStagnation([70, 70.5, 71, 71].map((score, i) => ({ score, observedAt: `2026-12-0${i + 1}T00:00:00Z` })))).toBe(true);
  });
  it("calculates transparent curriculum completion", () => {
    const state = { basics: { objectiveId: "basics", score: 95, confidence: 0.8, evidenceCount: 5, lastObservedAt: null, status: "mastered" as const } };
    expect(calculateCurriculumProgress(curriculum, state)).toMatchObject({ total: 2, mastered: 1, remaining: 1, percentMastered: 50 });
  });
  it("enforces bounded learning-plan budgets", () => {
    expect(validateLearningPlanBudget({ objectives: 5, totalMinutes: 60 })).toBe(true);
    expect(validateLearningPlanBudget({ objectives: 50, totalMinutes: 60 })).toBe(false);
  });
});
