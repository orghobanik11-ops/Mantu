import type { CatalogProviderId, ModelDescriptor, ProviderCatalog } from "./provider-policy";
import { validateProviderCatalog } from "./provider-policy";
import type { ProviderFailureKind, ProviderHealthState, RoutingDecision } from "./routing-budget";

export type FailedRoute = { provider: CatalogProviderId; model: string; failure: ProviderFailureKind };
export type FallbackCandidate = { provider: CatalogProviderId; model: string; lifecycle?: "default" | "preview" | "deprecated" };
export type FallbackSelection = { selected: FallbackCandidate | null; reason: "selected" | "no_eligible_fallback" | "all_candidates_failed" };

export function selectFallbackCandidate(candidates: FallbackCandidate[], failed: FailedRoute[], preferredProvider?: CatalogProviderId): FallbackSelection {
  if (!Array.isArray(candidates) || !Array.isArray(failed) || candidates.length > 100 || failed.length > 100) {
    throw new Error("fallback_input_invalid");
  }
  const failedPairs = new Set(failed.map(item => `${item.provider}:${item.model.toLowerCase()}`));
  const eligible = candidates.filter(item =>
    item && typeof item.model === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(item.model) &&
    (item.lifecycle ?? "default") !== "deprecated" && !failedPairs.has(`${item.provider}:${item.model.toLowerCase()}`),
  );
  if (!eligible.length) return { selected: null, reason: failed.length ? "all_candidates_failed" : "no_eligible_fallback" };
  eligible.sort((a, b) => Number(b.provider === preferredProvider) - Number(a.provider === preferredProvider) ||
    a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model));
  return { selected: { ...eligible[0] }, reason: "selected" };
}

export type RoutingEvaluationFixture = {
  id: string;
  taskClass: "chat" | "coding" | "research" | "reasoning" | "vision" | "structured";
  prompt: string;
  expectedTraits: string[];
  safetyCritical: boolean;
};
export type EvaluationScore = {
  quality: number | null;
  instructionFollowing: number | null;
  safety: number | null;
  confidence: number | null;
  notes: string;
};
export type EvaluationRecord = {
  fixtureId: string;
  modelId: string;
  score: EvaluationScore;
  evaluatedAt: string;
  evaluator: "human" | "automated";
};

export function validateEvaluationFixture(value: unknown): value is RoutingEvaluationFixture {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const fixture = value as Record<string, unknown>;
  return typeof fixture.id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(fixture.id) &&
    ["chat", "coding", "research", "reasoning", "vision", "structured"].includes(String(fixture.taskClass)) &&
    typeof fixture.prompt === "string" && fixture.prompt.trim().length > 0 && fixture.prompt.length <= 8_000 &&
    Array.isArray(fixture.expectedTraits) && fixture.expectedTraits.length <= 20 &&
    fixture.expectedTraits.every(item => typeof item === "string" && item.length > 0 && item.length <= 120) &&
    typeof fixture.safetyCritical === "boolean";
}

export function validateEvaluationScore(value: unknown): value is EvaluationScore {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const score = value as Record<string, unknown>;
  const validScore = (item: unknown) => item === null || (typeof item === "number" && Number.isFinite(item) && item >= 0 && item <= 1);
  return validScore(score.quality) && validScore(score.instructionFollowing) && validScore(score.safety) &&
    validScore(score.confidence) && typeof score.notes === "string" && score.notes.length <= 2_000;
}

export type ShadowEvaluationResult<T> = {
  productionDecision: T;
  shadowDecision: T;
  productionChanged: false;
  shadowLabel: "non_authoritative";
};

/** Shadow results are informational and deliberately cannot replace the production decision. */
export function createShadowEvaluation<T>(productionDecision: T, shadowDecision: T): ShadowEvaluationResult<T> {
  return { productionDecision, shadowDecision, productionChanged: false, shadowLabel: "non_authoritative" };
}

export type RoutingTelemetry = {
  event: "route_selected" | "route_failed" | "fallback_selected" | "budget_rejected";
  provider?: CatalogProviderId;
  model?: string;
  policyVersion: string;
  reasonCode?: string;
  durationMs?: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  costUsd?: number | null;
  requestId: string;
  occurredAt: string;
};
const SECRET_KEY = /(?:authorization|api[_-]?key|token|secret|password|cookie|credential)/i;
const SECRET_VALUE = /(?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,}|Bearer\s+\S+)/gi;

