export type PracticeState = "assigned" | "in_progress" | "submitted" | "evaluating" | "needs_revision" | "accepted" | "abandoned";
export type PracticeCriterion = { id: string; description: string; weight: number; required: boolean };
export type PracticeExercise = {
  id: string; objectiveId: string; title: string; instructions: string;
  difficulty: 1 | 2 | 3 | 4 | 5; estimatedMinutes: number;
  criteria: PracticeCriterion[]; prerequisites: string[];
};
export type PracticeAttempt = {
  id: string; ownerId: string; exerciseId: string; state: PracticeState;
  attemptNumber: number; createdAt: string; updatedAt: string;
};
export type CriterionResult = { criterionId: string; score: number; evidence: string; passed: boolean };
export type PracticeEvaluation = {
  evaluatorId: string; providerId: string; modelId: string; results: CriterionResult[];
  overallScore: number; majorConcerns: string[]; limitations: string[];
};
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const validId = (value: unknown): value is string => typeof value === "string" && ID.test(value);
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const cleanText = (value: unknown, max: number): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= max && !CONTROL.test(value);

export function validatePracticeExercise(input: unknown): { valid: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, reasons: ["practice_exercise_invalid"] };
  const item = input as PracticeExercise;
  if (!validId(item.id) || !validId(item.objectiveId)) reasons.push("practice_identity_invalid");
  if (!cleanText(item.title, 180) || !cleanText(item.instructions, 3000)) reasons.push("practice_content_invalid");
  if (!Number.isInteger(item.difficulty) || item.difficulty < 1 || item.difficulty > 5) reasons.push("practice_difficulty_invalid");
  if (!Number.isInteger(item.estimatedMinutes) || item.estimatedMinutes < 1 || item.estimatedMinutes > 480) reasons.push("practice_duration_invalid");
  if (!Array.isArray(item.prerequisites) || item.prerequisites.length > 20 ||
    item.prerequisites.some(id => !validId(id)) || new Set(item.prerequisites).size !== item.prerequisites.length ||
    item.prerequisites.includes(item.objectiveId)) reasons.push("practice_prerequisites_invalid");
  if (!Array.isArray(item.criteria) || item.criteria.length < 2 || item.criteria.length > 12 ||
    item.criteria.some(c => !c || !validId(c.id) || !cleanText(c.description, 500) ||
      !Number.isInteger(c.weight) || c.weight < 1 || c.weight > 100 || typeof c.required !== "boolean") ||
    (Array.isArray(item.criteria) && new Set(item.criteria.map(c => c?.id?.toLowerCase())).size !== item.criteria.length) ||
    (Array.isArray(item.criteria) && item.criteria.reduce((sum, c) => sum + (Number.isInteger(c?.weight) ? c.weight : 0), 0) !== 100)) reasons.push("practice_rubric_invalid");
  return { valid: !reasons.length, reasons };
}

export function createPracticeAttempt(input: Omit<PracticeAttempt, "state" | "attemptNumber"> & { attemptNumber?: number }): PracticeAttempt {
  if (!input || !validId(input.id) || !validId(input.ownerId) || !validId(input.exerciseId) ||
    !Number.isFinite(Date.parse(input.createdAt)) || !Number.isFinite(Date.parse(input.updatedAt)) ||
    Date.parse(input.updatedAt) < Date.parse(input.createdAt) ||
    (input.attemptNumber !== undefined && (!Number.isInteger(input.attemptNumber) || input.attemptNumber < 1 || input.attemptNumber > 20))) {
    throw new Error("practice_attempt_invalid");
  }
  return { ...input, state: "assigned", attemptNumber: input.attemptNumber ?? 1 };
}

