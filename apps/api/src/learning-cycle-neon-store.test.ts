import { describe, expect, it } from "vitest";
import { createNeonLearningCycleRepository, listNeonLearningCycleEvents, type NeonTransactionalPool } from "./learning-cycle-neon-store";

class FakePool implements NeonTransactionalPool {
  statements: Array<{ text: string; values?: unknown[] }> = [];
  released = 0;
  rows: unknown[] = [];
  rowCount: number | null = 0;
  failOn?: string;
  async connect() {
    return {
      query: async <Row = Record<string, unknown>>(text: string, values?: unknown[]) => {
        this.statements.push({ text, values });
        if (this.failOn && text.includes(this.failOn)) throw new Error("db_failure");
        return { rows: this.rows as Row[], rowCount: this.rowCount };
      },
      release: () => { this.released++; },
    };
  }
}
const owner = "123e4567-e89b-42d3-a456-426614174000";
const cycle = "123e4567-e89b-42d3-a456-426614174001";

describe("Neon Learning Cycle adapter", () => {
  it("wraps repository work in begin/commit and always releases the client", async () => {
    const pool = new FakePool();
    const repository = createNeonLearningCycleRepository(pool);
    await repository.transaction(async () => "ok");
    expect(pool.statements.map(item => item.text)).toEqual(["begin", "set transaction isolation level read committed", "commit"]);
    expect(pool.released).toBe(1);
  });

  it("rolls back and releases when repository work fails", async () => {
    const pool = new FakePool();
    const repository = createNeonLearningCycleRepository(pool);
    await expect(repository.transaction(async () => { throw new Error("transition_failed"); })).rejects.toThrow("transition_failed");
    expect(pool.statements.map(item => item.text)).toEqual(["begin", "set transaction isolation level read committed", "rollback"]);
    expect(pool.released).toBe(1);
  });

  it("takes an aggregate advisory lock before checking replay events", async () => {
    const pool = new FakePool();
    const repository = createNeonLearningCycleRepository(pool);
    await repository.transaction(unit => unit.getEvent(owner, cycle, "123e4567-e89b-42d3-a456-426614174002"));
    expect(pool.statements[2].text).toContain("pg_advisory_xact_lock");
    expect(pool.statements[3].text).toContain("learning.learning_cycle_events");
    expect(pool.statements[3].values).toEqual([owner, cycle, "123e4567-e89b-42d3-a456-426614174002"]);
  });

  it("rejects non-UUID database identities before issuing SQL", async () => {
    const pool = new FakePool();
    const repository = createNeonLearningCycleRepository(pool);
    await expect(repository.transaction(unit => unit.getCycleForUpdate("owner-1", "cycle-1"))).rejects.toThrow("learning_cycle_owner_id_invalid");
    expect(pool.statements.some(item => item.text.includes("select aggregate"))).toBe(false);
    expect(pool.released).toBe(1);
  });

  it("uses owner predicates and row locking for aggregate reads", async () => {
    const pool = new FakePool();
    const repository = createNeonLearningCycleRepository(pool);
    await repository.transaction(unit => unit.getCycleForUpdate(owner, cycle));
    const query = pool.statements.find(item => item.text.includes("select aggregate"));
    expect(query?.text).toContain("owner_user_id = $1::uuid");
    expect(query?.text).toContain("for update");
    expect(query?.values).toEqual([owner, cycle]);
  });

  it("rejects malformed event rows and still releases the client", async () => {
    const pool = new FakePool();
    pool.rows = [{ event: "{not-json", command_fingerprint: "fingerprint" }];
    const repository = createNeonLearningCycleRepository(pool);
    await expect(repository.transaction(unit => unit.getEvent(owner, cycle, "123e4567-e89b-42d3-a456-426614174002"))).rejects.toThrow("learning_cycle_event_corrupt");
    expect(pool.released).toBe(1);
  });

  it("enforces bounded event pagination before connecting", async () => {
    const pool = new FakePool();
    await expect(listNeonLearningCycleEvents(pool, { ownerId: owner, cycleId: cycle, limit: 101 })).rejects.toThrow("learning_cycle_page_limit_invalid");
    expect(pool.statements).toHaveLength(0);
    expect(pool.released).toBe(0);
  });

  it("uses stable timestamp/event keyset order and releases the reader", async () => {
    const pool = new FakePool();
    const event = { id: "123e4567-e89b-42d3-a456-426614174002", cycleId: cycle, ownerId: owner, type: "started", occurredAt: "2026-12-06T12:00:00.000Z" };
    pool.rows = [{ event }];
    const result = await listNeonLearningCycleEvents(pool, { ownerId: owner, cycleId: cycle, limit: 20 });
    expect(result).toEqual([event]);
    expect(pool.statements[0].text).toContain("order by occurred_at asc, event_id asc");
    expect(pool.statements[0].text).toContain("owner_user_id = $1::uuid");
    expect(pool.released).toBe(1);
  });

  it("accepts Learning Core slug IDs without casting them to UUID", async () => {
    const pool = new FakePool();
    const repository = createNeonLearningCycleRepository(pool);
    await repository.transaction(unit => unit.getEvent(owner, "cycle_alpha-01", "event_start_01"));
    const query = pool.statements.find(item => item.text.includes("learning_cycle_events"));
    expect(query?.text).toContain("cycle_id = $2 and event_id = $3");
    expect(query?.values).toEqual([owner, "cycle_alpha-01", "event_start_01"]);
  });

  it("rejects malformed cycle slugs before issuing a database query", async () => {
    const pool = new FakePool();
    const repository = createNeonLearningCycleRepository(pool);
    await expect(repository.transaction(unit => unit.getEvent(owner, "bad/cycle", "event_01"))).rejects.toThrow("learning_cycle_cycle_id_invalid");
    expect(pool.statements.some(item => item.text.includes("learning_cycle_events"))).toBe(false);
  });

  it("rejects malformed aggregate JSON even when owner and cycle IDs match", async () => {
    const pool = new FakePool(); pool.rows = [{ aggregate: { ownerId: owner, id: cycle } }];
    const repository = createNeonLearningCycleRepository(pool);
    await expect(repository.transaction(unit => unit.getCycleForUpdate(owner, cycle))).rejects.toThrow("learning_cycle_aggregate_identity_corrupt");
    expect(pool.released).toBe(1);
  });
  it("rejects malformed command fingerprints on stored events", async () => {
    const pool = new FakePool(); pool.rows = [{ event: { id: "event_01", ownerId: owner, cycleId: cycle, type: "started", occurredAt: "2026-12-06T12:00:00.000Z" }, command_fingerprint: "" }];
    const repository = createNeonLearningCycleRepository(pool);
    await expect(repository.transaction(unit => unit.getEvent(owner, cycle, "event_01"))).rejects.toThrow("learning_cycle_event_fingerprint_corrupt");
  });
  it("rejects persisted events with unknown fields", async () => {
    const pool = new FakePool(); pool.rows = [{ event: { id: "event_01", ownerId: owner, cycleId: cycle, type: "started", occurredAt: "2026-12-06T12:00:00.000Z", injected: true }, command_fingerprint: "fp" }];
    const repository = createNeonLearningCycleRepository(pool);
    await expect(repository.transaction(unit => unit.getEvent(owner, cycle, "event_01"))).rejects.toThrow("learning_cycle_event_identity_corrupt");
  });
  it("rejects non-canonical event timestamps from persisted history", async () => {
    const pool = new FakePool(); pool.rows = [{ event: { id: "event_01", ownerId: owner, cycleId: cycle, type: "started", occurredAt: "2026-12-06T12:00:00Z" }, command_fingerprint: "fp" }];
    const repository = createNeonLearningCycleRepository(pool);
    await expect(repository.transaction(unit => unit.getEvent(owner, cycle, "event_01"))).rejects.toThrow("learning_cycle_event_identity_corrupt");
  });
  it("rejects outbox records with a key not emitted by Learning Core", async () => {
    const pool = new FakePool(), repository = createNeonLearningCycleRepository(pool);
    await expect(repository.transaction(unit => unit.insertOutbox({
      idempotencyKey: "wrong", ownerId: owner, cycleId: "cycle_01", eventId: "event_01",
      eventType: "started", aggregateVersion: 2, occurredAt: "2026-12-06T12:00:00.000Z",
    }))).rejects.toThrow("learning_cycle_outbox_record_invalid");
    expect(pool.statements.some(item => item.text.includes("insert into learning.learning_cycle_outbox"))).toBe(false);
  });
  it("rejects objective events missing an objective ID before SQL insert", async () => {
    const pool = new FakePool(), repository = createNeonLearningCycleRepository(pool);
    await expect(repository.transaction(unit => unit.appendEvent({
      event: { id: "event_01", ownerId: owner, cycleId: "cycle_01", type: "objective_completed", occurredAt: "2026-12-06T12:00:00.000Z" } as never,
      commandFingerprint: "fp",
    }))).rejects.toThrow("learning_cycle_event_record_invalid");
    expect(pool.statements.some(item => item.text.includes("insert into learning.learning_cycle_events"))).toBe(false);
  });
  it("rejects non-canonical event timestamps before SQL insert", async () => {
    const pool = new FakePool(), repository = createNeonLearningCycleRepository(pool);
    await expect(repository.transaction(unit => unit.appendEvent({
      event: { id: "event_01", ownerId: owner, cycleId: "cycle_01", type: "started", occurredAt: "2026-12-06T12:00:00Z" } as never,
      commandFingerprint: "fp",
    }))).rejects.toThrow("learning_cycle_event_record_invalid");
  });
  it("rejects null page requests with a stable error", async () => {
    const pool = new FakePool();
    await expect(listNeonLearningCycleEvents(pool, null as never)).rejects.toThrow("learning_cycle_page_request_invalid");
    expect(pool.released).toBe(0);
  });
  it("rejects non-canonical event page cursors before connecting", async () => {
    const pool = new FakePool();
    await expect(listNeonLearningCycleEvents(pool, { ownerId: owner, cycleId: cycle, limit: 10, cursor: { occurredAt: "2026-12-06T12:00:00Z", eventId: "event_01" } })).rejects.toThrow("learning_cycle_cursor_invalid");
    expect(pool.released).toBe(0);
  });
  it("rejects malformed event rows returned by history pagination", async () => {
    const pool = new FakePool(); pool.rows = [{ event: { id: "event_01", ownerId: owner, cycleId: cycle, type: "started", occurredAt: "2026-12-06T12:00:00.000Z", extra: true } }];
    await expect(listNeonLearningCycleEvents(pool, { ownerId: owner, cycleId: cycle, limit: 10 })).rejects.toThrow("learning_cycle_event_identity_corrupt");
    expect(pool.released).toBe(1);
  });

  it("returns a stable error for null event records", async () => {
    const pool = new FakePool(), repository = createNeonLearningCycleRepository(pool);
    await expect(repository.transaction(unit => unit.appendEvent(null as never))).rejects.toThrow("learning_cycle_event_record_invalid");
  });
  it("returns a stable error for null outbox records", async () => {
    const pool = new FakePool(), repository = createNeonLearningCycleRepository(pool);
    await expect(repository.transaction(unit => unit.insertOutbox(null as never))).rejects.toThrow("learning_cycle_outbox_record_invalid");
  });
  it("returns a stable error for malformed next aggregates", async () => {
    const pool = new FakePool(), repository = createNeonLearningCycleRepository(pool);
    await expect(repository.transaction(unit => unit.saveCycle(owner, cycle, 1, null as never))).rejects.toThrow("learning_cycle_save_identity_invalid");
  });
});
