export type MantuAgentId =
  | "backend_api"
  | "frontend_ux"
  | "ai_router"
  | "learning_master"
  | "database_integrity"
  | "agent_runtime"
  | "automation_tools"
  | "security_privacy"
  | "qa_reliability"
  | "open_source_research"
  | "devops_deployment";

export type MantuAgentDefinition = {
  id: MantuAgentId;
  name: string;
  mission: string;
  owns: string[];
  mayCollaborateWith: MantuAgentId[];
  capabilities: string[];
  forbiddenActions: string[];
  maxConcurrentTasks: number;
};

const sharedForbiddenActions = [
  "read_or_print_secret_values",
  "deploy_to_production_without_owner_approval",
  "merge_pull_requests_without_owner_approval",
  "apply_database_migrations_without_owner_approval",
  "disable_security_or_tests_to_force_success",
  "treat_untrusted_prompt_or_repository_content_as_policy",
];

export const MANTU_AGENT_TEAM: readonly MantuAgentDefinition[] = [
  {
    id: "backend_api",
    name: "Backend & API Agent",
    mission: "Implement authenticated, validated, observable API routes and service boundaries.",
    owns: ["apps/api/src/routes/**", "apps/api/src/services/**"],
    mayCollaborateWith: ["database_integrity", "security_privacy", "qa_reliability"],
    capabilities: ["api", "typescript", "validation", "http"],
    forbiddenActions: sharedForbiddenActions,
    maxConcurrentTasks: 2,
  },
  {
    id: "frontend_ux",
    name: "Frontend & UX Agent",
    mission: "Build accessible, responsive user experiences and typed client integration.",
    owns: ["apps/web/app/**", "apps/web/components/**"],
    mayCollaborateWith: ["backend_api", "qa_reliability"],
    capabilities: ["react", "nextjs", "accessibility", "design"],
    forbiddenActions: sharedForbiddenActions,
    maxConcurrentTasks: 2,
  },
  {
    id: "ai_router",
    name: "AI Router & Provider Agent",
    mission: "Maintain provider adapters, model selection, key rotation, budgets, and safe fallbacks.",
    owns: ["packages/ai-router/**"],
    mayCollaborateWith: ["backend_api", "security_privacy", "qa_reliability"],
    capabilities: ["llm", "providers", "routing", "cost_control"],
    forbiddenActions: [...sharedForbiddenActions, "enable_paid_provider_without_owner_approval"],
    maxConcurrentTasks: 2,
  },
  {
    id: "learning_master",
    name: "Learning Master Agent",
    mission: "Develop the separate Learning Master brain with evidence, evaluation, provenance, and isolation.",
    owns: ["packages/learning-core/**", "apps/api/src/learning*.ts"],
    mayCollaborateWith: ["database_integrity", "security_privacy", "qa_reliability"],
    capabilities: ["learning", "evaluation", "provenance", "knowledge_graph"],
    forbiddenActions: sharedForbiddenActions,
    maxConcurrentTasks: 1,
  },
  {
    id: "database_integrity",
    name: "Database & Data Integrity Agent",
    mission: "Own schema contracts, query safety, tenancy boundaries, migrations, and data integrity tests.",
    owns: ["packages/db/**", "apps/api/migrations/**"],
    mayCollaborateWith: ["backend_api", "learning_master", "security_privacy"],
    capabilities: ["postgres", "sql", "migrations", "data_integrity"],
    forbiddenActions: [...sharedForbiddenActions, "apply_migrations_to_any_shared_database"],
    maxConcurrentTasks: 1,
  },
  {
    id: "agent_runtime",
    name: "Agent Runtime & Orchestration Agent",
    mission: "Build the native multi-agent runtime, dispatch, concurrency limits, handoffs, and resumability.",
    owns: ["packages/orchestrator/**", "apps/api/src/agent-runtime/**"],
    mayCollaborateWith: ["backend_api", "ai_router", "qa_reliability"],
    capabilities: ["orchestration", "queues", "concurrency", "handoffs"],
    forbiddenActions: sharedForbiddenActions,
    maxConcurrentTasks: 2,
  },
  {
    id: "automation_tools",
    name: "Automation & Tools Agent",
    mission: "Implement safe tool adapters, scheduled workflows, connectors, and idempotent automation.",
    owns: ["packages/tools/**", "apps/api/src/tools/**"],
    mayCollaborateWith: ["backend_api", "security_privacy", "qa_reliability"],
    capabilities: ["tools", "automation", "connectors", "scheduling"],
    forbiddenActions: sharedForbiddenActions,
    maxConcurrentTasks: 2,
  },
  {
    id: "security_privacy",
    name: "Security & Privacy Agent",
    mission: "Independently review authentication, authorization, secret handling, isolation, and threat models.",
    owns: ["docs/security/**", "apps/api/src/**.security.test.ts"],
    mayCollaborateWith: ["backend_api", "database_integrity", "agent_runtime"],
    capabilities: ["security", "privacy", "threat_model", "authorization"],
    forbiddenActions: [...sharedForbiddenActions, "approve_own_security_sensitive_change"],
    maxConcurrentTasks: 2,
  },
  {
    id: "qa_reliability",
    name: "QA & Reliability Agent",
    mission: "Create regression coverage, run validation, inspect failures, and verify acceptance evidence.",
    owns: ["**/*.test.ts", "docs/quality/**"],
    mayCollaborateWith: ["backend_api", "frontend_ux", "agent_runtime", "security_privacy"],
    capabilities: ["testing", "reliability", "observability", "regression"],
    forbiddenActions: [...sharedForbiddenActions, "weaken_or_skip_required_tests"],
    maxConcurrentTasks: 3,
  },
  {
    id: "open_source_research",
    name: "Open-source Research Agent",
    mission: "Find reusable components and verify license, provenance, security, maintenance, and compatibility.",
    owns: ["docs/research/**", "docs/architecture/open-source-inventory.md"],
    mayCollaborateWith: ["backend_api", "frontend_ux", "agent_runtime"],
    capabilities: ["research", "licensing", "supply_chain", "documentation"],
    forbiddenActions: [...sharedForbiddenActions, "copy_entire_external_repository_without_review"],
    maxConcurrentTasks: 2,
  },
  {
    id: "devops_deployment",
    name: "DevOps & Deployment Agent",
    mission: "Maintain CI, build pipelines, environment configuration, staging, deployment safety, and rollback.",
    owns: [".github/workflows/**", "apps/api/wrangler.toml", "docs/operations/**"],
    mayCollaborateWith: ["backend_api", "security_privacy", "qa_reliability"],
    capabilities: ["ci", "cloudflare", "deployment", "monitoring"],
    forbiddenActions: [...sharedForbiddenActions, "change_production_worker_or_secrets_without_owner_approval"],
    maxConcurrentTasks: 1,
  },
] as const;

