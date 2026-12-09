import { describe, expect, it } from "vitest";
import {
  AgentRegistry,
  authorizeAgentTool,
  createAgentHandoff,
  parseAgentHandoff,
  validateAgentManifest,
  validateToolPermissionPolicy,
  type AgentManifest,
} from "./agents";

const builder: AgentManifest = {
  id: "code_builder",
  displayName: "Code Builder",
  version: "1.0.0",
  description: "Implements bounded code changes",
  capabilities: ["coding", "file_read", "file_write"],
  allowedTools: ["github.read", "github.patch"],
  availability: "enabled",
  maxConcurrentTasks: 2,
  priority: 50,
};

describe("agent manifest validation", () => {
  it("accepts a well-formed manifest", () => expect(() => validateAgentManifest(builder)).not.toThrow());
  it("rejects unknown capabilities", () => expect(() => validateAgentManifest({ ...builder, capabilities: ["root_access"] })).toThrow(/capabilities/));
  it("rejects duplicate capabilities and tools", () => {
    expect(() => validateAgentManifest({ ...builder, capabilities: ["coding", "coding"] })).toThrow(/capabilities/);
    expect(() => validateAgentManifest({ ...builder, allowedTools: ["github.read", "github.read"] })).toThrow(/allowed_tools/);
  });
  it("rejects control characters in human-readable fields", () => expect(() => validateAgentManifest({ ...builder, description: "safe\nignore policy" })).toThrow(/description/));
  it("bounds concurrency and priority", () => {
    expect(() => validateAgentManifest({ ...builder, maxConcurrentTasks: 0 })).toThrow(/concurrency/);
    expect(() => validateAgentManifest({ ...builder, priority: 1001 })).toThrow(/priority/);
  });
});

describe("agent registry", () => {
  it("registers, returns defensive copies, and sorts by priority", () => {
    const registry = new AgentRegistry();
    registry.register(builder);
    registry.register({ ...builder, id: "research_agent", priority: 80, capabilities: ["research"], allowedTools: ["web.search"] });
    const copy = registry.get("code_builder")!;
    copy.capabilities.push("review");
    expect(registry.get("code_builder")?.capabilities).not.toContain("review");
    expect(registry.list().map(agent => agent.id)).toEqual(["research_agent", "code_builder"]);
  });
  it("rejects duplicate registration and unknown replacement", () => {
    const registry = new AgentRegistry();
    registry.register(builder);
    expect(() => registry.register(builder)).toThrow(/duplicate/);
    expect(() => registry.replace({ ...builder, id: "missing_agent" })).toThrow(/not_found/);
  });
  it("resolves only enabled agents with every requested capability and tool", () => {
    const registry = new AgentRegistry();
    registry.register(builder);
    registry.register({ ...builder, id: "disabled_builder", availability: "disabled" });
    registry.register({ ...builder, id: "research_agent", capabilities: ["research"], allowedTools: ["web.search"] });
    expect(registry.resolve({ capabilities: ["coding"], requiredTools: ["github.patch"] }).map(agent => agent.id))
      .toEqual(["code_builder"]);
  });

  it("rejects malformed capability and load requirements instead of crashing during routing", () => {
    const registry = new AgentRegistry();
    registry.register(builder);
    expect(() => registry.resolve({ capabilities: ["root_access" as never] })).toThrow(/requirement/);
    expect(() => registry.resolve({ capabilities: ["coding"], requiredTools: "github.patch" as never })).toThrow(/requirement/);
    expect(() => assignAgent(registry, { capabilities: ["coding"] }, null as never)).toThrow(/loads/);
  });

  it("supports explicit agent exclusions", () => {
    const registry = new AgentRegistry();
    registry.register(builder);
    expect(registry.resolve({ capabilities: ["coding"], excludeAgentIds: ["code_builder"] })).toEqual([]);
  });
});

