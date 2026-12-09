import { validateCurriculumGraph, type CurriculumNode, type ObjectiveMastery, type LearningEvidence } from "./learning-progression";

export type CycleStatus = "planned" | "active" | "paused" | "completed" | "cancelled";
export type CycleObjectiveStatus = "locked" | "ready" | "in_progress" | "completed" | "blocked";
export type CycleObjective = { objectiveId: string; prerequisiteIds: string[]; status: CycleObjectiveStatus; attempts: number; evidenceIds: string[]; masteryEvidenceCount: number; completedAt: string | null };
export type LearningCycle = {
  id: string; ownerId: string; curriculumId: string; version: number; status: CycleStatus;
  objectiveIds: string[]; objectives: CycleObjective[]; createdAt: string; updatedAt: string;
  startedAt: string | null; completedAt: string | null; cancelledAt: string | null;
};
export type CycleEvent = { id: string; cycleId: string; ownerId: string; type: "started" | "paused" | "resumed" | "objective_started" | "objective_completed" | "objective_blocked" | "objective_unblocked" | "objective_retry_scheduled" | "completed" | "cancelled"; objectiveId?: string; occurredAt: string };
export type CycleTransition = { cycle: LearningCycle; event: CycleEvent };
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const validId = (v: unknown): v is string => typeof v === "string" && ID.test(v);
const validDate = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));
const STATUSES: CycleStatus[] = ["planned", "active", "paused", "completed", "cancelled"];
const OBJECTIVE_STATUSES: CycleObjectiveStatus[] = ["locked", "ready", "in_progress", "completed", "blocked"];

