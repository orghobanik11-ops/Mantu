import type { ObjectiveMastery, LearningAction } from "./learning-progression";

export type LearnerPreference = {
  language: "bn" | "en" | "mixed";
  explanationStyle: "step_by_step" | "examples_first" | "concise" | "socratic";
  sessionMinutes: number;
  difficultyPreference: "gentle" | "balanced" | "challenging";
  accessibilityNotes?: string;
};
export type LearnerGoal = { id: string; objectiveId: string; priority: 1 | 2 | 3 | 4 | 5; targetDate?: string };
export type LearnerProfile = {
  profileId: string; ownerId: string; version: number;
  preferences: LearnerPreference; goals: LearnerGoal[];
  personalizationConsent: boolean; createdAt: string; updatedAt: string;
};
export type LearnerSignal = {
  objectiveId: string; kind: "strength" | "gap" | "stale" | "interest";
  confidence: number; sourceEvidenceIds: string[]; observedAt: string;
};
export type LearnerSnapshot = {
  ownerId: string; profileVersion: number; generatedAt: string;
  mastery: ObjectiveMastery[]; signals: LearnerSignal[];
  activeGoalIds: string[]; personalizationEnabled: boolean;
};
export type LearningRecommendation = {
  action: "learn" | "practice" | "review" | "remediate";
  objectiveId: string; priority: number; reason: string;
  estimatedMinutes: number; evidenceIds: string[];
};
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const CONTROL = /[\u0000-\u001f\u007f]/;
const validId = (v: unknown): v is string => typeof v === "string" && ID.test(v);
const validDate = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));
const clean = (v: unknown, max: number): v is string => typeof v === "string" && !!v.trim() && v.length <= max && !CONTROL.test(v);
const unique = (values: string[]) => new Set(values.map(v => v.toLowerCase())).size === values.length;
const validMastery = (m: unknown): m is ObjectiveMastery => {
  if (!m || typeof m !== "object" || Array.isArray(m)) return false;
  const item = m as ObjectiveMastery;
  return validId(item.objectiveId) && Number.isFinite(item.score) && item.score >= 0 && item.score <= 100 &&
    Number.isFinite(item.confidence) && item.confidence >= 0 && item.confidence <= 1 &&
    Number.isSafeInteger(item.evidenceCount) && item.evidenceCount >= 0 &&
    (item.lastObservedAt === null || validDate(item.lastObservedAt)) &&
    ["not_started", "developing", "provisional", "mastered", "stale"].includes(item.status) &&
    (item.reviewDueAt === undefined || validDate(item.reviewDueAt));
};

export function validateLearnerPreference(input: unknown): { valid: boolean; reasons: string[] } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, reasons: ["learner_preferences_invalid"] };
  const p = input as Record<string, unknown>, reasons: string[] = [];
  if (!["bn", "en", "mixed"].includes(String(p.language))) reasons.push("learner_language_invalid");
  if (!["step_by_step", "examples_first", "concise", "socratic"].includes(String(p.explanationStyle))) reasons.push("learner_explanation_style_invalid");
  if (!Number.isInteger(p.sessionMinutes) || Number(p.sessionMinutes) < 5 || Number(p.sessionMinutes) > 240) reasons.push("learner_session_minutes_invalid");
  if (!["gentle", "balanced", "challenging"].includes(String(p.difficultyPreference))) reasons.push("learner_difficulty_preference_invalid");
  if (p.accessibilityNotes !== undefined && (typeof p.accessibilityNotes !== "string" || p.accessibilityNotes.length > 500 || CONTROL.test(p.accessibilityNotes))) reasons.push("learner_accessibility_notes_invalid");
  return { valid: reasons.length === 0, reasons };
}

