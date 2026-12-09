import { describe, expect, it, vi } from "vitest";
import { dispatchLearningCycleOutbox, learningCycleOutboxRetryDelay, type LearningCycleOutboxPool } from "./learning-cycle-outbox";

class OutboxPool implements LearningCycleOutboxPool {
  statements: Array<{ text: string; values?: unknown[] }> = [];
  releases = 0;
  claimedRows: unknown[] = [];
  affectedRows = 1;
  async connect() {
    return {
      query: async <Row = Record<string, unknown>>(text: string, values?: unknown[]) => {
        this.statements.push({ text, values });
        if (text.includes("returning outbox.id")) return { rows: this.claimedRows as Row[], rowCount: this.claimedRows.length };
        if (text.includes("delivery_attempts_exhausted")) return { rows: [], rowCount: 0 };
        return { rows: [], rowCount: this.affectedRows };
      },
      release: () => { this.releases++; },
    };
  }
}
const row = {
  id: "41", idempotency_key: "cycle-event:123e4567-e89b-42d3-a456-426614174000:cycle_01:event_01",
  owner_user_id: "123e4567-e89b-42d3-a456-426614174000",
  cycle_id: "cycle_01", event_id: "event_01", event_type: "started",
  aggregate_version: 2, occurred_at: "2026-12-06T12:00:00.000Z",
  attempts: 1, lease_token: "123e4567-e89b-42d3-a456-426614174002",
  lease_expires_at: "2026-12-06T12:02:00.000Z",
  event: { id: "event_01", ownerId: "123e4567-e89b-42d3-a456-426614174000", cycleId: "cycle_01", type: "started", occurredAt: "2026-12-06T12:00:00.000Z" },
};
describe("Learning Cycle outbox dispatcher", () => {
  it("bounds batch size before acquiring a database client", async () => {
    const pool = new OutboxPool();
    await expect(dispatchLearningCycleOutbox({ pool, queue: { send: vi.fn() }, batchSize: 11 })).rejects.toThrow("learning_cycle_outbox_dispatch_input_invalid");
    expect(pool.releases).toBe(0);
  });
  it("claims due rows with SKIP LOCKED and commits before queue I/O", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [row];
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    await dispatchLearningCycleOutbox({ pool, queue });
    expect(pool.statements[0].text).toBe("begin");
    expect(pool.statements[2].text).toContain("for update of outbox skip locked");
    expect(pool.statements[3].text).toBe("commit");
    expect(queue.send).toHaveBeenCalledOnce();
  });
  it("sends stable idempotency and event data to the consumer", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [row];
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    await dispatchLearningCycleOutbox({ pool, queue });
    const message = queue.send.mock.calls[0][0] as Record<string, unknown>;
    expect(message.idempotency_key).toBe(row.idempotency_key);
    expect(message.event_id).toBe("event_01");
    expect(message.event).toEqual(row.event);
  });
  it("acknowledges delivery only with the claimed lease token", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [row];
    await dispatchLearningCycleOutbox({ pool, queue: { send: vi.fn().mockResolvedValue(undefined) } });
    const ack = pool.statements.find(item => item.text.includes("set status = 'delivered'"));
    expect(ack?.text).toContain("lease_token = $2::uuid");
    expect(ack?.values).toEqual([row.id, row.lease_token]);
  });
  it("moves failed sends to delayed pending retry using fenced lease identity", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [row];
    const queue = { send: vi.fn().mockRejectedValue(new Error("queue unavailable")) };
    const result = await dispatchLearningCycleOutbox({ pool, queue });
    const update = pool.statements.find(item => item.text.includes("queue_delivery_failed"));
    expect(update?.text).toContain("lease_token = $2::uuid");
    expect(update?.values?.slice(0, 3)).toEqual([row.id, row.lease_token, 8]);
    expect(result.deferred).toBe(1);
  });
  it("leaves an uncertain successful-send acknowledgement leased for expiry retry", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [row];
    const originalConnect = pool.connect.bind(pool);
    let connections = 0;
    pool.connect = async () => {
      connections++;
      const client = await originalConnect();
      if (connections === 2) return { ...client, query: async <Row = Record<string, unknown>>(text: string, values?: unknown[]) => {
        if (text.includes("set status = 'delivered'")) throw new Error("ack db outage");
        return client.query<Row>(text, values);
      }};
      return client;
    };
    await expect(dispatchLearningCycleOutbox({ pool, queue: { send: vi.fn().mockResolvedValue(undefined) } })).rejects.toThrow("ack db outage");
    expect(pool.statements.some(item => item.text.includes("queue_delivery_failed"))).toBe(false);
  });
  it("uses bounded exponential retry delay", () => {
    expect(learningCycleOutboxRetryDelay(1)).toBe(10);
    expect(learningCycleOutboxRetryDelay(3)).toBe(40);
    expect(learningCycleOutboxRetryDelay(99)).toBe(1280);
    expect(() => learningCycleOutboxRetryDelay(0)).toThrow("learning_cycle_outbox_attempt_invalid");
  });
  it("releases the claim transaction and acknowledgement client", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [row];
    await dispatchLearningCycleOutbox({ pool, queue: { send: vi.fn().mockResolvedValue(undefined) } });
    expect(pool.releases).toBe(2);
  });

  it("dead-letters malformed event payloads without queue delivery", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [{ ...row, event: "{broken" }];
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    const result = await dispatchLearningCycleOutbox({ pool, queue });
    expect(queue.send).not.toHaveBeenCalled();
    expect(pool.statements.some(item => item.text.includes("event_payload_invalid"))).toBe(true);
    expect(result.dead).toBe(1);
  });
  it("does not acknowledge a lease that has expired or been replaced", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [row]; pool.affectedRows = 0;
    const result = await dispatchLearningCycleOutbox({ pool, queue: { send: vi.fn().mockResolvedValue(undefined) } });
    expect(result.sent).toBe(0);
    expect(result.deferred).toBe(1);
  });
  it("marks the final failed delivery attempt dead instead of retrying forever", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [{ ...row, attempts: 8 }];
    const result = await dispatchLearningCycleOutbox({ pool, queue: { send: vi.fn().mockRejectedValue(new Error("offline")) } });
    const update = pool.statements.find(item => item.text.includes("queue_delivery_failed"));
    expect(update?.text).toContain("then 'dead' else 'pending'");
    expect(result.dead).toBe(1);
  });

  it("dead-letters an event whose identity differs from its outbox row", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [{ ...row, event: { ...row.event, id: "other_event" } }];
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    const result = await dispatchLearningCycleOutbox({ pool, queue });
    expect(queue.send).not.toHaveBeenCalled();
    expect(pool.statements.some(item => item.text.includes("event_payload_invalid"))).toBe(true);
    expect(result.dead).toBe(1);
  });
  it("dead-letters an outbox row with a non-publisher idempotency key", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [{ ...row, idempotency_key: "wrong-key" }];
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    const result = await dispatchLearningCycleOutbox({ pool, queue });
    expect(queue.send).not.toHaveBeenCalled();
    expect(result.dead).toBe(1);
  });
  it("dead-letters objective events without a valid objective identifier", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [{ ...row, event_type: "objective_completed",
      event: { ...row.event, type: "objective_completed" } }];
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    const result = await dispatchLearningCycleOutbox({ pool, queue });
    expect(queue.send).not.toHaveBeenCalled();
    expect(result.dead).toBe(1);
  });

  it("accepts native Date values returned by Postgres timestamp parsers", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [{ ...row, occurred_at: new Date(row.occurred_at) }];
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    const result = await dispatchLearningCycleOutbox({ pool, queue });
    expect(queue.send).toHaveBeenCalledOnce();
    expect(result.sent).toBe(1);
  });
  it("dead-letters an invalid native timestamp instead of publishing", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [{ ...row, occurred_at: new Date("invalid") }];
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    const result = await dispatchLearningCycleOutbox({ pool, queue });
    expect(queue.send).not.toHaveBeenCalled();
    expect(result.dead).toBe(1);
  });

  it("normalizes pool acquisition failure before claiming any rows", async () => {
    const pool = { connect: vi.fn().mockRejectedValue(new Error("credential-bearing driver detail")) };
    await expect(dispatchLearningCycleOutbox({ pool, queue: { send: vi.fn() } })).rejects.toThrow("learning_cycle_pool_connection_failed");
    expect(pool.connect).toHaveBeenCalledOnce();
  });
  it("treats acknowledgement connection failure after queue send as uncertain delivery", async () => {
    const pool = new OutboxPool(); pool.claimedRows = [row];
    const original = pool.connect.bind(pool); let count = 0;
    pool.connect = async () => {
      count++;
      if (count === 2) throw new Error("temporary connection failure");
      return original();
    };
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    await expect(dispatchLearningCycleOutbox({ pool, queue })).rejects.toThrow("learning_cycle_pool_connection_failed");
    expect(queue.send).toHaveBeenCalledOnce();
    expect(pool.statements.some(item => item.text.includes("queue_delivery_failed"))).toBe(false);
  });
});