function event(cycle: LearningCycle, id: string, type: CycleEvent["type"], now: Date, objectiveId?: string): CycleEvent {
  if (!validId(id) || !(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("learning_cycle_event_invalid");
  return { id, cycleId: cycle.id, ownerId: cycle.ownerId, type, ...(objectiveId ? { objectiveId } : {}), occurredAt: now.toISOString() };
}
function copyCycle(cycle: LearningCycle): LearningCycle {
  return { ...cycle, objectiveIds: [...cycle.objectiveIds], objectives: cycle.objectives.map(o => ({ ...o, prerequisiteIds: [...o.prerequisiteIds], evidenceIds: [...o.evidenceIds] })) };
}
export function validateLearningCycle(input: unknown): { valid: boolean; reasons: string[] } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, reasons: ["learning_cycle_invalid"] };
  const c = input as LearningCycle, reasons: string[] = [];
  if (![c.id, c.ownerId, c.curriculumId].every(validId)) reasons.push("learning_cycle_identity_invalid");
  if (!Number.isSafeInteger(c.version) || c.version < 1) reasons.push("learning_cycle_version_invalid");
  if (!STATUSES.includes(c.status)) reasons.push("learning_cycle_status_invalid");
  if (!Array.isArray(c.objectiveIds) || c.objectiveIds.length < 1 || c.objectiveIds.length > 500 || c.objectiveIds.some(id => !validId(id)) || new Set(c.objectiveIds.map(id => id.toLowerCase())).size !== c.objectiveIds.length) reasons.push("learning_cycle_objectives_invalid");
  if (!Array.isArray(c.objectives) || c.objectives.length !== c.objectiveIds?.length || c.objectives.some(o => !o || !validId(o.objectiveId) || !Array.isArray(o.prerequisiteIds) || o.prerequisiteIds.length > 30 || o.prerequisiteIds.some(id => !validId(id)) || !OBJECTIVE_STATUSES.includes(o.status) || !Number.isSafeInteger(o.attempts) || o.attempts < 0 || o.attempts > 1000 || !Array.isArray(o.evidenceIds) || o.evidenceIds.length > 100 || o.evidenceIds.some(id => !validId(id)) || new Set(o.evidenceIds).size !== o.evidenceIds.length || !Number.isSafeInteger(o.masteryEvidenceCount) || o.masteryEvidenceCount < 0 || o.masteryEvidenceCount > 1000 || !(o.completedAt === null || validDate(o.completedAt)))) reasons.push("learning_cycle_objective_state_invalid");
  if (Array.isArray(c.objectiveIds) && Array.isArray(c.objectives) && c.objectiveIds.length === c.objectives.length) {
    const positions = new Map(c.objectiveIds.map((id, i) => [String(id).toLowerCase(), i]));
    if (c.objectiveIds.some((id, i) => typeof id !== "string" || id.toLowerCase() !== (typeof c.objectives[i]?.objectiveId === "string" ? c.objectives[i].objectiveId.toLowerCase() : ""))) reasons.push("learning_cycle_objective_order_invalid");
    for (let i = 0; i < c.objectives.length; i++) {
      const item = c.objectives[i];
      if (Array.isArray(item?.prerequisiteIds) && item.prerequisiteIds.some(id => !positions.has(String(id).toLowerCase()) || (positions.get(String(id).toLowerCase()) ?? i) >= i)) reasons.push("learning_cycle_prerequisite_order_invalid");
    }
  }
  if (!validDate(c.createdAt) || !validDate(c.updatedAt) || Date.parse(c.updatedAt) < Date.parse(c.createdAt)) reasons.push("learning_cycle_timestamps_invalid");
  for (const field of ["startedAt", "completedAt", "cancelledAt"] as const) if (!(c[field] === null || validDate(c[field]))) reasons.push("learning_cycle_terminal_timestamp_invalid");
  if (c.status === "completed" && (!c.completedAt || !Array.isArray(c.objectives) || c.objectives.some(o => !o || o.status !== "completed"))) reasons.push("learning_cycle_completion_invariant");
  if (c.status === "cancelled" && (!c.cancelledAt || c.completedAt)) reasons.push("learning_cycle_cancellation_invariant");
  if (c.status === "planned" && (c.startedAt || c.completedAt || c.cancelledAt)) reasons.push("learning_cycle_planned_started_invariant");
  if (["active", "paused", "completed"].includes(c.status) && !c.startedAt) reasons.push("learning_cycle_started_timestamp_required");
  if (c.status === "active" && (c.completedAt || c.cancelledAt)) reasons.push("learning_cycle_active_terminal_timestamp");
  if (c.status === "paused" && (c.completedAt || c.cancelledAt)) reasons.push("learning_cycle_paused_terminal_timestamp");
  if (c.startedAt && (Date.parse(c.startedAt) < Date.parse(c.createdAt) || Date.parse(c.startedAt) > Date.parse(c.updatedAt))) reasons.push("learning_cycle_started_timestamp_out_of_bounds");
  if (c.completedAt && (Date.parse(c.completedAt) < Date.parse(c.startedAt ?? "") || Date.parse(c.completedAt) > Date.parse(c.updatedAt))) reasons.push("learning_cycle_completed_timestamp_invalid");
  if (c.cancelledAt && (Date.parse(c.cancelledAt) < Date.parse(c.createdAt) || Date.parse(c.cancelledAt) > Date.parse(c.updatedAt))) reasons.push("learning_cycle_cancelled_timestamp_invalid");
  if (Array.isArray(c.objectives)) {
    const completedIds = new Set(c.objectives.filter(item => item && item.status === "completed" && typeof item.objectiveId === "string").map(item => item.objectiveId.toLowerCase()));
    const inProgress = c.objectives.filter(item => item && item.status === "in_progress");
    if (inProgress.length > 1) reasons.push("learning_cycle_multiple_objectives_in_progress");
    if (inProgress.length && !["active", "paused"].includes(c.status)) reasons.push("learning_cycle_in_progress_status_invalid");
    const seenEvidence = new Set<string>();
    for (const item of c.objectives) {
      if (!item) continue;
      if ((item.status === "completed") !== (item.completedAt !== null)) reasons.push("learning_cycle_objective_completion_timestamp_invariant");
      if (item.status === "completed" && (Array.isArray(item.evidenceIds) ? item.evidenceIds.length : 0) + (Number.isSafeInteger(item.masteryEvidenceCount) ? item.masteryEvidenceCount : 0) < 1) reasons.push("learning_cycle_completed_objective_without_evidence");
      if (item.status !== "completed" && item.masteryEvidenceCount !== 0) reasons.push("learning_cycle_noncompleted_mastery_evidence_invalid");
      if (item.status === "in_progress" && item.attempts < 1) reasons.push("learning_cycle_in_progress_attempt_invalid");
      if (typeof item.objectiveId === "string" && Array.isArray(item.prerequisiteIds) && item.prerequisiteIds.some(id => typeof id === "string" && id.toLowerCase() === item.objectiveId.toLowerCase())) reasons.push("learning_cycle_objective_self_dependency");
      if (Array.isArray(item.prerequisiteIds) && item.prerequisiteIds.some(id => typeof id === "string" && !completedIds.has(id.toLowerCase())) && ["ready", "completed"].includes(item.status)) reasons.push("learning_cycle_prerequisite_state_invalid");
      if (item.status === "locked" && Array.isArray(item.prerequisiteIds) && item.prerequisiteIds.every(id => typeof id === "string" && completedIds.has(id.toLowerCase()))) reasons.push("learning_cycle_locked_objective_ready");
      for (const evidenceId of Array.isArray(item.evidenceIds) ? item.evidenceIds : []) {
        if (typeof evidenceId !== "string") continue;
        if (seenEvidence.has(evidenceId.toLowerCase())) reasons.push("learning_cycle_duplicate_evidence_reference");
        seenEvidence.add(evidenceId.toLowerCase());
      }
      if (item.completedAt && (Date.parse(item.completedAt) < Date.parse(c.createdAt) || Date.parse(item.completedAt) > Date.parse(c.updatedAt))) reasons.push("learning_cycle_objective_timestamp_out_of_bounds");
    }
    if (c.status === "completed" && c.objectives.some(item => !item || item.status !== "completed")) reasons.push("learning_cycle_completed_with_open_objectives");
    if (c.status === "active" && c.objectives.every(item => !!item && item.status === "completed")) reasons.push("learning_cycle_active_after_all_objectives_completed");
  }
  return { valid: reasons.length === 0, reasons: [...new Set(reasons)] };
}

