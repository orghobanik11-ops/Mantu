export type CurriculumNode = {
  id: string;
  title: string;
  objective: string;
  prerequisites: string[];
  level: number;
  estimatedMinutes: number;
  tags: string[];
};
export type CurriculumValidation = { valid: boolean; errors: string[]; topologicalOrder: string[] };
export type LearningEvidence = {
  id: string;
  objectiveId: string;
  kind: "quiz" | "practical" | "explanation" | "review";
  score: number;
  reliability: number;
  observedAt: string;
  reviewer: "system" | "teacher" | "human";
};
export type ObjectiveMastery = {
  objectiveId: string;
  score: number;
  confidence: number;
  evidenceCount: number;
  lastObservedAt: string | null;
  reviewDueAt?: string;
  status: "not_started" | "developing" | "provisional" | "mastered" | "stale";
};
export type ReviewSchedule = {
  dueAt: string;
  intervalDays: number;
  ease: number;
  repetitions: number;
};
export type LearningAction =
  | { type: "learn"; objectiveId: string; reason: string }
  | { type: "practice"; objectiveId: string; reason: string }
  | { type: "review"; objectiveId: string; dueAt: string; reason: string }
  | { type: "remediate"; objectiveId: string; reason: string }
  | { type: "human_review"; objectiveId: string; reason: string };

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const CONTROL = /[\u0000-\u001f\u007f]/;
const DAY = 86_400_000;

function validText(value: unknown, max: number): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= max && !CONTROL.test(value);
}

/** Validates a bounded curriculum DAG and returns a stable prerequisite-first order. */
export function validateCurriculumGraph(nodes: unknown): CurriculumValidation {
  const errors: string[] = [];
  if (!Array.isArray(nodes) || nodes.length < 1 || nodes.length > 500) {
    return { valid: false, errors: ["curriculum_node_count_invalid"], topologicalOrder: [] };
  }
  const byId = new Map<string, CurriculumNode>();
  for (const value of nodes) {
    if (!value || typeof value !== "object" || Array.isArray(value)) { errors.push("curriculum_node_invalid"); continue; }
    const node = value as CurriculumNode;
    if (typeof node.id !== "string" || !ID.test(node.id) || byId.has(node.id.toLowerCase())) errors.push("curriculum_node_id_invalid");
    if (!validText(node.title, 180)) errors.push("curriculum_title_invalid");
    if (!validText(node.objective, 800)) errors.push("curriculum_objective_invalid");
    if (!Number.isInteger(node.level) || node.level < 0 || node.level > 20) errors.push("curriculum_level_invalid");
    if (!Number.isInteger(node.estimatedMinutes) || node.estimatedMinutes < 1 || node.estimatedMinutes > 600) errors.push("curriculum_duration_invalid");
    if (!Array.isArray(node.prerequisites) || node.prerequisites.length > 30 ||
      node.prerequisites.some(id => typeof id !== "string" || !ID.test(id)) ||
      (Array.isArray(node.prerequisites) && new Set(node.prerequisites.map(id => id.toLowerCase())).size !== node.prerequisites.length)) errors.push("curriculum_prerequisites_invalid");
    if (!Array.isArray(node.tags) || node.tags.length > 20 || node.tags.some(tag => !validText(tag, 40))) errors.push("curriculum_tags_invalid");
    if (typeof node.id === "string" && ID.test(node.id)) byId.set(node.id.toLowerCase(), node);
  }
  for (const node of byId.values()) {
    for (const prerequisite of node.prerequisites ?? []) {
      if (!byId.has(prerequisite.toLowerCase())) errors.push("curriculum_prerequisite_missing");
      if (prerequisite.toLowerCase() === node.id.toLowerCase()) errors.push("curriculum_self_dependency");
    }
  }
  const indegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const id of byId.keys()) { indegree.set(id, 0); children.set(id, []); }
  for (const node of byId.values()) for (const prerequisite of node.prerequisites ?? []) {
    const key = prerequisite.toLowerCase();
    if (byId.has(key)) {
      indegree.set(node.id.toLowerCase(), (indegree.get(node.id.toLowerCase()) ?? 0) + 1);
      children.get(key)!.push(node.id.toLowerCase());
    }
  }
  const ready = [...indegree].filter(([, degree]) => degree === 0).map(([id]) => id).sort();
  const order: string[] = [];
  while (ready.length) {
    const id = ready.shift()!;
    order.push(id);
    for (const child of (children.get(id) ?? []).sort()) {
      const degree = indegree.get(child)! - 1;
      indegree.set(child, degree);
      if (degree === 0) { ready.push(child); ready.sort(); }
    }
  }
  if (order.length !== byId.size) errors.push("curriculum_cycle_detected");
  return { valid: errors.length === 0, errors: [...new Set(errors)], topologicalOrder: errors.length ? [] : order };
}

