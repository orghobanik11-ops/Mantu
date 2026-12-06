import { describe, expect, it } from "vitest";
import {
  admitRoutingUsage, classifyProviderFailure, cooldownWithJitter, createBudgetAuditMetadata, createInMemoryAdmissionGate, createModelCircuitKey,
  createRoutingUsageIdempotencyKey, validateRoutingBudget,
} from "./routing-budget";

describe("routing budgets and provider health policy", () => {
  const budget = { maxAttempts: 4, maxWallTimeMs: 20_000, maxInputTokens: 10_000, maxOutputTokens: 2_000, maxCostUsd: 0.25 };

  it("validates bounded budgets and rejects unsafe limits", () => {
    expect(validateRoutingBudget(budget)).toBe(true);
    expect(validateRoutingBudget({ ...budget, maxAttempts: 0 })).toBe(false);
    expect(validateRoutingBudget({ ...budget, maxWallTimeMs: 999_999 })).toBe(false);
    expect(validateRoutingBudget({ ...budget, maxCostUsd: -1 })).toBe(false);
  });

  it("admits within-budget usage and blocks attempts, time, tokens and reported cost over budget", () => {
    expect(admitRoutingUsage(budget, { inputTokens: 500, outputTokens: 100, reportedCostUsd: 0.1 })).toMatchObject({ admitted: true });
    expect(admitRoutingUsage(budget, {}, 5)).toMatchObject({ admitted: false, reason: "attempt_budget_invalid" });
    expect(admitRoutingUsage(budget, {}, 1, 20_001)).toMatchObject({ admitted: false, reason: "wall_time_budget_invalid" });
    expect(admitRoutingUsage(budget, { inputTokens: 10_001 })).toMatchObject({ reason: "input_token_budget_exceeded" });
    expect(admitRoutingUsage(budget, { outputTokens: 2_001 })).toMatchObject({ reason: "output_token_budget_exceeded" });
    expect(admitRoutingUsage(budget, { reportedCostUsd: 0.26 })).toMatchObject({ reason: "cost_budget_exceeded" });
  });

  it("does not estimate missing provider cost from token usage", () => {
    expect(admitRoutingUsage(budget, { inputTokens: 100_000, outputTokens: 100_000 })).toMatchObject({ admitted: true });
  });

  it("rejects malformed usage counters and idempotency identities", () => {
    expect(admitRoutingUsage(budget, { inputTokens: -1 })).toMatchObject({ reason: "usage_metadata_invalid" });
    expect(() => createRoutingUsageIdempotencyKey("run:bad", "request")).toThrow("routing_usage_identity_invalid");
    expect(createRoutingUsageIdempotencyKey("run-1", "req-1")).toBe("run-1:req-1");
  });

  it("classifies provider failures without conflating quota, rate limit and credentials", () => {
    expect(classifyProviderFailure(401)).toBe("invalid_credentials");
    expect(classifyProviderFailure(402)).toBe("quota_exhausted");
    expect(classifyProviderFailure(429)).toBe("rate_limited");
    expect(classifyProviderFailure(null, true)).toBe("timeout");
    expect(classifyProviderFailure(503)).toBe("provider_unavailable");
    expect(classifyProviderFailure(400)).toBe("invalid_request");
  });

  it("keys circuit state by provider and model rather than API-key slot", () => {
    expect(createModelCircuitKey("gemini", "Gemini-Flash")).toBe("model-circuit:gemini:gemini-flash");
    expect(() => createModelCircuitKey("gemini", "bad model")).toThrow("model_circuit_identity_invalid");
  });

  it("applies bounded injectable cooldown jitter deterministically", () => {
    expect(cooldownWithJitter(1_000, () => 0, 0.2)).toBe(800);
    expect(cooldownWithJitter(1_000, () => 0.5, 0.2)).toBe(1_000);
    expect(cooldownWithJitter(1_000, () => 0.999, 0.2)).toBe(1_200);
    expect(() => cooldownWithJitter(1_000, () => 1)).toThrow("cooldown_random_invalid");
  });
  it("enforces per-isolate concurrency and idempotent release", () => {
    const gate = createInMemoryAdmissionGate();
    const releaseA = gate.tryAcquire("gemini:model-a", 1);
    expect(releaseA).toBeTypeOf("function");
    expect(gate.tryAcquire("gemini:model-a", 1)).toBeNull();
    expect(gate.current("gemini:model-a")).toBe(1);
    releaseA?.();
    releaseA?.();
    expect(gate.current("gemini:model-a")).toBe(0);
    expect(gate.tryAcquire("gemini:model-a", 1)).toBeTypeOf("function");
  });

  it("rejects malformed admission limits", () => {
    const gate = createInMemoryAdmissionGate();
    expect(() => gate.tryAcquire("bad key", 1)).toThrow("provider_admission_input_invalid");
    expect(() => gate.tryAcquire("gemini:model-a", 0)).toThrow("provider_admission_input_invalid");
  });

  it("creates secret-free budget audit metadata and preserves unknown cost", () => {
    const audit = createBudgetAuditMetadata("req-1", "policy-1", budget,
      { inputTokens: 12, outputTokens: 7, reportedCostUsd: null },
      { admitted: true, reason: "admitted" });
    expect(audit).toMatchObject({
      requestId: "req-1", policyVersion: "policy-1", inputTokens: 12, outputTokens: 7,
      reportedCostUsd: null, costKnown: false, admission: "admitted",
    });
    expect(JSON.stringify(audit)).not.toMatch(/api[_-]?key|secret|token_value/i);
  });

});
