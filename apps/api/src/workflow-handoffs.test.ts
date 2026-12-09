import { describe, expect, it, vi } from "vitest";
import {
  completeWorkflowHandoff,
  createWorkflowHandoff,
  expireWorkflowHandoffs,
  markWorkflowHandoffDispatched,
  recoverWorkflowHandoffDeliveries,
} from "./workflow-handoffs.js";

const owner = "33333333-3333-4333-8333-333333333333";
const workflow = "55555555-5555-4555-8555-555555555555";
const sourceTask = "77777777-7777-4777-8777-777777777777";
const targetTask = "88888888-8888-4888-8888-888888888888";
const lease = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const handoffRow = "99999999-9999-4999-8999-999999999999";

function fakeSql(handler: (query: string, values: unknown[]) => unknown[] = () => []) {
  const calls: Array<{ query: string; values: unknown[] }> = [];
  const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ query: strings.join(" "), values });
    return handler(strings.join(" "), values);
  });
  return { sql, calls };
}

describe("typed durable agent handoffs", () => {
  it("creates an owner-scoped handoff only from a live source lease to an enabled target role", async () => {
    const { sql, calls } = fakeSql(() => [{
      id: handoffRow, target_task_id: targetTask, status: "pending", expires_at: "2026-12-08T12:05:00.000Z",
    }]);
    const result = await createWorkflowHandoff(sql as any, {
      ownerUserId: owner, workflowRunId: workflow, sourceTaskId: sourceTask,
      sourceLeaseToken: lease, sourceAgentType: "researcher", targetAgentType: "builder",
      idempotencyKey: "handoff:researcher:builder:01",
      payload: { prompt: "Implement the verified API endpoint", context: { issue: "typed handoff" }, evidence_refs: ["task:source-task", "artifact:spec-v1"] },
    });
    expect(result).toMatchObject({ id: handoffRow, targetTaskId: targetTask, status: "pending" });
    expect(calls[0].query).toContain("s.lease_token");
    expect(calls[0].query).toContain("s.lease_expires_at > now()");
    expect(calls[0].query).toContain("candidate.enabled = true");
    expect(calls[0].query).toContain("maxConcurrentTasks");
    expect(calls[0].query).toContain("active_task_count = a.active_task_count + 1, last_assigned_at = now()");
    expect(calls[0].query).toContain("candidate.active_task_count::numeric / case");
    expect(calls[0].query).toContain("candidate.last_assigned_at asc nulls first");
    expect(calls[0].query).toContain("for update of candidate skip locked");
    expect(calls[0].query).toContain("capacity_reserved");
    expect(calls[0].query).toContain("candidate.user_id is null or candidate.user_id = e.owner_user_id");
    expect(calls[0].query).toContain("status = 'waiting_handoff'");
    expect(calls[0].query).toContain("on conflict (owner_user_id, idempotency_key)");
    expect(calls[0].values).toContain(owner);
    expect(calls[0].values).toContain(workflow);
    expect(calls[0].values).toContain(sourceTask);
    expect(calls[0].values.some(value => typeof value === "string" && value.includes('"evidence_refs":["task:source-task","artifact:spec-v1"]'))).toBe(true);
  });

  it("returns the stored result on completed handoff replay and re-suspends pending retries", async () => {
    const storedResult = { content: "The delegated research is complete", provider: "gemini", model: "flash" };
    const { sql, calls } = fakeSql(() => [{
      id: handoffRow, target_task_id: targetTask, status: "completed",
      expires_at: "2026-12-08T12:05:00.000Z", result: storedResult,
    }]);
    const result = await createWorkflowHandoff(sql as any, {
      ownerUserId: owner, workflowRunId: workflow, sourceTaskId: sourceTask,
      sourceLeaseToken: lease, sourceAgentType: "researcher", targetAgentType: "builder",
      idempotencyKey: "handoff:researcher:builder:02",
      payload: { prompt: "Implement the verified API endpoint" },
    });
    expect(result.status).toBe("completed");
    expect(result.result).toEqual(storedResult);
    expect(calls[0].query).toContain("retry_pause");
    expect(calls[0].query).toContain("handoff.status in ('pending','dispatched')");
    expect(calls[0].query).toContain("source.lease_token");
    expect(calls[0].query).toContain("h.result");
  });

  it("rejects self-handoffs, invalid payloads, and unsafe TTLs before SQL", async () => {
    const { sql } = fakeSql();
    const base = {
      ownerUserId: owner, workflowRunId: workflow, sourceTaskId: sourceTask,
      sourceLeaseToken: lease, sourceAgentType: "researcher", targetAgentType: "builder",
      idempotencyKey: "handoff:researcher:builder:01", payload: { prompt: "Do the next step" },
    };
    await expect(createWorkflowHandoff(sql as any, { ...base, targetAgentType: "researcher" })).rejects.toThrow("workflow_handoff_invalid");
    await expect(createWorkflowHandoff(sql as any, { ...base, targetAgentType: "master_brain" })).rejects.toThrow("workflow_handoff_invalid");
    await expect(createWorkflowHandoff(sql as any, { ...base, payload: { prompt: "" } })).rejects.toThrow("workflow_handoff_invalid");
    await expect(createWorkflowHandoff(sql as any, { ...base, payload: { prompt: "Do the next step", evidence_refs: ["bad ref"] } })).rejects.toThrow("workflow_handoff_evidence_refs_invalid");
    await expect(createWorkflowHandoff(sql as any, { ...base, payload: { prompt: "Do the next step", evidence_refs: ["task:one", "task:one"] } })).rejects.toThrow("workflow_handoff_evidence_refs_invalid");
    await expect(createWorkflowHandoff(sql as any, { ...base, ttlMs: 1 })).rejects.toThrow("workflow_handoff_ttl_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("completes a target task and resumes only its suspended source task", async () => {
    const { sql, calls } = fakeSql(() => [{ handoff_id: handoffRow, source_task_id: sourceTask, workflow_run_id: workflow }]);
    const result = await completeWorkflowHandoff(sql as any, {
      ownerUserId: owner, workflowRunId: workflow, targetTaskId: targetTask,
      handoffId: "handoff:researcher:builder:01",
      result: { content: "Implementation notes", provider: "gemini", model: "flash" },
    });
    expect(result).toEqual({ handoffId: handoffRow, sourceTaskId: sourceTask, workflowRunId: workflow });
    expect(calls[0].query).toContain("target.status = 'completed'");
    expect(calls[0].query).toContain("source.status = 'waiting_handoff'");
    expect(calls[0].query).toContain("jsonb_set");
    expect(calls[0].query).toContain("status = 'queued'");
    expect(calls[0].query).toContain("retry_count = greatest(source.retry_count - 1, 0)");
    expect(calls[0].query).toContain("agent.handoff");
  });

  it("marks target/source deliveries independently and owner-scopes updates", async () => {
    const { sql, calls } = fakeSql();
    await markWorkflowHandoffDispatched(sql as any, { ownerUserId: owner, handoffId: handoffRow, delivery: "target" });
    await markWorkflowHandoffDispatched(sql as any, { ownerUserId: owner, handoffId: handoffRow, delivery: "source" });
    expect(calls).toHaveLength(2);
    expect(calls[0].query).toContain("target_dispatched_at");
    expect(calls[1].query).toContain("source_dispatched_at");
    expect(calls.every(call => call.query.includes("owner_user_id"))).toBe(true);
  });

  it("recovers only pending target and completed source deliveries", async () => {
    const { sql, calls } = fakeSql(() => []);
    await recoverWorkflowHandoffDeliveries(sql as any, 25);
    expect(calls[0].query).toContain("target_dispatched_at is null");
    expect(calls[0].query).toContain("source_dispatched_at is null");
    expect(calls[0].query).toContain("h.status = 'completed'");
    expect(calls[0].query).toContain("workflow_runs");
  });

  it("expires stalled handoffs with audit and failure events", async () => {
    const { sql, calls } = fakeSql(() => [{ expired_count: 1 }]);
    const count = await expireWorkflowHandoffs(sql as any, 20);
    expect(count).toBe(1);
    expect(calls[0].query).toContain("h.expires_at <= now()");
    expect(calls[0].query).toContain("set status = 'expired'");
    expect(calls[0].query).toContain("set status = 'failed'");
    expect(calls[0].query).toContain("workflow.handoff_expired");
    expect(calls[0].query).toContain("update public.workflow_approvals");
    expect(calls[0].query).toContain("Workflow ended after agent handoff expired");
    expect(calls[0].query).toContain("from failed_runs w where h.workflow_run_id = w.id");
    expect(calls[0].query).toContain("failed_handoff_count");
    expect(calls[0].query).toContain("not exists (select 1 from expired e where e.id = h.id)");
    expect(calls[0].query).toContain("t.id in (e.source_task_id, e.target_task_id)");
    expect(calls[0].query).toContain("agent.handoff");
  });
});