export function normalizeLearningEvidence(input: unknown): LearningEvidence {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("learning_evidence_invalid");
  const value = input as Record<string, unknown>;
  if (!validText(value.id, 160) || !ID.test(String(value.objectiveId)) ||
    !["quiz", "practical", "explanation", "review"].includes(String(value.kind)) ||
    !Number.isFinite(value.score) || Number(value.score) < 0 || Number(value.score) > 100 ||
    !Number.isFinite(value.reliability) || Number(value.reliability) < 0 || Number(value.reliability) > 1 ||
    typeof value.observedAt !== "string" || !Number.isFinite(Date.parse(value.observedAt)) ||
    !["system", "teacher", "human"].includes(String(value.reviewer))) throw new Error("learning_evidence_invalid");
  return {
    id: value.id.trim(), objectiveId: String(value.objectiveId).toLowerCase(),
    kind: value.kind as LearningEvidence["kind"], score: Number(value.score),
    reliability: Number(value.reliability), observedAt: new Date(value.observedAt).toISOString(),
    reviewer: value.reviewer as LearningEvidence["reviewer"],
  };
}

/** Human evidence carries more weight; repeated identical evidence IDs are ignored. */
export function calculateObjectiveMastery(
  objectiveId: string,
  evidenceInput: unknown,
  now: Date = new Date(),
  staleAfterDays = 180,
): ObjectiveMastery {
  if (!ID.test(objectiveId) || !Array.isArray(evidenceInput) || evidenceInput.length > 200 ||
    !(now instanceof Date) || !Number.isFinite(now.getTime()) ||
    !Number.isInteger(staleAfterDays) || staleAfterDays < 1 || staleAfterDays > 3_650) throw new Error("mastery_input_invalid");
  const seen = new Set<string>();
  const evidence = evidenceInput.map(normalizeLearningEvidence).filter(item => {
    if (item.objectiveId !== objectiveId.toLowerCase() || seen.has(item.id)) return false;
    seen.add(item.id); return true;
  });
  if (!evidence.length) return { objectiveId, score: 0, confidence: 0, evidenceCount: 0, lastObservedAt: null, status: "not_started" };
  const weight = (item: LearningEvidence) =>
    item.reliability * (item.reviewer === "human" ? 1.25 : item.reviewer === "teacher" ? 1.1 : 1) *
    (item.kind === "practical" ? 1.2 : item.kind === "explanation" ? 1.1 : 1);
  const totalWeight = evidence.reduce((sum, item) => sum + weight(item), 0);
  const score = Math.round(evidence.reduce((sum, item) => sum + item.score * weight(item), 0) / Math.max(totalWeight, 0.0001) * 100) / 100;
  const latest = evidence.reduce((a, b) => Date.parse(a.observedAt) > Date.parse(b.observedAt) ? a : b);
  const ageDays = Math.max(0, (now.getTime() - Date.parse(latest.observedAt)) / DAY);
  const confidence = Math.min(1, evidence.length / 5) * Math.min(1, totalWeight / 4);
  const status = ageDays > staleAfterDays ? "stale" : score >= 90 && evidence.length >= 3 && confidence >= 0.6
    ? "mastered" : score >= 75 && evidence.length >= 2 ? "provisional" : "developing";
  return { objectiveId, score, confidence: Math.round(confidence * 1000) / 1000, evidenceCount: evidence.length, lastObservedAt: latest.observedAt, status };
}

export function prerequisitesSatisfied(node: CurriculumNode, mastery: Record<string, ObjectiveMastery>): boolean {
  if (!node || !Array.isArray(node.prerequisites) || !mastery || typeof mastery !== "object") return false;
  return node.prerequisites.every(id => {
    const result = mastery[id.toLowerCase()];
    return !!result && result.status === "mastered" && result.confidence >= 0.6;
  });
}

