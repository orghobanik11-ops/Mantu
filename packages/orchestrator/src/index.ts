export type TaskPriority = "low" | "normal" | "high" | "urgent";
export type TaskStatus = "queued" | "planning" | "running" | "reviewing" | "completed" | "failed" | "cancelled";
export type TaskNode = {
  id: string;
  name: string;
  agentType: string;
  input: Record<string, unknown>;
  dependsOn: string[];
  priority: TaskPriority;
};
export type WorkflowPlan = { title: string; complexity: "low" | "medium" | "high"; tasks: TaskNode[] };

export function validatePlan(plan: WorkflowPlan): void {
  const ids = new Set(plan.tasks.map(task => task.id));
  if (ids.size !== plan.tasks.length) throw new Error("Plan contains duplicate task IDs");
  for (const task of plan.tasks) {
    for (const dependency of task.dependsOn) {
      if (!ids.has(dependency)) throw new Error(`Unknown dependency ${dependency} for task ${task.id}`);
      if (dependency === task.id) throw new Error(`Task ${task.id} cannot depend on itself`);
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const byId = new Map(plan.tasks.map(task => [task.id, task]));
  const visit = (id: string) => {
    if (visiting.has(id)) throw new Error("Workflow plan contains a dependency cycle");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dep of byId.get(id)?.dependsOn ?? []) visit(dep);
    visiting.delete(id);
    visited.add(id);
  };
  for (const task of plan.tasks) visit(task.id);
}

export function readyTasks(plan: WorkflowPlan, completed: Set<string>, active: number, maxParallel: number) {
  validatePlan(plan);
  const capacity = Math.max(0, Math.min(maxParallel, maxParallel - active));
  if (!capacity) return [];
  return plan.tasks
    .filter(task => !completed.has(task.id) && task.dependsOn.every(id => completed.has(id)))
    .sort((a, b) => priorityRank(b.priority) - priorityRank(a.priority))
    .slice(0, capacity);
}

function priorityRank(priority: TaskPriority) {
  return ({ low: 0, normal: 1, high: 2, urgent: 3 })[priority];
}

export function retryDelayMs(attempt: number, base = 500, cap = 15_000) {
  const safeAttempt = Math.max(0, Math.min(attempt, 8));
  return Math.min(cap, base * 2 ** safeAttempt);
}

export function requiresApproval(risk: "safe" | "moderate" | "high" | "critical") {
  return risk === "high" || risk === "critical";
}