/** Builds a prerequisite-ordered cycle; mastered objectives are pre-completed only with mastery evidence. */
export function createLearningCycle(input: { id: string; ownerId: string; curriculumId: string; nodes: CurriculumNode[]; mastery: ObjectiveMastery[]; now?: Date }): LearningCycle {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("learning_cycle_input_invalid");
  const now = input.now ?? new Date();
  const graph = validateCurriculumGraph(input.nodes);
  if (!validId(input.id) || !validId(input.ownerId) || !validId(input.curriculumId) || !graph.valid || !Array.isArray(input.mastery) || input.mastery.length > 500 || input.mastery.some(m => !m || typeof m.objectiveId !== "string" || !validId(m.objectiveId) || !Number.isFinite(m.score) || m.score < 0 || m.score > 100 || !Number.isFinite(m.confidence) || m.confidence < 0 || m.confidence > 1 || !Number.isSafeInteger(m.evidenceCount) || m.evidenceCount < 0 || !["not_started", "developing", "provisional", "mastered", "stale"].includes(m.status)) || !(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("learning_cycle_input_invalid");
  const graphIds = new Set(input.nodes.map(node => node.id.toLowerCase()));
  const masteryIds = input.mastery.map(m => m.objectiveId.toLowerCase());
  if (new Set(masteryIds).size !== masteryIds.length || masteryIds.some(id => !graphIds.has(id))) throw new Error("learning_cycle_mastery_mapping_invalid");
  const masteryById = new Map(input.mastery.map(m => [m.objectiveId.toLowerCase(), m]));
  const objectiveIds = graph.topologicalOrder;
  const nodesById = new Map(input.nodes.map(node => [node.id.toLowerCase(), node]));
  const precompletedIds = new Set<string>();
  const objectives = objectiveIds.map(objectiveId => {
    const m = masteryById.get(objectiveId);
    const prerequisiteIds = [...(nodesById.get(objectiveId)?.prerequisites ?? [])].map(id => id.toLowerCase());
    const prerequisitesMet = prerequisiteIds.every(id => precompletedIds.has(id));
    const completed = prerequisitesMet && !!m && m.status === "mastered" && m.evidenceCount > 0 && m.confidence >= 0.85 && m.score >= 85;
    if (completed) precompletedIds.add(objectiveId.toLowerCase());
    return { objectiveId, prerequisiteIds, status: completed ? "completed" as const : "locked" as const, attempts: 0, evidenceIds: [], masteryEvidenceCount: completed ? m!.evidenceCount : 0, completedAt: completed ? now.toISOString() : null };
  });
  const cycle: LearningCycle = { id: input.id, ownerId: input.ownerId, curriculumId: input.curriculumId, version: 1, status: "planned", objectiveIds, objectives, createdAt: now.toISOString(), updatedAt: now.toISOString(), startedAt: null, completedAt: null, cancelledAt: null };
  refreshReadyObjectives(cycle);
  return cycle;
}
function refreshReadyObjectives(cycle: LearningCycle): void {
  const completed = new Set(cycle.objectives.filter(o => o.status === "completed").map(o => o.objectiveId.toLowerCase()));
  for (const item of cycle.objectives) {
    if (item.status === "completed" || item.status === "in_progress" || item.status === "blocked") continue;
    const prerequisitesMet = item.prerequisiteIds.every(id => completed.has(id.toLowerCase()));
    if (prerequisitesMet) item.status = "ready";
  }
}
export function startLearningCycle(current: LearningCycle, ownerId: string, eventId: string, now = new Date()): CycleTransition {
  if (!validateLearningCycle(current).valid || current.ownerId !== ownerId || current.status !== "planned" || !(now instanceof Date) || !Number.isFinite(now.getTime()) || now.getTime() < Date.parse(current.updatedAt)) throw new Error("learning_cycle_start_denied");
  const next = copyCycle(current); next.status = "active"; next.startedAt = now.toISOString(); next.updatedAt = now.toISOString(); next.version++;
  const ready = next.objectives.find(o => o.status === "ready");
  if (!ready && next.objectives.every(o => o.status === "completed")) { next.status = "completed"; next.completedAt = now.toISOString(); }
  return { cycle: next, event: event(next, eventId, next.status === "completed" ? "completed" : "started", now, ready?.objectiveId) };
}
export function pauseLearningCycle(current: LearningCycle, ownerId: string, eventId: string, now = new Date()): CycleTransition {
  if (!validateLearningCycle(current).valid || current.ownerId !== ownerId || current.status !== "active" || !(now instanceof Date) || !Number.isFinite(now.getTime()) || now.getTime() < Date.parse(current.updatedAt)) throw new Error("learning_cycle_pause_denied");
  const next = copyCycle(current); next.status = "paused"; next.updatedAt = now.toISOString(); next.version++;
  return { cycle: next, event: event(next, eventId, "paused", now) };
}
export function resumeLearningCycle(current: LearningCycle, ownerId: string, eventId: string, now = new Date()): CycleTransition {
  if (!validateLearningCycle(current).valid || current.ownerId !== ownerId || current.status !== "paused" || !(now instanceof Date) || !Number.isFinite(now.getTime()) || now.getTime() < Date.parse(current.updatedAt)) throw new Error("learning_cycle_resume_denied");
  const next = copyCycle(current); next.status = "active"; next.updatedAt = now.toISOString(); next.version++;
  return { cycle: next, event: event(next, eventId, "resumed", now) };
}
export function beginCycleObjective(current: LearningCycle, ownerId: string, objectiveId: string, eventId: string, expectedVersion: number, now = new Date()): CycleTransition {
  if (!validateLearningCycle(current).valid || current.ownerId !== ownerId || current.status !== "active" || current.version !== expectedVersion || !validId(objectiveId) || !(now instanceof Date) || !Number.isFinite(now.getTime()) || now.getTime() < Date.parse(current.updatedAt)) throw new Error("learning_cycle_objective_start_denied");
  const next = copyCycle(current), item = next.objectives.find(o => o.objectiveId.toLowerCase() === objectiveId.toLowerCase());
  if (!item || item.status !== "ready" || next.objectives.some(o => o.status === "in_progress")) throw new Error("learning_cycle_objective_not_ready");
  item.status = "in_progress"; item.attempts++; next.updatedAt = now.toISOString(); next.version++;
  return { cycle: next, event: event(next, eventId, "objective_started", now, item.objectiveId) };
}
export function completeCycleObjective(current: LearningCycle, input: { ownerId: string; objectiveId: string; evidence: LearningEvidence[]; eventId: string; expectedVersion: number; now?: Date }): CycleTransition {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("learning_cycle_objective_completion_denied");
  const now = input.now ?? new Date();
  if (!validateLearningCycle(current).valid || current.ownerId !== input.ownerId || current.status !== "active" || current.version !== input.expectedVersion || !validId(input.objectiveId) || !(now instanceof Date) || !Number.isFinite(now.getTime()) || now.getTime() < Date.parse(current.updatedAt) || !Array.isArray(input.evidence) || input.evidence.length < 1 || input.evidence.length > 20) throw new Error("learning_cycle_objective_completion_denied");
  const next = copyCycle(current), item = next.objectives.find(o => o.objectiveId.toLowerCase() === input.objectiveId.toLowerCase());
  if (!item || item.status !== "in_progress") throw new Error("learning_cycle_objective_not_in_progress");
  const evidenceIds = new Set<string>();
  for (const e of input.evidence) {
    if (!e || typeof e !== "object" || !validId(e.id) || !validId(e.objectiveId) || e.objectiveId.toLowerCase() !== item.objectiveId.toLowerCase() || !["quiz", "practical", "explanation", "review"].includes(e.kind) || !Number.isFinite(e.score) || e.score < 0 || e.score > 100 || !Number.isFinite(e.reliability) || e.reliability < 0 || e.reliability > 1 || !validDate(e.observedAt) || Date.parse(e.observedAt) > now.getTime() || !["system", "teacher", "human"].includes(e.reviewer) || evidenceIds.has(e.id)) throw new Error("learning_cycle_evidence_invalid");
    evidenceIds.add(e.id);
  }
  item.status = "completed"; item.evidenceIds = [...evidenceIds]; item.masteryEvidenceCount = input.evidence.length; item.completedAt = now.toISOString(); next.updatedAt = now.toISOString(); next.version++;
  // A cycle only advances when the evidence set contains at least one credible, passing observation.
  if (!input.evidence.some(e => e.score >= 70 && e.reliability >= 0.7)) throw new Error("learning_cycle_evidence_below_threshold");
  refreshReadyObjectives(next);
  if (next.objectives.every(o => o.status === "completed")) { next.status = "completed"; next.completedAt = now.toISOString(); }
  return { cycle: next, event: event(next, input.eventId, next.status === "completed" ? "completed" : "objective_completed", now, item.objectiveId) };
}
export function blockCycleObjective(current: LearningCycle, ownerId: string, objectiveId: string, eventId: string, expectedVersion: number, now = new Date()): CycleTransition {
  if (!validId(objectiveId)) throw new Error("learning_cycle_objective_not_blockable");
  if (!validateLearningCycle(current).valid || current.ownerId !== ownerId || current.status !== "active" || current.version !== expectedVersion || !(now instanceof Date) || !Number.isFinite(now.getTime()) || now.getTime() < Date.parse(current.updatedAt)) throw new Error("learning_cycle_block_denied");
  if (!validId(objectiveId)) throw new Error("learning_cycle_objective_not_blockable");
  const next = copyCycle(current), item = next.objectives.find(o => o.objectiveId.toLowerCase() === objectiveId.toLowerCase());
  if (!item || !["locked", "ready", "in_progress"].includes(item.status)) throw new Error("learning_cycle_objective_not_blockable");
  item.status = "blocked"; next.updatedAt = now.toISOString(); next.version++;
  return { cycle: next, event: event(next, eventId, "objective_blocked", now, item.objectiveId) };
}
export function cancelLearningCycle(current: LearningCycle, ownerId: string, eventId: string, expectedVersion: number, now = new Date()): CycleTransition {
  if (!validateLearningCycle(current).valid || current.ownerId !== ownerId || !["planned", "active", "paused"].includes(current.status) || current.version !== expectedVersion || !(now instanceof Date) || !Number.isFinite(now.getTime()) || now.getTime() < Date.parse(current.updatedAt)) throw new Error("learning_cycle_cancel_denied");
  const next = copyCycle(current);
  for (const objective of next.objectives) if (objective.status === "in_progress") objective.status = "ready";
  next.status = "cancelled"; next.cancelledAt = now.toISOString(); next.updatedAt = now.toISOString(); next.version++;
  return { cycle: next, event: event(next, eventId, "cancelled", now) };
}
export function getNextCycleObjective(cycle: LearningCycle, ownerId: string): CycleObjective | null {
  if (!validateLearningCycle(cycle).valid || cycle.ownerId !== ownerId) throw new Error("learning_cycle_owner_mismatch");
  const item = cycle.objectives.find(o => o.status === "ready" || o.status === "in_progress");
  return item ? { ...item, evidenceIds: [...item.evidenceIds] } : null;
}
export function summarizeLearningCycle(cycle: LearningCycle, ownerId: string): { total: number; completed: number; blocked: number; remaining: number; percent: number; status: CycleStatus } {
  if (!validateLearningCycle(cycle).valid || cycle.ownerId !== ownerId) throw new Error("learning_cycle_owner_mismatch");
  const total = cycle.objectives.length, completed = cycle.objectives.filter(o => o.status === "completed").length, blocked = cycle.objectives.filter(o => o.status === "blocked").length;
  return { total, completed, blocked, remaining: total - completed, percent: Math.round(completed / total * 10000) / 100, status: cycle.status };
}
export function validateCycleEvent(input: unknown, expectedOwnerId: string): boolean {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const e = input as CycleEvent;
  const objectiveEvent = ["objective_started", "objective_completed", "objective_blocked", "objective_unblocked", "objective_retry_scheduled"].includes(e.type);
  const optionalObjectiveEvent = ["started", "completed"].includes(e.type);
  return validId(expectedOwnerId) && e.ownerId === expectedOwnerId && validId(e.id) && validId(e.cycleId) && ["started", "paused", "resumed", "objective_started", "objective_completed", "objective_blocked", "objective_unblocked", "objective_retry_scheduled", "completed", "cancelled"].includes(e.type) && validDate(e.occurredAt) && (objectiveEvent ? validId(e.objectiveId) : optionalObjectiveEvent ? (e.objectiveId === undefined || validId(e.objectiveId)) : e.objectiveId === undefined);
}

/** Reopens an explicitly blocked objective only after every prerequisite has completed. */
export function unblockCycleObjective(current: LearningCycle, ownerId: string, objectiveId: string, eventId: string, expectedVersion: number, now = new Date()): CycleTransition {
  if (!validateLearningCycle(current).valid || current.ownerId !== ownerId || current.status !== "active" || current.version !== expectedVersion || !validId(objectiveId) || !(now instanceof Date) || !Number.isFinite(now.getTime()) || now.getTime() < Date.parse(current.updatedAt)) throw new Error("learning_cycle_unblock_denied");
  const next = copyCycle(current), item = next.objectives.find(o => o.objectiveId.toLowerCase() === objectiveId.toLowerCase());
  const completed = new Set(next.objectives.filter(o => o.status === "completed").map(o => o.objectiveId.toLowerCase()));
  if (!item || item.status !== "blocked" || !item.prerequisiteIds.every(id => completed.has(id.toLowerCase()))) throw new Error("learning_cycle_prerequisites_unmet");
  item.status = "ready"; next.updatedAt = now.toISOString(); next.version++;
  return { cycle: next, event: event(next, eventId, "objective_unblocked", now, item.objectiveId) };
}

/** Releases a failed in-progress attempt back to ready without erasing its attempt count. */
export function retryCycleObjective(current: LearningCycle, input: { ownerId: string; objectiveId: string; eventId: string; expectedVersion: number; now?: Date }): CycleTransition {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("learning_cycle_retry_denied");
  const now = input.now ?? new Date();
  if (!validateLearningCycle(current).valid || current.ownerId !== input.ownerId || current.status !== "active" || current.version !== input.expectedVersion || !validId(input.objectiveId) || !validId(input.eventId) || !(now instanceof Date) || !Number.isFinite(now.getTime()) || now.getTime() < Date.parse(current.updatedAt)) throw new Error("learning_cycle_retry_denied");
  const next = copyCycle(current), item = next.objectives.find(o => o.objectiveId.toLowerCase() === input.objectiveId.toLowerCase());
  if (!item || item.status !== "in_progress" || item.attempts >= 1000) throw new Error("learning_cycle_retry_not_allowed");
  item.status = "ready"; next.updatedAt = now.toISOString(); next.version++;
  return { cycle: next, event: event(next, input.eventId, "objective_retry_scheduled", now, item.objectiveId) };
}

/** Creates a stable, owner-scoped view without exposing mutable references. */
export function getCycleObjective(cycle: LearningCycle, ownerId: string, objectiveId: string): CycleObjective | null {
  if (!validateLearningCycle(cycle).valid || cycle.ownerId !== ownerId || !validId(objectiveId)) throw new Error("learning_cycle_owner_mismatch");
  const item = cycle.objectives.find(o => o.objectiveId.toLowerCase() === objectiveId.toLowerCase());
  return item ? { ...item, prerequisiteIds: [...item.prerequisiteIds], evidenceIds: [...item.evidenceIds] } : null;
}

/** Returns a bounded page of objective state for large curricula. */
export function listCycleObjectives(cycle: LearningCycle, ownerId: string, offset = 0, limit = 50): { items: CycleObjective[]; nextOffset: number | null } {
  if (!validateLearningCycle(cycle).valid || cycle.ownerId !== ownerId || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("learning_cycle_page_invalid");
  const items = cycle.objectives.slice(offset, offset + limit).map(o => ({ ...o, prerequisiteIds: [...o.prerequisiteIds], evidenceIds: [...o.evidenceIds] }));
  const next = offset + items.length;
  return { items, nextOffset: next < cycle.objectives.length ? next : null };
}

/** Verifies event-to-cycle binding and rejects future or pre-creation events. */
export function validateCycleEventForCycle(input: unknown, cycle: LearningCycle): boolean {
  if (!validateLearningCycle(cycle).valid || !validateCycleEvent(input, cycle.ownerId)) return false;
  const e = input as CycleEvent;
  const occurred = Date.parse(e.occurredAt);
  if (e.cycleId !== cycle.id || occurred < Date.parse(cycle.createdAt) || occurred > Date.parse(cycle.updatedAt)) return false;
  if (e.objectiveId && !cycle.objectiveIds.some(id => id.toLowerCase() === e.objectiveId!.toLowerCase())) return false;
  return true;
}

export type CycleCommandEnvelope = {
  ownerId: string;
  cycleId: string;
  eventId: string;
  expectedVersion: number;
  type: CycleEvent["type"];
  occurredAt: string;
  objectiveId?: string;
};

/** Validates a command before an API/database layer attempts compare-and-swap. */
export function validateCycleCommandEnvelope(input: unknown, expectedOwnerId: string): input is CycleCommandEnvelope {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const command = input as CycleCommandEnvelope;
  const allowedKeys = new Set(["ownerId", "cycleId", "eventId", "expectedVersion", "type", "occurredAt", "objectiveId"]);
  if (Object.keys(input).some(key => !allowedKeys.has(key))) return false;
  const objectiveEvent = ["objective_started", "objective_completed", "objective_blocked", "objective_unblocked", "objective_retry_scheduled"].includes(command.type);
  const optionalObjectiveEvent = ["started", "completed"].includes(command.type);
  const knownType = ["started", "paused", "resumed", "objective_started", "objective_completed", "objective_blocked", "objective_unblocked", "objective_retry_scheduled", "completed", "cancelled"].includes(command.type);
  return validId(expectedOwnerId) && command.ownerId === expectedOwnerId &&
    validId(command.cycleId) && validId(command.eventId) && Number.isSafeInteger(command.expectedVersion) &&
    command.expectedVersion >= 1 && knownType && validDate(command.occurredAt) &&
    (objectiveEvent ? validId(command.objectiveId) : optionalObjectiveEvent ? (command.objectiveId === undefined || validId(command.objectiveId)) : command.objectiveId === undefined);
}

/** A stable key for a unique owner/cycle/event tuple; persistence must enforce uniqueness. */
export function cycleEventIdempotencyKey(ownerId: string, cycleId: string, eventId: string): string {
  if (![ownerId, cycleId, eventId].every(validId)) throw new Error("learning_cycle_idempotency_identity_invalid");
  return `cycle-event:${ownerId.toLowerCase()}:${cycleId.toLowerCase()}:${eventId.toLowerCase()}`;
}

/** Checks optimistic-concurrency and lifecycle preconditions without mutating the aggregate. */
export function canApplyCycleCommand(cycle: LearningCycle, command: unknown, expectedOwnerId: string): { accepted: boolean; reason: string | null } {
  if (!validateLearningCycle(cycle).valid) return { accepted: false, reason: "cycle_invalid" };
  if (!validateCycleCommandEnvelope(command, expectedOwnerId)) return { accepted: false, reason: "command_invalid" };
  if (cycle.ownerId !== expectedOwnerId || command.ownerId !== cycle.ownerId || command.cycleId !== cycle.id) return { accepted: false, reason: "owner_or_cycle_mismatch" };
  if (command.expectedVersion !== cycle.version) return { accepted: false, reason: "version_conflict" };
  const allowedStatuses: Record<CycleEvent["type"], CycleStatus[]> = {
    started: ["planned"], paused: ["active"], resumed: ["paused"],
    objective_started: ["active"], objective_completed: ["active"], objective_blocked: ["active"],
    objective_unblocked: ["active"], objective_retry_scheduled: ["active"],
    completed: ["planned", "active"], cancelled: ["planned", "active", "paused"],
  };
  if (!allowedStatuses[command.type]?.includes(cycle.status)) return { accepted: false, reason: "command_transition_not_allowed" };
  if (isLearningCycleTerminal(cycle)) return { accepted: false, reason: "cycle_terminal" };
  if (Date.parse(command.occurredAt) < Date.parse(cycle.updatedAt)) return { accepted: false, reason: "command_timestamp_stale" };
  if (command.objectiveId && !cycle.objectiveIds.some(id => id.toLowerCase() === command.objectiveId!.toLowerCase())) return { accepted: false, reason: "objective_not_in_cycle" };
  return { accepted: true, reason: null };
}

/** Validates a bounded chronological event batch before a repository persists it. */
export function validateCycleEventBatch(input: unknown, cycle: LearningCycle, maxEvents = 500): { valid: boolean; reasons: string[] } {
  if (!validateLearningCycle(cycle).valid || !Array.isArray(input) || !Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > 500 || input.length > maxEvents) {
    return { valid: false, reasons: ["learning_cycle_event_batch_invalid"] };
  }
  const reasons: string[] = [];
  const ids = new Set<string>();
  let previousAt = Number.NEGATIVE_INFINITY;
  for (const value of input) {
    if (!validateCycleEventForCycle(value, cycle)) { reasons.push("learning_cycle_event_batch_binding_invalid"); continue; }
    const item = value as CycleEvent;
    const id = item.id.toLowerCase();
    const occurredAt = Date.parse(item.occurredAt);
    if (ids.has(id)) reasons.push("learning_cycle_event_batch_duplicate_id");
    if (occurredAt < previousAt) reasons.push("learning_cycle_event_batch_out_of_order");
    ids.add(id);
    previousAt = occurredAt;
  }
  return { valid: reasons.length === 0, reasons: [...new Set(reasons)] };
}

/** Returns an owner-scoped, immutable-by-copy checkpoint for recovery and UI polling. */
export function buildCycleCheckpoint(cycle: LearningCycle, ownerId: string): {
  cycleId: string; version: number; status: CycleStatus; updatedAt: string;
  total: number; completed: number; ready: number; inProgress: number; blocked: number;
  nextObjectiveId: string | null;
} {
  if (!validateLearningCycle(cycle).valid || cycle.ownerId !== ownerId) throw new Error("learning_cycle_owner_mismatch");
  const count = (status: CycleObjectiveStatus) => cycle.objectives.filter(item => item.status === status).length;
  const next = cycle.objectives.find(item => item.status === "in_progress" || item.status === "ready");
  return {
    cycleId: cycle.id, version: cycle.version, status: cycle.status, updatedAt: cycle.updatedAt,
    total: cycle.objectives.length, completed: count("completed"), ready: count("ready"),
    inProgress: count("in_progress"), blocked: count("blocked"), nextObjectiveId: next?.objectiveId ?? null,
  };
}

export function isLearningCycleTerminal(cycle: LearningCycle): boolean {
  if (!validateLearningCycle(cycle).valid) throw new Error("learning_cycle_invalid");
  return cycle.status === "completed" || cycle.status === "cancelled";
}