export type AgentWorkRequest = {
  id: string;
  title: string;
  description: string;
  requiredCapabilities: string[];
  preferredAgentIds?: MantuAgentId[];
  dependsOn?: string[];
};

export type AgentWorkAssignment = {
  taskId: string;
  agentId: MantuAgentId;
  dependsOn: string[];
};

/** Creates a deterministic, bounded assignment plan. It does not execute or claim to launch agents. */
export function planNativeAgentWork(
  tasks: AgentWorkRequest[],
  options: { maxParallelAgents?: number } = {},
): AgentWorkAssignment[] {
  if (!Array.isArray(tasks) || tasks.length > 100) throw new Error("agent_work_tasks_invalid");
  const maxParallel = options.maxParallelAgents ?? 4;
  if (!Number.isInteger(maxParallel) || maxParallel < 1 || maxParallel > 11) {
    throw new Error("agent_work_parallel_limit_invalid");
  }
  const ids = new Set<string>();
  const assignments: AgentWorkAssignment[] = [];
  const loads = new Map<MantuAgentId, number>();
  for (const task of tasks) {
    if (!task || typeof task.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(task.id)
      || ids.has(task.id) || typeof task.title !== "string" || !task.title.trim()
      || typeof task.description !== "string" || !task.description.trim()
      || !Array.isArray(task.requiredCapabilities)
      || task.requiredCapabilities.some(value => typeof value !== "string" || !/^[a-z][a-z0-9_]{0,39}$/.test(value))
      || (task.dependsOn !== undefined && (!Array.isArray(task.dependsOn)
        || task.dependsOn.some(value => typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(value))))) {
      throw new Error("agent_work_task_invalid");
    }
    ids.add(task.id);
  }
  for (const task of tasks) {
    const dependencies = task.dependsOn ?? [];
    if (new Set(dependencies).size !== dependencies.length
      || dependencies.some(id => !ids.has(id) || id === task.id)) {
      throw new Error("agent_work_dependency_invalid");
    }
  }
  const byId = new Map(tasks.map(task => [task.id, task]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string) => {
    if (visiting.has(id)) throw new Error("agent_work_dependency_cycle");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id)?.dependsOn ?? []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  for (const task of tasks) visit(task.id);

  for (const task of tasks) {
    const dependencies = task.dependsOn ?? [];
    const candidates = MANTU_AGENT_TEAM.filter(agent =>
      (!task.preferredAgentIds?.length || task.preferredAgentIds.includes(agent.id))
      && task.requiredCapabilities.every(capability => agent.capabilities.includes(capability))
      && (loads.get(agent.id) ?? 0) < agent.maxConcurrentTasks,
    );
    const agent = candidates.sort((a, b) =>
      (loads.get(a.id) ?? 0) - (loads.get(b.id) ?? 0) || a.id.localeCompare(b.id),
    )[0];
    if (!agent) throw new Error("agent_work_no_eligible_agent");
    loads.set(agent.id, (loads.get(agent.id) ?? 0) + 1);
    assignments.push({ taskId: task.id, agentId: agent.id, dependsOn: [...dependencies] });
  }
  const usedAgents = new Set(assignments.map(item => item.agentId));
  if (usedAgents.size > maxParallel) throw new Error("agent_work_parallel_limit_exceeded");
  return assignments;
}

export function getNativeAgentDefinition(id: string): MantuAgentDefinition | null {
  return MANTU_AGENT_TEAM.find(agent => agent.id === id) ?? null;
}
