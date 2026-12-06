import type { CatalogProviderId } from "./provider-policy";

export type RoutingBudget = {
  maxAttempts: number;
  maxWallTimeMs: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  maxCostUsd?: number;
};
export type RoutingUsage = {
  inputTokens?: number | null;
  outputTokens?: number | null;
  reportedCostUsd?: number | null;
};
export type RoutingAdmission = {
  admitted: boolean;
  reason: "admitted" | "attempt_budget_invalid" | "wall_time_budget_invalid" | "input_token_budget_exceeded" |
    "output_token_budget_exceeded" | "cost_budget_exceeded" | "usage_metadata_invalid";
};
export type ProviderFailureKind = "invalid_credentials" | "quota_exhausted" | "rate_limited" | "timeout" | "provider_unavailable" | "invalid_request" | "unknown";
export type ProviderHealthState = "healthy" | "degraded" | "cooldown" | "disabled" | "unknown";
export type ProviderHealthRecord = {
  provider: CatalogProviderId;
  modelId: string;
  state: ProviderHealthState;
  failureKind?: ProviderFailureKind;
  retryAfterMs?: number;
  observedAt: string;
};
export type RoutingDecision = {
  policyVersion: string;
  selectedProvider: CatalogProviderId;
  selectedModel: string;
  fallbackFrom?: { provider: CatalogProviderId; model: string; failure: ProviderFailureKind };
  reason: "preferred_route" | "fallback_route";
};

function validOptionalLimit(value: unknown, max: number): boolean {
  return value === undefined || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max);
}

export function validateRoutingBudget(budget: RoutingBudget): boolean {
  if (!budget || typeof budget !== "object" || Array.isArray(budget)) return false;
  return Number.isSafeInteger(budget.maxAttempts) && budget.maxAttempts >= 1 && budget.maxAttempts <= 20 &&
    Number.isSafeInteger(budget.maxWallTimeMs) && budget.maxWallTimeMs >= 100 && budget.maxWallTimeMs <= 120_000 &&
    validOptionalLimit(budget.maxInputTokens, 10_000_000) &&
    validOptionalLimit(budget.maxOutputTokens, 1_000_000) &&
    (budget.maxCostUsd === undefined || (typeof budget.maxCostUsd === "number" && Number.isFinite(budget.maxCostUsd) && budget.maxCostUsd >= 0 && budget.maxCostUsd <= 1_000_000));
}

/** Unknown provider cost remains unknown; this function never estimates a price from token counts. */
export function admitRoutingUsage(budget: RoutingBudget, usage: RoutingUsage, plannedAttempts = 1, plannedWallTimeMs = 1): RoutingAdmission {
  if (!validateRoutingBudget(budget) || !Number.isSafeInteger(plannedAttempts) || plannedAttempts < 1 || plannedAttempts > 20) {
    return { admitted: false, reason: "attempt_budget_invalid" };
  }
  if (!Number.isSafeInteger(plannedWallTimeMs) || plannedWallTimeMs < 1 || plannedWallTimeMs > 120_000 || plannedWallTimeMs > budget.maxWallTimeMs) {
    return { admitted: false, reason: "wall_time_budget_invalid" };
  }
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return { admitted: false, reason: "usage_metadata_invalid" };
  for (const count of [usage.inputTokens, usage.outputTokens]) {
    if (count !== undefined && count !== null && (!Number.isSafeInteger(count) || count < 0)) {
      return { admitted: false, reason: "usage_metadata_invalid" };
    }
  }
  if (usage.reportedCostUsd !== undefined && usage.reportedCostUsd !== null &&
    (typeof usage.reportedCostUsd !== "number" || !Number.isFinite(usage.reportedCostUsd) || usage.reportedCostUsd < 0)) {
    return { admitted: false, reason: "usage_metadata_invalid" };
  }
  if (plannedAttempts > budget.maxAttempts) return { admitted: false, reason: "attempt_budget_invalid" };
  if (budget.maxInputTokens !== undefined && usage.inputTokens != null && usage.inputTokens > budget.maxInputTokens) {
    return { admitted: false, reason: "input_token_budget_exceeded" };
  }
  if (budget.maxOutputTokens !== undefined && usage.outputTokens != null && usage.outputTokens > budget.maxOutputTokens) {
    return { admitted: false, reason: "output_token_budget_exceeded" };
  }
  if (budget.maxCostUsd !== undefined && usage.reportedCostUsd != null && usage.reportedCostUsd > budget.maxCostUsd) {
    return { admitted: false, reason: "cost_budget_exceeded" };
  }
  return { admitted: true, reason: "admitted" };
}