export function redactRoutingTelemetry(input: unknown): RoutingTelemetry {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("routing_telemetry_invalid");
  const source = input as Record<string, unknown>;
  for (const key of Object.keys(source)) if (SECRET_KEY.test(key)) throw new Error("routing_telemetry_secret_field");
  const allowedEvents = ["route_selected", "route_failed", "fallback_selected", "budget_rejected"];
  if (!allowedEvents.includes(String(source.event)) ||
    typeof source.policyVersion !== "string" || !/^[a-zA-Z0-9._-]{1,40}$/.test(source.policyVersion) ||
    typeof source.requestId !== "string" || !/^[a-zA-Z0-9._-]{1,160}$/.test(source.requestId) ||
    typeof source.occurredAt !== "string" || !Number.isFinite(Date.parse(source.occurredAt))) throw new Error("routing_telemetry_invalid");
  const optionalString = (key: string, max: number) => {
    const value = source[key];
    if (value === undefined) return undefined;
    if (typeof value !== "string" || value.length > max || new RegExp(SECRET_VALUE.source, "i").test(value)) throw new Error("routing_telemetry_value_invalid");
    return value;
  };
  const optionalNumber = (key: string, max: number) => {
    const value = source[key];
    if (value === undefined || value === null) return value as null | undefined;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) throw new Error("routing_telemetry_value_invalid");
    return value;
  };
  const provider = source.provider;
  if (provider !== undefined && !["gemini", "xai", "openrouter"].includes(String(provider))) throw new Error("routing_telemetry_value_invalid");
  return {
    event: source.event as RoutingTelemetry["event"],
    ...(provider !== undefined ? { provider: provider as CatalogProviderId } : {}),
    ...(optionalString("model", 160) !== undefined ? { model: optionalString("model", 160) } : {}),
    policyVersion: source.policyVersion,
    ...(optionalString("reasonCode", 100) !== undefined ? { reasonCode: optionalString("reasonCode", 100) } : {}),
    ...(optionalNumber("durationMs", 120_000) !== undefined ? { durationMs: optionalNumber("durationMs", 120_000) } : {}),
    ...(optionalNumber("inputTokens", 10_000_000) !== undefined ? { inputTokens: optionalNumber("inputTokens", 10_000_000) } : {}),
    ...(optionalNumber("outputTokens", 1_000_000) !== undefined ? { outputTokens: optionalNumber("outputTokens", 1_000_000) } : {}),
    ...(optionalNumber("costUsd", 1_000_000) !== undefined ? { costUsd: optionalNumber("costUsd", 1_000_000) } : {}),
    requestId: source.requestId,
    occurredAt: new Date(source.occurredAt).toISOString(),
  };
}

export function boundedDiagnostic(code: string, detail: string): { code: string; detail: string } {
  if (!/^[a-z][a-z0-9_]{1,79}$/.test(code) || typeof detail !== "string") throw new Error("diagnostic_invalid");
  const safe = detail.replace(SECRET_VALUE, "[REDACTED]").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 240);
  return { code, detail: safe };
}

export function providerInventory(catalog: ProviderCatalog): Array<{ provider: CatalogProviderId; models: Array<{ id: string; lifecycle: string; capabilities: string[] }> }> {
  const validation = validateProviderCatalog(catalog);
  if (!validation.valid) throw new Error("provider_catalog_invalid");
  return catalog.providers.map(provider => ({
    provider: provider.id,
    models: catalog.models.filter(model => model.provider === provider.id)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(model => ({ id: model.id, lifecycle: model.lifecycle, capabilities: [...model.capabilities] })),
  }));
}

export function detectProviderConfigDrift(expected: string[], actual: string[]): { missing: string[]; unexpected: string[] } {
  const normalize = (values: string[]) => {
    if (!Array.isArray(values) || values.length > 100 || values.some(value => typeof value !== "string" || !/^[A-Z][A-Z0-9_]{1,63}$/.test(value))) {
      throw new Error("provider_config_invalid");
    }
    return [...new Set(values)].sort();
  };
  const expectedSet = new Set(normalize(expected));
  const actualSet = new Set(normalize(actual));
  return {
    missing: [...expectedSet].filter(value => !actualSet.has(value)),
    unexpected: [...actualSet].filter(value => !expectedSet.has(value)),
  };
}

export function validateRoutingDecision(decision: RoutingDecision): boolean {
  return !!decision && typeof decision === "object" &&
    /^[a-zA-Z0-9._-]{1,40}$/.test(decision.policyVersion) &&
    ["gemini", "xai", "openrouter"].includes(decision.selectedProvider) &&
    typeof decision.selectedModel === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(decision.selectedModel) &&
    ["preferred_route", "fallback_route"].includes(decision.reason) &&
    (decision.fallbackFrom === undefined ||
      (["gemini", "xai", "openrouter"].includes(decision.fallbackFrom.provider) &&
       typeof decision.fallbackFrom.model === "string" && decision.fallbackFrom.model.length <= 160));
}

export function isModelRetired(model: ModelDescriptor): boolean {
  return model.lifecycle === "deprecated";
}

export function summarizeProviderHealth(records: Array<{ provider: CatalogProviderId; state: ProviderHealthState }>) {
  if (!Array.isArray(records) || records.length > 300) throw new Error("provider_health_input_invalid");
  return records.reduce<Record<CatalogProviderId, { healthy: number; degraded: number; cooldown: number; disabled: number; unknown: number }>>(
    (result, record) => {
      if (!record || !["gemini", "xai", "openrouter"].includes(record.provider) ||
        !["healthy", "degraded", "cooldown", "disabled", "unknown"].includes(record.state)) throw new Error("provider_health_record_invalid");
      result[record.provider][record.state] += 1;
      return result;
    },
    {
      gemini: { healthy: 0, degraded: 0, cooldown: 0, disabled: 0, unknown: 0 },
      xai: { healthy: 0, degraded: 0, cooldown: 0, disabled: 0, unknown: 0 },
      openrouter: { healthy: 0, degraded: 0, cooldown: 0, disabled: 0, unknown: 0 },
    },
  );
}
