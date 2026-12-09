export type AgentCapability =
  | "research"
  | "writing"
  | "coding"
  | "web_browsing"
  | "file_read"
  | "file_write"
  | "connector"
  | "memory_read"
  | "memory_write"
  | "review"
  | "learning";

export type AgentAvailability = "enabled" | "disabled" | "maintenance";

export type AgentManifest = {
  id: string;
  displayName: string;
  version: string;
  description: string;
  capabilities: AgentCapability[];
  allowedTools: string[];
  availability: AgentAvailability;
  maxConcurrentTasks: number;
  priority: number;
};

export type AgentRequirement = {
  capabilities: AgentCapability[];
  requiredTools?: string[];
  excludeAgentIds?: string[];
};

const AGENT_ID = /^[a-z][a-z0-9_]{1,63}$/;
const TOOL_ID = /^[a-z][a-z0-9_.:-]{1,95}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

function assertSafeText(value: unknown, field: string, max: number): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.length > max || CONTROL_CHARS.test(value)) {
    throw new Error(`agent_manifest_${field}_invalid`);
  }
}

function assertUniqueStrings(values: unknown, field: string, pattern: RegExp, maxItems: number): asserts values is string[] {
  if (!Array.isArray(values) || values.length > maxItems) throw new Error(`agent_manifest_${field}_invalid`);
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string" || !pattern.test(value) || seen.has(value)) {
      throw new Error(`agent_manifest_${field}_invalid`);
    }
    seen.add(value);
  }
}

export function validateAgentManifest(value: unknown): asserts value is AgentManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("agent_manifest_invalid");
  const manifest = value as Record<string, unknown>;
  if (typeof manifest.id !== "string" || !AGENT_ID.test(manifest.id)) throw new Error("agent_manifest_id_invalid");
  assertSafeText(manifest.displayName, "display_name", 100);
  assertSafeText(manifest.version, "version", 40);
  assertSafeText(manifest.description, "description", 500);
  assertUniqueStrings(manifest.capabilities, "capabilities", /^(research|writing|coding|web_browsing|file_read|file_write|connector|memory_read|memory_write|review|learning)$/, 20);
  assertUniqueStrings(manifest.allowedTools, "allowed_tools", TOOL_ID, 100);
  if (!["enabled", "disabled", "maintenance"].includes(String(manifest.availability))) {
    throw new Error("agent_manifest_availability_invalid");
  }
  if (typeof manifest.maxConcurrentTasks !== "number" || !Number.isInteger(manifest.maxConcurrentTasks) || manifest.maxConcurrentTasks < 1 || manifest.maxConcurrentTasks > 100) {
    throw new Error("agent_manifest_concurrency_invalid");
  }
  if (typeof manifest.priority !== "number" || !Number.isInteger(manifest.priority) || manifest.priority < 0 || manifest.priority > 1000) {
    throw new Error("agent_manifest_priority_invalid");
  }
}

function copyManifest(manifest: AgentManifest): AgentManifest {
  return {
    ...manifest,
    capabilities: [...manifest.capabilities],
    allowedTools: [...manifest.allowedTools],
  };
}

/** In-memory immutable registry; persistence and owner scoping belong to the service layer. */
export class AgentRegistry {
  private readonly manifests = new Map<string, AgentManifest>();

  register(value: unknown): AgentManifest {
    validateAgentManifest(value);
    if (this.manifests.has(value.id)) throw new Error("agent_registry_duplicate_id");
    const stored = copyManifest(value);
    this.manifests.set(stored.id, stored);
    return copyManifest(stored);
  }

  replace(value: unknown): AgentManifest {
    validateAgentManifest(value);
    if (!this.manifests.has(value.id)) throw new Error("agent_registry_agent_not_found");
    const stored = copyManifest(value);
    this.manifests.set(stored.id, stored);
    return copyManifest(stored);
  }

  get(id: string): AgentManifest | null {
    const manifest = this.manifests.get(id);
    return manifest ? copyManifest(manifest) : null;
  }

