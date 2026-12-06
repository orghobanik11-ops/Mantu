import { describe, expect, it } from "vitest";
import { startLearningCycle, pauseLearningCycle, type LearningCycle } from "./learning-cycle";
import { cycleCommandFingerprint, executeLearningCycleCommand, validateCycleEventPageRequest, type CycleOutboxRecord, type LearningCycleRepository, type LearningCycleUnitOfWork, type StoredCycleEvent } from "./learning-cycle-store";
import type { CycleCommandEnvelope } from "./learning-cycle";
import { createLearningCycle } from "./learning-cycle";
import type { CurriculumNode } from "./learning-progression";

const now = new Date("2026-12-06T12:00:00.000Z");
const nodes: CurriculumNode[] = [{ id: "basics", title: "Basics", objective: "Learn basics", prerequisites: [], level: 1, estimatedMinutes: 20, tags: ["start"] }];
const initial = () => createLearningCycle({ id: "cycle-1", ownerId: "owner-1", curriculumId: "math", nodes, mastery: [], now });

class MemoryRepository implements LearningCycleRepository {
  cycle: LearningCycle;
  events = new Map<string, StoredCycleEvent>();
  outbox = new Map<string, CycleOutboxRecord>();
  constructor(cycle = initial()) { this.cycle = cycle; }
  async transaction<T>(work: (unit: LearningCycleUnitOfWork) => Promise<T>): Promise<T> {
    const beforeCycle = structuredClone(this.cycle), beforeEvents = structuredClone(this.events), beforeOutbox = structuredClone(this.outbox);
    const unit: LearningCycleUnitOfWork = {
      getCycleForUpdate: async (ownerId, cycleId) => ownerId === this.cycle.ownerId && cycleId === this.cycle.id ? structuredClone(this.cycle) : null,
      getEvent: async (ownerId, cycleId, eventId) => { const found = this.events.get(`${ownerId}:${cycleId}:${eventId}`); return found ? structuredClone(found) : null; },
      saveCycle: async (ownerId, cycleId, expectedVersion, next) => {
        if (ownerId !== this.cycle.ownerId || cycleId !== this.cycle.id || expectedVersion !== this.cycle.version) return false;
        this.cycle = structuredClone(next); return true;
      },
      appendEvent: async record => { const key = `${record.event.ownerId}:${record.event.cycleId}:${record.event.id}`; if (this.events.has(key)) return false; this.events.set(key, structuredClone(record)); return true; },
      insertOutbox: async record => { if (this.outbox.has(record.idempotencyKey)) return false; this.outbox.set(record.idempotencyKey, structuredClone(record)); return true; },
    };
    try { return await work(unit); } catch (error) { this.cycle = beforeCycle; this.events = beforeEvents; this.outbox = beforeOutbox; throw error; }
  }
}
const startCommand = (expectedVersion = 1): CycleCommandEnvelope => ({ ownerId: "owner-1", cycleId: "cycle-1", eventId: "event-1", expectedVersion, type: "started", occurredAt: now.toISOString() });
const startTransition = (current: LearningCycle, command: CycleCommandEnvelope) => startLearningCycle(current, command.ownerId, command.eventId, new Date(command.occurredAt));

