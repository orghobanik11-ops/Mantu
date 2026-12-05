import { describe, expect, it, vi } from "vitest";
import { propagateEngineeringDependencyFailures } from "./engineering-dependency-propagation.js";

function mockSql(rows: unknown[][]) {
  return vi.fn(async () => rows.shift() ?? []) as any;
}

describe("engineering dependency failure propagation", () => {
  it("blocks terminally dependent queued work and its queued descendants", async () => {
    const sql = mockSql([[{ tasks_blocked: 3 }]]);
    await expect(propagateEngineeringDependencyFailures(sql)).resolves.toEqual({ tasksBlocked: 3 });
    const query = (sql.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(query).toContain("with recursive candidate_runs");
    expect(query).toContain("locked_tasks as materialized");
    expect(query).toContain("locked_runs as materialized");
    expect(query).toContain("for update of run");
    expect(query).toContain("for update of task");
    expect(query).not.toContain("for update of task skip locked");
    expect(query).toContain("blocked_tree");
    expect(query).toContain("dependency.status in ('failed','cancelled','blocked')");
    expect(query).toContain("parent.id = any(child.depends_on)");
    expect(query).toContain("set status = 'blocked'");
    expect(query).toContain("lease_token = null");
    expect(query).toContain("engineering_task.blocked_by_dependency");
  });

  it("preserves unrelated runnable branches when recalculating the run", async () => {
    const sql = mockSql([[{ tasks_blocked: 1 }]]);
    await propagateEngineeringDependencyFailures(sql);
    const query = (sql.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(query).toContain("then 'queued'");
    expect(query).toContain("task.next_run_at <= now()");
    expect(query).toContain("self_blocked.id = task.id");
    expect(query).toContain("dependency.status <> 'completed'");
    expect(query).toContain("not exists ( select 1 from blocked_tree");
  });

  it("returns zero when no dependent tasks can be blocked", async () => {
    await expect(propagateEngineeringDependencyFailures(mockSql([[{ tasks_blocked: 0 }]])))
      .resolves.toEqual({ tasksBlocked: 0 });
  });

  it("rejects invalid batch sizes before database access", async () => {
    const sql = mockSql([]);
    await expect(propagateEngineeringDependencyFailures(sql, 0))
      .rejects.toThrow("engineering_dependency_propagation_batch_invalid");
    await expect(propagateEngineeringDependencyFailures(sql, 101))
      .rejects.toThrow("engineering_dependency_propagation_batch_invalid");
    expect(sql).not.toHaveBeenCalled();
  });
});