  list(): AgentManifest[] {
    return [...this.manifests.values()]
      .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))
      .map(copyManifest);
  }

  resolve(requirement: AgentRequirement): AgentManifest[] {
    if (!requirement || !Array.isArray(requirement.capabilities)
      || requirement.capabilities.some(capability => typeof capability !== "string"
        || !/^(research|writing|coding|web_browsing|file_read|file_write|connector|memory_read|memory_write|review|learning)$/.test(capability))
      || (requirement.requiredTools !== undefined && (!Array.isArray(requirement.requiredTools)
        || requirement.requiredTools.some(tool => typeof tool !== "string" || !TOOL_ID.test(tool))))
      || (requirement.excludeAgentIds !== undefined && (!Array.isArray(requirement.excludeAgentIds)
        || requirement.excludeAgentIds.some(id => typeof id !== "string" || !AGENT_ID.test(id))))) {
      throw new Error("agent_requirement_invalid");
    }
    const requiredTools = requirement.requiredTools ?? [];
    const excluded = new Set(requirement.excludeAgentIds ?? []);
    return this.list().filter(agent =>
      agent.availability === "enabled"
      && !excluded.has(agent.id)
      && requirement.capabilities.every(capability => agent.capabilities.includes(capability))
      && requiredTools.every(tool => agent.allowedTools.includes(tool)),
    );
  }
}

export type ToolRisk = "safe" | "moderate" | "high" | "critical";
export type ToolPermissionPolicy = {
  allowedTools: string[];
  deniedTools?: string[];
  approvalRequiredTools?: string[];
  maxRisk: ToolRisk;
  version?: number;
  updatedAt?: string;
};

export type ToolPermissionDecision = {
  allowed: boolean;
  requiresApproval: boolean;
  reason: "explicit_deny" | "not_allowlisted" | "risk_exceeds_policy" | "approval_required" | "allowed";
};

const RISK_RANK: Record<ToolRisk, number> = { safe: 0, moderate: 1, high: 2, critical: 3 };

const TOOL_PERMISSION_ID = /^[a-z][a-z0-9_.:-]{1,95}$/;

/** Validates an explicit allowlist; an empty allowlist is the safe default. */
export function validateToolPermissionPolicy(value: unknown): asserts value is ToolPermissionPolicy {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("agent_tool_policy_invalid");
  const policy = value as Record<string, unknown>;
  if (!Array.isArray(policy.allowedTools) || policy.allowedTools.length > 100
    || !policy.allowedTools.every(tool => typeof tool === "string" && TOOL_PERMISSION_ID.test(tool))
    || new Set(policy.allowedTools).size !== policy.allowedTools.length) {
    throw new Error("agent_tool_policy_allowed_tools_invalid");
  }
  for (const field of ["deniedTools", "approvalRequiredTools"] as const) {
    const tools = policy[field];
    if (tools !== undefined && (!Array.isArray(tools) || tools.length > 100
      || !tools.every(tool => typeof tool === "string" && TOOL_PERMISSION_ID.test(tool))
      || new Set(tools).size !== tools.length)) {
      throw new Error(`agent_tool_policy_${field}_invalid`);
    }
  }
  if (!["safe", "moderate", "high", "critical"].includes(String(policy.maxRisk))) {
    throw new Error("agent_tool_policy_max_risk_invalid");
  }
  if (policy.version !== undefined && (!Number.isSafeInteger(policy.version) || (policy.version as number) < 1 || (policy.version as number) > 1_000_000)) {
    throw new Error("agent_tool_policy_version_invalid");
  }
  if (policy.updatedAt !== undefined && (typeof policy.updatedAt !== "string" || !Number.isFinite(Date.parse(policy.updatedAt)))) {
    throw new Error("agent_tool_policy_updated_at_invalid");
  }
  const allowed = new Set(policy.allowedTools as string[]);
  if ((policy.approvalRequiredTools as string[] | undefined)?.some(tool => !allowed.has(tool))) {
    throw new Error("agent_tool_policy_approval_tool_not_allowed");
  }
}