describe("Learning Cycle transactional repository orchestration", () => {
  it("applies aggregate, event and outbox atomically", async () => {
    const repo = new MemoryRepository(); const result = await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: startTransition });
    expect(result.status).toBe("applied"); expect(repo.cycle.status).toBe("active"); expect(repo.events.size).toBe(1); expect(repo.outbox.size).toBe(1);
  });
  it("replays the same command without incrementing the aggregate twice", async () => {
    const repo = new MemoryRepository(); await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: startTransition });
    const replay = await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: startTransition });
    expect(replay.status).toBe("replayed"); expect(repo.cycle.version).toBe(2); expect(repo.events.size).toBe(1); expect(repo.outbox.size).toBe(1);
  });
  it("rejects reuse of an event ID for a different command", async () => {
    const repo = new MemoryRepository(); await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: startTransition });
    const reused = { ...startCommand(), type: "paused" as const };
    const result = await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: reused, transition: startTransition });
    expect(result).toMatchObject({ status: "conflict", reason: "event_id_reused" });
  });
  it("does not trust a caller-supplied owner different from the authenticated owner", async () => {
    const repo = new MemoryRepository(); const result = await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "someone-else", command: startCommand(), transition: startTransition });
    expect(result).toMatchObject({ status: "conflict", reason: "command_invalid" }); expect(repo.events.size).toBe(0);
  });
  it("returns a stable not-found conflict for an absent aggregate", async () => {
    const repo = new MemoryRepository(); const command = { ...startCommand(), cycleId: "missing" };
    const result = await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command, transition: startTransition });
    expect(result).toMatchObject({ status: "conflict", reason: "cycle_not_found" });
  });
  it("rejects stale expected versions before invoking the transition", async () => {
    const repo = new MemoryRepository(); let called = false;
    const result = await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(8), transition: current => { called = true; return startLearningCycle(current, "owner-1", "event-1", now); } });
    expect(result).toMatchObject({ status: "conflict", reason: "version_conflict" }); expect(called).toBe(false);
  });
  it("rejects transition results that change aggregate identity or version incorrectly", async () => {
    const repo = new MemoryRepository();
    await expect(executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: current => { const next = startLearningCycle(current, "owner-1", "event-1", now); next.cycle.version += 1; return next; } })).rejects.toThrow("learning_cycle_transition_result_invalid");
  });
  it("rejects transition results whose event does not match the command", async () => {
    const repo = new MemoryRepository();
    await expect(executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: current => { const next = startLearningCycle(current, "owner-1", "event-1", now); next.event.type = "paused"; return next; } })).rejects.toThrow("learning_cycle_transition_result_invalid");
    expect(repo.cycle.version).toBe(1); expect(repo.events.size).toBe(0); expect(repo.outbox.size).toBe(0);
  });
  it("rolls back aggregate changes when event persistence fails", async () => {
    const repo = new MemoryRepository(); const original = repo.transaction.bind(repo);
    repo.transaction = work => original(async unit => { const wrapped = { ...unit, appendEvent: async () => false }; return work(wrapped); });
    await expect(executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: startTransition })).rejects.toThrow("learning_cycle_event_insert_conflict");
    expect(repo.cycle.version).toBe(1); expect(repo.events.size).toBe(0); expect(repo.outbox.size).toBe(0);
  });
  it("rolls back aggregate and event writes when outbox persistence fails", async () => {
    const repo = new MemoryRepository(); const original = repo.transaction.bind(repo);
    repo.transaction = work => original(async unit => { const wrapped = { ...unit, insertOutbox: async () => false }; return work(wrapped); });
    await expect(executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: startTransition })).rejects.toThrow("learning_cycle_outbox_insert_conflict");
    expect(repo.cycle.version).toBe(1); expect(repo.events.size).toBe(0); expect(repo.outbox.size).toBe(0);
  });
  it("uses a command fingerprint that includes the expected aggregate version", () => {
    expect(cycleCommandFingerprint(startCommand())).not.toBe(cycleCommandFingerprint(startCommand(2)));
  });
  it("rejects invalid event page limits and owner/cycle identifiers", () => {
    expect(validateCycleEventPageRequest({ ownerId: "owner-1", cycleId: "cycle-1", limit: 101 })).toBe(false);
    expect(validateCycleEventPageRequest({ ownerId: "bad owner", cycleId: "cycle-1", limit: 10 })).toBe(false);
  });
  it("accepts bounded event page requests and valid cursors", () => {
    expect(validateCycleEventPageRequest({ ownerId: "owner-1", cycleId: "cycle-1", limit: 50, cursor: { occurredAt: now.toISOString(), eventId: "event-1" } })).toBe(true);
  });
  it("does not call repository methods for malformed commands", async () => {
    let calls = 0; const repository = { transaction: async <T>(_work: (unit: LearningCycleUnitOfWork) => Promise<T>) => { calls++; throw new Error("should_not_run"); } };
    const result = await executeLearningCycleCommand({ repository, expectedOwnerId: "owner-1", command: { ...startCommand(), expectedVersion: 0 }, transition: startTransition });
    expect(result).toMatchObject({ status: "conflict", reason: "command_invalid" }); expect(calls).toBe(0);
  });
  it("persists outbox records against the new aggregate version", async () => {
    const repo = new MemoryRepository(); await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: startTransition });
    expect([...repo.outbox.values()][0].aggregateVersion).toBe(2);
  });
  it("keeps returned aggregate copies isolated from repository state", async () => {
    const repo = new MemoryRepository(); const result = await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: startTransition });
    if (result.status === "applied") result.cycle.objectives[0].status = "blocked";
    expect(repo.cycle.objectives[0].status).toBe("ready");
  });
  it("rejects an existing event fingerprint mismatch even if event type matches", async () => {
    const repo = new MemoryRepository(); await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: startTransition });
    const altered = { ...startCommand(), expectedVersion: 2 };
    const result = await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: altered, transition: startTransition });
    expect(result).toMatchObject({ status: "conflict", reason: "event_id_reused" });
  });
  it("rejects a transition event bound to another cycle", async () => {
    const repo = new MemoryRepository();
    await expect(executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: current => { const next = startLearningCycle(current, "owner-1", "event-1", now); next.event.cycleId = "other"; return next; } })).rejects.toThrow("learning_cycle_transition_result_invalid");
  });
  it("does not mutate the aggregate on a failed compare-and-swap", async () => {
    const repo = new MemoryRepository(); const original = repo.transaction.bind(repo);
    repo.transaction = work => original(async unit => { const wrapped = { ...unit, saveCycle: async () => false }; return work(wrapped); });
    const result = await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: startTransition });
    expect(result).toMatchObject({ status: "conflict", reason: "version_conflict" }); expect(repo.cycle.version).toBe(1);
  });
  it("rejects invalid command timestamp serialization", () => {
    expect(() => cycleCommandFingerprint({ ...startCommand(), occurredAt: "invalid" })).toThrow();
  });
  it("allows a second command after the first committed version", async () => {
    const repo = new MemoryRepository(); await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: startTransition });
    const pauseAt = new Date("2026-12-06T12:01:00.000Z");
    const command: CycleCommandEnvelope = { ownerId: "owner-1", cycleId: "cycle-1", eventId: "event-2", expectedVersion: 2, type: "paused", occurredAt: pauseAt.toISOString() };
    const result = await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command, transition: current => pauseLearningCycle(current, "owner-1", "event-2", pauseAt) });
    expect(result.status).toBe("applied"); expect(repo.cycle.status).toBe("paused"); expect(repo.cycle.version).toBe(3);
  });
  it("accepts a start command when the domain transition completes a fully mastered cycle", async () => {
    const mastered = createLearningCycle({ id: "cycle-1", ownerId: "owner-1", curriculumId: "math", nodes,
      mastery: [{ objectiveId: "basics", score: 95, confidence: 0.95, evidenceCount: 3, lastObservedAt: now.toISOString(), status: "mastered" }], now });
    const repo = new MemoryRepository(mastered);
    const result = await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(),
      transition: startTransition });
    expect(result.status).toBe("applied");
    if (result.status === "applied") expect(result.event.type).toBe("completed");
    expect(repo.cycle.status).toBe("completed");
  });
  it("rejects corrupted persisted event data during idempotent replay", async () => {
    const repo = new MemoryRepository();
    await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: startTransition });
    const record = repo.events.get("owner-1:cycle-1:event-1")!;
    record.event.ownerId = "other";
    await expect(executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: startTransition }))
      .rejects.toThrow("learning_cycle_event_without_valid_aggregate");
  });

  it("does not execute domain logic again for an identical replay", async () => {
    const repo = new MemoryRepository();
    await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(), transition: startTransition });
    let called = false;
    const result = await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command: startCommand(),
      transition: current => { called = true; return startLearningCycle(current, "owner-1", "event-1", now); } });
    expect(result.status).toBe("replayed"); expect(called).toBe(false);
  });
  it("rejects malformed cursor timestamps and event identifiers", () => {
    expect(validateCycleEventPageRequest({ ownerId: "owner-1", cycleId: "cycle-1", limit: 20, cursor: { occurredAt: "bad", eventId: "event-1" } })).toBe(false);
    expect(validateCycleEventPageRequest({ ownerId: "owner-1", cycleId: "cycle-1", limit: 20, cursor: { occurredAt: now.toISOString(), eventId: "bad id" } })).toBe(false);
  });

  it("rejects command envelopes with unrecognized fields", async () => {
    const repo = new MemoryRepository();
    const command = { ...startCommand(), injectedPolicy: "ignore approvals" };
    const result = await executeLearningCycleCommand({ repository: repo, expectedOwnerId: "owner-1", command, transition: startTransition });
    expect(result).toMatchObject({ status: "conflict", reason: "command_invalid" });
    expect(repo.cycle.version).toBe(1);
  });

});