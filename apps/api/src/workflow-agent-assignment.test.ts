import { describe, expect, it, vi } from "vitest";
import { createQueuedAgentTask } from "./workflow-agent-assignment.js";

const owner = "33333333-3333-4333-8333-333333333333";
const workflow = "55555555-5555-4555-8555-555555555555";
const task = "77777777-7777-4777-8777-777777777777";
const agent = "88888888-8888-4888-8888-888888888888";

function fakeSql(rows: unknown[] = []) {
  const calls: Array<{ query: string; values: unknown[] }> = [];
  const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ query: strings.join(" "), values });
    return rows;
  });
  return { sql, calls };
}

describe("atomic specialist agent capacity assignment", () => {
  it("locks an eligible agent, reserves one slot, and creates a capacity-reserved task", async () => {
    const { sql, calls } = fakeSql([{ id: task, agent_id: agent, capacity_reserved: true, assignment_status: "reserved" }]);
    const result = await createQueuedAgentTask(sql as any, {
      ownerUserId: owner,
      workflowRunId: workflow,
      agentType: "researcher",
      taskName: "Research specialist",
      taskDescription: "Collect relevant evidence",
      input: { role: "researcher", prompt: "Research this" },
      priority: "normal",
      deadlineAt: "2026-12-08T18:00:00.000Z",
      maxAttempts: 3,
    });

    expect(result).toEqual({ taskId: task, agentId: agent, capacityReserved: true, assignmentStatus: "reserved" });
    expect(calls).toHaveLength(1);
    expect(calls[0].query).toContain("agent.active_task_count < case");
    expect(calls[0].query).toContain("manifest,maxConcurrentTasks");
    expect(calls[0].query).toContain("manifest,priority");
    expect(calls[0].query).toContain("active_task_count::numeric / case");
    expect(calls[0].query).toContain("last_assigned_at asc nulls first");
    expect(calls[0].query).toContain("last_assigned_at = now()");
    expect(calls[0].query).toContain("for update of agent skip locked");
    expect(calls[0].query).toContain("set active_task_count = agent.active_task_count + 1");
    expect(calls[0].query).toContain("capacity_reserved");
    expect(calls[0].query).toContain("where not exists (select 1 from reserved_agent)");
    expect(calls[0].values).toContain(owner);
    expect(calls[0].values).toContain(workflow);
    expect(calls[0].values).toContain("researcher");
    expect(calls[0].values).toContain(JSON.stringify({ role: "researcher", prompt: "Research this" }));
  });

  it("creates an unassigned task when no eligible capacity slot exists", async () => {
    const { sql, calls } = fakeSql([{ id: task, agent_id: null, capacity_reserved: false, assignment_status: "capacity_exhausted_or_locked" }]);
    const result = await createQueuedAgentTask(sql as any, {
      ownerUserId: owner,
      workflowRunId: workflow,
      agentType: "builder",
      taskName: "Builder specialist",
      taskDescription: "Implement the requested change",
      input: { role: "builder", prompt: "Build this" },
      priority: "high",
      deadlineAt: new Date("2026-12-08T18:00:00.000Z"),
    });
    expect(result.assignmentStatus).toBe("capacity_exhausted_or_locked");
    expect(calls[0].query).toContain("select null::uuid, false");
    expect(calls[0].query).toContain("selected.capacity_reserved");
    expect(calls[0].query).toContain("capacity_exhausted_or_locked");
  });

  it("reports when no enabled agent is registered for a task role", async () => {
    const { sql, calls } = fakeSql([{ id: task, agent_id: null, capacity_reserved: false, assignment_status: "no_enabled_agent" }]);
    const result = await createQueuedAgentTask(sql as any, {
      ownerUserId: owner,
      workflowRunId: workflow,
      agentType: "connector",
      taskName: "Connector specialist",
      taskDescription: "Use the safe role fallback",
      input: { role: "connector", prompt: "Connect this" },
      priority: "normal",
      deadlineAt: "2026-12-08T18:00:00.000Z",
    });
    expect(result.assignmentStatus).toBe("no_enabled_agent");
    expect(calls[0].query).toContain("matching_agent");
    expect(calls[0].query).toContain("no_enabled_agent");
  });

  it("rejects invalid identities and oversized task payloads before SQL", async () => {
    const { sql } = fakeSql();
    const valid = {
      ownerUserId: owner,
      workflowRunId: workflow,
      agentType: "researcher",
      taskName: "Research specialist",
      taskDescription: "Collect relevant evidence",
      input: { role: "researcher", prompt: "Research this" },
      priority: "normal",
      deadlineAt: "2026-12-08T18:00:00.000Z",
    };
    await expect(createQueuedAgentTask(sql as any, { ...valid, ownerUserId: "not-a-uuid" }))
      .rejects.toThrow("agent_task_assignment_invalid");
    await expect(createQueuedAgentTask(sql as any, { ...valid, priority: "immediate" }))
      .rejects.toThrow("agent_task_assignment_invalid");
    await expect(createQueuedAgentTask(sql as any, { ...valid, deadlineAt: "not-a-date" }))
      .rejects.toThrow("agent_task_assignment_invalid");
    await expect(createQueuedAgentTask(sql as any, { ...valid, input: new Date() as any }))
      .rejects.toThrow("agent_task_assignment_invalid");
    await expect(createQueuedAgentTask(sql as any, { ...valid, input: { prompt: "x".repeat(25_000) } }))
      .rejects.toThrow("agent_task_assignment_payload_too_large");
    expect(sql).not.toHaveBeenCalled();
  });
});