/** Deny-by-default tool authorization. Model output never grants permissions. */
export function authorizeAgentTool(
  policy: ToolPermissionPolicy,
  toolId: string,
  risk: ToolRisk,
): ToolPermissionDecision {
  validateToolPermissionPolicy(policy);
  if (!(risk in RISK_RANK)) throw new Error("agent_tool_risk_invalid");
  if (policy.deniedTools?.includes(toolId)) {
    return { allowed: false, requiresApproval: false, reason: "explicit_deny" };
  }
  if (!policy.allowedTools.includes(toolId)) {
    return { allowed: false, requiresApproval: false, reason: "not_allowlisted" };
  }
  if (RISK_RANK[risk] > RISK_RANK[policy.maxRisk]) {
    return { allowed: false, requiresApproval: false, reason: "risk_exceeds_policy" };
  }
  if (policy.approvalRequiredTools?.includes(toolId) || risk === "high" || risk === "critical") {
    return { allowed: true, requiresApproval: true, reason: "approval_required" };
  }
  return { allowed: true, requiresApproval: false, reason: "allowed" };
}

export type AgentHandoff = {
  handoffId: string;
  runId: string;
  taskId: string;
  sourceAgentId: string;
  targetAgentId: string;
  idempotencyKey: string;
  createdAt: number;
  expiresAt: number;
  payload: Record<string, unknown>;
  evidenceRefs?: string[];
};

const HANDOFF_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_HANDOFF_TTL_MS = 24 * 60 * 60 * 1000;
const HANDOFF_EVIDENCE_REF = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const MAX_HANDOFF_PAYLOAD_BYTES = 32 * 1024;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Validates a bounded, expiring handoff envelope before it crosses an agent boundary. */
export function parseAgentHandoff(value: unknown, now = Date.now()): AgentHandoff {
  if (!isPlainRecord(value)) throw new Error("agent_handoff_invalid");
  const row = value as Record<string, unknown>;
  for (const key of ["handoffId", "runId", "taskId", "sourceAgentId", "targetAgentId", "idempotencyKey"] as const) {
    if (typeof row[key] !== "string" || !HANDOFF_ID.test(row[key] as string)) {
      throw new Error(`agent_handoff_${key}_invalid`);
    }
  }
  if (row.sourceAgentId === row.targetAgentId) throw new Error("agent_handoff_self_target");
  if (typeof row.createdAt !== "number" || typeof row.expiresAt !== "number" || !Number.isSafeInteger(row.createdAt) || !Number.isSafeInteger(row.expiresAt)) {
    throw new Error("agent_handoff_timestamp_invalid");
  }
  const createdAt = row.createdAt as number;
  const expiresAt = row.expiresAt as number;
  if (!Number.isSafeInteger(now) || createdAt > now + 60_000 || expiresAt <= now
    || expiresAt <= createdAt || expiresAt - createdAt > MAX_HANDOFF_TTL_MS) {
    throw new Error("agent_handoff_expiry_invalid");
  }
  const evidenceRefs = row.evidenceRefs ?? [];
  if (!Array.isArray(evidenceRefs) || evidenceRefs.length > 50
    || evidenceRefs.some(ref => typeof ref !== "string" || !HANDOFF_EVIDENCE_REF.test(ref))
    || new Set(evidenceRefs).size !== evidenceRefs.length) {
    throw new Error("agent_handoff_evidence_refs_invalid");
  }
  if (!isPlainRecord(row.payload)) throw new Error("agent_handoff_payload_invalid");
  let serialized: string;
  try {
    serialized = JSON.stringify(row.payload);
  } catch {
    throw new Error("agent_handoff_payload_invalid");
  }
  if (typeof serialized !== "string" || new TextEncoder().encode(serialized).byteLength > MAX_HANDOFF_PAYLOAD_BYTES) {
    throw new Error("agent_handoff_payload_too_large");
  }
  return {
    handoffId: row.handoffId as string,
    runId: row.runId as string,
    taskId: row.taskId as string,
    sourceAgentId: row.sourceAgentId as string,
    targetAgentId: row.targetAgentId as string,
    idempotencyKey: row.idempotencyKey as string,
    createdAt,
    expiresAt,
    payload: { ...row.payload },
    evidenceRefs: [...evidenceRefs] as string[],
  };
}

