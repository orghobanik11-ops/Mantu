import { describe, expect, it, vi, afterEach } from "vitest";
import { chat, providerStatus, verifyProviderKeys } from "./index";

afterEach(() => vi.unstubAllGlobals());

describe("Mantu configured provider keys", () => {
  it("counts all eleven numbered provider keys without exposing values", () => {
    expect(providerStatus({
      GEMINI_API_KEY1: "g1", GEMINI_API_KEY2: "g2", GEMINI_API_KEY3: "g3", GEMINI_API_KEY4: "g4",
      Grok_API_KEY1: "x1", GROK_API_KEY2: "x2", GROK_API_KEY3: "x3", GROK_API_KEY4: "x4", GROK_API_KEY5: "x5",
      OPEN_ROUTER_KEY1: "o1", OPEN_ROUTER_KEY2: "o2",
    })).toEqual({ gemini: 4, xai: 5, xai_enabled: false, openrouter: 2 });
  });

  it("keeps manual provider selection strict", async () => {
    await expect(chat({ Grok_API_KEY1: "configured" }, {
      provider: "gemini", messages: [{ role: "user", content: "hello" }],
    })).rejects.toThrow(/No configured API key for gemini/);
  });


  it("does not call the paid xAI API unless explicitly enabled", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(chat({ Grok_API_KEY1: "xai-key" }, {
      provider: "xai", messages: [{ role: "user", content: "hello" }],
    })).rejects.toThrow(/xai_api_disabled_paid_provider/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back from Gemini to xAI after an HTTP error", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        status: 200, headers: { "content-type": "application/json" },
      }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ GEMINI_API_KEY1: "gemini-key", Grok_API_KEY1: "xai-key", ALLOW_PAID_XAI_API: "true" }, {
      messages: [{ role: "user", content: "hello" }],
    });
    expect(result.provider).toBe("xai");
    expect(result.fallback_count).toBe(1);
    expect(result.content).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rotates through multiple keys for the same provider", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ GEMINI_API_KEY1: "first", GEMINI_API_KEY2: "second" }, {
      provider: "gemini", messages: [{ role: "user", content: "hello" }],
    });
    expect(result.provider).toBe("gemini");
    expect(result.content).toBe("ok");
    expect(result.fallback_count).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("provider credential diagnostics", () => {
  it("checks numbered keys without returning their values", async () => {
    const fetchMock = vi.fn(async (url: string | URL) => new Response(null, {
      status: String(url).includes("api.x.ai") ? 401 : 200,
    }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await verifyProviderKeys({
      GEMINI_API_KEY1: "secret-gemini",
      Grok_API_KEY1: "secret-grok",
      OPEN_ROUTER_KEY1: "secret-openrouter",
      OPEN_ROUTER_KEY2: "secret-openrouter-2",
    });
    expect(result).toHaveLength(4);
    expect(result.find(item => item.provider === "xai")?.status).toBe("disabled_paid_provider");
    expect(JSON.stringify(result)).not.toContain("secret-");
    expect(result.filter(item => item.provider === "openrouter")).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
