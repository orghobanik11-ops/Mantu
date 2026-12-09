import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabase } from "@mantu/db";
import { calculateEngineeringOutboxRetryDelay, processEngineeringOutbox } from "./engineering-dispatcher.js";

vi.mock("@mantu/db", () => ({ createDatabase: vi.fn() }));

const eligibleRow = {
  id: 7, owner_user_id: "owner-1", run_id: "run-1", task_id: "task-1",
  idempotency_key: "engineering:run-1:task-1:attempt:1", lease_expires_at: "2026-12-04T18:45:00.000Z",
  payload: { owner_user_id: "owner-1", run_id: "run-1", task_id: "task-1" }, attempts: 1,
};

function setup(results: unknown[][], send = vi.fn(async () => undefined)) {
  const sql = vi.fn(async (..._args: any[]) => results.shift() ?? []);
  vi.mocked(createDatabase).mockReturnValue({ sql } as any);
  return { sql, send, env: { LEARNING_DATABASE_URL: "postgres://test-only", ENGINEERING_QUEUE: { send } } };
}

describe("engineering outbox dispatcher", () => {
  beforeEach(() => vi.clearAllMocks());

  it("fails tasks and reconciles run counters when dispatch attempts are exhausted", async () => {
    const { sql, env } = setup([[], []]);
    await expect(processEngineeringOutbox(env)).resolves.toEqual({ sent: 0, deferred: 0 });
    const exhaustion = sql.mock.calls[0]?.[0] as TemplateStringsArray | undefined;
    expect(exhaustion?.join(" ")).toContain("candidate_tasks as materialized");
    expect(exhaustion?.join(" ")).toContain("locked_runs as materialized");
    expect(exhaustion?.join(" ")).toContain("for update of task");
    expect(exhaustion?.join(" ")).toContain("order by task.run_id, task.id");
    expect(exhaustion?.join(" ")).toContain("for update of run");
    expect(exhaustion?.join(" ")).toContain("limit 100");
    expect(exhaustion?.join(" ")).toContain("skip locked");
    expect(exhaustion?.join(" ")).toContain("with candidate_tasks as materialized");
    expect(exhaustion?.join(" ")).toContain("engineering_dispatch_attempts_exhausted");
    const exhaustionQuery = exhaustion?.join(" ") ?? "";
    expect(exhaustionQuery.indexOf("run.status in ('queued','running')")).toBeLessThan(exhaustionQuery.indexOf("for update of task"));
    expect(exhaustionQuery.indexOf("for update of task")).toBeLessThan(exhaustionQuery.indexOf("for update of run"));
    expect(exhaustionQuery.indexOf("for update of run")).toBeLessThan(exhaustionQuery.indexOf("update learning.engineering_task_outbox"));
    expect(exhaustion?.join(" ")).toContain("status = 'failed'");
    expect(exhaustion?.join(" ")).toContain("tasks_failed = run.tasks_failed + counts.failed_count");
    expect(exhaustion?.join(" ")).toContain("engineering_task.dispatch_exhausted");
    expect(exhaustion?.join(" ")).toContain("dependency.status <> 'completed'");
    expect(exhaustion?.join(" ")).toContain("then 'blocked'");
    expect(exhaustion?.join(" ")).toContain("and run.status in ('queued','running')");
  });

  it("fails closed when required bindings are missing", async () => {
    await expect(processEngineeringOutbox({})).resolves.toEqual({ sent: 0, deferred: 0 });
    expect(createDatabase).not.toHaveBeenCalled();
  });

  it("does not publish when no eligible outbox rows exist, including paused or cancelled runs", async () => {
    const { sql, send, env } = setup([[], []]);
    await expect(processEngineeringOutbox(env)).resolves.toEqual({ sent: 0, deferred: 0 });
    expect(sql).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
    const exhaustion = (sql.mock.calls[0]?.[0] as TemplateStringsArray).join(" ");
    const dispatch = (sql.mock.calls[1]?.[0] as TemplateStringsArray).join(" ");
    expect(exhaustion).toContain("run.status in ('queued','running')");
    expect(dispatch).toContain("eng_run.status in ('queued','running')");
  });

  it("publishes an idempotent message and marks the outbox row sent", async () => {
    const { sql, send, env } = setup([[], [eligibleRow], [{ id: 7 }]]);
    await expect(processEngineeringOutbox(env)).resolves.toEqual({ sent: 1, deferred: 0 });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      outbox_id: "7", owner_user_id: "owner-1", run_id: "run-1", task_id: "task-1",
      idempotency_key: eligibleRow.idempotency_key,
    }), { contentType: "json" });
    expect(sql).toHaveBeenCalledTimes(4);
    const claimQuery = (sql.mock.calls[1]?.[0] as TemplateStringsArray | undefined)?.join(" ") ?? "";
    expect(claimQuery).toContain("lease_expires_at = clock_timestamp()");
    expect(claimQuery.indexOf("limit 1")).toBeLessThan(claimQuery.indexOf("for update of outbox skip locked"));
    expect(claimQuery).toContain("unnest(task.depends_on)");
    expect(claimQuery).toContain("dependency.status <> 'completed'");
    const sentUpdate = (sql.mock.calls[2]?.[0] as TemplateStringsArray | undefined)?.join(" ") ?? "";
    expect(sentUpdate).toContain("lease_expires_at =");
    expect(sentUpdate).toContain("clock_timestamp()");
  });

  it("records a bounded retry when queue publication fails", async () => {
    const send = vi.fn(async () => { throw new Error("queue unavailable"); });
    const { sql, env } = setup([[], [eligibleRow], []], send);
    await expect(processEngineeringOutbox(env)).resolves.toEqual({ sent: 0, deferred: 1 });
    expect(sql).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(sql.mock.calls[2])).not.toContain("queue unavailable");
    const failedUpdate = (sql.mock.calls[2]?.[0] as TemplateStringsArray | undefined)?.join(" ") ?? "";
    expect(failedUpdate).toContain("lease_expires_at =");
    expect(failedUpdate).toContain("clock_timestamp()");
  });

  it("counts a sent message as deferred if its dispatch lease is no longer current", async () => {
    const { send, env } = setup([[], [eligibleRow], []]);
    await expect(processEngineeringOutbox(env)).resolves.toEqual({ sent: 0, deferred: 1 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not classify a database error after successful queue publication as a send failure", async () => {
    const send = vi.fn(async () => undefined);
    const sql = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([eligibleRow])
      .mockRejectedValueOnce(new Error("temporary database outage"));
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const env = { LEARNING_DATABASE_URL: "postgres://test-only", ENGINEERING_QUEUE: { send } };

    await expect(processEngineeringOutbox(env)).rejects.toThrow("temporary database outage");

    expect(send).toHaveBeenCalledOnce();
    expect(sql).toHaveBeenCalledTimes(3);
    const queries = sql.mock.calls.map(call => (call[0] as TemplateStringsArray).join(" "));
    expect(queries.slice(1).some(query => query.includes("set status = 'failed'"))).toBe(false);
  });
});

describe("engineering outbox retry policy", () => {
  it("uses bounded exponential backoff", () => {
    expect([1, 2, 3, 4].map(calculateEngineeringOutboxRetryDelay)).toEqual([15, 30, 60, 120]);
    expect(calculateEngineeringOutboxRetryDelay(8)).toBe(1800);
    expect(calculateEngineeringOutboxRetryDelay(100)).toBe(1800);
  });
  it("rejects invalid attempt counts", () => {
    expect(() => calculateEngineeringOutboxRetryDelay(0)).toThrow("engineering_dispatch_attempt_invalid");
    expect(() => calculateEngineeringOutboxRetryDelay(1.5)).toThrow("engineering_dispatch_attempt_invalid");
  });
});
