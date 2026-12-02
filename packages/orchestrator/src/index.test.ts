import { describe, expect, it } from "vitest";
import { readyTasks, requiresApproval, retryDelayMs, validatePlan, type WorkflowPlan } from "./index";

const plan: WorkflowPlan = {
  title: "test",
  complexity: "medium",
  tasks: [
    { id: "a", name: "first", agentType: "research", input: {}, dependsOn: [], priority: "normal" },
    { id: "b", name: "second", agentType: "writer", input: {}, dependsOn: ["a"], priority: "urgent" },
    { id: "c", name: "parallel", agentType: "coder", input: {}, dependsOn: [], priority: "high" },
  ],
};

describe("workflow planner", () => {
  it("validates a dependency graph", () => expect(() => validatePlan(plan)).not.toThrow());
  it("rejects dependency cycles", () => {
    const cyclic = { ...plan, tasks: [
      { ...plan.tasks[0], dependsOn: ["b"] },
      { ...plan.tasks[1], dependsOn: ["a"] },
    ] };
    expect(() => validatePlan(cyclic)).toThrow(/cycle/i);
  });
  it("schedules only ready tasks by priority within capacity", () => {
    expect(readyTasks(plan, new Set(), 0, 2).map(t => t.id)).toEqual(["c", "a"]);
    expect(readyTasks(plan, new Set(["a"]), 0, 2).map(t => t.id)).toEqual(["b", "c"]);
  });
  it("caps retry backoff and gates risky actions", () => {
    expect(retryDelayMs(2)).toBe(2000);
    expect(retryDelayMs(99)).toBe(15000);
    expect(requiresApproval("critical")).toBe(true);
    expect(requiresApproval("moderate")).toBe(false);
  });
});