const transitions: Record<PracticeState, PracticeState[]> = {
  assigned: ["in_progress", "abandoned"], in_progress: ["submitted", "abandoned"],
  submitted: ["evaluating", "abandoned"], evaluating: ["accepted", "needs_revision", "abandoned"],
  needs_revision: ["in_progress", "abandoned"], accepted: [], abandoned: [],
};
export function transitionPracticeAttempt(attempt: PracticeAttempt, next: PracticeState, now = new Date()): PracticeAttempt {
  if (!attempt || !validId(attempt.id) || !transitions[attempt.state]?.includes(next) ||
    !(now instanceof Date) || !Number.isFinite(now.getTime()) ||
    !Number.isFinite(Date.parse(attempt.createdAt)) || now.getTime() < Date.parse(attempt.createdAt)) {
    throw new Error("practice_transition_invalid");
  }
  return { ...attempt, state: next, updatedAt: now.toISOString() };
}

export function validatePracticeResponse(input: unknown, maxBytes = 24_000): { valid: boolean; reasons: string[] } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, reasons: ["practice_response_invalid"] };
  const response = input as { attemptId: string; exerciseId: string; answers: Array<{ criterionId: string; response: string; artifactType: string }> };
  const reasons: string[] = [];
  if (!validId(response.attemptId) || !validId(response.exerciseId)) reasons.push("practice_response_identity_invalid");
  if (!Array.isArray(response.answers) || response.answers.length < 1 || response.answers.length > 12) return { valid: false, reasons: [...reasons, "practice_answers_invalid"] };
  const ids = new Set<string>();
  let total = 0;
  for (const answer of response.answers) {
    if (!answer || !validId(answer.criterionId) || ids.has(answer.criterionId.toLowerCase()) ||
      !cleanText(answer.response, 12_000) || !["text", "code", "url"].includes(answer.artifactType)) {
      reasons.push("practice_answer_invalid"); continue;
    }
    ids.add(answer.criterionId.toLowerCase());
    total += new TextEncoder().encode(answer.response).byteLength;
    if (answer.artifactType === "url") {
      try { const url = new URL(answer.response); if (url.protocol !== "https:" || url.username || url.password || url.port) reasons.push("practice_answer_url_unsafe"); }
      catch { reasons.push("practice_answer_url_unsafe"); }
    }
  }
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 100_000 || total > maxBytes) reasons.push("practice_response_too_large");
  return { valid: reasons.length === 0, reasons: [...new Set(reasons)] };
}

export function validateCriterionResults(exercise: PracticeExercise, results: CriterionResult[]): { valid: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!validatePracticeExercise(exercise).valid || !Array.isArray(results) || results.length !== exercise.criteria.length) {
    return { valid: false, reasons: ["practice_results_incomplete"] };
  }
  const expected = new Set(exercise.criteria.map(c => c.id.toLowerCase()));
  const seen = new Set<string>();
  for (const result of results) {
    if (!result || !validId(result.criterionId) || !expected.has(result.criterionId.toLowerCase()) ||
      seen.has(result.criterionId.toLowerCase()) || !Number.isFinite(result.score) || result.score < 0 || result.score > 100 ||
      !cleanText(result.evidence, 1200) || typeof result.passed !== "boolean") reasons.push("practice_result_invalid");
    else seen.add(result.criterionId.toLowerCase());
  }
  if (seen.size !== expected.size) reasons.push("practice_results_incomplete");
  return { valid: reasons.length === 0, reasons: [...new Set(reasons)] };
}

/** Weighted rubric score is deterministic; it does not itself confer mastery. */
export function calculatePracticeScore(exercise: PracticeExercise, results: CriterionResult[]): {
  score: number; passed: boolean; requiredCriteriaPassed: boolean; criterionScores: Record<string, number>;
} {
  if (!validateCriterionResults(exercise, results).valid) throw new Error("practice_results_invalid");
  const byId = new Map(results.map(r => [r.criterionId.toLowerCase(), r]));
  const score = Math.round(exercise.criteria.reduce((sum, criterion) =>
    sum + byId.get(criterion.id.toLowerCase())!.score * criterion.weight / 100, 0) * 100) / 100;
  const requiredCriteriaPassed = exercise.criteria.every(c => !c.required || byId.get(c.id.toLowerCase())!.passed);
  return { score, passed: score >= 80 && requiredCriteriaPassed, requiredCriteriaPassed,
    criterionScores: Object.fromEntries(results.map(r => [r.criterionId, r.score])) };
}

