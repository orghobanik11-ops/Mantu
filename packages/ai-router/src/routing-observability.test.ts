import { describe, expect, it } from "vitest";
import { DEFAULT_PROVIDER_CATALOG } from "./provider-policy";
import {
  boundedDiagnostic, createShadowEvaluation, detectProviderConfigDrift, isModelRetired,
  providerInventory, redactRoutingTelemetry, selectFallbackCandidate, summarizeProviderHealth,
  validateEvaluationFixture, validateEvaluationScore, validateRoutingDecision,
} from "./routing-observability";

describe("routing observability, fallback and evaluation contracts", () => {
  it("does not retry a provider/model pair that already failed", () => {
    const result = selectFallbackCandidate([
      { provider: "gemini", model: "gemini-3.5-flash-lite" },
      { provider: "openrouter", model: "openrouter/free" },
      { provider: "xai", model: "grok-4.7", lifecycle: "deprecated" },
    ], [{ provider: "gemini", model: "GEMINI-2.5-FLASH", failure: "timeout" }], "openrouter");
    expect(result.selected).toMatchObject({ provider: "openrouter" });
    expect(selectFallbackCandidate([{ provider: "gemini", model: "gemini-3.5-flash-lite" }],
      [{ provider: "gemini", model: "gemini-3.5-flash-lite", failure: "timeout" }]).reason).toBe("all_candidates_failed");
  });

  it("validates evaluation fixtures and uncertain scores", () => {
    expect(validateEvaluationFixture({
      id: "coding-001", taskClass: "coding", prompt: "Write a safe parser", expectedTraits: ["typed", "bounded"], safetyCritical: true,
    })).toBe(true);
    expect(validateEvaluationFixture({ id: "bad id" })).toBe(false);
    expect(validateEvaluationScore({ quality: 0.8, instructionFollowing: 0.9, safety: 1, confidence: 0.6, notes: "manual review" })).toBe(true);
    expect(validateEvaluationScore({ quality: 2, instructionFollowing: null, safety: 1, confidence: 1, notes: "" })).toBe(false);
  });

  it("keeps shadow evaluations non-authoritative", () => {
    const production = { provider: "gemini" };
    const shadow = { provider: "openrouter" };
    expect(createShadowEvaluation(production, shadow)).toEqual({
      productionDecision: production, shadowDecision: shadow, productionChanged: false, shadowLabel: "non_authoritative",
    });
  });

  it("redacts telemetry secrets and bounds diagnostic detail", () => {
    const telemetry = redactRoutingTelemetry({
      event: "route_failed", provider: "gemini", model: "gemini-3.5-flash-lite", policyVersion: "v1",
      reasonCode: "timeout", durationMs: 1_000, requestId: "req-1", occurredAt: "2026-12-06T00:00:00Z",
    });
    expect(telemetry).toMatchObject({ event: "route_failed", provider: "gemini", policyVersion: "v1" });
    expect(() => redactRoutingTelemetry({
      event: "route_failed", policyVersion: "v1", requestId: "req-1", occurredAt: "2026-12-06T00:00:00Z", api_key: "secret",
    })).toThrow("routing_telemetry_secret_field");
    expect(boundedDiagnostic("provider_timeout", "Bearer very-secret-token")).toMatchObject({ detail: "[REDACTED]" });
  });

  it("rejects invalid telemetry and unbounded diagnostics", () => {
    expect(() => redactRoutingTelemetry({ event: "unknown" })).toThrow("routing_telemetry_invalid");
    expect(() => boundedDiagnostic("BAD CODE", "detail")).toThrow("diagnostic_invalid");
  });

  it("exposes a sorted, secret-free provider/model inventory", () => {
    expect(providerInventory(DEFAULT_PROVIDER_CATALOG)).toEqual([
      { provider: "gemini", models: [{ id: "gemini-3.5-flash-lite", lifecycle: "default", capabilities: ["chat", "tool_calling"] }] },
      { provider: "xai", models: [{ id: "grok-4.7", lifecycle: "default", capabilities: ["chat"] }] },
      { provider: "openrouter", models: [{ id: "openrouter/free", lifecycle: "default", capabilities: ["chat"] }] },
    ]);
  });

  it("detects credential-slot configuration drift without revealing values", () => {
    expect(detectProviderConfigDrift(["GEMINI_API_KEY", "OPEN_ROUTER_KEY"], ["GEMINI_API_KEY", "GROK_API_KEY"]))
      .toEqual({ missing: ["OPEN_ROUTER_KEY"], unexpected: ["GROK_API_KEY"] });
  });

  it("validates routing decisions and model retirement metadata", () => {
    expect(validateRoutingDecision({
      policyVersion: "v1", selectedProvider: "openrouter", selectedModel: "openrouter/free", reason: "fallback_route",
      fallbackFrom: { provider: "gemini", model: "gemini-3.5-flash-lite", failure: "timeout" },
    })).toBe(true);
    expect(isModelRetired({ id: "old", provider: "gemini", capabilities: ["chat"], lifecycle: "deprecated" })).toBe(true);
  });

  it("summarizes provider health states without mixing providers", () => {
    expect(summarizeProviderHealth([
      { provider: "gemini", state: "healthy" }, { provider: "gemini", state: "cooldown" },
      { provider: "xai", state: "disabled" },
    ])).toMatchObject({
      gemini: { healthy: 1, cooldown: 1 }, xai: { disabled: 1 }, openrouter: { healthy: 0 },
    });
  });
});