export function createAgentHandoff(
  input: Omit<AgentHandoff, "createdAt" | "expiresAt">,
  options: { now?: number; ttlMs?: number } = {},
): AgentHandoff {
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? 5 * 60_000;
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_HANDOFF_TTL_MS) {
    throw new Error("agent_handoff_ttl_invalid");
  }
  return parseAgentHandoff({ ...input, createdAt: now, expiresAt: now + ttlMs }, now);
}


export type AgentLoad = { activeTasks: number; lastAssignedAt?: number };

export type AgentAssignmentResult =
  | { assigned: true; agent: AgentManifest }
  | { assigned: false; reason: "no_capability_match" | "all_agents_at_capacity" };

/** Selects the highest-priority eligible agent without exceeding its declared concurrency. */
export function assignAgent(
  registry: AgentRegistry,
  requirement: AgentRequirement,
  loads: Record<string, AgentLoad> = {},
): AgentAssignmentResult {
  if (!loads || typeof loads !== "object" || Array.isArray(loads)) throw new Error("agent_loads_invalid");
  const eligible = registry.resolve(requirement);
  if (eligible.length === 0) return { assigned: false, reason: "no_capability_match" };
  const available = eligible.filter(agent => {
    const load = loads[agent.id] ?? { activeTasks: 0 };
    if (!Number.isInteger(load.activeTasks) || load.activeTasks < 0
      || (load.lastAssignedAt !== undefined && (!Number.isSafeInteger(load.lastAssignedAt) || load.lastAssignedAt < 0))) {
      throw new Error("agent_load_invalid");
    }
    return load.activeTasks < agent.maxConcurrentTasks;
  }).sort((left, right) => {
    const leftLoad = loads[left.id] ?? { activeTasks: 0 };
    const rightLoad = loads[right.id] ?? { activeTasks: 0 };
    const priority = right.priority - left.priority;
    if (priority !== 0) return priority;
    const ratio = leftLoad.activeTasks / left.maxConcurrentTasks - rightLoad.activeTasks / right.maxConcurrentTasks;
    if (ratio !== 0) return ratio;
    const lastAssigned = (leftLoad.lastAssignedAt ?? 0) - (rightLoad.lastAssignedAt ?? 0);
    return lastAssigned || left.id.localeCompare(right.id);
  });
  return available.length
    ? { assigned: true, agent: available[0] }
    : { assigned: false, reason: "all_agents_at_capacity" };
}

export type AgentExecutionContext = {
  runId: string;
  taskId: string;
  traceId: string;
  agentId: string;
  deadlineAt: number;
  remainingToolCalls: number;
  context: Record<string, unknown>;
};

const EXECUTION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_AGENT_CONTEXT_BYTES = 16 * 1024;