export function validatePracticeEvaluation(input: unknown, exercise: PracticeExercise): { valid: boolean; reasons: string[] } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, reasons: ["practice_evaluation_invalid"] };
  const review = input as PracticeEvaluation;
  const reasons: string[] = [];
  if (!validId(review.evaluatorId) || !cleanText(review.providerId, 80) || !cleanText(review.modelId, 160)) reasons.push("practice_evaluator_identity_invalid");
  const result = validateCriterionResults(exercise, review.results);
  if (!result.valid) reasons.push(...result.reasons);
  if (!Number.isFinite(review.overallScore) || review.overallScore < 0 || review.overallScore > 100) reasons.push("practice_overall_score_invalid");
  if (!Array.isArray(review.majorConcerns) || review.majorConcerns.length > 20 || review.majorConcerns.some(v => !cleanText(v, 500))) reasons.push("practice_major_concerns_invalid");
  if (!Array.isArray(review.limitations) || review.limitations.length > 20 || review.limitations.some(v => !cleanText(v, 500))) reasons.push("practice_limitations_invalid");
  if (result.valid) {
    const calculated = calculatePracticeScore(exercise, review.results).score;
    if (Math.abs(calculated - review.overallScore) > 0.01) reasons.push("practice_score_mismatch");
  }
  return { valid: reasons.length === 0, reasons: [...new Set(reasons)] };
}

export function comparePracticeEvaluations(reviews: PracticeEvaluation[], exercise: PracticeExercise, tolerance = 15): {
  agreed: boolean; meanScore: number | null; scoreSpread: number | null; disagreements: string[];
} {
  if (!Array.isArray(reviews) || reviews.length < 2 || reviews.length > 10 ||
    !Number.isFinite(tolerance) || tolerance < 0 || tolerance > 50 ||
    reviews.some(r => !validatePracticeEvaluation(r, exercise).valid)) throw new Error("practice_reviews_invalid");
  const reviewerIds = reviews.map(r => r.evaluatorId.toLowerCase());
  const providerIds = reviews.map(r => r.providerId.toLowerCase());
  if (new Set(reviewerIds).size !== reviews.length || new Set(providerIds).size < 2) throw new Error("practice_reviewers_not_independent");
  const scores = reviews.map(r => r.overallScore);
  const meanScore = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length * 100) / 100;
  const scoreSpread = Math.max(...scores) - Math.min(...scores);
  const disagreements = exercise.criteria.filter(c => {
    const values = reviews.map(r => r.results.find(x => x.criterionId.toLowerCase() === c.id.toLowerCase())!.score);
    return Math.max(...values) - Math.min(...values) > tolerance;
  }).map(c => c.id);
  return { agreed: scoreSpread <= tolerance && disagreements.length === 0, meanScore, scoreSpread, disagreements };
}

export function buildPracticeFeedback(input: {
  score: number; strengths: string[]; improvements: string[]; nextAction: string; confidence: number;
}): { score: number; strengths: string[]; improvements: string[]; nextAction: string; confidence: number } {
  if (!input || !Number.isFinite(input.score) || input.score < 0 || input.score > 100 ||
    !Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1 ||
    !Array.isArray(input.strengths) || input.strengths.length > 8 || input.strengths.some(v => !cleanText(v, 300)) ||
    !Array.isArray(input.improvements) || input.improvements.length > 8 || input.improvements.some(v => !cleanText(v, 300)) ||
    !cleanText(input.nextAction, 500)) throw new Error("practice_feedback_invalid");
  return { score: Math.round(input.score * 100) / 100, strengths: input.strengths.map(v => v.trim()),
    improvements: input.improvements.map(v => v.trim()), nextAction: input.nextAction.trim(),
    confidence: Math.round(input.confidence * 1000) / 1000 };
}

export function identifyPracticeGaps(exercise: PracticeExercise, results: CriterionResult[], threshold = 80): string[] {
  if (!validateCriterionResults(exercise, results).valid || !Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
    throw new Error("practice_gap_inputs_invalid");
  }
  const byId = new Map(results.map(r => [r.criterionId.toLowerCase(), r]));
  return exercise.criteria.filter(c => byId.get(c.id.toLowerCase())!.score < threshold || (c.required && !byId.get(c.id.toLowerCase())!.passed)).map(c => c.id);
}

