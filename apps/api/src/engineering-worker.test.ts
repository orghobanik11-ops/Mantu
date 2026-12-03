import { describe, expect, it, vi } from "vitest";
import { claimEngineeringTask, parseEngineeringQueueEnvelope, renewEngineeringTaskLease, saveEngineeringCheckpoint } from "./engineering-worker.js";

const envelope = {
  outbox_id: "12", owner_user_id: "11111111-1111-4111-8111-111111111111",
  run_id: "22222222-2222-4222-8222-222222222222", task_id: "33333333-3333-4333-8333-333333333333",
  idempotency_key: "engineering:run:task:attempt:1",
};
const lease = { task_id: envelope.task_id, owner_user_id: envelope.owner_user_id, lease_token: "44444444-4444-4444-8444-444444444444" };
function mockSql(rows: unknown[][]) { return vi.fn(async () => rows.shift() ?? []) as any; }

describe("engineering queue envelope", () => {
  it("accepts and normalizes only the required message fields", () => {
    expect(parseEngineeringQueueEnvelope({ ...envelope, ignored: "field" })).toEqual(envelope);
  });
  it("rejects malformed identifiers and oversized idempotency keys", () => {
    expect(() => parseEngineeringQueueEnvelope({ ...envelope, task_id: "not-a-uuid" })).toThrow("engineering_queue_task_id_invalid");
    expect(() => parseEngineeringQueueEnvelope({ ...envelope, outbox_id: "0" })).toThrow("engineering_queue_outbox_id_invalid");
    expect(() => parseEngineeringQueueEnvelope({ ...envelope, idempotency_key: "x".repeat(301) })).toThrow("engineering_queue_idempotency_key_invalid");
  });
});

describe("engineering task lease fencing", () => {
  it("claims only a row returned by the atomic database claim", async () => {
    const sql = mockSql([[{ ...lease, run_id: envelope.run_id, attempts: 1, lease_expires_at: "2026-12-03T00:05:00Z" }]]);
    const claimed = await claimEngineeringTask(sql, envelope, "worker-a");
    expect(claimed).toEqual({ ...lease, run_id: envelope.run_id, attempts: 1, lease_expires_at: "2026-12-03T00:05:00Z" });
    expect(sql.mock.calls[0][0].join(" ")).toContain("for update of t skip locked");
  });
  it("returns null for duplicate, paused, expired, or otherwise ineligible deliveries", async () => {
    const sql = mockSql([[]]);
    await expect(claimEngineeringTask(sql, envelope, "worker-a")).resolves.toBeNull();
  });
  it("rejects invalid worker IDs and lease durations before database access", async () => {
    const sql = mockSql([]);
    await expect(claimEngineeringTask(sql, envelope, " ", 300)).rejects.toThrow("engineering_worker_id_invalid");
    await expect(claimEngineeringTask(sql, envelope, "worker-a", 10)).rejects.toThrow("engineering_lease_duration_invalid");
    expect(sql).not.toHaveBeenCalled();
  });
  it("renews only when the database confirms the lease is still owned", async () => {
    await expect(renewEngineeringTaskLease(mockSql([[{ id: lease.task_id }]]), lease)).resolves.toBe(true);
    await expect(renewEngineeringTaskLease(mockSql([[]]), lease)).resolves.toBe(false);
  });
  it("persists bounded checkpoints only when the lease remains current", async () => {
    await expect(saveEngineeringCheckpoint(mockSql([[{ id: lease.task_id }]]), lease, { phase: "planning" })).resolves.toBe(true);
    await expect(saveEngineeringCheckpoint(mockSql([[]]), lease, { phase: "planning" })).resolves.toBe(false);
    await expect(saveEngineeringCheckpoint(mockSql([]), lease, { data: "x".repeat(30_001) })).rejects.toThrow("engineering_checkpoint_too_large");
  });
});
