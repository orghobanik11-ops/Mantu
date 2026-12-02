import { afterEach, describe, expect, it, vi } from "vitest";
import { chat, providerStatus, verifyProviderKeys } from "./index";
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("Mantu eleven-key provider routing", () => {
  const elevenKeys = {
    GEMINI_API_KEY1: "g1", GEMINI_API_KEY2: "g2", GEMINI_API_KEY3: "g3", GEMINI_API_KEY4: "g4",
    Grok_API_KEY1: "x1", GROK_API_KEY2: "x2", GROK_API_KEY3: "x3", GROK_API_KEY4: "x4", GROK_API_KEY5: "x5",
    OPEN_ROUTER_KEY1: "o1", OPEN_ROUTER_KEY2: "o2",
  };
  it("detects all eleven keys and never exposes values", () => {
    expect(providerStatus(elevenKeys)).toMatchObject({ gemini: 4, xai: 5, openrouter: 2, total: 11 });
    expect(JSON.stringify(providerStatus(elevenKeys))).not.toContain('"g1"');
  });
  it("keeps manual provider selection strict", async () => {
    await expect(chat({ Grok_API_KEY1: "x1" }, { provider: "gemini", messages: [{ role: "user", content: "hi" }] }))
      .rejects.toThrow(/No configured API key for gemini/);
  });
  it("uses Grok keys automatically after Gemini keys are exhausted", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("rate limit", { status: 429, headers: { "retry-after": "30" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "Grok result" } }], model: "grok-test" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ GEMINI_API_KEY1: "g1", Grok_API_KEY1: "x1" }, { messages: [{ role: "user", content: "hi" }] });
    expect(result.provider).toBe("xai");
    expect(result.content).toBe("Grok result");
    expect(result.fallback_count).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("rotates to the next key after 429 and later allows the first key to recover", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("limited", { status: 429, headers: { "retry-after": "60" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "second key" }] } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "recovered first key" }] } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const env = { GEMINI_API_KEY1: "first", GEMINI_API_KEY2: "second" };
    const first = await chat(env, { provider: "gemini", messages: [{ role: "user", content: "hi" }] });
    expect(first.content).toBe("second key");
    await vi.advanceTimersByTimeAsync(61_000);
    const second = await chat(env, { provider: "gemini", messages: [{ role: "user", content: "hi" }] });
    expect(second.content).toBe("recovered first key");
  });
  it("moves past unauthorized credentials and preserves safe failure metadata", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ GEMINI_API_KEY1: "secret-a", GEMINI_API_KEY2: "secret-b" }, {
      provider: "gemini", messages: [{ role: "user", content: "hi" }],
    });
    expect(result.content).toBe("ok");
    expect(result.failed_keys[0]).toMatchObject({ key_name: "GEMINI_API_KEY1", reason: "invalid_or_unauthorized_key" });
    expect(JSON.stringify(result)).not.toContain("secret-");
  });
  it("handles timeouts by moving to the next provider", async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("timeout"), { name: "TimeoutError" }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "OpenRouter result" } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ GEMINI_API_KEY1: "timeout-gemini", OPEN_ROUTER_KEY1: "timeout-openrouter" }, { messages: [{ role: "user", content: "hi" }] });
    expect(result.provider).toBe("openrouter");
    expect(result.content).toBe("OpenRouter result");
  });

  it("persists cooldowns in KV so another Worker isolate can respect them", async () => {
    const put = vi.fn(async () => {});
    const get = vi.fn(async () => null);
    const del = vi.fn(async () => {});
    const kv = { put, get, delete: del };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("limited", { status: 429, headers: { "retry-after": "45" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "backup" }] } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ GEMINI_API_KEY1: "kv-first", GEMINI_API_KEY2: "kv-second", KEY_HEALTH: kv }, {
      provider: "gemini", messages: [{ role: "user", content: "hi" }],
    });
    expect(result.content).toBe("backup");
    expect(put).toHaveBeenCalledWith(expect.stringContaining("provider-cooldown:"), expect.any(String), expect.objectContaining({ expirationTtl: 60 }));
  });
  it("treats exhausted xAI credits as a temporary provider failure and falls back", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("payment required", { status: 402 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "OpenRouter fallback" } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ Grok_API_KEY1: "billing-xai", OPEN_ROUTER_KEY1: "billing-openrouter" }, {
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result.provider).toBe("openrouter");
    expect(result.content).toBe("Gemini fallback");
    expect(result.failed_keys[0]).toMatchObject({ provider: "xai", reason: "billing_or_quota_exhausted", status: 402 });
  });

  it("does not leak key values from provider diagnostics", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await verifyProviderKeys(elevenKeys);
    expect(result).toHaveLength(11);
    expect(JSON.stringify(result)).not.toContain('"g1"');
    expect(JSON.stringify(result)).not.toContain('"x1"');
  });
});
