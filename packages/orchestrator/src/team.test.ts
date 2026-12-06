import { describe, expect, it } from "vitest";
import {
  MANTU_AGENT_TEAM,
  getNativeAgentDefinition,
  planNativeAgentWork,
} from "./team";

describe("native 11-agent team", () => {
  it("defines eleven distinct specialist roles with explicit scopes and guardrails", () => {
    expect(MANTU_AGENT_TEAM).toHaveLength(11);
    expect(new Set(MANTU_AGENT_TEAM.map(agent => agent.id)).size).toBe(11);
    for (const agent of MANTU_AGENT_TEAM) {
      expect(agent.mission.length).toBeGreaterThan(20);
      expect(agent.owns.length).toBeGreaterThan(0);
      expect(agent.forbiddenActions).toContain("read_or_print_secret_values");
      expect(agent.forbiddenActions).toContain("merge_pull_requests_without_owner_approval");
    }
  });

  it("looks up a role without exposing mutable team state", () => {
    expect(getNativeAgentDefinition("security_privacy")?.name).toBe("Security & Privacy Agent");
    expect(getNativeAgentDefinition("unknown")).toBeNull();
  });

  it("assigns tasks to capability-matched specialists deterministically", () => {
    const plan = planNativeAgentWork([
      { id: "api", title: "API route", description: "Implement a route", requiredCapabilities: ["api"] },
      { id: "ui", title: "UI", description: "Build interface", requiredCapabilities: ["react"] },
      { id: "security", title: "Security review", description: "Review boundaries", requiredCapabilities: ["security"] },
    ], { maxParallelAgents: 3 });

    expect(plan.map(item => item.agentId)).toEqual(["backend_api", "frontend_ux", "security_privacy"]);
  });

  it("rejects invalid task input, duplicate IDs, missing dependencies, and over-wide plans", () => {
    expect(() => planNativeAgentWork(null as never)).toThrow(/tasks/);
    expect(() => planNativeAgentWork([
      { id: "same", title: "One", description: "One", requiredCapabilities: [] },
      { id: "same", title: "Two", description: "Two", requiredCapabilities: [] },
    ])).toThrow(/task_invalid/);
    expect(() => planNativeAgentWork([
      { id: "a", title: "A", description: "A", requiredCapabilities: [], dependsOn: ["missing"] },
    ])).toThrow(/dependency_invalid/);
    expect(() => planNativeAgentWork([
      { id: "a", title: "A", description: "A", requiredCapabilities: [], dependsOn: ["b"] },
      { id: "b", title: "B", description: "B", requiredCapabilities: [], dependsOn: ["a"] },
    ])).toThrow(/dependency_cycle/);
    expect(() => planNativeAgentWork([
      { id: "a", title: "API", description: "A", requiredCapabilities: ["api"] },
      { id: "b", title: "UI", description: "B", requiredCapabilities: ["react"] },
    ], { maxParallelAgents: 1 })).toThrow(/parallel_limit/);
  });

  it("rejects work with no eligible specialist or unsafe parallel settings", () => {
    expect(() => planNativeAgentWork([
      { id: "x", title: "Unknown", description: "No matching skill", requiredCapabilities: ["quantum_computing"] },
    ])).toThrow(/no_eligible_agent/);
    expect(() => planNativeAgentWork([], { maxParallelAgents: 12 })).toThrow(/parallel_limit_invalid/);
  });
  it("matches recursive ownership globs without requiring an extra directory level", async () => {
    const { isNativeAgentPathAllowed } = await import("./engineering-plan");
    expect(isNativeAgentPathAllowed("qa_reliability", "apps/api/src/example.test.ts")).toBe(true);
    expect(isNativeAgentPathAllowed("qa_reliability", "packages/orchestrator/src/deep/example.test.ts")).toBe(true);
    expect(isNativeAgentPathAllowed("frontend_ux", "apps/web/app/page.tsx")).toBe(true);
    expect(isNativeAgentPathAllowed("frontend_ux", "apps/web/app/nested/page.tsx")).toBe(true);
    expect(isNativeAgentPathAllowed("frontend_ux", "apps/api/src/page.tsx")).toBe(false);
    expect(isNativeAgentPathAllowed("backend_api", "apps/api/src/routes/chat.ts")).toBe(true);
    expect(isNativeAgentPathAllowed("backend_api", "apps/api/src/routes-extra/chat.ts")).toBe(false);
    expect(isNativeAgentPathAllowed("backend_api", "apps/api/src/routes/../secret.ts")).toBe(false);
  });
});