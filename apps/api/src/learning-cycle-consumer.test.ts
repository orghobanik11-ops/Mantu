import { describe, expect, it, vi } from "vitest";
import { consumeLearningCycleEvent, type LearningCycleConsumerPool } from "./learning-cycle-consumer";

const owner = "123e4567-e89b-42d3-a456-426614174000";
const body = {
  idempotency_key: "cycle-event:123e4567-e89b-42d3-a456-426614174000:cycle_01:event_01",
  owner_user_id: owner, cycle_id: "cycle_01", event_id: "event_01",
  event_type: "started", aggregate_version: 2,
  event: { id: "event_01", ownerId: owner, cycleId: "cycle_01", type: "started", occurredAt: "2026-12-06T12:00:00.000Z" },
};
class FakePool implements LearningCycleConsumerPool {
  statements: Array<{ text: string; values?: unknown[] }> = [];
  insertCount = 1;
  existingCount = 1;
  sourceCount = 1;
  async connect() {
    return {
      query: async <Row = Record<string, unknown>>(text: string, values?: unknown[]) => {
        this.statements.push({ text, values });
        if (text.includes("select outbox.aggregate_version")) return { rows: this.sourceCount ? [{ aggregate_version: body.aggregate_version }] as Row[] : [], rowCount: this.sourceCount };
        if (text.includes("returning idempotency_key")) return { rows: this.insertCount ? [{ idempotency_key: body.idempotency_key }] as Row[] : [], rowCount: this.insertCount };
        if (text.includes("select 1 from learning.learning_cycle_consumer_receipts")) return { rows: this.existingCount ? [{}] as Row[] : [], rowCount: this.existingCount };
        return { rows: [], rowCount: 0 };
      },
      release: vi.fn(),
    };
  }
}
function delivery(value: unknown = body) {
  return { body: value, ack: vi.fn(), retry: vi.fn() };
}
describe("Learning Cycle transactional queue consumer", () => {
  it("commits receipt and side effect before acknowledging", async () => {
    const pool = new FakePool(), message = delivery(), order: string[] = [];
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message,
      apply: async () => { order.push("apply"); } });
    order.push("ack");
    expect(result).toBe("applied");
    expect(pool.statements.map(x => x.text)).toContain("commit");
    expect(order).toEqual(["apply", "ack"]);
    expect(message.ack).toHaveBeenCalledOnce();
  });
  it("does not reapply a duplicate receipt", async () => {
    const pool = new FakePool(); pool.insertCount = 0;
    const apply = vi.fn(), message = delivery();
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message, apply });
    expect(result).toBe("duplicate");
    expect(apply).not.toHaveBeenCalled();
    expect(message.ack).toHaveBeenCalledOnce();
  });
  it("rejects idempotency-key reuse with a different event", async () => {
    const pool = new FakePool(); pool.insertCount = 0; pool.existingCount = 0;
    const message = delivery(), deadLetter = { send: vi.fn().mockResolvedValue(undefined) };
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message, deadLetter, apply: vi.fn() });
    expect(result).toBe("dead_lettered");
    expect(deadLetter.send).toHaveBeenCalledOnce();
    expect(message.ack).toHaveBeenCalledOnce();
    expect(pool.statements.map(x => x.text)).toContain("rollback");
  });
  it("rolls back the receipt when the side effect fails", async () => {
    const pool = new FakePool(), message = delivery();
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message,
      apply: async () => { throw new Error("projection failed"); } });
    expect(result).toBe("retried");
    expect(pool.statements.map(x => x.text)).toContain("rollback");
    expect(message.ack).not.toHaveBeenCalled();
  });
  it("retries malformed payload when no dead-letter queue is configured", async () => {
    const pool = new FakePool(), message = delivery({ nope: true });
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message, apply: vi.fn() });
    expect(result).toBe("retried");
    expect(pool.statements).toHaveLength(0);
    expect(message.retry).toHaveBeenCalledOnce();
  });
  it("dead-letters malformed payload before acknowledging", async () => {
    const pool = new FakePool(), message = delivery(null), deadLetter = { send: vi.fn().mockResolvedValue(undefined) };
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message, deadLetter, apply: vi.fn() });
    expect(result).toBe("dead_lettered");
    expect(deadLetter.send).toHaveBeenCalledOnce();
    expect(message.ack).toHaveBeenCalledOnce();
  });
  it("retries if dead-letter delivery fails", async () => {
    const message = delivery({ bad: true }), deadLetter = { send: vi.fn().mockRejectedValue(new Error("offline")) };
    const result = await consumeLearningCycleEvent({ pool: new FakePool(), consumerName: "learning-cycle-projection", delivery: message, deadLetter, apply: vi.fn() });
    expect(result).toBe("retried");
    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).toHaveBeenCalledOnce();
  });
  it("rejects an event whose owner or cycle identity differs from its envelope", async () => {
    const pool = new FakePool(), message = delivery({ ...body, event: { ...body.event, ownerId: "123e4567-e89b-42d3-a456-426614174001" } });
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message, deadLetter: { send: vi.fn().mockResolvedValue(undefined) }, apply: vi.fn() });
    expect(result).toBe("dead_lettered");
    expect(pool.statements).toHaveLength(0);
  });
  it("validates consumer name before database access", async () => {
    const pool = new FakePool(), message = delivery();
    await expect(consumeLearningCycleEvent({ pool, consumerName: "../unsafe", delivery: message, apply: vi.fn() })).rejects.toThrow("learning_cycle_consumer_input_invalid");
    expect(pool.statements).toHaveLength(0);
  });
  it("uses a separate receipt namespace for each consumer", async () => {
    const pool = new FakePool(), message = delivery();
    await consumeLearningCycleEvent({ pool, consumerName: "consumer-one", delivery: message, apply: vi.fn() });
    expect(pool.statements.find(x => x.text.includes("returning idempotency_key"))?.values?.[0]).toBe("consumer-one");
  });

  it("requires the exact stable idempotency key emitted by the Learning Core publisher", async () => {
    const pool = new FakePool(), message = delivery({ ...body, idempotency_key: "wrong-key" });
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message,
      deadLetter: { send: vi.fn().mockResolvedValue(undefined) }, apply: vi.fn() });
    expect(result).toBe("dead_lettered");
    expect(pool.statements).toHaveLength(0);
  });
  it("rejects unknown envelope fields before database access", async () => {
    const pool = new FakePool(), message = delivery({ ...body, extra: true });
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message,
      deadLetter: { send: vi.fn().mockResolvedValue(undefined) }, apply: vi.fn() });
    expect(result).toBe("dead_lettered");
    expect(pool.statements).toHaveLength(0);
  });
  it("requires an objective identifier for objective events", async () => {
    const pool = new FakePool(), message = delivery({ ...body, event_type: "objective_completed",
      event: { ...body.event, type: "objective_completed" } });
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message,
      deadLetter: { send: vi.fn().mockResolvedValue(undefined) }, apply: vi.fn() });
    expect(result).toBe("dead_lettered");
    expect(pool.statements).toHaveLength(0);
  });
  it("rejects non-canonical timestamps", async () => {
    const pool = new FakePool(), message = delivery({ ...body, event: { ...body.event, occurredAt: "2026-12-06T12:00:00Z" } });
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message,
      deadLetter: { send: vi.fn().mockResolvedValue(undefined) }, apply: vi.fn() });
    expect(result).toBe("dead_lettered");
    expect(pool.statements).toHaveLength(0);
  });
  it("rejects oversized serialized messages before database access", async () => {
    const pool = new FakePool(), message = delivery(" ".repeat(17_000) + JSON.stringify(body));
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message,
      deadLetter: { send: vi.fn().mockResolvedValue(undefined) }, apply: vi.fn() });
    expect(result).toBe("dead_lettered");
    expect(pool.statements).toHaveLength(0);
  });
  it("retries when acquiring a database connection fails", async () => {
    const message = delivery(), pool = { connect: vi.fn().mockRejectedValue(new Error("pool unavailable")) };
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message, apply: vi.fn() });
    expect(result).toBe("retried");
    expect(message.retry).toHaveBeenCalledOnce();
    expect(message.ack).not.toHaveBeenCalled();
  });

  it("compares the queued payload to the committed source event before applying it", async () => {
    const pool = new FakePool(); pool.sourceCount = 0;
    const message = delivery(), apply = vi.fn();
    const deadLetter = { send: vi.fn().mockResolvedValue(undefined) };
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message, deadLetter, apply });
    expect(result).toBe("dead_lettered");
    expect(apply).not.toHaveBeenCalled();
    expect(deadLetter.send).toHaveBeenCalledOnce();
    expect(message.ack).toHaveBeenCalledOnce();
    expect(pool.statements.map(x => x.text)).toContain("rollback");
  });
  it("does not acknowledge source-event mismatches when dead-letter delivery fails", async () => {
    const pool = new FakePool(); pool.sourceCount = 0;
    const message = delivery(), deadLetter = { send: vi.fn().mockRejectedValue(new Error("dlq offline")) };
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message, deadLetter, apply: vi.fn() });
    expect(result).toBe("retried");
    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).toHaveBeenCalledOnce();
  });

  it("retries an idempotency conflict when its dead-letter queue is unavailable", async () => {
    const pool = new FakePool(); pool.insertCount = 0; pool.existingCount = 0;
    const message = delivery(), deadLetter = { send: vi.fn().mockRejectedValue(new Error("dlq unavailable")) };
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message, deadLetter, apply: vi.fn() });
    expect(result).toBe("retried");
    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).toHaveBeenCalledOnce();
  });

  it("preserves a bounded malformed source envelope in the DLQ record", async () => {
    const pool = new FakePool(), source = "{malformed-json";
    const deadLetter = { send: vi.fn().mockResolvedValue(undefined) };
    const message = delivery(source);
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message, deadLetter, apply: vi.fn() });
    expect(result).toBe("dead_lettered");
    expect(deadLetter.send.mock.calls[0][0]).toMatchObject({ source_message_raw: source, reason: "learning_cycle_message_malformed" });
  });
  it("omits oversized source payloads from DLQ records", async () => {
    const pool = new FakePool(), deadLetter = { send: vi.fn().mockResolvedValue(undefined) };
    const message = delivery("x".repeat(17_000));
    const result = await consumeLearningCycleEvent({ pool, consumerName: "learning-cycle-projection", delivery: message, deadLetter, apply: vi.fn() });
    expect(result).toBe("dead_lettered");
    expect(deadLetter.send.mock.calls[0][0]).toMatchObject({ source_message_omitted: true });
    expect(String(JSON.stringify(deadLetter.send.mock.calls[0][0])).length).toBeLessThan(1000);
  });
});
