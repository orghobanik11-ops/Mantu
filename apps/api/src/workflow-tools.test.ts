import { describe, expect, it, vi } from "vitest";
vi.mock("./workflow-approvals.js", () => ({
  createWorkflowApproval: vi.fn(async () => ({
    id: "00000000-0000-4000-8000-000000000005",
    status: "approved",
    actionDigest: "a".repeat(64),
    expiresAt: "2026-12-08T18:00:00.000Z",
  })),
}));

vi.mock("./workflow-handoffs.js", () => ({
  createWorkflowHandoff: vi.fn(async () => ({
    id: "00000000-0000-4000-8000-000000000006",
    targetTaskId: "00000000-0000-4000-8000-000000000007",
    status: "pending",
    expiresAt: "2026-12-08T18:05:00.000Z",
    handoffId: "handoff-test",
    payloadDigest: "b".repeat(64),
    result: null,
  })),
  markWorkflowHandoffDispatched: vi.fn(async () => undefined),
}));

import { availableWorkflowTools, executeWorkflowToolCall, workflowToolApprovalRequired, workflowToolIdempotencyKey, workflowToolPolicy } from "./workflow-tools.js";
import { createWorkflowApproval } from "./workflow-approvals.js";
import { createWorkflowHandoff, markWorkflowHandoffDispatched } from "./workflow-handoffs.js";