export function nextLearningAction(
  nodes: CurriculumNode[],
  mastery: Record<string, ObjectiveMastery>,
  now: Date = new Date(),
): LearningAction | null {
  if (!Array.isArray(nodes) || nodes.length > 500 || !mastery || typeof mastery !== "object" ||
    !(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("learning_action_input_invalid");
  const due = Object.entries(mastery).filter(([, item]) => item && item.reviewDueAt &&
    Number.isFinite(Date.parse(item.reviewDueAt)) && Date.parse(item.reviewDueAt) <= now.getTime())
    .sort((a, b) => Date.parse(a[1].reviewDueAt!) - Date.parse(b[1].reviewDueAt!));
  if (due.length) return { type: "review", objectiveId: due[0][0], dueAt: due[0][1].reviewDueAt!, reason: "scheduled_retrieval_due" };
  const ordered = [...nodes].sort((a, b) => a.level - b.level || a.id.localeCompare(b.id));
  for (const node of ordered) {
    const state = mastery[node.id.toLowerCase()];
    if (!prerequisitesSatisfied(node, mastery)) continue;
    if (!state || state.status === "not_started") return { type: "learn", objectiveId: node.id, reason: "next_prerequisite_ready_objective" };
    if (state.status === "stale") return { type: "review", objectiveId: node.id, dueAt: now.toISOString(), reason: "mastery_evidence_stale" };
    if (state.score < 60) return { type: "remediate", objectiveId: node.id, reason: "low_demonstrated_mastery" };
    if (state.status !== "mastered") return { type: "practice", objectiveId: node.id, reason: "more_independent_evidence_needed" };
  }
  return null;
}

export function updateSpacedReview(
  previous: ReviewSchedule | null,
  quality: number,
  reviewedAt: Date = new Date(),
): ReviewSchedule {
  if (!Number.isInteger(quality) || quality < 0 || quality > 5 ||
    !(reviewedAt instanceof Date) || !Number.isFinite(reviewedAt.getTime())) throw new Error("review_quality_invalid");
  const ease = previous ? Math.min(2.8, Math.max(1.3, previous.ease + 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02))) : 2.5;
  const repetitions = quality < 3 ? 0 : (previous?.repetitions ?? 0) + 1;
  const intervalDays = quality < 3 ? 1 : repetitions === 1 ? 1 : repetitions === 2 ? 6 :
    Math.min(365, Math.max(1, Math.round((previous?.intervalDays ?? 6) * ease)));
  return { dueAt: new Date(reviewedAt.getTime() + intervalDays * DAY).toISOString(), intervalDays, ease: Math.round(ease * 100) / 100, repetitions };
}

export function buildLearningFeedback(input: {
  score: number; strengths: string[]; gaps: string[]; nextStep: string;
}): { score: number; strengths: string[]; gaps: string[]; nextStep: string } {
  if (!input || !Number.isFinite(input.score) || input.score < 0 || input.score > 100 ||
    !Array.isArray(input.strengths) || input.strengths.length > 10 ||
    !Array.isArray(input.gaps) || input.gaps.length > 10 ||
    !validText(input.nextStep, 500) ||
    [...input.strengths, ...input.gaps].some(item => !validText(item, 300))) throw new Error("learning_feedback_invalid");
  return { score: Math.round(input.score * 100) / 100, strengths: input.strengths.map(v => v.trim()), gaps: input.gaps.map(v => v.trim()), nextStep: input.nextStep.trim() };
}

export function compareMasterySnapshots(
  previous: ObjectiveMastery,
  current: ObjectiveMastery,
): { delta: number; improved: boolean; regressed: boolean; confidenceDelta: number } {
  if (!previous || !current || previous.objectiveId !== current.objectiveId ||
    !Number.isFinite(previous.score) || !Number.isFinite(current.score) ||
    !Number.isFinite(previous.confidence) || !Number.isFinite(current.confidence)) throw new Error("mastery_snapshot_invalid");
  const delta = Math.round((current.score - previous.score) * 100) / 100;
  return { delta, improved: delta >= 3, regressed: delta <= -5, confidenceDelta: Math.round((current.confidence - previous.confidence) * 1000) / 1000 };
}

export function requireHumanReviewForMastery(
  mastery: ObjectiveMastery,
  evidence: LearningEvidence[],
): boolean {
  if (!mastery || !Array.isArray(evidence)) return true;
  return mastery.status === "mastered" &&
    (evidence.length < 3 || !evidence.some(item => item.reviewer === "human") ||
      !evidence.some(item => item.kind === "practical"));
}

export function buildAssessmentBlueprint(input: {
  objectives: string[]; questionCount: number; minimumPerObjective: number; passThreshold: number;
}): Record<string, number> {
  if (!input || !Array.isArray(input.objectives) || input.objectives.length < 1 || input.objectives.length > 30 ||
    input.objectives.some(id => !ID.test(id)) || new Set(input.objectives.map(id => id.toLowerCase())).size !== input.objectives.length ||
    !Number.isInteger(input.questionCount) || input.questionCount < input.objectives.length || input.questionCount > 100 ||
    !Number.isInteger(input.minimumPerObjective) || input.minimumPerObjective < 1 ||
    input.minimumPerObjective * input.objectives.length > input.questionCount ||
    !Number.isFinite(input.passThreshold) || input.passThreshold < 1 || input.passThreshold > 100) throw new Error("assessment_blueprint_invalid");
  const result: Record<string, number> = {};
  const base = input.minimumPerObjective;
  input.objectives.forEach(id => { result[id] = base; });
  let remaining = input.questionCount - base * input.objectives.length;
  for (let i = 0; remaining > 0; i = (i + 1) % input.objectives.length, remaining--) result[input.objectives[i]]++;
  return result;
}

export function validateAssessmentItemQuality(input: {
  prompt: string; options: string[]; correctOptionIndex: number; explanation: string; objectiveId: string; difficulty: number;
}): { valid: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!input || !validText(input.prompt, 1200)) reasons.push("assessment_prompt_invalid");
  if (!input || !Array.isArray(input.options) || input.options.length < 2 || input.options.length > 6 ||
    input.options.some(option => !validText(option, 300)) ||
    (Array.isArray(input?.options) && new Set(input.options.map(option => option.trim().toLowerCase())).size !== input.options.length)) reasons.push("assessment_options_invalid");
  if (!input || !Number.isInteger(input.correctOptionIndex) || input.correctOptionIndex < 0 || input.correctOptionIndex >= (input.options?.length ?? 0)) reasons.push("assessment_answer_key_invalid");
  if (!input || !validText(input.explanation, 1000)) reasons.push("assessment_explanation_invalid");
  if (!input || !ID.test(input.objectiveId)) reasons.push("assessment_objective_invalid");
  if (!input || !Number.isInteger(input.difficulty) || input.difficulty < 1 || input.difficulty > 5) reasons.push("assessment_difficulty_invalid");
  return { valid: reasons.length === 0, reasons };
}

