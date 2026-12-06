import { describe, expect, it } from "vitest";
import {
  AgentRegistry,
  authorizeAgentTool,
  createAgentHandoff,
  parseAgentHandoff,
  validateAgentManifest,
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
  it("rejects invalid timestamps and zero-length expiry", () => {
    const handoff = createAgentHandoff(base, { now: 10_000 });
    expect(() => parseAgentHandoff({ ...handoff, createdAt: Number.NaN }, 10_000)).toThrow(/timestamp/);
    expect(() => parseAgentHandoff({ ...handoff, expiresAt: handoff.createdAt }, 10_000)).toThrow(/expiry/);
  });
});
