import { describe, expect, it, vi } from "vitest";
import { listWorkflowEvents, recordWorkflowEvent } from "./workflow-events.js";

const owner = "33333333-3333-4333-8333-333333333333";
const workflow = "55555555-5555-4555-8555-555555555555";
const task = "77777777-7777-4777-8777-777777777777";

function fakeSql(handler: (query: string, values: unknown[]) => unknown[] = () => []) {
  const calls: Array<{ query: string; values: unknown[] }> = [];
  const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ query: strings.join(" "), values });
    return handler(strings.join(" "), values);
  });
  return { sql, calls };
}

describe("durable workflow event history", () => {
  it("records an event only through an owner-scoped workflow and task relationship", async () => {
    const { sql, calls } = fakeSql(() => [{ id: "99999999-9999-4999-8999-999999999999" }]);
    const result = await recordWorkflowEvent(sql as any, {
      ownerUserId: owner, workflowRunId: workflow, taskId: task,
      eventType: "task.started", message: "Research Agent started",
      payload: { agent: "researcher", attempt: 1 },
      idempotencyKey: "task.started:77777777-attempt-1",
    });
    expect(result.recorded).toBe(true);
    expect(calls[0].query).toContain("w.user_id");
    expect(calls[0].query).toContain("t.workflow_run_id");
    expect(calls[0].query).toContain("on conflict (owner_user_id, idempotency_key)");
    expect(calls[0].values).toContain(owner);
    expect(calls[0].values).toContain(workflow);
    expect(calls[0].values).toContain(task);
  });

  it("returns an idempotent no-op when the event key already exists", async () => {
    const { sql } = fakeSql(() => []);
    const result = await recordWorkflowEvent(sql as any, {
      ownerUserId: owner, workflowRunId: workflow,
      eventType: "workflow.created", message: "Workflow created",
      idempotencyKey: "workflow.created:55555555",
    });
    expect(result).toEqual({ recorded: false, id: null });
  });

  it("rejects malformed owner, event type, message and oversized payload before SQL", async () => {
    const { sql } = fakeSql();
    const base = {
      ownerUserId: owner, workflowRunId: workflow,
      eventType: "workflow.created" as const, message: "Workflow created",
    };
    await expect(recordWorkflowEvent(sql as any, { ...base, ownerUserId: "bad" })).rejects.toThrow("workflow_event_invalid");
    await expect(recordWorkflowEvent(sql as any, { ...base, eventType: "unknown" as any })).rejects.toThrow("workflow_event_invalid");
    await expect(recordWorkflowEvent(sql as any, { ...base, message: " " })).rejects.toThrow("workflow_event_invalid");
    await expect(recordWorkflowEvent(sql as any, { ...base, payload: { huge: "x".repeat(20_000) } })).rejects.toThrow("workflow_event_payload_too_large");
    expect(sql).not.toHaveBeenCalled();
  });

  it("lists only one owner's workflow events in chronological order with a bounded window", async () => {
    const { sql, calls } = fakeSql(() => []);
    await listWorkflowEvents(sql as any, owner, workflow, 75);
    expect(calls[0].query).toContain("where owner_user_id");
    expect(calls[0].query).toContain("workflow_run_id");
    expect(calls[0].query).toContain("order by created_at desc");
    expect(calls[0].query).toContain("order by created_at asc");
    expect(calls[0].values).toContain(owner);
    expect(calls[0].values).toContain(workflow);
    await expect(listWorkflowEvents(sql as any, owner, workflow, 501)).rejects.toThrow("workflow_event_query_invalid");
  });
});
