import { describe, expect, it } from "vitest";
import {
  DEFAULT_PROVIDER_CATALOG, normalizeModelRequest, resolveCatalogModel, validateProviderCatalog,
} from "./provider-policy";

describe("provider catalog contracts", () => {
  it("ships a secret-free catalog for the configured providers and defaults", () => {
    expect(validateProviderCatalog(DEFAULT_PROVIDER_CATALOG)).toEqual({ valid: true, errors: [] });
    expect(JSON.stringify(DEFAULT_PROVIDER_CATALOG)).not.toMatch(/AIza|sk-[A-Za-z0-9]/);
  });

  it("rejects duplicate providers/models and unknown capabilities", () => {
    const catalog = structuredClone(DEFAULT_PROVIDER_CATALOG);
    catalog.models.push({ ...catalog.models[0], capabilities: ["chat", "not-real" as any] });
    catalog.providers.push({ ...catalog.providers[0] });
    expect(validateProviderCatalog(catalog).valid).toBe(false);
    expect(validateProviderCatalog(catalog).errors).toContain("provider_duplicate");
    expect(validateProviderCatalog(catalog).errors).toContain("model_descriptor_invalid");
  });

  it("rejects provider endpoint overrides and non-HTTPS endpoints", () => {
    const catalog = structuredClone(DEFAULT_PROVIDER_CATALOG);
    catalog.providers[0].endpoint = "https://attacker.example";
    expect(validateProviderCatalog(catalog).errors).toContain("provider_endpoint_not_allowed");
  });

  it("normalizes bounded user messages and preserves the policy version", () => {
    const request = normalizeModelRequest({
      provider: "gemini", model: "gemini-3.5-flash-lite",
      messages: [{ role: "system", content: "Be accurate." }, { role: "user", content: "Hello" }],
      temperature: 0.2, max_tokens: 128,
    }, { version: "policy-3", allowedProviders: ["gemini", "openrouter"] });
    expect(request).toMatchObject({ provider: "gemini", model: "gemini-3.5-flash-lite", policyVersion: "policy-3", max_tokens: 128 });
  });

  it("rejects missing user messages, malformed roles, controls and oversized input", () => {
    const policy = { version: "1" };
    expect(() => normalizeModelRequest({ messages: [{ role: "system", content: "only system" }] }, policy)).toThrow("model_user_message_required");
    expect(() => normalizeModelRequest({ messages: [{ role: "developer", content: "x" }] }, policy)).toThrow("model_message_invalid");
    expect(() => normalizeModelRequest({ messages: [{ role: "user", content: "x\u0000" }] }, policy)).toThrow("model_message_invalid");
    expect(() => normalizeModelRequest({ messages: [{ role: "user", content: "x".repeat(32_001) }] }, policy)).toThrow("model_message_invalid");
  });

  it("enforces provider allow/deny policy and never silently changes a manual provider", () => {
    expect(() => normalizeModelRequest({ provider: "xai", messages: [{ role: "user", content: "hi" }] }, {
      version: "1", allowedProviders: ["gemini"],
    })).toThrow("model_provider_not_allowed");
    expect(() => normalizeModelRequest({ provider: "gemini", messages: [{ role: "user", content: "hi" }] }, {
      version: "1", deniedProviders: ["gemini"],
    })).toThrow("model_provider_not_allowed");
  });

  it("rejects unsafe numeric settings and invalid policy limits", () => {
    const policy = { version: "1" };
    for (const temperature of [-0.1, 2.1, Number.NaN]) {
      expect(() => normalizeModelRequest({ temperature, messages: [{ role: "user", content: "hi" }] }, policy)).toThrow("model_temperature_invalid");
    }
    expect(() => normalizeModelRequest({ max_tokens: 40_000, messages: [{ role: "user", content: "hi" }] }, policy)).toThrow("model_output_limit_invalid");
    expect(() => normalizeModelRequest({ messages: [{ role: "user", content: "hi" }] }, { version: "1", maxMessages: 0 })).toThrow("model_policy_limits_invalid");
  });

  it("resolves only non-deprecated models matching provider, model and capabilities", () => {
    const request = normalizeModelRequest({
      provider: "gemini", model: "gemini-3.5-flash-lite", messages: [{ role: "user", content: "hi" }],
    }, { version: "1" });
    expect(resolveCatalogModel(DEFAULT_PROVIDER_CATALOG, request).provider).toBe("gemini");
    expect(() => resolveCatalogModel(DEFAULT_PROVIDER_CATALOG, { ...request, model: "unknown-model" })).toThrow("requested_model_unavailable_or_incompatible");
    expect(() => resolveCatalogModel(DEFAULT_PROVIDER_CATALOG, request, ["vision"])).toThrow("requested_model_unavailable_or_incompatible");
  });
  it("requires system instructions to precede conversation messages", () => {
    expect(() => normalizeModelRequest({
      messages: [{ role: "user", content: "hi" }, { role: "system", content: "late system" }],
    }, { version: "1" })).toThrow("model_message_order_invalid");
  });

});
