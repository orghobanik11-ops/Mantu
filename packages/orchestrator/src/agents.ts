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
    if (!requirement || !Array.isArray(requirement.capabilities)) throw new Error("agent_requirement_invalid");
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
};

export type ToolPermissionDecision = {
  allowed: boolean;
  requiresApproval: boolean;
  reason: "explicit_deny" | "not_allowlisted" | "risk_exceeds_policy" | "approval_required" | "allowed";
};

const RISK_RANK: Record<ToolRisk, number> = { safe: 0, moderate: 1, high: 2, critical: 3 };

/** Deny-by-default tool authorization. Model output never grants permissions. */
export function authorizeAgentTool(
  policy: ToolPermissionPolicy,
  toolId: string,
  risk: ToolRisk,
): ToolPermissionDecision {
  if (!policy || !Array.isArray(policy.allowedTools) || !Array.isArray(policy.deniedTools ?? [])
    || !Array.isArray(policy.approvalRequiredTools ?? []) || !(risk in RISK_RANK)
    || !(policy.maxRisk in RISK_RANK)) {
    throw new Error("agent_tool_policy_invalid");
  }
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
};

const HANDOFF_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_HANDOFF_TTL_MS = 24 * 60 * 60 * 1000;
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