export function buildRemediationPlan(input: {
  exerciseId: string; gaps: string[]; maxActivities?: number; availableMinutes: number;
}): { exerciseId: string; activities: Array<{ criterionId: string; minutes: number; action: string }>; totalMinutes: number } {
  if (!input || !validId(input.exerciseId) || !Array.isArray(input.gaps) || input.gaps.length < 1 || input.gaps.length > 12 ||
    input.gaps.some(id => !validId(id)) || new Set(input.gaps).size !== input.gaps.length ||
    !Number.isInteger(input.availableMinutes) || input.availableMinutes < 1 || input.availableMinutes > 480 ||
    (input.maxActivities !== undefined && (!Number.isInteger(input.maxActivities) || input.maxActivities < 1 || input.maxActivities > 12))) {
    throw new Error("remediation_plan_invalid");
  }
  const count = Math.min(input.gaps.length, input.maxActivities ?? 4);
  const perActivity = Math.max(1, Math.floor(input.availableMinutes / count));
  const activities = input.gaps.slice(0, count).map(criterionId => ({
    criterionId, minutes: perActivity, action: "Review one worked example, then complete a fresh independent practice task.",
  }));
  return { exerciseId: input.exerciseId, activities, totalMinutes: activities.reduce((s, a) => s + a.minutes, 0) };
}

export function adjustPracticeDifficulty(current: number, recentScores: number[]): {
  difficulty: 1 | 2 | 3 | 4 | 5; reason: string;
} {
  if (!Number.isInteger(current) || current < 1 || current > 5 || !Array.isArray(recentScores) ||
    recentScores.length > 10 || recentScores.some(s => !Number.isFinite(s) || s < 0 || s > 100)) {
    throw new Error("practice_difficulty_inputs_invalid");
  }
  if (recentScores.length < 3) return { difficulty: current as 1 | 2 | 3 | 4 | 5, reason: "need_more_evidence" };
  const mean = recentScores.reduce((a, b) => a + b, 0) / recentScores.length;
  if (mean >= 90 && current < 5) return { difficulty: (current + 1) as 1 | 2 | 3 | 4 | 5, reason: "consistent_high_performance" };
  if (mean < 55 && current > 1) return { difficulty: (current - 1) as 1 | 2 | 3 | 4 | 5, reason: "reduce_load_and_rebuild_fluency" };
  return { difficulty: current as 1 | 2 | 3 | 4 | 5, reason: "maintain_current_challenge" };
}

export function detectRepeatedPracticeError(history: Array<{ code: string; observedAt: string }>): string[] {
  if (!Array.isArray(history) || history.length > 100 || history.some(item => !item || !validId(item.code) || !Number.isFinite(Date.parse(item.observedAt)))) {
    throw new Error("practice_error_history_invalid");
  }
  const counts = new Map<string, number>();
  for (const item of history) counts.set(item.code, (counts.get(item.code) ?? 0) + 1);
  return [...counts.entries()].filter(([, count]) => count >= 3).sort(([a], [b]) => a.localeCompare(b)).map(([code]) => code);
}

export function buildReflectionPrompt(input: { score: number; gaps: string[]; strengths: string[] }): string[] {
  if (!input || !Number.isFinite(input.score) || input.score < 0 || input.score > 100 ||
    !Array.isArray(input.gaps) || input.gaps.length > 12 || input.gaps.some(v => !validId(v)) ||
    !Array.isArray(input.strengths) || input.strengths.length > 12 || input.strengths.some(v => !cleanText(v, 160))) {
    throw new Error("reflection_inputs_invalid");
  }
  const prompts = ["Which part of your approach would you keep next time?", "What evidence shows that your answer works?"];
  if (input.gaps.length) prompts.push(`What will you change to improve: ${input.gaps.slice(0, 3).join(", ")}?`);
  if (input.score < 60) prompts.push("Which smaller sub-skill should you practise before trying the full task again?");
  return prompts;
}