export function validateLearnerGoals(input: unknown): { valid: boolean; reasons: string[] } {
  if (!Array.isArray(input) || input.length > 30) return { valid: false, reasons: ["learner_goals_invalid"] };
  const reasons: string[] = [], ids: string[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object" || Array.isArray(item)) { reasons.push("learner_goal_invalid"); continue; }
    const goal = item as Record<string, unknown>;
    if (!validId(goal.id) || !validId(goal.objectiveId)) reasons.push("learner_goal_identity_invalid");
    else ids.push(goal.id);
    if (!Number.isInteger(goal.priority) || Number(goal.priority) < 1 || Number(goal.priority) > 5) reasons.push("learner_goal_priority_invalid");
    if (goal.targetDate !== undefined && !validDate(goal.targetDate)) reasons.push("learner_goal_date_invalid");
  }
  if (!unique(ids)) reasons.push("learner_goal_duplicate");
  return { valid: reasons.length === 0, reasons: [...new Set(reasons)] };
}

export function validateLearnerProfile(input: unknown): { valid: boolean; reasons: string[] } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, reasons: ["learner_profile_invalid"] };
  const p = input as LearnerProfile, reasons: string[] = [];
  if (!validId(p.profileId) || !validId(p.ownerId)) reasons.push("learner_profile_identity_invalid");
  if (!Number.isSafeInteger(p.version) || p.version < 1) reasons.push("learner_profile_version_invalid");
  const preferences = validateLearnerPreference(p.preferences);
  const goals = validateLearnerGoals(p.goals);
  reasons.push(...preferences.reasons, ...goals.reasons);
  if (typeof p.personalizationConsent !== "boolean") reasons.push("learner_consent_invalid");
  if (!validDate(p.createdAt) || !validDate(p.updatedAt) || (validDate(p.createdAt) && validDate(p.updatedAt) && Date.parse(p.updatedAt) < Date.parse(p.createdAt))) reasons.push("learner_profile_timestamps_invalid");
  return { valid: reasons.length === 0, reasons: [...new Set(reasons)] };
}

export function createLearnerProfile(input: Omit<LearnerProfile, "version">): LearnerProfile {
  const profile = { ...input, version: 1 };
  const result = validateLearnerProfile(profile);
  if (!result.valid) throw new Error(result.reasons[0]);
  return { ...profile, preferences: { ...profile.preferences }, goals: profile.goals.map(g => ({ ...g })) };
}

/** Optimistic version check prevents stale clients silently overwriting newer preferences. */
export function updateLearnerProfile(current: LearnerProfile, patch: Partial<Pick<LearnerProfile, "preferences" | "goals" | "personalizationConsent">>, expectedVersion: number, now = new Date()): LearnerProfile {
  if (!validateLearnerProfile(current).valid || !Number.isSafeInteger(expectedVersion) || expectedVersion !== current.version) throw new Error("learner_profile_version_conflict");
  if (!patch || typeof patch !== "object" || Array.isArray(patch) || Object.keys(patch).some(k => !["preferences", "goals", "personalizationConsent"].includes(k))) throw new Error("learner_profile_patch_invalid");
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()) || now.getTime() < Date.parse(current.updatedAt)) throw new Error("learner_profile_update_time_invalid");
  const next = { ...current, ...patch, version: current.version + 1, updatedAt: now.toISOString() };
  const result = validateLearnerProfile(next);
  if (!result.valid) throw new Error(result.reasons[0]);
  return { ...next, preferences: { ...next.preferences }, goals: next.goals.map(g => ({ ...g })) };
}

export function validateLearnerSignals(input: unknown): { valid: boolean; reasons: string[] } {
  if (!Array.isArray(input) || input.length > 200) return { valid: false, reasons: ["learner_signals_invalid"] };
  const reasons: string[] = [], seen = new Set<string>();
  for (const item of input) {
    if (!item || typeof item !== "object" || Array.isArray(item)) { reasons.push("learner_signal_invalid"); continue; }
    const s = item as LearnerSignal, key = String(s.objectiveId).toLowerCase() + ":" + String(s.kind);
    if (!validId(s.objectiveId) || !["strength", "gap", "stale", "interest"].includes(s.kind)) reasons.push("learner_signal_identity_invalid");
    if (!Number.isFinite(s.confidence) || s.confidence < 0 || s.confidence > 1) reasons.push("learner_signal_confidence_invalid");
    if (!Array.isArray(s.sourceEvidenceIds) || s.sourceEvidenceIds.length < 1 || s.sourceEvidenceIds.length > 20 || s.sourceEvidenceIds.some(id => !validId(id)) || !unique(s.sourceEvidenceIds)) reasons.push("learner_signal_evidence_invalid");
    if (!validDate(s.observedAt)) reasons.push("learner_signal_date_invalid");
    if (seen.has(key)) reasons.push("learner_signal_duplicate");
    seen.add(key);
  }
  return { valid: reasons.length === 0, reasons: [...new Set(reasons)] };
}

