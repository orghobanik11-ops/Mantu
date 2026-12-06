import { describe, expect, it, vi } from "vitest";
import { calculateEngineeringLeaseRetryDelay, recoverExpiredEngineeringLeases } from "./engineering-recovery.js";

function mockSql(rows: unknown[][]) { return vi.fn(async () => rows.shift() ?? []) as any; }

describe("engineering expired lease recovery", () => {
  it("uses bounded exponential retry delays", () => {
    expect([1, 2, 3, 4].map(calculateEngineeringLeaseRetryDelay)).toEqual([15, 30, 60, 120]);
    expect(calculateEngineeringLeaseRetryDelay(100)).toBe(1800);
    expect(() => calculateEngineeringLeaseRetryDelay(0)).toThrow("engineering_lease_attempt_invalid");
    expect(() => calculateEngineeringLeaseRetryDelay(1.5)).toThrow("engineering_lease_attempt_invalid");
    expect(() => calculateEngineeringLeaseRetryDelay(Number.MAX_SAFE_INTEGER + 1)).toThrow("engineering_lease_attempt_invalid");
    expect(() => calculateEngineeringLeaseRetryDelay(1_000_001)).toThrow("engineering_lease_attempt_invalid");
  });

  it("requeues expired leases and counts terminally exhausted tasks", async () => {
    const sql = mockSql([[{ retried: 2, failed: 1 }]]);
    await expect(recoverExpiredEngineeringLeases(sql)).resolves.toEqual({ retried: 2, failed: 1 });
    const statement = sql.mock.calls[0][0].join(" ");
    expect(statement).toContain("for update of t skip locked");
    expect(statement.indexOf("limit ")).toBeLessThan(statement.indexOf("for update of t skip locked"));
    expect(statement).toContain("order by t.run_id, t.id");
    expect(statement).toContain("locked_runs as materialized");
    expect(statement).toContain("order by r.id");
    expect(statement).toContain("for update of r");
    expect(statement.indexOf("for update of t")).toBeLessThan(statement.indexOf("for update of r"));
    expect(statement).toContain("from locked_runs c");
    expect(statement).toContain("lease_expires_at <= clock_timestamp()");
    expect(statement).toContain("lease_expires_at > clock_timestamp()");
    expect(statement).toContain("lease_token = null");
    expect(statement).toContain("on conflict (idempotency_key) do nothing");
    expect(statement).toContain("engineering_task.lease_recovered");
    // Resuming a paused run sets it to queued; expired in-flight leases must
    // still be recovered or the run can remain stuck with an unclaimable task.
    expect(statement).toContain("r.status in ('running','queued')");
    expect(statement.replace(/\s+/g, " ")).toContain("and r.status in ('running','queued') order by t.run_id, t.id");
    // Exhausted dependencies must not leave a run marked running forever.
    expect(statement).toContain("and t.status = 'retry_wait'");
    expect(statement).toContain("and t.status = 'queued'");
    expect(statement).toContain("then 'blocked'");
    expect(statement).toContain("dependency.status <> 'completed'");
  });

  it("returns zero when no expired leases exist", async () => {
    await expect(recoverExpiredEngineeringLeases(mockSql([[{ retried: 0, failed: 0 }]]))).resolves.toEqual({ retried: 0, failed: 0 });
  });

  it("rejects invalid batch sizes before querying", async () => {
    const sql = mockSql([]);
    await expect(recoverExpiredEngineeringLeases(sql, 0)).rejects.toThrow("engineering_lease_recovery_batch_invalid");
    await expect(recoverExpiredEngineeringLeases(sql, 26)).rejects.toThrow("engineering_lease_recovery_batch_invalid");
    await expect(recoverExpiredEngineeringLeases(sql, Number.MAX_SAFE_INTEGER + 1)).rejects.toThrow("engineering_lease_recovery_batch_invalid");
    expect(sql).not.toHaveBeenCalled();
  });
});
