import { describe, expect, it, vi } from "vitest";
import { createNativeEngineeringRun, getNativeEngineeringRun, listNativeEngineeringRuns } from "./engineering-run-service.js";
import type { LearningSql } from "./engineering-worker.js";
import { MANTU_AGENT_TEAM, type NativeEngineeringPlan } from "@mantu/orchestrator";

const owner = "11111111-1111-4111-8111-111111111111";
const plan = {
  goal: "Build Mantu native runtime",
  repository: "orghobanik11-ops/Mantu",
  baseRef: "architecture/two-brain-foundation",
  workBranch: "mantu/engineering/native-runtime",
  maxTasks: 11,
  tasks: MANTU_AGENT_TEAM.map((agent, index) => ({
    id: "agent-" + agent.id,
    sequence: index,
    agentId: agent.id,
    title: agent.name,
    instructions: "Implement your scoped work.",
    allowedPathPatterns: [...agent.owns],
    acceptanceCriteria: ["Add regression tests"],
  })),
  reviewPolicy: {
    independentSecurityReview: true,
    independentQaReview: true,
    requirePassingRunnerEvidence: true,
    requireOwnerApprovalBeforeProduction: true,
  },
} as unknown as NativeEngineeringPlan;

function mockSql(rows: Record<string, unknown>[]) {
  const query = vi.fn(async () => rows);
  return query as unknown as LearningSql;
}

describe("native engineering run persistence", () => {
  it("atomically persists eleven scoped tasks and eleven outbox records", async () => {
    const sql = mockSql([{ run_id: "22222222-2222-4222-8222-222222222222", task_count: 11, outbox_count: 11 }]);
    const result = await createNativeEngineeringRun(sql, owner, plan);
    expect(result).toEqual({
      runId: "22222222-2222-4222-8222-222222222222",
      taskCount: 11,
      outboxCount: 11,
      status: "queued",
    });
    expect((sql as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    const query = (sql as any).mock.calls[0][0].join(" ");
    expect(query).toContain("jsonb_to_recordset");
    expect(query).toContain("insert into learning.engineering_runs");
    expect(query).toContain("insert into learning.engineering_tasks");
    expect(query).toContain("insert into learning.engineering_task_outbox");
    expect(JSON.stringify((sql as any).mock.calls[0])).toContain("allowed_path_patterns");
  });

  it("rejects incomplete plans before issuing a database query", async () => {
    const sql = mockSql([]);
    await expect(createNativeEngineeringRun(sql, owner, {
      ...plan,
      tasks: plan.tasks.slice(0, 10),
    } as unknown as NativeEngineeringPlan)).rejects.toThrow("engineering_plan_invalid");
    expect((sql as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it("rejects duplicate specialist identities", async () => {
    const sql = mockSql([]);
    const duplicate = {
      ...plan,
      tasks: plan.tasks.map((task, index) => index === 10 ? { ...task, agentId: plan.tasks[0].agentId } : task),
    };
    await expect(createNativeEngineeringRun(sql, owner, duplicate as unknown as NativeEngineeringPlan))
      .rejects.toThrow("engineering_plan_task_invalid");
    expect((sql as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it("rejects an incomplete database insert result instead of reporting a queued run", async () => {
    const sql = mockSql([{ run_id: "22222222-2222-4222-8222-222222222222", task_count: 10, outbox_count: 11 }]);
    await expect(createNativeEngineeringRun(sql, owner, plan))
      .rejects.toThrow("engineering_run_persistence_incomplete");
  });

  it("rejects a task scope that differs from the canonical specialist registry", async () => {
    const sql = mockSql([]);
    const altered = {
      ...plan,
      tasks: plan.tasks.map((task, index) => index === 0
        ? { ...task, allowedPathPatterns: ["apps/**"] }
        : task),
    };
    await expect(createNativeEngineeringRun(sql, owner, altered as unknown as NativeEngineeringPlan))
      .rejects.toThrow("engineering_plan_task_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("returns owner-scoped run progress", async () => {
    const row = { id: "33333333-3333-4333-8333-333333333333", status: "queued", tasks: [] };
    const sql = mockSql([row]);
    await expect(getNativeEngineeringRun(sql, owner, row.id)).resolves.toEqual(row);
    const query = (sql as any).mock.calls[0][0].join(" ");
    expect(query).toContain("r.owner_user_id =");
    expect(query).toContain("t.checkpoint->>'agent_id'");
  });

  it("lists only owner-scoped recent runs with a bounded limit", async () => {
    const sql = mockSql([{ id: "33333333-3333-4333-8333-333333333333", tasks: [] }]);
    await expect(listNativeEngineeringRuns(sql, owner, 10))
      .resolves.toEqual([{ id: "33333333-3333-4333-8333-333333333333", tasks: [] }]);
    const query = (sql as any).mock.calls[0][0].join(" ");
    expect(query).toContain("r.owner_user_id =");
    expect(query).toContain("order by r.created_at desc");
    await expect(listNativeEngineeringRuns(mockSql([]), owner, 51))
      .rejects.toThrow("engineering_run_list_limit_invalid");
  });

  it("returns no run when the owner does not match", async () => {
    const sql = mockSql([]);
    await expect(getNativeEngineeringRun(sql, owner, "33333333-3333-4333-8333-333333333333"))
      .resolves.toBeNull();
  });
});
