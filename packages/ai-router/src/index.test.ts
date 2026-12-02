import { describe, expect, it, vi, afterEach } from "vitest";
import { chat, providerStatus } from "./index";

afterEach(() => vi.unstubAllGlobals());

describe("AI provider router", () => {
  it("reports configured keys without exposing values", () => {
    expect(providerStatus({ GEMINI_API_KEY: "secret", GROQ_API_KEY: "secret2" })).toEqual({
      gemini: 1, xai: 0, groq: 1, openrouter: 0,
    });
  });

  it("keeps manual provider selection strict", async () => {
    await expect(chat({ GROQ_API_KEY: "configured" }, {
      provider: "gemini", messages: [{ role: "user", content: "hello" }],
    })).rejects.toThrow(/No configured API key for gemini/);
  });

  it("falls back to the next configured provider after an HTTP error", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        status: 200, headers: { "content-type": "application/json" },
      }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ GROK_API_KEY: "xai-key", GROQ_API_KEY: "groq-key" }, {
      messages: [{ role: "user", content: "hello" }],
    });
    expect(result.provider).toBe("groq");
    expect(result.fallback_count).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("uses Gemini's API key header and generateContent endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ candidates: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await chat({ GEMINI_API_KEY: "gemini-key" }, {
      provider: "gemini", messages: [{ role: "user", content: "hello" }],
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain(":generateContent");
    expect((init as RequestInit).headers).toMatchObject({ "x-goog-api-key": "gemini-key" });
  });
});