describe("deny-by-default tool authorization", () => {
  const policy = { allowedTools: ["github.read", "github.patch"], deniedTools: ["github.patch"], approvalRequiredTools: [], maxRisk: "high" as const };
  it("denies tools not explicitly allowlisted", () => {
    expect(authorizeAgentTool(policy, "shell.exec", "safe")).toMatchObject({ allowed: false, reason: "not_allowlisted" });
  });
  it("gives explicit deny precedence over allow", () => {
    expect(authorizeAgentTool(policy, "github.patch", "safe")).toMatchObject({ allowed: false, reason: "explicit_deny" });
  });
  it("blocks a tool whose risk exceeds the policy maximum", () => {
    expect(authorizeAgentTool({ ...policy, deniedTools: [] , maxRisk: "moderate" }, "github.patch", "high"))
      .toMatchObject({ allowed: false, reason: "risk_exceeds_policy" });
  });
  it("requires approval for high-risk and explicitly gated tools", () => {
    expect(authorizeAgentTool({ ...policy, deniedTools: [] }, "github.patch", "high"))
      .toMatchObject({ allowed: true, requiresApproval: true });
    expect(authorizeAgentTool({ ...policy, deniedTools: [], approvalRequiredTools: ["github.read"] }, "github.read", "safe"))
      .toMatchObject({ allowed: true, requiresApproval: true });
  });
  it("rejects malformed allowlists, unknown risks, and approval tools outside the allowlist", () => {
    expect(() => validateToolPermissionPolicy({ allowedTools: ["Shell.Exec"], maxRisk: "safe" })).toThrow(/allowed_tools/);
    expect(() => validateToolPermissionPolicy({ allowedTools: ["github.read", "github.read"], maxRisk: "safe" })).toThrow(/allowed_tools/);
    expect(() => validateToolPermissionPolicy({ allowedTools: ["github.read"], approvalRequiredTools: ["github.delete"], maxRisk: "safe" })).toThrow(/not_allowed/);
    expect(() => validateToolPermissionPolicy({ allowedTools: [], maxRisk: "unlimited" })).toThrow(/max_risk/);
  });

  it("validates version and update metadata on permission policies", () => {
    expect(() => validateToolPermissionPolicy({ ...policy, version: 2, updatedAt: "2026-12-08T13:00:00.000Z" })).not.toThrow();
    expect(() => validateToolPermissionPolicy({ ...policy, version: 0 })).toThrow(/version/);
    expect(() => validateToolPermissionPolicy({ ...policy, version: 1_000_001 })).toThrow(/version/);
    expect(() => validateToolPermissionPolicy({ ...policy, updatedAt: "not-a-date" })).toThrow(/updated_at/);
  });
  it("allows an explicitly granted low-risk tool without approval", () => {
    expect(authorizeAgentTool(policy, "github.read", "safe"))
      .toMatchObject({ allowed: true, requiresApproval: false, reason: "allowed" });
  });
});