export function createPracticeEvidence(input: {
  id: string; ownerId: string; objectiveId: string; exerciseId: string; attemptId: string;
  score: number; confidence: number; observedAt: string; artifactDigest: string;
}): { id: string; ownerId: string; objectiveId: string; exerciseId: string; attemptId: string; score: number; confidence: number; observedAt: string; artifactDigest: string } {
  if (!input || ![input.id, input.ownerId, input.objectiveId, input.exerciseId, input.attemptId].every(validId) ||
    !Number.isFinite(input.score) || input.score < 0 || input.score > 100 ||
    !Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1 ||
    !Number.isFinite(Date.parse(input.observedAt)) || !/^[a-f0-9]{64}$/i.test(input.artifactDigest)) {
    throw new Error("practice_evidence_invalid");
  }
  return { ...input, observedAt: new Date(input.observedAt).toISOString() };
}

export function calculateSkillTrend(scores: number[]): { trend: "improving" | "declining" | "stable" | "insufficient"; delta: number | null } {
  if (!Array.isArray(scores) || scores.length > 20 || scores.some(s => !Number.isFinite(s) || s < 0 || s > 100)) {
    throw new Error("skill_trend_scores_invalid");
  }
  if (scores.length < 4) return { trend: "insufficient", delta: null };
  const half = Math.floor(scores.length / 2);
  const first = scores.slice(0, half).reduce((a, b) => a + b, 0) / half;
  const second = scores.slice(half).reduce((a, b) => a + b, 0) / (scores.length - half);
  const delta = Math.round((second - first) * 100) / 100;
  return { trend: delta >= 5 ? "improving" : delta <= -5 ? "declining" : "stable", delta };
}

export function estimatePracticeConfidence(input: { reviewCount: number; providerCount: number; scoreSpread: number; evidenceCount: number }): number {
  if (!input || !Number.isInteger(input.reviewCount) || input.reviewCount < 0 || input.reviewCount > 10 ||
    !Number.isInteger(input.providerCount) || input.providerCount < 0 || input.providerCount > input.reviewCount ||
    !Number.isFinite(input.scoreSpread) || input.scoreSpread < 0 || input.scoreSpread > 100 ||
    !Number.isInteger(input.evidenceCount) || input.evidenceCount < 0 || input.evidenceCount > 100) {
    throw new Error("practice_confidence_inputs_invalid");
  }
  if (input.reviewCount < 2 || input.providerCount < 2 || input.evidenceCount < 2) return 0.25;
  const consensus = Math.max(0, 1 - input.scoreSpread / 50);
  const evidence = Math.min(1, input.evidenceCount / 5);
  return Math.round(Math.min(0.95, 0.4 + consensus * 0.35 + evidence * 0.2) * 1000) / 1000;
}

export function buildPracticeQueue(input: Array<{ exerciseId: string; dueAt: string; priority: number }>, now = new Date()): string[] {
  if (!Array.isArray(input) || input.length > 100 || !(now instanceof Date) || !Number.isFinite(now.getTime()) ||
    input.some(item => !item || !validId(item.exerciseId) || !Number.isFinite(Date.parse(item.dueAt)) ||
      !Number.isFinite(item.priority) || item.priority < 0 || item.priority > 100) ||
    new Set(input.map(item => item.exerciseId)).size !== input.length) throw new Error("practice_queue_invalid");
  return [...input].sort((a, b) => {
    const overdue = Number(Date.parse(b.dueAt) <= now.getTime()) - Number(Date.parse(a.dueAt) <= now.getTime());
    return overdue || b.priority - a.priority || Date.parse(a.dueAt) - Date.parse(b.dueAt) || a.exerciseId.localeCompare(b.exerciseId);
  }).map(item => item.exerciseId);
}

