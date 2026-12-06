import { describe, expect, it } from "vitest";
import { buildNativeEngineeringPlan, isNativeAgentPathAllowed } from "./engineering-plan";

describe("native eleven-agent engineering plan", () => {
  it("creates exactly eleven bounded specialist tasks for Mantu", () => {
    const plan = buildNativeEngineeringPlan("Build Mantu's complete Personal AI OS");
    expect(plan.repository).toBe("orghobanik11-ops/Mantu");
    expect(plan.maxTasks).toBe(11);
    expect(plan.tasks).toHaveLength(11);
    expect(new Set(plan.tasks.map(task => task.agentId)).size).toBe(11);
    expect(plan.tasks.every(task => task.dependsOn.length === 0)).toBe(true);
    expect(plan.reviewPolicy).toEqual({
      independentSecurityReview: true,
      independentQaReview: true,
      requirePassingRunnerEvidence: true,
      requireOwnerApprovalBeforeProduction: true,
    });
  });

  it("keeps each specialist task within its declared ownership patterns", () => {
    expect(isNativeAgentPathAllowed("backend_api", "apps/api/src/routes/chat.ts")).toBe(true);
    expect(isNativeAgentPathAllowed("frontend_ux", "apps/web/app/page.tsx")).toBe(true);
    expect(isNativeAgentPathAllowed("qa_reliability", "packages/ai-router/src/index.test.ts")).toBe(true);
    expect(isNativeAgentPathAllowed("backend_api", "apps/web/app/page.tsx")).toBe(false);
    expect(isNativeAgentPathAllowed("devops_deployment", ".github/workflows/ci.yml")).toBe(false);
    expect(isNativeAgentPathAllowed("security_privacy", "apps/api/src/auth.security.test.ts")).toBe(true);
    expect(isNativeAgentPathAllowed("backend_api", "../secrets.txt")).toBe(false);
    expect(isNativeAgentPathAllowed("unknown" as never, "apps/api/src/index.ts")).toBe(false);
  });

  it("creates a safe engineering branch name and accepts explicit safe targets", () => {
    const plan = buildNativeEngineeringPlan("Mantu: add Agent Runtime!");
    expect(plan.workBranch).toBe("mantu/engineering/mantu-add-agent-runtime");
    expect(buildNativeEngineeringPlan("Ship it", {
      repository: "orghobanik11-ops/Mantu",
      baseRef: "architecture/two-brain-foundation",
      workBranch: "mantu/engineering/agent-runtime",
    }).workBranch).toBe("mantu/engineering/agent-runtime");
  });

  it("rejects malformed goals and unsafe repository targets", () => {
    expect(() => buildNativeEngineeringPlan(" ")).toThrow(/goal_invalid/);
    expect(() => buildNativeEngineeringPlan("x".repeat(8001))).toThrow(/goal_invalid/);
    expect(() => buildNativeEngineeringPlan("Goal", { repository: "../evil/repo" })).toThrow(/target_invalid/);
    expect(() => buildNativeEngineeringPlan("Goal", { baseRef: "../../main" })).toThrow(/target_invalid/);
    expect(() => buildNativeEngineeringPlan("Goal", { workBranch: "main" })).toThrow(/target_invalid/);
  });
});
