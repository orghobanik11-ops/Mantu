import { describe, expect, it } from "vitest";
import { readyTasks, requiresApproval, retryDelayMs, topologicallyOrderPlan, validatePlan, type WorkflowPlan } from "./index";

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
  it("orders dependencies before dependents even when input order is reversed", () => {
    const reversed: WorkflowPlan = {
      ...plan,
      tasks: [
        { ...plan.tasks[1], id: "dependent", dependsOn: ["prerequisite"] },
        { ...plan.tasks[0], id: "prerequisite", dependsOn: [] },
        { ...plan.tasks[2], id: "independent", dependsOn: [] },
      ],
    };
    expect(topologicallyOrderPlan(reversed).map(task => task.id))
      .toEqual(["prerequisite", "independent", "dependent"]);
  });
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

import { assessTask, masterBrainSystemPrompt, specialistAgentTypes } from "./index";

describe("Master Brain task assessment", () => {
  it("keeps simple conversation lightweight", () => {
    expect(assessTask("Hi, how are you?").complexity).toBe("low");
  });
  it("keeps short writing requests lightweight", () => {
    const profile = assessTask("Write a short email to thank my teacher");
    expect(profile.complexity).toBe("low");
    expect(specialistAgentTypes(profile)).toEqual([]);
  });
  it("marks multi-step engineering work high complexity", () => {
    const profile = assessTask("Build a full website and database, integrate APIs, deploy it, then test and fix the entire system from scratch");
    expect(profile.category).toBe("engineering");
    expect(profile.complexity).toBe("high");
    expect(profile.maxParallelAgents).toBe(11);
    expect(profile.requiresReview).toBe(true);
  });
  it("recognizes multi-step engineering work written in Bengali", () => {
    const profile = assessTask("পুরো ওয়েবসাইট এবং ডাটাবেস তৈরি করো, তারপর API ইন্টিগ্রেশন ও ডিপ্লয় করো");
    expect(profile.category).toBe("engineering");
    expect(profile.complexity).toBe("high");
  });
  it("routes Bengali Mantu development requests to the full specialist team", () => {
    const profile = assessTask("Mantu-এর সম্পূর্ণ সিস্টেম ডেভেলপমেন্ট করো");
    expect(profile.category).toBe("engineering");
    expect(profile.complexity).toBe("high");
    expect(specialistAgentTypes(profile)).toHaveLength(11);
  });
  it("creates a policy prompt without exposing chain of thought", () => {
    const prompt = masterBrainSystemPrompt(assessTask("Research and compare AI agent frameworks"));
    expect(prompt).toContain("Master Brain");
    expect(prompt).toContain("Do not expose secrets");
    expect(prompt).toContain("chain-of-thought");
  });
});

describe("adaptive specialist selection", () => {
  it("keeps simple conversations on a single Master Brain", () => {
    expect(specialistAgentTypes(assessTask("Hi, how are you?"))).toEqual([]);
  });
  it("selects two specialists for medium engineering work", () => {
    expect(specialistAgentTypes(assessTask("Build an API and integrate a database"))).toEqual(["backend_api", "database_integrity"]);
  });
  it("scales high-complexity engineering across all eleven native specialist agents", () => {
    expect(specialistAgentTypes(assessTask("Build a full website and database, integrate APIs, deploy it, then test and fix the entire system from scratch"))).toEqual([
      "backend_api", "database_integrity", "ai_router", "frontend_ux", "agent_runtime",
      "learning_master", "automation_tools", "security_privacy", "qa_reliability",
      "open_source_research", "devops_deployment",
    ]);
  });
});


import {
  canDispatchEngineeringTask,
  canRetryEngineeringTask,
  canTransitionEngineeringTask,
  engineeringRetryDelayMs,
  engineeringTaskIdempotencyKey,
  ownsEngineeringLease,
  transitionEngineeringTask,
} from "./index";

describe("resumable engineering task lifecycle", () => {
  it("allows only declared state transitions and keeps terminal states closed", () => {
    expect(canTransitionEngineeringTask("queued", "claimed")).toBe(true);
    expect(transitionEngineeringTask("reviewing", "completed")).toBe("completed");
    expect(canTransitionEngineeringTask("completed", "queued")).toBe(false);
    expect(() => transitionEngineeringTask("completed", "queued")).toThrow(/Invalid engineering task transition/);
  });

  it("retries transient failures only and respects the attempt limit", () => {
    expect(canRetryEngineeringTask(1, 3, "transient")).toBe(true);
    expect(canRetryEngineeringTask(3, 3, "transient")).toBe(false);
    expect(canRetryEngineeringTask(1, 3, "deterministic")).toBe(false);
    expect(canRetryEngineeringTask(1, 3, "policy")).toBe(false);
    expect(canRetryEngineeringTask(1, 3, "approval_required")).toBe(false);
  });

  it("bounds retry delays and rejects invalid delay inputs", () => {
    expect(engineeringRetryDelayMs(0)).toBe(1_000);
    expect(engineeringRetryDelayMs(4)).toBe(16_000);
    expect(engineeringRetryDelayMs(99)).toBe(300_000);
    expect(() => engineeringRetryDelayMs(-1)).toThrow(/Invalid/);
  });

  it("stops dispatch when task, time, or cost budgets are exhausted", () => {
    const budget = { tasksCompleted: 1, tasksInFlight: 1, maxTasks: 5, elapsedMs: 100, maxRuntimeMs: 1_000, spentCost: 0.2, maxCost: 1 };
    expect(canDispatchEngineeringTask(budget)).toBe(true);
    expect(canDispatchEngineeringTask({ ...budget, tasksCompleted: 4, tasksInFlight: 1 })).toBe(false);
    expect(canDispatchEngineeringTask({ ...budget, elapsedMs: 1_000 })).toBe(false);
    expect(canDispatchEngineeringTask({ ...budget, spentCost: 1 })).toBe(false);
    expect(canDispatchEngineeringTask({ ...budget, spentCost: Number.NaN })).toBe(false);
  });

  it("uses a stable attempt key and rejects stale or expired lease owners", () => {
    expect(engineeringTaskIdempotencyKey("run-1", "task-2", 1)).toBe("engineering:run-1:task-2:attempt:1");
    expect(engineeringTaskIdempotencyKey("run-1", "task-2", 1)).toBe(engineeringTaskIdempotencyKey("run-1", "task-2", 1));
    expect(ownsEngineeringLease("worker-a", "worker-a", 2_000, 1_000)).toBe(true);
    expect(ownsEngineeringLease("worker-a", "worker-b", 2_000, 1_000)).toBe(false);
    expect(ownsEngineeringLease("worker-a", "worker-a", 1_000, 1_000)).toBe(false);
  });
});