export function validatePracticePlan(input: { objectiveIds: string[]; exerciseIds: string[]; totalMinutes: number; dailyMinutes: number }): {
  valid: boolean; reasons: string[]; estimatedDays: number | null;
} {
  const reasons: string[] = [];
  if (!input || !Array.isArray(input.objectiveIds) || input.objectiveIds.length < 1 || input.objectiveIds.length > 20 ||
    input.objectiveIds.some(id => !validId(id)) || new Set(input.objectiveIds).size !== input.objectiveIds.length) reasons.push("practice_plan_objectives_invalid");
  if (!input || !Array.isArray(input.exerciseIds) || input.exerciseIds.length < 1 || input.exerciseIds.length > 50 ||
    input.exerciseIds.some(id => !validId(id)) || new Set(input.exerciseIds).size !== input.exerciseIds.length) reasons.push("practice_plan_exercises_invalid");
  if (!input || !Number.isInteger(input.totalMinutes) || input.totalMinutes < 1 || input.totalMinutes > 100_000 ||
    !Number.isInteger(input.dailyMinutes) || input.dailyMinutes < 1 || input.dailyMinutes > 480) reasons.push("practice_plan_budget_invalid");
  return { valid: !reasons.length, reasons, estimatedDays: reasons.length ? null : Math.ceil(input.totalMinutes / input.dailyMinutes) };
}

export function summarizePracticeProgress(attempts: Array<{ state: PracticeState; score: number | null }>): {
  total: number; accepted: number; needsRevision: number; averageScore: number | null; completionPercent: number;
} {
  if (!Array.isArray(attempts) || attempts.length > 500 || attempts.some(a => !a ||
    !["assigned", "in_progress", "submitted", "evaluating", "needs_revision", "accepted", "abandoned"].includes(a.state) ||
    (a.score !== null && (!Number.isFinite(a.score) || a.score < 0 || a.score > 100)))) throw new Error("practice_progress_invalid");
  const scores = attempts.filter(a => a.score !== null).map(a => a.score as number);
  const accepted = attempts.filter(a => a.state === "accepted").length;
  return { total: attempts.length, accepted, needsRevision: attempts.filter(a => a.state === "needs_revision").length,
    averageScore: scores.length ? Math.round(scores.reduce((s, v) => s + v, 0) / scores.length * 100) / 100 : null,
    completionPercent: attempts.length ? Math.round(accepted / attempts.length * 10_000) / 100 : 0 };
}

export function selectNextPracticeAction(input: { state: PracticeState; score?: number; gaps?: string[]; attemptsRemaining: number }): {
  action: "start" | "submit" | "revise" | "review" | "stop"; reason: string;
} {
  if (!input || !Number.isInteger(input.attemptsRemaining) || input.attemptsRemaining < 0 || input.attemptsRemaining > 20 ||
    (input.score !== undefined && (!Number.isFinite(input.score) || input.score < 0 || input.score > 100)) ||
    (input.gaps !== undefined && (!Array.isArray(input.gaps) || input.gaps.length > 12 || input.gaps.some(id => !validId(id))))) {
    throw new Error("practice_action_inputs_invalid");
  }
  if (input.state === "accepted") return { action: "review", reason: "accepted_attempt_retrieval" };
  if (input.state === "abandoned") return { action: "stop", reason: "attempt_abandoned" };
  if (input.state === "assigned") return { action: "start", reason: "practice_not_started" };
  if (input.state === "in_progress") return { action: "submit", reason: "submit_work_for_feedback" };
  if (input.state === "needs_revision") return input.attemptsRemaining > 0
    ? { action: "revise", reason: "targeted_revision_available" }
    : { action: "stop", reason: "attempt_budget_exhausted" };
  if (input.state === "submitted" || input.state === "evaluating") return { action: "review", reason: "evaluation_pending" };
  return { action: "stop", reason: "no_safe_action" };
}

export function detectPracticeAnomalies(input: { attemptCount: number; submissionCount: number; identicalDigestCount: number; elapsedSeconds: number }): string[] {
  if (!input || ![input.attemptCount, input.submissionCount, input.identicalDigestCount, input.elapsedSeconds].every(Number.isInteger) ||
    input.attemptCount < 0 || input.attemptCount > 100 || input.submissionCount < 0 || input.submissionCount > 100 ||
    input.identicalDigestCount < 0 || input.identicalDigestCount > 100 || input.elapsedSeconds < 0 || input.elapsedSeconds > 86_400) {
    throw new Error("practice_anomaly_inputs_invalid");
  }
  const flags: string[] = [];
  if (input.submissionCount > input.attemptCount) flags.push("submission_count_exceeds_attempts");
  if (input.identicalDigestCount >= 3) flags.push("repeated_identical_artifact");
  if (input.submissionCount > 0 && input.elapsedSeconds < 5) flags.push("implausibly_fast_submission");
  return flags;
}