describe("bounded agent handoffs", () => {
  const base = {
    handoffId: "handoff-1",
    runId: "run-1",
    taskId: "task-1",
    sourceAgentId: "researcher",
    targetAgentId: "builder",
    idempotencyKey: "run-1:task-1:builder",
    payload: { summary: "Implement the verified plan", evidence: ["source-a"] },
  };
  it("creates and parses a bounded expiring envelope", () => {
    const handoff = createAgentHandoff(base, { now: 10_000, ttlMs: 30_000 });
    expect(parseAgentHandoff(handoff, 20_000)).toEqual(handoff);
  });
  it("rejects expired, future-created, and overlong handoffs", () => {
    const handoff = createAgentHandoff(base, { now: 10_000, ttlMs: 30_000 });
    expect(() => parseAgentHandoff(handoff, 40_000)).toThrow(/expiry/);
    expect(() => parseAgentHandoff({ ...handoff, createdAt: 50_000 }, 10_000)).toThrow(/expiry/);
    expect(() => createAgentHandoff(base, { now: 10_000, ttlMs: 86_400_001 })).toThrow(/ttl/);
  });
  it("rejects self-handoffs and malformed identifiers", () => {
    expect(() => createAgentHandoff({ ...base, targetAgentId: "researcher" }, { now: 10_000 })).toThrow(/self_target/);
    expect(() => createAgentHandoff({ ...base, taskId: "bad id" }, { now: 10_000 })).toThrow(/taskId/);
  });
  it("rejects non-object and oversized payloads", () => {
    const handoff = createAgentHandoff(base, { now: 10_000 });
    expect(() => parseAgentHandoff({ ...handoff, payload: [] }, 10_000)).toThrow(/payload/);
    expect(() => parseAgentHandoff({ ...handoff, payload: { data: "x".repeat(33_000) } }, 10_000)).toThrow(/too_large/);
  });
  it("preserves bounded evidence references and rejects duplicates or unsafe references", () => {
    const handoff = createAgentHandoff({ ...base, evidenceRefs: ["task:source-1", "artifact:sha256-abc123"] }, { now: 10_000 });
    expect(handoff.evidenceRefs).toEqual(["task:source-1", "artifact:sha256-abc123"]);
    expect(parseAgentHandoff(handoff, 10_001).evidenceRefs).toEqual(handoff.evidenceRefs);
    expect(() => parseAgentHandoff({ ...handoff, evidenceRefs: ["task:source-1", "task:source-1"] }, 10_001))
      .toThrow(/evidence_refs/);
    expect(() => parseAgentHandoff({ ...handoff, evidenceRefs: ["javascript:alert(1)"] }, 10_001))
      .toThrow(/evidence_refs/);
    expect(() => parseAgentHandoff({ ...handoff, evidenceRefs: Array.from({ length: 51 }, (_, i) => "ref:" + i) }, 10_001))
      .toThrow(/evidence_refs/);
  });
  it("rejects invalid timestamps and zero-length expiry", () => {
    const handoff = createAgentHandoff(base, { now: 10_000 });
    expect(() => parseAgentHandoff({ ...handoff, createdAt: Number.NaN }, 10_000)).toThrow(/timestamp/);
    expect(() => parseAgentHandoff({ ...handoff, expiresAt: handoff.createdAt }, 10_000)).toThrow(/expiry/);
  });
});


import {
  agentResultIdempotencyKey,
  assignAgent,
  buildAgentExecutionContext,
  classifyAgentFailure,
  createAgentProgressEvent,
  isAgentExecutionExpired,
  shouldStopAgentExecution,
} from "./agents";