/** Builds a minimal specialist context using an explicit caller-provided key allowlist. */
export function buildAgentExecutionContext(input: {
  runId: string;
  taskId: string;
  traceId: string;
  agentId: string;
  deadlineAt: number;
  remainingToolCalls: number;
  sourceContext: Record<string, unknown>;
  allowedContextKeys: string[];
}, now = Date.now()): AgentExecutionContext {
  for (const key of ["runId", "taskId", "traceId", "agentId"] as const) {
    if (typeof input[key] !== "string" || !EXECUTION_ID.test(input[key])) {
      throw new Error(`agent_execution_${key}_invalid`);
    }
  }
  if (!Number.isSafeInteger(input.deadlineAt) || input.deadlineAt <= now
    || !Number.isSafeInteger(now)) throw new Error("agent_execution_deadline_invalid");
  if (!Number.isInteger(input.remainingToolCalls) || input.remainingToolCalls < 0 || input.remainingToolCalls > 1000) {
    throw new Error("agent_execution_tool_budget_invalid");
  }
  if (!isPlainRecord(input.sourceContext) || !Array.isArray(input.allowedContextKeys)
    || input.allowedContextKeys.some(key => typeof key !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(key))) {
    throw new Error("agent_execution_context_invalid");
  }
  const allowed = new Set(input.allowedContextKeys);
  const context: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input.sourceContext)) {
    if (allowed.has(key)) context[key] = value;
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(context);
  } catch {
    throw new Error("agent_execution_context_invalid");
  }
  if (typeof serialized !== "string" || new TextEncoder().encode(serialized).byteLength > MAX_AGENT_CONTEXT_BYTES) {
    throw new Error("agent_execution_context_too_large");
  }
  return {
    runId: input.runId,
    taskId: input.taskId,
    traceId: input.traceId,
    agentId: input.agentId,
    deadlineAt: input.deadlineAt,
    remainingToolCalls: input.remainingToolCalls,
    context,
  };
}

export function isAgentExecutionExpired(deadlineAt: number, now = Date.now()): boolean {
  return !Number.isSafeInteger(deadlineAt) || !Number.isSafeInteger(now) || deadlineAt <= now;
}

export function shouldStopAgentExecution(
  signal: { aborted: boolean } | null | undefined,
  deadlineAt: number,
  now = Date.now(),
): boolean {
  return Boolean(signal?.aborted) || isAgentExecutionExpired(deadlineAt, now);
}

export type AgentFailureKind = "transient" | "deterministic" | "policy" | "approval_required" | "unknown";

export function classifyAgentFailure(code: string): AgentFailureKind {
  if (typeof code !== "string") return "unknown";
  if (/^(provider_timeout|provider_rate_limited|provider_unavailable|network_reset|worker_overloaded)$/.test(code)) {
    return "transient";
  }
  if (/^(tool_denied|policy_violation|permission_scope_invalid)$/.test(code)) return "policy";
  if (/^(approval_required|owner_confirmation_required)$/.test(code)) return "approval_required";
  if (/^(invalid_agent_input|invalid_tool_arguments|unsupported_capability|schema_validation_failed)$/.test(code)) {
    return "deterministic";
  }
  return "unknown";
}

export type AgentProgressEvent = {
  eventId: string;
  runId: string;
  taskId: string;
  agentId: string;
  sequence: number;
  status: "started" | "progress" | "waiting_approval" | "completed" | "failed";
  message: string;
  createdAt: number;
};

/** Creates a bounded progress event; callers persist/publish it at the service boundary. */
export function createAgentProgressEvent(
  input: AgentProgressEvent,
): AgentProgressEvent {
  for (const key of ["eventId", "runId", "taskId", "agentId"] as const) {
    if (typeof input[key] !== "string" || !EXECUTION_ID.test(input[key])) {
      throw new Error(`agent_progress_${key}_invalid`);
    }
  }
  if (!Number.isSafeInteger(input.sequence) || input.sequence < 1
    || !Number.isSafeInteger(input.createdAt) || input.createdAt < 0) {
    throw new Error("agent_progress_order_invalid");
  }
  if (!["started", "progress", "waiting_approval", "completed", "failed"].includes(input.status)) {
    throw new Error("agent_progress_status_invalid");
  }
  assertSafeText(input.message, "progress_message", 500);
  return { ...input };
}

export function agentResultIdempotencyKey(runId: string, taskId: string, agentId: string, attempt: number): string {
  for (const value of [runId, taskId, agentId]) {
    if (typeof value !== "string" || !EXECUTION_ID.test(value)) throw new Error("agent_result_identity_invalid");
  }
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > 100) throw new Error("agent_result_attempt_invalid");
  return `agent-result:${runId}:${taskId}:${agentId}:attempt:${attempt}`;
}
