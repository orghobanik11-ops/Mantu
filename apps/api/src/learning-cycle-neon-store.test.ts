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
});
