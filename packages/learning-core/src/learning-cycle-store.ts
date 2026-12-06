import {
  canApplyCycleCommand,
  cycleEventIdempotencyKey,
  validateCycleCommandEnvelope,
  validateCycleEventForCycle,
  validateLearningCycle,
  type CycleCommandEnvelope,
  type CycleEvent,
  type CycleTransition,
  type LearningCycle,
} from "./learning-cycle";

export type StoredCycleEvent = { event: CycleEvent; commandFingerprint: string };
export type CycleOutboxRecord = {
  idempotencyKey: string;
  ownerId: string;
  cycleId: string;
  eventId: string;
  eventType: CycleEvent["type"];
  aggregateVersion: number;
  occurredAt: string;
};

/**
 * Transactional persistence port. Implementations MUST run every method called
 * inside transaction() on one database transaction and enforce unique keys for
 * (ownerId, cycleId, eventId), the aggregate version and outbox idempotencyKey.
 */
export interface LearningCycleUnitOfWork {
  getCycleForUpdate(ownerId: string, cycleId: string): Promise<LearningCycle | null>;
  getEvent(ownerId: string, cycleId: string, eventId: string): Promise<StoredCycleEvent | null>;
  saveCycle(ownerId: string, cycleId: string, expectedVersion: number, next: LearningCycle): Promise<boolean>;
  appendEvent(record: StoredCycleEvent): Promise<boolean>;
  insertOutbox(record: CycleOutboxRecord): Promise<boolean>;
}
export interface LearningCycleRepository {
  transaction<T>(work: (unit: LearningCycleUnitOfWork) => Promise<T>): Promise<T>;
}
export type CycleCommandResult =
  | { status: "applied"; replayed: false; cycle: LearningCycle; event: CycleEvent; outboxKey: string }
  | { status: "replayed"; replayed: true; cycle: LearningCycle; event: CycleEvent; outboxKey: string }
  | { status: "conflict"; replayed: false; reason: string };

function cloneCycle(cycle: LearningCycle): LearningCycle {
  return { ...cycle, objectiveIds: [...cycle.objectiveIds], objectives: cycle.objectives.map(item => ({ ...item, prerequisiteIds: [...item.prerequisiteIds], evidenceIds: [...item.evidenceIds] })) };
}

/** Stable serialization of the command identity, including expectedVersion. */
export function cycleCommandFingerprint(command: CycleCommandEnvelope): string {
  return [command.ownerId.toLowerCase(), command.cycleId.toLowerCase(), command.eventId.toLowerCase(),
    String(command.expectedVersion), command.type, command.objectiveId?.toLowerCase() ?? "",
    new Date(command.occurredAt).toISOString()].join("|");
}

/**
 * Applies a domain transition with event and outbox writes in one repository
 * transaction. Authentication is deliberately external: expectedOwnerId must
 * come from the server-side authenticated principal, never the request body.
 */
export async function executeLearningCycleCommand(input: {
  repository: LearningCycleRepository;
  expectedOwnerId: string;
  command: unknown;
  transition: (current: LearningCycle, command: CycleCommandEnvelope) => CycleTransition;
}): Promise<CycleCommandResult> {
  const { repository, expectedOwnerId, command, transition } = input;
  if (!repository || typeof repository.transaction !== "function" || typeof transition !== "function" ||
      !validateCycleCommandEnvelope(command, expectedOwnerId)) return { status: "conflict", replayed: false, reason: "command_invalid" };
  const envelope = command;
  const fingerprint = cycleCommandFingerprint(envelope);
  const outboxKey = cycleEventIdempotencyKey(envelope.ownerId, envelope.cycleId, envelope.eventId);
  return repository.transaction(async unit => {
    const previous = await unit.getEvent(envelope.ownerId, envelope.cycleId, envelope.eventId);
    if (previous) {
      if (previous.commandFingerprint !== fingerprint) return { status: "conflict", replayed: false, reason: "event_id_reused" };
      const current = await unit.getCycleForUpdate(envelope.ownerId, envelope.cycleId);
      if (!current || !validateLearningCycle(current).valid || current.ownerId !== expectedOwnerId ||
          previous.event.id !== envelope.eventId || previous.event.ownerId !== expectedOwnerId || previous.event.cycleId !== envelope.cycleId ||
          !validateCycleEventForCycle(previous.event, current)) throw new Error("learning_cycle_event_without_valid_aggregate");
      return { status: "replayed", replayed: true, cycle: cloneCycle(current), event: { ...previous.event }, outboxKey };
    }
    const current = await unit.getCycleForUpdate(expectedOwnerId, envelope.cycleId);
    if (!current) return { status: "conflict", replayed: false, reason: "cycle_not_found" };
    const decision = canApplyCycleCommand(current, envelope, expectedOwnerId);
    if (!decision.accepted) return { status: "conflict", replayed: false, reason: decision.reason ?? "command_rejected" };
    const result = transition(cloneCycle(current), envelope);
    if (!result || !result.cycle || !result.event || !validateLearningCycle(result.cycle).valid ||
        result.cycle.ownerId !== expectedOwnerId || result.cycle.id !== current.id || result.cycle.version !== current.version + 1 ||
        result.event.ownerId !== expectedOwnerId || result.event.cycleId !== current.id || result.event.id !== envelope.eventId ||
        !(result.event.type === envelope.type || (envelope.type === "started" && result.event.type === "completed")) || (envelope.objectiveId ? result.event.objectiveId !== envelope.objectiveId : !["started", "completed"].includes(envelope.type) && result.event.objectiveId !== undefined) ||
        result.event.occurredAt !== new Date(envelope.occurredAt).toISOString() || !validateCycleEventForCycle(result.event, result.cycle)) {
      throw new Error("learning_cycle_transition_result_invalid");
    }
    const saved = await unit.saveCycle(expectedOwnerId, current.id, current.version, result.cycle);
    if (!saved) return { status: "conflict", replayed: false, reason: "version_conflict" };
    const appended = await unit.appendEvent({ event: { ...result.event }, commandFingerprint: fingerprint });
    if (!appended) throw new Error("learning_cycle_event_insert_conflict");
    const queued = await unit.insertOutbox({ idempotencyKey: outboxKey, ownerId: expectedOwnerId, cycleId: current.id,
      eventId: result.event.id, eventType: result.event.type, aggregateVersion: result.cycle.version, occurredAt: result.event.occurredAt });
    if (!queued) throw new Error("learning_cycle_outbox_insert_conflict");
    return { status: "applied", replayed: false, cycle: cloneCycle(result.cycle), event: { ...result.event }, outboxKey };
  });
}

/** Bounded owner-scoped event page contract for repository adapters. */
export type CycleEventCursor = { occurredAt: string; eventId: string };
export function validateCycleEventPageRequest(input: unknown): input is { ownerId: string; cycleId: string; limit: number; cursor?: CycleEventCursor } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const value = input as { ownerId?: unknown; cycleId?: unknown; limit?: unknown; cursor?: unknown };
  if (typeof value.ownerId !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value.ownerId) ||
      typeof value.cycleId !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value.cycleId) ||
      !Number.isSafeInteger(value.limit) || (value.limit as number) < 1 || (value.limit as number) > 100) return false;
  if (value.cursor === undefined) return true;
  if (!value.cursor || typeof value.cursor !== "object" || Array.isArray(value.cursor)) return false;
  const cursor = value.cursor as { occurredAt?: unknown; eventId?: unknown };
  return typeof cursor.occurredAt === "string" && Number.isFinite(Date.parse(cursor.occurredAt)) &&
    typeof cursor.eventId === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(cursor.eventId);
}