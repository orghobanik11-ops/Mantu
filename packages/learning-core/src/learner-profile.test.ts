import { describe, expect, it } from "vitest";
import {
  applyLearningFeedback, buildLearningSessionPlan, buildLearnerSnapshot, calculateLearningReadiness,
  canUseLearnerPersonalization, createLearnerProfile, deriveLearnerSignals, isLearnerProfileStale,
  recommendLearningActions, redactLearnerProfile, summarizeLearnerProgress, updateLearnerProfile,
  validateLearnerGoals, validateLearnerPreference, validateLearnerProfile, validateLearnerSignals,
  validateLearnerSnapshot, validateLearningAction, validateLearningFeedback,
} from "./learner-profile";
import type { LearnerProfile, LearnerSignal } from "./learner-profile";
import type { ObjectiveMastery } from "./learning-progression";

const now = new Date("2026-12-06T12:00:00.000Z");
const preference = { language: "bn" as const, explanationStyle: "step_by_step" as const, sessionMinutes: 30, difficultyPreference: "balanced" as const, accessibilityNotes: "Use readable examples" };
const profileInput = { profileId: "profile-1", ownerId: "owner-1", preferences: preference, goals: [{ id: "goal-1", objectiveId: "algebra", priority: 5 as const, targetDate: "2027-01-01T00:00:00.000Z" }], personalizationConsent: true, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-05T00:00:00.000Z" };
const profile = (): LearnerProfile => createLearnerProfile(profileInput);
const mastery: ObjectiveMastery[] = [
  { objectiveId: "algebra", score: 55, confidence: 0.8, evidenceCount: 3, lastObservedAt: "2026-12-05T00:00:00.000Z", status: "developing" },
  { objectiveId: "geometry", score: 94, confidence: 0.9, evidenceCount: 5, lastObservedAt: "2026-12-05T00:00:00.000Z", status: "mastered" },
  { objectiveId: "statistics", score: 82, confidence: 0.6, evidenceCount: 2, lastObservedAt: "2026-01-01T00:00:00.000Z", status: "stale" },
];
const signals: LearnerSignal[] = [
  { objectiveId: "algebra", kind: "gap", confidence: 0.8, sourceEvidenceIds: ["ev-1"], observedAt: now.toISOString() },
  { objectiveId: "geometry", kind: "strength", confidence: 0.9, sourceEvidenceIds: ["ev-2"], observedAt: now.toISOString() },
  { objectiveId: "statistics", kind: "stale", confidence: 0.6, sourceEvidenceIds: ["ev-3"], observedAt: now.toISOString() },
];

describe("learner profile and personalization contracts", () => {
  it("accepts bounded preferences", () => expect(validateLearnerPreference(preference).valid).toBe(true));
  it("rejects invalid session lengths and control characters", () => expect(validateLearnerPreference({ ...preference, sessionMinutes: 0, accessibilityNotes: "x\u0000" }).valid).toBe(false));
  it("validates bounded unique goals", () => expect(validateLearnerGoals(profileInput.goals).valid).toBe(true));
  it("rejects duplicate goal identifiers", () => expect(validateLearnerGoals([{ id: "g", objectiveId: "a", priority: 1 }, { id: "G", objectiveId: "b", priority: 2 }]).valid).toBe(false));
  it("creates a version-one owner-scoped profile", () => expect(profile().version).toBe(1));
  it("rejects malformed profile timestamps", () => expect(validateLearnerProfile({ ...profileInput, version: 1, updatedAt: "bad" }).valid).toBe(false));
  it("rejects a stale optimistic update", () => expect(() => updateLearnerProfile(profile(), { personalizationConsent: false }, 0, now)).toThrow("learner_profile_version_conflict"));
  it("increments profile version on valid update", () => expect(updateLearnerProfile(profile(), { personalizationConsent: false }, 1, now).version).toBe(2));
  it("rejects unknown profile patch keys", () => expect(() => updateLearnerProfile(profile(), { ownerId: "other" } as never, 1, now)).toThrow("learner_profile_patch_invalid"));
  it("validates evidence-backed signals", () => expect(validateLearnerSignals(signals).valid).toBe(true));
  it("rejects duplicate signal kind for an objective", () => expect(validateLearnerSignals([signals[0], signals[0]]).valid).toBe(false));
  it("derives a gap signal from low mastery", () => {
    const derived = deriveLearnerSignals([mastery[0]], { algebra: ["ev-1"] }, now);
    expect(derived[0].kind).toBe("gap");
  });
  it("does not derive signals without evidence references", () => expect(deriveLearnerSignals([mastery[0]], {}, now)).toHaveLength(0));
  it("builds a consent-aware snapshot", () => expect(buildLearnerSnapshot(profile(), mastery, signals, now).signals).toHaveLength(3));
  it("omits personalization signals when consent is disabled", () => {
    const p = updateLearnerProfile(profile(), { personalizationConsent: false }, 1, now);
    expect(buildLearnerSnapshot(p, mastery, signals, now).signals).toHaveLength(0);
  });
  it("rejects cross-owner snapshot access", () => expect(validateLearnerSnapshot(buildLearnerSnapshot(profile(), mastery, signals, now), "other-owner").valid).toBe(false));
  it("ranks gap remediation above strength reinforcement", () => {
    const ranked = recommendLearningActions(buildLearnerSnapshot(profile(), mastery, signals, now), 30, now);
    expect(ranked[0].action).toBe("remediate");
  });
  it("does not personalize without consent", () => {
    const p = updateLearnerProfile(profile(), { personalizationConsent: false }, 1, now);
    expect(recommendLearningActions(buildLearnerSnapshot(p, mastery, signals, now), 30, now)).toHaveLength(0);
  });
  it("builds a bounded session plan", () => {
    const ranked = recommendLearningActions(buildLearnerSnapshot(profile(), mastery, signals, now), 30, now);
    const plan = buildLearningSessionPlan(ranked, 25);
    expect(plan.totalMinutes).toBeLessThanOrEqual(25);
    expect(plan.deferredObjectiveIds.length).toBeGreaterThan(0);
  });
  it("rejects malformed session-plan recommendations", () => expect(() => buildLearningSessionPlan([{ ...signals[0], action: "gap" } as never], 30)).toThrow("learner_recommendation_invalid"));
  it("validates feedback events", () => expect(validateLearningFeedback({ id: "f1", ownerId: "owner-1", objectiveId: "algebra", kind: "too_hard", createdAt: now.toISOString() }).valid).toBe(true));
  it("applies feedback only with consent", () => expect(applyLearningFeedback(preference, { kind: "too_hard" }, false).difficultyPreference).toBe("balanced"));
  it("adapts preference from explicit feedback with consent", () => expect(applyLearningFeedback(preference, { kind: "too_hard" }, true).difficultyPreference).toBe("gentle"));
  it("detects stale profiles", () => expect(isLearnerProfileStale(profile(), new Date("2027-06-01T00:00:00Z"), 90)).toBe(true));
  it("redacts owner identity and accessibility notes in exports", () => {
    const safe = redactLearnerProfile(profile());
    expect(safe.ownerId).toBe("[redacted]");
    expect("accessibilityNotes" in safe.preferences).toBe(false);
  });
  it("requires owner match and explicit consent", () => expect(canUseLearnerPersonalization(profile(), "other-owner")).toBe(false));
  it("calculates required-objective readiness", () => expect(calculateLearningReadiness(mastery, ["geometry"]).ready).toBe(true));
  it("blocks readiness for stale or missing objectives", () => expect(calculateLearningReadiness(mastery, ["statistics", "missing"]).ready).toBe(false));
  it("summarizes learner progress without certification claims", () => expect(summarizeLearnerProgress(mastery)).toEqual({ objectiveCount: 3, mastered: 1, developing: 1, stale: 1, averageScore: 77 }));
  it("restricts actions to curriculum allowlists", () => expect(validateLearningAction({ type: "practice", objectiveId: "unknown", reason: "test" }, ["algebra"])).toBe(false));

  it("rejects malformed mastery records inside snapshots", () => {
    const snapshot = buildLearnerSnapshot(profile(), mastery, signals, now);
    expect(validateLearnerSnapshot({ ...snapshot, mastery: [{ objectiveId: "algebra", score: 900 }] }, "owner-1").valid).toBe(false);
  });
  it("rejects duplicate active goal identifiers in snapshots", () => {
    const snapshot = buildLearnerSnapshot(profile(), mastery, signals, now);
    expect(validateLearnerSnapshot({ ...snapshot, activeGoalIds: ["goal-1", "GOAL-1"] }, "owner-1").valid).toBe(false);
  });
});
