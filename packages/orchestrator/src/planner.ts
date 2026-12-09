import { assessTask, specialistAgentTypes, type TaskProfile } from "./task-profile.js";

export type MasterWorkflowTask = {
  id: string;
  agent_type: string;
  name: string;
  status: "queued";
  depends_on: string[];
};

export type MasterWorkflowPlan = {
  complexity: TaskProfile["complexity"];
  category: TaskProfile["category"];
  suggested_parallel_capacity: number;
  review_required: boolean;
  tasks: MasterWorkflowTask[];
};

export type MasterWorkflowBlueprint = {
  profile: TaskProfile;
  specialistTypes: ReturnType<typeof specialistAgentTypes>;
  plan: MasterWorkflowPlan;
};

/**
 * Creates the deterministic, persisted task graph used by the platform queue.
 * Simple conversational requests go straight to Master Brain; more complex
 * requests fan out to the smallest useful specialist set and then converge
 * on Master Brain synthesis followed by independent review when required.
 */
export function createMasterWorkflowBlueprint(prompt: string): MasterWorkflowBlueprint {
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 20_000) {
    throw new Error("workflow_prompt_invalid");
  }
  const profile = assessTask(prompt.trim());
  const specialistTypes = specialistAgentTypes(profile);
  const specialistTasks: MasterWorkflowTask[] = specialistTypes.map((agentType, index) => ({
    id: `specialist_${index + 1}`,
    agent_type: agentType,
    name: `${agentType.replaceAll("_", " ")} specialist`,
    status: "queued",
    depends_on: [],
  }));
  const tasks: MasterWorkflowTask[] = [
    ...specialistTasks,
    {
      id: "master_brain",
      agent_type: "master_brain",
      name: "Master Brain synthesis",
      status: "queued",
      depends_on: specialistTasks.map(task => task.id),
    },
    ...(profile.requiresReview
      ? [{
          id: "reviewer",
          agent_type: "reviewer",
          name: "Reviewer validation",
          status: "queued" as const,
          depends_on: ["master_brain"],
        }]
      : []),
  ];
  return {
    profile,
    specialistTypes,
    plan: {
      complexity: profile.complexity,
      category: profile.category,
      suggested_parallel_capacity: profile.maxParallelAgents,
      review_required: profile.requiresReview,
      tasks,
    },
  };
}