export function buildPracticeSessionSummary(input: {
  exerciseId: string; attemptNumber: number; score: number | null; gaps: string[]; strengths: string[]; nextAction: string;
}): { exerciseId: string; attemptNumber: number; score: number | null; gaps: string[]; strengths: string[]; nextAction: string } {
  if (!input || !validId(input.exerciseId) || !Number.isInteger(input.attemptNumber) || input.attemptNumber < 1 || input.attemptNumber > 20 ||
    (input.score !== null && (!Number.isFinite(input.score) || input.score < 0 || input.score > 100)) ||
    !Array.isArray(input.gaps) || input.gaps.length > 12 || input.gaps.some(id => !validId(id)) ||
    !Array.isArray(input.strengths) || input.strengths.length > 12 || input.strengths.some(v => !cleanText(v, 300)) ||
    !cleanText(input.nextAction, 500)) throw new Error("practice_summary_invalid");
  return { ...input, gaps: [...new Set(input.gaps)], strengths: input.strengths.map(v => v.trim()), nextAction: input.nextAction.trim() };
}

export function calculateLearningWorkload(input: { exercises: Array<{ estimatedMinutes: number; difficulty: number }>; maxMinutes: number }): {
  totalMinutes: number; withinBudget: boolean; averageDifficulty: number;
} {
  if (!input || !Array.isArray(input.exercises) || input.exercises.length > 50 ||
    input.exercises.some(e => !e || !Number.isInteger(e.estimatedMinutes) || e.estimatedMinutes < 1 || e.estimatedMinutes > 480 ||
      !Number.isInteger(e.difficulty) || e.difficulty < 1 || e.difficulty > 5) ||
    !Number.isInteger(input.maxMinutes) || input.maxMinutes < 1 || input.maxMinutes > 20_000) throw new Error("learning_workload_invalid");
  const totalMinutes = input.exercises.reduce((s, e) => s + e.estimatedMinutes, 0);
  const averageDifficulty = input.exercises.length ? Math.round(input.exercises.reduce((s, e) => s + e.difficulty, 0) / input.exercises.length * 100) / 100 : 0;
  return { totalMinutes, withinBudget: totalMinutes <= input.maxMinutes, averageDifficulty };
}

export function verifyPracticeEvidenceLink(input: { ownerId: string; attemptOwnerId: string; exerciseId: string; attemptExerciseId: string; digest: string }): boolean {
  return !!input && validId(input.ownerId) && validId(input.attemptOwnerId) && validId(input.exerciseId) &&
    validId(input.attemptExerciseId) && input.ownerId === input.attemptOwnerId && input.exerciseId === input.attemptExerciseId &&
    /^[a-f0-9]{64}$/i.test(input.digest);
}

export function calculateObjectiveCoverage(exercises: PracticeExercise[], objectiveIds: string[]): {
  covered: string[]; uncovered: string[]; coveragePercent: number;
} {
  if (!Array.isArray(exercises) || exercises.length > 200 || exercises.some(e => !validatePracticeExercise(e).valid) ||
    !Array.isArray(objectiveIds) || objectiveIds.length > 50 || objectiveIds.some(id => !validId(id)) ||
    new Set(objectiveIds).size !== objectiveIds.length) throw new Error("objective_coverage_inputs_invalid");
  const available = new Set(exercises.map(e => e.objectiveId));
  const covered = objectiveIds.filter(id => available.has(id));
  const uncovered = objectiveIds.filter(id => !available.has(id));
  return { covered, uncovered, coveragePercent: objectiveIds.length ? Math.round(covered.length / objectiveIds.length * 10_000) / 100 : 100 };
}