/** Signals are derived only from explicit mastery/evidence records, never demographic inference. */
export function deriveLearnerSignals(mastery: ObjectiveMastery[], evidenceByObjective: Record<string, string[]>, now = new Date()): LearnerSignal[] {
  if (!Array.isArray(mastery) || mastery.length > 500 || !(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("learner_signal_input_invalid");
  const out: LearnerSignal[] = [];
  for (const item of mastery) {
    if (!item || !validId(item.objectiveId) || !Number.isFinite(item.score) || item.score < 0 || item.score > 100 || !Number.isFinite(item.confidence) || item.confidence < 0 || item.confidence > 1) throw new Error("learner_mastery_invalid");
    const ids = evidenceByObjective[item.objectiveId] ?? [];
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 20 || ids.some(id => !validId(id))) continue;
    const kind = item.status === "stale" ? "stale" : item.status === "mastered" ? "strength" : item.score < 65 ? "gap" : null;
    if (kind) out.push({ objectiveId: item.objectiveId, kind, confidence: item.confidence, sourceEvidenceIds: [...new Set(ids)], observedAt: item.lastObservedAt ?? now.toISOString() });
  }
  return out;
}

export function buildLearnerSnapshot(profile: LearnerProfile, mastery: ObjectiveMastery[], signals: LearnerSignal[], now = new Date()): LearnerSnapshot {
  if (!validateLearnerProfile(profile).valid || !Array.isArray(mastery) || mastery.length > 500 || mastery.some(m => !validMastery(m)) || !validateLearnerSignals(signals).valid || !(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("learner_snapshot_invalid");
  const personalizationEnabled = profile.personalizationConsent;
  return {
    ownerId: profile.ownerId, profileVersion: profile.version, generatedAt: now.toISOString(),
    mastery: mastery.map(m => ({ ...m })),
    signals: personalizationEnabled ? signals.map(s => ({ ...s, sourceEvidenceIds: [...s.sourceEvidenceIds] })) : [],
    activeGoalIds: profile.goals.map(g => g.id), personalizationEnabled,
  };
}

export function validateLearnerSnapshot(snapshot: unknown, expectedOwnerId: string): { valid: boolean; reasons: string[] } {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return { valid: false, reasons: ["learner_snapshot_invalid"] };
  const s = snapshot as LearnerSnapshot, reasons: string[] = [];
  if (!validId(expectedOwnerId) || s.ownerId !== expectedOwnerId) reasons.push("learner_snapshot_owner_mismatch");
  if (!Number.isSafeInteger(s.profileVersion) || s.profileVersion < 1 || !validDate(s.generatedAt)) reasons.push("learner_snapshot_metadata_invalid");
  if (!Array.isArray(s.mastery) || s.mastery.length > 500 || s.mastery.some(m => !validMastery(m)) || !validateLearnerSignals(s.signals).valid || !Array.isArray(s.activeGoalIds) || s.activeGoalIds.length > 30 || s.activeGoalIds.some(id => !validId(id)) || !unique(s.activeGoalIds)) reasons.push("learner_snapshot_payload_invalid");
  if (s.personalizationEnabled === false && Array.isArray(s.signals) && s.signals.length > 0) reasons.push("learner_snapshot_consent_violation");
  return { valid: reasons.length === 0, reasons };
}

export function recommendLearningActions(snapshot: LearnerSnapshot, sessionMinutes: number, now = new Date()): LearningRecommendation[] {
  if (!snapshot || !validateLearnerSnapshot(snapshot, snapshot.ownerId).valid || !validId(snapshot.ownerId) || !Number.isInteger(sessionMinutes) || sessionMinutes < 5 || sessionMinutes > 240 || !(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("learner_recommendation_input_invalid");
  if (!snapshot.personalizationEnabled) return [];
  const goals = new Set(snapshot.activeGoalIds);
  const recommendations: LearningRecommendation[] = [];
  for (const s of snapshot.signals) {
    const action = s.kind === "stale" ? "review" : s.kind === "gap" ? "remediate" : s.kind === "strength" ? "practice" : "learn";
    const estimatedMinutes = action === "remediate" ? 20 : action === "review" ? 10 : 15;
    const goalBoost = goals.has(s.objectiveId) ? 15 : 0;
    recommendations.push({ action, objectiveId: s.objectiveId, priority: Math.round((s.confidence * 70 + goalBoost + (s.kind === "gap" ? 15 : 0)) * 100) / 100, reason: s.kind === "gap" ? "evidence_indicates_learning_gap" : s.kind === "stale" ? "mastery_evidence_is_stale" : s.kind === "strength" ? "reinforce_demonstrated_strength" : "explore_recorded_interest", estimatedMinutes, evidenceIds: [...s.sourceEvidenceIds] });
  }
  return recommendations.sort((a, b) => b.priority - a.priority || a.objectiveId.localeCompare(b.objectiveId)).filter(r => r.estimatedMinutes <= sessionMinutes);
}

export function buildLearningSessionPlan(recommendations: LearningRecommendation[], budgetMinutes: number): { items: LearningRecommendation[]; totalMinutes: number; deferredObjectiveIds: string[] } {
  if (!Array.isArray(recommendations) || recommendations.length > 200 || !Number.isInteger(budgetMinutes) || budgetMinutes < 1 || budgetMinutes > 480) throw new Error("learner_session_plan_invalid");
  const items: LearningRecommendation[] = [], deferred: string[] = [], seen = new Set<string>();
  let totalMinutes = 0;
  for (const item of recommendations) {
    if (!item || !validId(item.objectiveId) || !["learn", "practice", "review", "remediate"].includes(item.action) || !Number.isFinite(item.priority) || item.priority < 0 || item.priority > 100 || !clean(item.reason, 300) || !Number.isInteger(item.estimatedMinutes) || item.estimatedMinutes < 1 || item.estimatedMinutes > 240 || !Array.isArray(item.evidenceIds) || item.evidenceIds.length > 20 || item.evidenceIds.some(id => !validId(id))) throw new Error("learner_recommendation_invalid");
    if (seen.has(item.objectiveId.toLowerCase())) continue;
    seen.add(item.objectiveId.toLowerCase());
    if (totalMinutes + item.estimatedMinutes <= budgetMinutes) { items.push({ ...item, evidenceIds: [...item.evidenceIds] }); totalMinutes += item.estimatedMinutes; }
    else deferred.push(item.objectiveId);
  }
  return { items, totalMinutes, deferredObjectiveIds: deferred };
}

export function validateLearningFeedback(input: unknown): { valid: boolean; reasons: string[] } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, reasons: ["learning_feedback_invalid"] };
  const f = input as Record<string, unknown>, reasons: string[] = [];
  if (!validId(f.id) || !validId(f.ownerId) || !validId(f.objectiveId)) reasons.push("learning_feedback_identity_invalid");
  if (!["too_easy", "too_hard", "helpful", "unclear", "irrelevant"].includes(String(f.kind))) reasons.push("learning_feedback_kind_invalid");
  if (f.comment !== undefined && !clean(f.comment, 500)) reasons.push("learning_feedback_comment_invalid");
  if (!validDate(f.createdAt)) reasons.push("learning_feedback_date_invalid");
  return { valid: reasons.length === 0, reasons };
}

export function applyLearningFeedback(preference: LearnerPreference, feedback: { kind: string }, consent: boolean): LearnerPreference {
  if (!validateLearnerPreference(preference).valid || !feedback || typeof feedback.kind !== "string" || typeof consent !== "boolean") throw new Error("learning_feedback_apply_invalid");
  if (!consent) return { ...preference };
  if (feedback.kind === "too_hard") return { ...preference, difficultyPreference: "gentle" };
  if (feedback.kind === "too_easy") return { ...preference, difficultyPreference: "challenging" };
  if (feedback.kind === "unclear") return { ...preference, explanationStyle: "step_by_step" };
  return { ...preference };
}

export function isLearnerProfileStale(profile: LearnerProfile, now = new Date(), staleAfterDays = 90): boolean {
  if (!validateLearnerProfile(profile).valid || !(now instanceof Date) || !Number.isFinite(now.getTime()) || !Number.isInteger(staleAfterDays) || staleAfterDays < 1 || staleAfterDays > 3650) throw new Error("learner_profile_staleness_input_invalid");
  return now.getTime() - Date.parse(profile.updatedAt) > staleAfterDays * 86_400_000;
}

export function redactLearnerProfile(profile: LearnerProfile): Omit<LearnerProfile, "ownerId" | "preferences"> & { ownerId: "[redacted]"; preferences: Omit<LearnerPreference, "accessibilityNotes"> } {
  if (!validateLearnerProfile(profile).valid) throw new Error("learner_profile_invalid");
  const { accessibilityNotes: _privateNote, ...preferences } = profile.preferences;
  return { ...profile, ownerId: "[redacted]", preferences, goals: profile.goals.map(g => ({ ...g })) };
}

export function canUseLearnerPersonalization(profile: LearnerProfile, requestedOwnerId: string): boolean {
  return validateLearnerProfile(profile).valid && profile.ownerId === requestedOwnerId && profile.personalizationConsent;
}

export function calculateLearningReadiness(mastery: ObjectiveMastery[], requiredObjectiveIds: string[], minimumScore = 75): { ready: boolean; missing: string[]; belowThreshold: string[] } {
  if (!Array.isArray(mastery) || mastery.length > 500 || !Array.isArray(requiredObjectiveIds) || requiredObjectiveIds.length > 100 || !Number.isFinite(minimumScore) || minimumScore < 0 || minimumScore > 100 || requiredObjectiveIds.some(id => !validId(id)) || !unique(requiredObjectiveIds)) throw new Error("learning_readiness_input_invalid");
  const byId = new Map(mastery.map(m => [m.objectiveId.toLowerCase(), m]));
  const missing: string[] = [], belowThreshold: string[] = [];
  for (const id of requiredObjectiveIds) {
    const item = byId.get(id.toLowerCase());
    if (!item || item.status === "not_started") missing.push(id);
    else if (item.score < minimumScore || item.status === "stale") belowThreshold.push(id);
  }
  return { ready: missing.length === 0 && belowThreshold.length === 0, missing, belowThreshold };
}

export function summarizeLearnerProgress(mastery: ObjectiveMastery[]): { objectiveCount: number; mastered: number; developing: number; stale: number; averageScore: number | null } {
  if (!Array.isArray(mastery) || mastery.length > 500 || mastery.some(m => !m || !validId(m.objectiveId) || !Number.isFinite(m.score) || m.score < 0 || m.score > 100 || !["not_started", "developing", "provisional", "mastered", "stale"].includes(m.status))) throw new Error("learner_progress_summary_invalid");
  return { objectiveCount: mastery.length, mastered: mastery.filter(m => m.status === "mastered").length, developing: mastery.filter(m => m.status === "developing" || m.status === "provisional").length, stale: mastery.filter(m => m.status === "stale").length, averageScore: mastery.length ? Math.round(mastery.reduce((sum, m) => sum + m.score, 0) / mastery.length * 100) / 100 : null };
}

export function validateLearningAction(action: LearningAction, allowedObjectiveIds: string[]): boolean {
  if (!action || !Array.isArray(allowedObjectiveIds) || allowedObjectiveIds.length > 500 || !allowedObjectiveIds.every(validId) || !validId(action.objectiveId) || !allowedObjectiveIds.some(id => id.toLowerCase() === action.objectiveId.toLowerCase())) return false;
  return ["learn", "practice", "review", "remediate", "human_review"].includes(action.type) && clean(action.reason, 300);
}