export function createRoutingUsageIdempotencyKey(runId: string, requestId: string): string {
  const valid = (value: string) => typeof value === "string" && value.length > 0 && value.length <= 160 &&
    value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value) && !value.includes(":");
  if (!valid(runId) || !valid(requestId)) throw new Error("routing_usage_identity_invalid");
  return `${runId}:${requestId}`;
}

export function classifyProviderFailure(status: number | null, timedOut = false): ProviderFailureKind {
  if (timedOut) return "timeout";
  if (status === 401 || status === 403) return "invalid_credentials";
  if (status === 402) return "quota_exhausted";
  if (status === 429) return "rate_limited";
  if (status === 400 || status === 422) return "invalid_request";
  if (status === null || status >= 500 || status === 408 || status === 425) return "provider_unavailable";
  return "unknown";
}

export function createModelCircuitKey(provider: CatalogProviderId, modelId: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(modelId)) throw new Error("model_circuit_identity_invalid");
  return `model-circuit:${provider}:${modelId.toLowerCase()}`;
}

/** Inject random() in tests; production callers can use Math.random for bounded jitter. */
export function cooldownWithJitter(baseDelayMs: number, random: () => number = Math.random, jitterRatio = 0.2): number {
  if (!Number.isSafeInteger(baseDelayMs) || baseDelayMs < 0 || baseDelayMs > 3_600_000 ||
    typeof jitterRatio !== "number" || !Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 0.5) {
    throw new Error("cooldown_policy_invalid");
  }
  const sample = random();
  if (!Number.isFinite(sample) || sample < 0 || sample >= 1) throw new Error("cooldown_random_invalid");
  return Math.max(0, Math.round(baseDelayMs * (1 - jitterRatio + sample * jitterRatio * 2)));
}

export type ProviderAdmissionGate = {
  tryAcquire(key: string, maximumConcurrent: number): (() => void) | null;
  current(key: string): number;
};

/** Per-isolate fallback only. It is not a distributed or durable concurrency limit. */
export function createInMemoryAdmissionGate(): ProviderAdmissionGate {
  const active = new Map<string, number>();
  return {
    tryAcquire(key, maximumConcurrent) {
      if (typeof key !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(key) ||
        !Number.isSafeInteger(maximumConcurrent) || maximumConcurrent < 1 || maximumConcurrent > 1_000) {
        throw new Error("provider_admission_input_invalid");
      }
      const current = active.get(key) ?? 0;
      if (current >= maximumConcurrent) return null;
      active.set(key, current + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const remaining = Math.max(0, (active.get(key) ?? 1) - 1);
        if (remaining === 0) active.delete(key);
        else active.set(key, remaining);
      };
    },
    current(key) { return active.get(key) ?? 0; },
  };
}

export type BudgetAuditMetadata = {
  requestId: string;
  policyVersion: string;
  admission: RoutingAdmission["reason"];
  maxAttempts: number;
  maxWallTimeMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  reportedCostUsd: number | null;
  costKnown: boolean;
};

export function createBudgetAuditMetadata(
  requestId: string,
  policyVersion: string,
  budget: RoutingBudget,
  usage: RoutingUsage,
  admission: RoutingAdmission,
): BudgetAuditMetadata {
  if (typeof requestId !== "string" || !/^[a-zA-Z0-9._-]{1,160}$/.test(requestId) ||
    typeof policyVersion !== "string" || !/^[a-zA-Z0-9._-]{1,40}$/.test(policyVersion) ||
    !validateRoutingBudget(budget) || !usage || typeof usage !== "object" ||
    !admission || typeof admission.reason !== "string") throw new Error("budget_audit_metadata_invalid");
  const checked = admitRoutingUsage(budget, usage);
  if (checked.reason === "usage_metadata_invalid") throw new Error("budget_audit_metadata_invalid");
  return {
    requestId, policyVersion, admission: admission.reason,
    maxAttempts: budget.maxAttempts, maxWallTimeMs: budget.maxWallTimeMs,
    inputTokens: usage.inputTokens ?? null, outputTokens: usage.outputTokens ?? null,
    reportedCostUsd: usage.reportedCostUsd ?? null, costKnown: usage.reportedCostUsd != null,
  };
}
