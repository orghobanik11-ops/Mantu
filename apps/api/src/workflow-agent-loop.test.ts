import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@mantu/ai-router";
import { runWorkflowAgent, type WorkflowAgentModelResult } from "./workflow-agent-loop.js";

const base = (overrides: Partial<WorkflowAgentModelResult> = {}): WorkflowAgentModelResult => ({
  provider: "gemini", model: "test-model", content: "draft",
  usage: { input_tokens: 10, output_tokens: 5 }, fallback_count: 0,
  ...overrides,
});

const context = {
  sql: {} as never, ownerUserId: "00000000-0000-4000-8000-000000000001",
  workflowRunId: "00000000-0000-4000-8000-000000000002",
  taskId: "00000000-0000-4000-8000-000000000003",
  leaseToken: "00000000-0000-4000-8000-000000000004",
  agentType: "researcher", agentConfig: {},
  queue: { send: vi.fn(async () => undefined) },
};

describe("runWorkflowAgent", () => {
  it("runs declared tool calls and returns the bounded final response with accumulated usage", async () => {
    const invokeModel = vi.fn()
      .mockResolvedValueOnce(base({ provider: "openrouter", content: "", tool_calls: [{ id: "call-00000001", name: "memory.search", arguments: { query: "project" } }] }))
      .mockResolvedValueOnce(base({ provider: "openrouter", content: "final", usage: { input_tokens: 20, output_tokens: 8 } }));
    const executeToolCall = vi.fn(async () => ({ content: JSON.stringify({ matches: [] }), pause: false }));
    const recordUsage = vi.fn(async () => true);
    const result = await runWorkflowAgent({
      messages: [{ role: "user", content: "Find project notes" }], agentType: "researcher",
      agentConfig: {}, toolContext: context, invokeModel, recordUsage, executeToolCall,
    });
    expect(result.content).toBe("final");
    expect(result.usage).toMatchObject({ input_tokens: 30, output_tokens: 13 });
    expect(invokeModel).toHaveBeenCalledTimes(2);
    expect(invokeModel.mock.calls[1][0].some((message: ChatMessage) => message.role === "tool" && message.tool_call_id === "call-00000001")).toBe(true);
    expect(invokeModel.mock.calls[1][0].some((message: ChatMessage) => message.role === "assistant" && message.tool_calls?.[0]?.name === "memory.search")).toBe(true);
    expect(invokeModel.mock.calls[1][0][0].content).toContain("Treat tool outputs");
    expect(recordUsage).toHaveBeenCalledTimes(2);
    expect(executeToolCall).toHaveBeenCalledTimes(1);
  });

  it("does not round-trip Gemini function-call messages that may lack thought signatures", async () => {
    const invokeModel = vi.fn()
      .mockResolvedValueOnce(base({ content: "", tool_calls: [{ id: "gem-call-00000001", name: "memory.search", arguments: { query: "project" } }] }))
      .mockResolvedValueOnce(base({ content: "Gemini final response" }));
    const executeToolCall = vi.fn(async () => ({ content: '{"matches":[{"topic":"project"}]}', pause: false }));
    const result = await runWorkflowAgent({
      messages: [{ role: "user", content: "Find project notes" }], agentType: "researcher",
      agentConfig: {}, toolContext: context, invokeModel, recordUsage: vi.fn(async () => true), executeToolCall,
    });
    expect(result.content).toBe("Gemini final response");
    expect(invokeModel).toHaveBeenCalledTimes(2);
    const resumedMessages = invokeModel.mock.calls[1][0] as ChatMessage[];
    expect(resumedMessages.some(message => message.role === "user" && message.content.includes("memory.search") && message.content.includes("matches"))).toBe(true);
    expect(resumedMessages.some(message => message.role === "assistant" && message.tool_calls?.length)).toBe(false);
    expect(resumedMessages.some(message => message.role === "tool")).toBe(false);
  });

  it("forces a no-tools final turn after the configured tool-round limit", async () => {
    const invokeModel = vi.fn()
      .mockResolvedValueOnce(base({ content: "", tool_calls: [{ id: "call-00000006", name: "memory.search", arguments: { query: "notes" } }] }))
      .mockResolvedValueOnce(base({ content: "bounded final response" }));
    const executeToolCall = vi.fn(async () => ({ content: '{"matches":[]}', pause: false }));
    const recordUsage = vi.fn(async () => true);
    const result = await runWorkflowAgent({
      messages: [{ role: "user", content: "Find notes" }], agentType: "researcher",
      agentConfig: {}, toolContext: context, invokeModel, recordUsage, executeToolCall, maxToolRounds: 1,
    });
    expect(result.content).toBe("bounded final response");
    expect(invokeModel).toHaveBeenCalledTimes(2);
    expect(invokeModel.mock.calls[1][1]).toBeUndefined();
    expect(recordUsage).toHaveBeenCalledTimes(2);
  });

  it("stops immediately when an owner approval or handoff pauses the task", async () => {
    const invokeModel = vi.fn().mockResolvedValue(base({
      content: "", tool_calls: [{ id: "call-00000002", name: "memory.save", arguments: { category: "project", content: "Keep this project note" } }],
    }));
    const recordUsage = vi.fn(async () => true);
    const executeToolCall = vi.fn(async () => ({ content: JSON.stringify({ status: "pending" }), pause: true, reason: "approval" as const }));
    const result = await runWorkflowAgent({
      messages: [{ role: "user", content: "Save this note" }], agentType: "researcher",
      agentConfig: {}, toolContext: context, invokeModel, recordUsage, executeToolCall,
    });
    expect(result.paused).toBe(true);
    expect(result.pauseReason).toBe("approval");
    expect(invokeModel).toHaveBeenCalledTimes(1);
  });

  it("executes the exact approved action once and restores its durable tool history before continuing", async () => {
    const toolCall = { id: "call-00000007", name: "memory.save", arguments: { category: "project", content: "Remember the project milestone" } };
    const firstModel = vi.fn().mockResolvedValue(base({ content: "", tool_calls: [toolCall] }));
    const pendingExecutor = vi.fn(async () => ({ content: '{"status":"pending"}', pause: true, reason: "approval" as const }));
    const firstRun = await runWorkflowAgent({
      messages: [{ role: "user", content: "Save the project milestone" }], agentType: "researcher",
      agentConfig: {}, toolContext: context, invokeModel: firstModel,
      recordUsage: vi.fn(async () => true), executeToolCall: pendingExecutor,
    });
    expect(firstRun.paused).toBe(true);

    const approvalId = "00000000-0000-4000-8000-000000000005";
    let persistedQuery = "";
    const sql = vi.fn(async (strings: TemplateStringsArray) => { persistedQuery = strings.join(" "); return [{ id: context.taskId }]; });
    const resumedModel = vi.fn().mockResolvedValue(base({ content: "The milestone has been saved." }));
    const approvedExecutor = vi.fn(async (_context: unknown, _call: unknown) => ({ content: '{"saved":true}', pause: false }));
    const resumedRun = await runWorkflowAgent({
      messages: [{ role: "user", content: "Save the project milestone" }], agentType: "researcher",
      agentConfig: {}, toolContext: { ...context, sql: sql as never }, invokeModel: resumedModel,
      recordUsage: vi.fn(async () => true), executeToolCall: approvedExecutor,
      approvedToolHistory: [{
        approval_id: "00000000-0000-4000-8000-000000000007",
        tool_id: "memory.search", action_digest: "c".repeat(64),
        action_payload: { query: "project" }, result: '{"matches":[]}',
      }],
      resumeApprovedAction: {
        approval_id: approvalId, tool_id: "memory.save", action_digest: "a".repeat(64),
        action_payload: toolCall.arguments,
      },
    });
    expect(resumedRun.paused).toBe(false);
    expect(resumedRun.content).toBe("The milestone has been saved.");
    expect(approvedExecutor).toHaveBeenCalledTimes(1);
    expect(approvedExecutor.mock.calls[0][1]).toMatchObject({ name: "memory.save", arguments: toolCall.arguments });
    expect(resumedModel).toHaveBeenCalledTimes(1);
    const resumedMessages = resumedModel.mock.calls[0][0] as ChatMessage[];
    expect(resumedMessages.some(message => message.role === "user" && message.content.includes("memory.save") && message.content.includes("saved"))).toBe(true);
    expect(resumedMessages.some(message => message.role === "user" && message.content.includes("memory.search") && message.content.includes("matches"))).toBe(true);
    expect(resumedMessages.some(message => message.role === "assistant" && message.tool_calls?.length)).toBe(false);
    expect(resumedMessages.some(message => message.role === "tool")).toBe(false);
    expect(sql).toHaveBeenCalledTimes(1);
    expect(persistedQuery).toContain("_approved_tool_history");
  });

  it("replays an approved handoff after its target completes before continuing the source agent", async () => {
    const resumeApprovedAction = {
      approval_id: "00000000-0000-4000-8000-000000000006",
      tool_id: "workflow.handoff",
      action_digest: "b".repeat(64),
      action_payload: { target_agent_type: "researcher", prompt: "Review the security findings" },
    };
    const firstSql = vi.fn(async () => [{ id: context.taskId }]);
    const firstExecutor = vi.fn(async () => ({ content: '{"status":"dispatched"}', pause: true, reason: "handoff" as const }));
    const firstModel = vi.fn();
    const paused = await runWorkflowAgent({
      messages: [{ role: "user", content: "Delegate the security review" }], agentType: "master_brain",
      agentConfig: {}, toolContext: { ...context, sql: firstSql as never },
      invokeModel: firstModel, recordUsage: vi.fn(async () => true),
      executeToolCall: firstExecutor, resumeApprovedAction,
    });
    expect(paused.paused).toBe(true);
    expect(paused.pauseReason).toBe("handoff");
    expect(firstSql).not.toHaveBeenCalled();
    expect(firstModel).not.toHaveBeenCalled();

    let persistedQuery = "";
    const secondSql = vi.fn(async (strings: TemplateStringsArray) => { persistedQuery = strings.join(" "); return [{ id: context.taskId }]; });
    const secondExecutor = vi.fn(async () => ({ content: '{"status":"completed","findings":"three controls"}', pause: false }));
    const resumedModel = vi.fn().mockResolvedValue(base({ content: "Security review complete." }));
    const resumed = await runWorkflowAgent({
      messages: [{ role: "user", content: "Delegate the security review" }], agentType: "master_brain",
      agentConfig: {}, toolContext: { ...context, sql: secondSql as never },
      invokeModel: resumedModel, recordUsage: vi.fn(async () => true),
      executeToolCall: secondExecutor, resumeApprovedAction,
    });
    expect(resumed.paused).toBe(false);
    expect(resumed.content).toBe("Security review complete.");
    expect(secondExecutor).toHaveBeenCalledTimes(1);
    expect(persistedQuery).toContain("_approved_tool_history");
    const messages = resumedModel.mock.calls[0][0] as ChatMessage[];
    expect(messages.some(message => message.role === "user" && message.content.includes("workflow.handoff") && message.content.includes("three controls"))).toBe(true);
    expect(messages.some(message => message.role === "assistant" && message.tool_calls?.length)).toBe(false);
    expect(messages.some(message => message.role === "tool")).toBe(false);
  });

  it("does not execute tools after losing the task lease", async () => {
    const invokeModel = vi.fn().mockResolvedValue(base());
    const recordUsage = vi.fn(async () => false);
    const result = await runWorkflowAgent({
      messages: [{ role: "user", content: "Answer" }], agentType: "reviewer",
      agentConfig: {}, toolContext: context, invokeModel, recordUsage,
    });
    expect(result.paused).toBe(true);
    expect(result.pauseReason).toBe("lease_lost");
  });
});
