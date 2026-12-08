import { describe, expect, it, vi } from "vitest";
import { listWorkflowDeadLetters, retryWorkflowDeadLetter } from "./workflow-dead-letters.js";

const owner = "33333333-3333-4333-8333-333333333333";
const task = "77777777-7777-4777-8777-777777777777";
const workflow = "55555555-5555-4555-8555-555555555555";

function fakeSql(rows: unknown[] = []) {
  const calls: Array<{ query: string; values: unknown[] }> = [];
  const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ query: strings.join(" "), values });
    return rows;
  });
  return { sql, calls };
}

describe("workflow dead-letter inspection and recovery", () => {
  it("lists only failed tasks belonging to the authenticated owner", async () => {
    const row = { task_id: task, workflow_run_id: workflow, failure_reason: "worker retries exhausted" };
    const { sql, calls } = fakeSql([row]);
    const result = await listWorkflowDeadLetters(sql as any, owner, 25);
    expect(result).toEqual([row]);
    expect(calls[0].query).toContain("workflow.user_id");
    expect(calls[0].query).toContain("task.status = 'failed'");
    expect(calls[0].values).toContain(owner);
    expect(calls[0].values).toContain(25);
  });

  it("rejects invalid owner or list bounds before database access", async () => {
    const { sql } = fakeSql();
    await expect(listWorkflowDeadLetters(sql as any, "not-a-uuid")).rejects.toThrow("workflow_dead_letter_query_invalid");
    await expect(listWorkflowDeadLetters(sql as any, owner, 101)).rejects.toThrow("workflow_dead_letter_query_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("reopens only recoverable workflows, resets the whole dependency graph, and caps manual retries", async () => {
    const { sql, calls } = fakeSql([{ workflow_run_id: workflow, task_id: task, reviewer_task_id: null }]);
    const rows = await retryWorkflowDeadLetter(sql as any, { ownerUserId: owner, taskId: task });
    expect(rows[0]).toMatchObject({ workflow_run_id: workflow, task_id: task });
    expect(calls[0].query).toContain("workflow.status = 'failed'");
    expect(calls[0].query).toContain("workflow.deadline_at > now()");
    expect(calls[0].query).toContain("workflow.tokens_used < workflow.max_total_tokens");
    expect(calls[0].query).toContain("workflow.manual_retry_count < 2");
    expect(calls[0].query).toContain("approval.status in ('pending','rejected','expired','cancelled')");
    expect(calls[0].query).toContain("handoff.status in ('pending','dispatched','failed','expired')");
    expect(calls[0].query).toContain("set status = 'queued', retry_count = 0");
    expect(calls[0].query).toContain("agent_id = null, capacity_reserved = false");
    expect(calls[0].query).toContain("output = null");
    expect(calls[0].query).toContain("deadline_at = coalesce(task.deadline_at, eligible.workflow_deadline_at)");
    expect(calls[0].query).toContain("manual_retry_count = workflow.manual_retry_count + 1");
    expect(calls[0].query).toContain("public.task_dependencies");
    expect(calls[0].query).toContain("returning task.id, task.workflow_run_id, task.input");
    expect(calls[0].query).toContain("dependency_link.task_id = reset.id");
    expect(calls[0].query).toContain("workflow.dead_letter.retried");
    expect(calls[0].query.match(/jsonb_build_object\\('failed_task_id', \\$\\d+::uuid/g)).toHaveLength(2);
    expect(calls[0].values).toContain(owner);
    expect(calls[0].values).toContain(task);
  });

  it("does not expose or retry a task with an invalid identity", async () => {
    const { sql } = fakeSql();
    await expect(retryWorkflowDeadLetter(sql as any, { ownerUserId: owner, taskId: "invalid" }))
      .rejects.toThrow("workflow_dead_letter_identity_invalid");
    expect(sql).not.toHaveBeenCalled();
  });
});
