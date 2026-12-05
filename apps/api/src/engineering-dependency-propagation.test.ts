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
    expect(query.replace(/\s+/g, " ")).toContain("not exists ( select 1 from blocked_tree");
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
  it("locks task rows before the run row to match worker and recovery writes", async () => {
    const sql = mockSql([[{ tasks_blocked: 0 }]]);
    await propagateEngineeringDependencyFailures(sql);
    const query = (sql.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(query.indexOf("locked_tasks as materialized")).toBeGreaterThan(-1);
    expect(query.indexOf("locked_runs as materialized")).toBeGreaterThan(query.indexOf("locked_tasks as materialized"));
    expect(query.split("where run.status in ('queued','running','blocked')").length - 1).toBeGreaterThanOrEqual(2);
    expect(query).toContain("select distinct run_id, owner_user_id from locked_tasks");
    expect(query).toContain("inner join locked_runs run");
    expect(query).toContain("for update of run");
    expect(query).toContain("for update of task");
  });

  it("rechecks that the run is non-terminal before creating propagation roots", async () => {
    const sql = mockSql([[{ tasks_blocked: 0 }]]);
    await propagateEngineeringDependencyFailures(sql);
    const query = (sql.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(query).toContain("where run.status in ('queued','running','blocked')");
    expect(query).toContain("inner join locked_runs run");
    expect(query.replace(/\s+/g, " ")).toContain("where run.status in ('queued','running','blocked') and exists");
  });

  it("does not treat a live task lease as runnable queued work during run reconciliation", async () => {
    const sql = mockSql([[{ tasks_blocked: 0 }]]);
    await propagateEngineeringDependencyFailures(sql);
    const query = (sql.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(query).toContain("task.status in ('claimed','implementing','testing','reviewing')");
    expect(query).toContain("task.lease_expires_at > clock_timestamp()");
    expect(query).toContain("task.status = 'queued' and task.next_run_at <= now()");
  });

});
