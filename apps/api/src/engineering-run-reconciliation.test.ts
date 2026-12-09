import { describe, expect, it, vi } from "vitest";
import { reconcileEngineeringRunBudgets } from "./engineering-run-reconciliation.js";

function mockSql(rows: unknown[][]) {
  return vi.fn(async (..._args: any[]) => rows.shift() ?? []) as any;
}

describe("engineering run budget reconciliation", () => {
  it("blocks exhausted runs and fences all active task leases atomically", async () => {
    const sql = mockSql([[{ runs_blocked: 2, tasks_blocked: 5 }]]);
    await expect(reconcileEngineeringRunBudgets(sql)).resolves.toEqual({ runsBlocked: 2, tasksBlocked: 5 });
    const query = (sql.mock.calls[0]?.[0] as TemplateStringsArray | undefined)?.join(" ") ?? "";
    expect(query).toContain("runtime_budget_exhausted");
    expect(query).toContain("provider_budget_exhausted");
    expect(query).toContain("task_budget_exhausted");
    expect(query).toContain("locked_tasks as materialized");
    expect(query).toContain("for update of t");
    expect(query).toContain("for update of r");
    expect(query.indexOf("for update of t")).toBeLessThan(query.indexOf("for update of r"));
    expect(query).toContain("set status = 'blocked'");
    expect(query).toContain("lease_token = null");
    expect(query).toContain("engineering_run.budget_blocked");
  });

  it("returns zero counts when no runs require reconciliation", async () => {
    await expect(reconcileEngineeringRunBudgets(mockSql([]))).resolves.toEqual({ runsBlocked: 0, tasksBlocked: 0 });
  });

  it("rejects invalid batch sizes before database access", async () => {
    const sql = mockSql([]);
    await expect(reconcileEngineeringRunBudgets(sql, 0)).rejects.toThrow("engineering_run_reconcile_batch_invalid");
    await expect(reconcileEngineeringRunBudgets(sql, 26)).rejects.toThrow("engineering_run_reconcile_batch_invalid");
    expect(sql).not.toHaveBeenCalled();
  });
});