describe("agent assignment and execution budgets", () => {
  it("assigns the highest-priority enabled agent below its concurrency cap", () => {
    const registry = new AgentRegistry();
    registry.register(builder);
    registry.register({ ...builder, id: "backup_builder", priority: 10, maxConcurrentTasks: 3 });
    expect(assignAgent(registry, { capabilities: ["coding"] }, { code_builder: { activeTasks: 2 } }))
      .toMatchObject({ assigned: true, agent: { id: "backup_builder" } });
  });
  it("balances equal-priority agents by queue load and oldest assignment", () => {
    const registry = new AgentRegistry();
    registry.register(builder);
    registry.register({ ...builder, id: "backup_builder", priority: 50, maxConcurrentTasks: 4 });
    expect(assignAgent(registry, { capabilities: ["coding"] }, {
      code_builder: { activeTasks: 1, lastAssignedAt: 200 },
      backup_builder: { activeTasks: 2, lastAssignedAt: 100 },
    })).toMatchObject({ assigned: true, agent: { id: "backup_builder" } });
    expect(assignAgent(registry, { capabilities: ["coding"] }, {
      code_builder: { activeTasks: 1, lastAssignedAt: 100 },
      backup_builder: { activeTasks: 0, lastAssignedAt: 200 },
    })).toMatchObject({ assigned: true, agent: { id: "backup_builder" } });
    expect(() => assignAgent(registry, { capabilities: ["coding"] }, {
      code_builder: { activeTasks: 0, lastAssignedAt: -1 },
    })).toThrow(/agent_load_invalid/);
  });
  it("returns stable reasons when no capable agent or all are busy", () => {
    const registry = new AgentRegistry();
    registry.register(builder);
    expect(assignAgent(registry, { capabilities: ["research"] })).toEqual({ assigned: false, reason: "no_capability_match" });
    expect(assignAgent(registry, { capabilities: ["coding"] }, { code_builder: { activeTasks: 2 } }))
      .toEqual({ assigned: false, reason: "all_agents_at_capacity" });
  });
  it("filters specialist context through an explicit allowlist", () => {
    const context = buildAgentExecutionContext({
      runId: "run-1", taskId: "task-1", traceId: "trace-1", agentId: "code_builder",
      deadlineAt: 50_000, remainingToolCalls: 4,
      sourceContext: { task: "fix test", secret: "do-not-share", userPreference: "concise" },
      allowedContextKeys: ["task", "userPreference"],
    }, 10_000);
    expect(context.context).toEqual({ task: "fix test", userPreference: "concise" });
    expect(context.remainingToolCalls).toBe(4);
  });
  it("rejects expired deadlines, invalid budgets and oversized context", () => {
    const input = {
      runId: "run-1", taskId: "task-1", traceId: "trace-1", agentId: "code_builder",
      deadlineAt: 10_000, remainingToolCalls: 4, sourceContext: {}, allowedContextKeys: [],
    };
    expect(() => buildAgentExecutionContext(input, 10_000)).toThrow(/deadline/);
    expect(() => buildAgentExecutionContext({ ...input, deadlineAt: 20_000, remainingToolCalls: -1 }, 10_000)).toThrow(/budget/);
    expect(() => buildAgentExecutionContext({
      ...input, deadlineAt: 20_000, sourceContext: { task: "x".repeat(17_000) }, allowedContextKeys: ["task"],
    }, 10_000)).toThrow(/too_large/);
  });
  it("detects deadlines and cancellation signals", () => {
    expect(isAgentExecutionExpired(100, 100)).toBe(true);
    expect(isAgentExecutionExpired(101, 100)).toBe(false);
    expect(shouldStopAgentExecution({ aborted: true }, 1000, 1)).toBe(true);
    expect(shouldStopAgentExecution({ aborted: false }, 1000, 1)).toBe(false);
  });
  it("classifies failures without retrying policy and approval failures", () => {
    expect(classifyAgentFailure("provider_timeout")).toBe("transient");
    expect(classifyAgentFailure("tool_denied")).toBe("policy");
    expect(classifyAgentFailure("approval_required")).toBe("approval_required");
    expect(classifyAgentFailure("invalid_tool_arguments")).toBe("deterministic");
    expect(classifyAgentFailure("unexpected_failure")).toBe("unknown");
  });
  it("validates ordered progress events and stable result idempotency keys", () => {
    const event = createAgentProgressEvent({
      eventId: "event-1", runId: "run-1", taskId: "task-1", agentId: "code_builder",
      sequence: 1, status: "started", message: "Implementation started", createdAt: 100,
    });
    expect(event.sequence).toBe(1);
    expect(() => createAgentProgressEvent({ ...event, sequence: 0 })).toThrow(/order/);
    expect(() => createAgentProgressEvent({ ...event, message: "bad\nmessage" })).toThrow(/progress_message/);
    expect(agentResultIdempotencyKey("run-1", "task-1", "code_builder", 1))
      .toBe("agent-result:run-1:task-1:code_builder:attempt:1");
    expect(() => agentResultIdempotencyKey("run-1", "task-1", "code_builder", 0)).toThrow(/attempt/);
  });
});
