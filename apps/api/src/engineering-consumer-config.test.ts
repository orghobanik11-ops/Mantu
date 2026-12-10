import { describe, expect, it } from "vitest";
import { isEngineeringConsumerConfigured } from "./engineering-consumer-config.js";

const ready = {
  ENGINEERING_CONSUMER_ENABLED: "true",
  ENGINEERING_QUEUE_CONSUMER_CONFIGURED: "true",
  ENGINEERING_QUEUE: { send: async () => undefined },
  LEARNING_DATABASE_URL: "postgres://staging",
  NEON_FILES_FUNCTION_URL: "https://files.example/",
  ENGINEERING_EVIDENCE_SERVICE_TOKEN: "x".repeat(40),
  ENGINEERING_RUNNER_ATTESTATION_PRIVATE_KEY: "private-key",
  ENGINEERING_RUNNER_ATTESTATION_PUBLIC_KEY: "public-key",
  ENGINEERING_UPLOAD_HMAC_SECRET: "y".repeat(40),
  GITHUB_APP_ID: "123",
  GITHUB_APP_INSTALLATION_ID: "456",
  GITHUB_APP_PRIVATE_KEY: "github-app-private-key",
  GEMINI_API_KEY1: "gemini-numbered-key",
  OPEN_ROUTER_KEY1: "openrouter-numbered-key",
};

describe("engineering consumer runtime configuration", () => {
  it("accepts numbered provider secrets used by the deployed Cloudflare Workers", () => {
    expect(isEngineeringConsumerConfigured(ready)).toBe(true);
  });

  it("accepts unsuffixed provider key aliases too", () => {
    const env = { ...ready, GEMINI_API_KEY: "gemini", OPENROUTER_API_KEY: "openrouter" };
    delete (env as Record<string, unknown>).GEMINI_API_KEY1;
    delete (env as Record<string, unknown>).OPEN_ROUTER_KEY1;
    expect(isEngineeringConsumerConfigured(env)).toBe(true);
  });

  it("accepts the exact legacy staging Worker secret names", () => {
    const env = { ...ready, Gemini_Api_Key: "staging-gemini", OpenRouter_Api_Key: "staging-openrouter" };
    delete (env as Record<string, unknown>).GEMINI_API_KEY1;
    delete (env as Record<string, unknown>).OPEN_ROUTER_KEY1;
    expect(isEngineeringConsumerConfigured(env)).toBe(true);
  });

  it("fails closed when either independent reviewer provider is missing", () => {
    const noGemini = { ...ready };
    delete (noGemini as Record<string, unknown>).GEMINI_API_KEY1;
    expect(isEngineeringConsumerConfigured(noGemini)).toBe(false);

    const noOpenRouter = { ...ready };
    delete (noOpenRouter as Record<string, unknown>).OPEN_ROUTER_KEY1;
    expect(isEngineeringConsumerConfigured(noOpenRouter)).toBe(false);
  });

  it("fails closed when GitHub App identifiers are missing or malformed", () => {
    expect(isEngineeringConsumerConfigured({ ...ready, GITHUB_APP_ID: "" })).toBe(false);
    expect(isEngineeringConsumerConfigured({ ...ready, GITHUB_APP_ID: "abc" })).toBe(false);
    expect(isEngineeringConsumerConfigured({ ...ready, GITHUB_APP_INSTALLATION_ID: "0" })).toBe(false);
    expect(isEngineeringConsumerConfigured({ ...ready, GITHUB_APP_INSTALLATION_ID: "1.5" })).toBe(false);
    expect(isEngineeringConsumerConfigured({ ...ready, GITHUB_APP_INSTALLATION_ID: "99999999999999999999" })).toBe(false);
  });

  it("fails closed for missing infrastructure secrets, short secrets, or disabled flags", () => {
    expect(isEngineeringConsumerConfigured({ ...ready, ENGINEERING_CONSUMER_ENABLED: "false" })).toBe(false);
    expect(isEngineeringConsumerConfigured({ ...ready, ENGINEERING_QUEUE_CONSUMER_CONFIGURED: "false" })).toBe(false);
    expect(isEngineeringConsumerConfigured({ ...ready, ENGINEERING_EVIDENCE_SERVICE_TOKEN: "short" })).toBe(false);
    expect(isEngineeringConsumerConfigured({ ...ready, GITHUB_APP_PRIVATE_KEY: "" })).toBe(false);
    expect(isEngineeringConsumerConfigured({ ...ready, ENGINEERING_QUEUE: undefined })).toBe(false);
  });
});