export function detectLearningStagnation(history: Array<{ score: number; observedAt: string }>, minimumSamples = 4): boolean {
  if (!Array.isArray(history) || history.length > 100 || !Number.isInteger(minimumSamples) || minimumSamples < 3 || minimumSamples > 20) return false;
  if (history.length < minimumSamples || history.some(item => !item || !Number.isFinite(item.score) || item.score < 0 || item.score > 100 || !Number.isFinite(Date.parse(item.observedAt)))) return false;
  const sorted = [...history].sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  return sorted[sorted.length - 1].score - sorted[0].score < 3;
}

export function calculateCurriculumProgress(nodes: CurriculumNode[], mastery: Record<string, ObjectiveMastery>) {
  if (!Array.isArray(nodes) || !nodes.length || nodes.length > 500) throw new Error("curriculum_progress_invalid");
  const mastered = nodes.filter(node => mastery[node.id.toLowerCase()]?.status === "mastered").length;
  const provisional = nodes.filter(node => mastery[node.id.toLowerCase()]?.status === "provisional").length;
  return { total: nodes.length, mastered, provisional, remaining: nodes.length - mastered, percentMastered: Math.round(mastered / nodes.length * 10000) / 100 };
}

export function validateLearningPlanBudget(input: { objectives: number; totalMinutes: number; maxObjectives?: number; maxMinutes?: number }): boolean {
  return !!input && Number.isInteger(input.objectives) && input.objectives >= 1 &&
    input.objectives <= (input.maxObjectives ?? 20) && Number.isInteger(input.totalMinutes) &&
    input.totalMinutes >= input.objectives && input.totalMinutes <= (input.maxMinutes ?? 600) &&
    Number.isInteger(input.maxObjectives ?? 20) && (input.maxObjectives ?? 20) >= 1 && (input.maxObjectives ?? 20) <= 50 &&
    Number.isInteger(input.maxMinutes ?? 600) && (input.maxMinutes ?? 600) >= 1 && (input.maxMinutes ?? 600) <= 1_440;
}