describe("workflow tool policy", () => {
  it("defaults reviewers to safe read-only tools", () => {
    expect(availableWorkflowTools({}, "reviewer").map(tool => tool.name)).toEqual(["memory.search"]);
  });

  it("tells each agent to hand off only to a different agent type", () => {
    const handoff = availableWorkflowTools({}, "researcher").find(tool => tool.name === "workflow.handoff");
    expect(handoff?.description).toContain('current agent type is "researcher"');
    expect((handoff?.parameters as any).properties.target_agent_type.description).toContain('"researcher"');
  });

  it("does not expose moderate-risk tools to reviewers even if a manifest asks for them", () => {
    const config = {
      manifest: { id: "reviewer", displayName: "Reviewer", description: "Read-only reviewer", version: "1", capabilities: ["review"], allowedTools: ["memory.search", "memory.save", "workflow.handoff"], availability: "enabled", maxConcurrentTasks: 1, priority: 10 },
      toolPolicy: { allowedTools: ["memory.search", "memory.save", "workflow.handoff"], deniedTools: [], approvalRequiredTools: ["memory.save", "workflow.handoff"], maxRisk: "moderate" },
    };
    expect(availableWorkflowTools(config, "reviewer").map(tool => tool.name)).toEqual(["memory.search"]);
    expect(workflowToolPolicy(config, "reviewer").allowedTools).toContain("memory.save");
  });

  it("rejects a reviewer attempt to invoke a moderate-risk tool even if model output names it", async () => {
    const result = await executeWorkflowToolCall({
      sql: {} as never, ownerUserId: "00000000-0000-4000-8000-000000000001",
      workflowRunId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      leaseToken: "00000000-0000-4000-8000-000000000004",
      agentType: "reviewer", agentConfig: {},
      queue: { send: async () => undefined },
    }, { id: "call-00000001", name: "memory.save", arguments: { category: "project", content: "Keep this note" } });
    expect(JSON.parse(result.content).error).toBe("reviewer_tools_read_only");
    expect(result.pause).toBe(false);
  });

  it("scopes memory search to the authenticated owner and escapes LIKE wildcards", async () => {
    const ownerId = "00000000-0000-4000-8000-000000000001";
    const sql = vi.fn(async (_strings: TemplateStringsArray, ..._values: unknown[]) => [{ id: "memory-1", content: "Biology notes", category: "study" }]);
    const result = await executeWorkflowToolCall({
      sql: sql as never, ownerUserId: ownerId,
      workflowRunId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      leaseToken: "00000000-0000-4000-8000-000000000004",
      agentType: "researcher", agentConfig: {},
      queue: { send: async () => undefined },
    }, { id: "call-00000004", name: "memory.search", arguments: { query: "bio%_logy", limit: 3 } });
    expect(sql).toHaveBeenCalledTimes(1);
    expect(sql.mock.calls[0][1]).toBe(ownerId);
    expect(sql.mock.calls[0][2]).toBe("%bio\\%\\_logy%");
    expect(JSON.parse(result.content).matches[0].id).toBe("memory-1");
  });

  it("rejects self-directed handoffs before creating an owner approval", async () => {
    vi.mocked(createWorkflowApproval).mockClear();
    vi.mocked(createWorkflowHandoff).mockClear();
    const result = await executeWorkflowToolCall({
      sql: {} as never, ownerUserId: "00000000-0000-4000-8000-000000000001",
      workflowRunId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      leaseToken: "00000000-0000-4000-8000-000000000004",
      agentType: "researcher", agentConfig: {},
      queue: { send: async () => undefined },
    }, { id: "call-self-handoff", name: "workflow.handoff", arguments: {
      target_agent_type: "researcher", prompt: "Delegate a focused security review",
    } });
    expect(JSON.parse(result.content).error).toBe("workflow_handoff_self_target_invalid");
    expect(result.pause).toBe(false);
    expect(createWorkflowApproval).not.toHaveBeenCalled();
    expect(createWorkflowHandoff).not.toHaveBeenCalled();
  });

  it("rejects undeclared tool arguments before touching owner data", async () => {
    const result = await executeWorkflowToolCall({
      sql: {} as never, ownerUserId: "00000000-0000-4000-8000-000000000001",
      workflowRunId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      leaseToken: "00000000-0000-4000-8000-000000000004",
      agentType: "researcher", agentConfig: {},
      queue: { send: async () => undefined },
    }, { id: "call-00000003", name: "memory.search", arguments: { query: "project", owner_user_id: "other-user" } });
    expect(JSON.parse(result.content).error).toBe("workflow_tool_arguments_invalid");
  });

  it("refuses to save common credential and bearer-token patterns", async () => {
    const result = await executeWorkflowToolCall({
      sql: {} as never, ownerUserId: "00000000-0000-4000-8000-000000000001",
      workflowRunId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      leaseToken: "00000000-0000-4000-8000-000000000004",
      agentType: "researcher", agentConfig: {},
      queue: { send: async () => undefined },
    }, { id: "call-00000005", name: "memory.save", arguments: { category: "project", content: "Bearer abcdefghijklmnopqrstuvwxyz123456" } });
    expect(JSON.parse(result.content).error).toBe("memory_save_arguments_invalid");
    expect(result.pause).toBe(false);
  });

  it("fences approved memory writes to the current unexpired task lease", async () => {
    const ownerId = "00000000-0000-4000-8000-000000000001";
    const leaseToken = "00000000-0000-4000-8000-000000000004";
    const sql = vi.fn(async (_strings: TemplateStringsArray, ..._values: unknown[]) => [{
      id: "memory-1", category: "project", importance: 0.7, created_at: "2026-12-08T12:00:00.000Z",
    }]);
    const result = await executeWorkflowToolCall({
      sql: sql as never, ownerUserId: ownerId,
      workflowRunId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      leaseToken, agentType: "researcher", agentConfig: {},
      queue: { send: async () => undefined },
    }, { id: "call-memory-save", name: "memory.save", arguments: { category: "project", content: "A verified milestone" } });
    expect(JSON.parse(result.content).saved).toBe(true);
    expect(sql).toHaveBeenCalledTimes(1);
    const query = sql.mock.calls[0][0].join(" ");
    expect(query).toContain("task.lease_token");
    expect(query).toContain("task.lease_expires_at > now()");
    expect(query).toContain("workflow.deadline_at > now()");
    expect(query).toContain("for update of task, workflow");
    expect(sql.mock.calls[0].slice(1)).toContain(leaseToken);
  });

  it("does not write memory after the task lease has been lost", async () => {
    const sql = vi.fn(async (_strings: TemplateStringsArray, ..._values: unknown[]) => []);
    await expect(executeWorkflowToolCall({
      sql: sql as never, ownerUserId: "00000000-0000-4000-8000-000000000001",
      workflowRunId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      leaseToken: "00000000-0000-4000-8000-000000000004",
      agentType: "researcher", agentConfig: {},
      queue: { send: async () => undefined },
    }, { id: "call-memory-stale", name: "memory.save", arguments: { category: "project", content: "A verified milestone" } }))
      .rejects.toThrow("workflow_tool_task_lease_lost");
  });

  it("uses stable task/tool/argument idempotency independent of provider call IDs and key order", async () => {
    const first = await workflowToolIdempotencyKey(
      "00000000-0000-4000-8000-000000000003", "workflow.handoff",
      { target_agent_type: "researcher", prompt: "Check the references" },
    );
    const replay = await workflowToolIdempotencyKey(
      "00000000-0000-4000-8000-000000000003", "workflow.handoff",
      { prompt: "Check the references", target_agent_type: "researcher" },
    );
    const changed = await workflowToolIdempotencyKey(
      "00000000-0000-4000-8000-000000000003", "workflow.handoff",
      { target_agent_type: "researcher", prompt: "Check different references" },
    );
    expect(first).toBe(replay);
    expect(first).not.toBe(changed);
    expect(first.length).toBeLessThanOrEqual(160);
  });

  it("passes evidence references through the approved handoff tool into durable persistence", async () => {
    const queue = { send: vi.fn(async () => undefined) };
    const context = {
      sql: {} as never, ownerUserId: "00000000-0000-4000-8000-000000000001",
      workflowRunId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      leaseToken: "00000000-0000-4000-8000-000000000004",
      agentType: "researcher", agentConfig: {}, queue,
    };
    const result = await executeWorkflowToolCall(context, {
      id: "call-handoff-0001", name: "workflow.handoff",
      arguments: { target_agent_type: "builder", prompt: "Implement the verified plan", context: JSON.stringify({ summary: "Verified plan", constraints: ["owner approval"] }), evidence_refs: ["task:source-1", "artifact:spec-v1"] },
    });
    expect(createWorkflowHandoff).toHaveBeenCalledWith(context.sql, expect.objectContaining({
      payload: { prompt: "Implement the verified plan", context: { summary: "Verified plan", constraints: ["owner approval"] }, evidence_refs: ["task:source-1", "artifact:spec-v1"] },
    }));
    expect(queue.send).toHaveBeenCalledWith({
      workflow_run_id: context.workflowRunId, task_id: "00000000-0000-4000-8000-000000000007",
    }, { contentType: "json" });
    expect(markWorkflowHandoffDispatched).toHaveBeenCalled();
    expect(result.pause).toBe(true);
    expect(result.reason).toBe("handoff");
  });
  it("accepts bounded structured object context for an approved specialist handoff", async () => {
    vi.mocked(createWorkflowHandoff).mockClear();
    const queue = { send: vi.fn(async () => undefined) };
    const context = {
      sql: {} as never, ownerUserId: "00000000-0000-4000-8000-000000000001",
      workflowRunId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      leaseToken: "00000000-0000-4000-8000-000000000004",
      agentType: "connector", agentConfig: {}, queue,
    };
    const handoffContext = { review_scope: "security controls", application_type: "personal AI web application" };
    const result = await executeWorkflowToolCall(context, {
      id: "call-handoff-object", name: "workflow.handoff",
      arguments: { target_agent_type: "researcher", prompt: "Review three security controls", context: handoffContext },
    });
    expect(createWorkflowHandoff).toHaveBeenCalledWith(context.sql, expect.objectContaining({
      payload: expect.objectContaining({ prompt: "Review three security controls", context: handoffContext }),
    }));
    expect(result.pause).toBe(true);
    expect(result.reason).toBe("handoff");
  });

  it("rejects malformed handoff evidence references before approval or persistence", async () => {
    const sql = vi.fn(async () => []);
    const result = await executeWorkflowToolCall({
      sql: sql as never, ownerUserId: "00000000-0000-4000-8000-000000000001",
      workflowRunId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      leaseToken: "00000000-0000-4000-8000-000000000004",
      agentType: "researcher", agentConfig: {}, queue: { send: async () => undefined },
    }, { id: "call-handoff-invalid", name: "workflow.handoff", arguments: {
      target_agent_type: "builder", prompt: "Implement the verified plan", evidence_refs: ["bad ref"],
    } });
    expect(JSON.parse(result.content).error).toBe("workflow_handoff_arguments_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("requires approval for moderate-risk tools while safe memory search remains automatic", () => {
    expect(workflowToolApprovalRequired({}, "researcher", "memory.search")).toBe(false);
    expect(workflowToolApprovalRequired({}, "researcher", "memory.save")).toBe(true);
    expect(workflowToolApprovalRequired({}, "master_brain", "workflow.handoff")).toBe(true);
  });

  it("returns no tools for malformed or non-allowlisted policies", () => {
    expect(availableWorkflowTools({ toolPolicy: { allowedTools: ["unknown.tool"], maxRisk: "safe" } }, "researcher")).toEqual([]);
  });
});
