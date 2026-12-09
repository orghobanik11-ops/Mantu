import { afterEach, describe, expect, it, vi } from "vitest";
import { chat, providerStatus, verifyProviderKeys, resetProviderCooldownCache } from "./index";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); resetProviderCooldownCache(); });

describe("Mantu eleven-key provider routing", () => {
  const elevenKeys = {
    GEMINI_API_KEY1: "g1", GEMINI_API_KEY2: "g2", GEMINI_API_KEY3: "g3", GEMINI_API_KEY4: "g4",
    Grok_API_KEY1: "x1", GROK_API_KEY2: "x2", GROK_API_KEY3: "x3", GROK_API_KEY4: "x4", GROK_API_KEY5: "x5",
    OPEN_ROUTER_KEY1: "o1", OPEN_ROUTER_KEY2: "o2",
  };
  it("detects all eleven keys and never exposes values", () => {
    expect(providerStatus(elevenKeys)).toMatchObject({ gemini: 4, xai: 5, openrouter: 2, total: 11, active_total: 6, xai_enabled: false });
    expect(JSON.stringify(providerStatus(elevenKeys))).not.toContain('"g1"');
  });
  it("does not call the potentially billable xAI API without explicit opt-in", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(chat({ Grok_API_KEY1: "x1" }, {
      provider: "xai", messages: [{ role: "user", content: "hi" }],
    })).rejects.toThrow(/disabled to prevent unexpected paid usage/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(providerStatus({ Grok_API_KEY1: "x1" })).toMatchObject({ xai: 1, xai_enabled: false, total: 1 });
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
    const result = await chat({ GEMINI_API_KEY1: "g1", Grok_API_KEY1: "x1", XAI_API_ENABLED: "true" }, { messages: [{ role: "user", content: "hi" }] });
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
  it("allows a bounded 25-second attempt for slower free-tier endpoints", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      choices: [{ message: { content: "free-tier response" } }],
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ OPEN_ROUTER_KEY1: "free-tier-key" }, {
      messages: [{ role: "user", content: "hi" }],
    });
    expect(result.content).toBe("free-tier response");
    expect(timeoutSpy).toHaveBeenCalledWith(25_000);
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
    const store = new Map<string, string>();
    const put = vi.fn(async (key: string, value: string) => { store.set(key, value); });
    const get = vi.fn(async (key: string) => store.get(key) ?? null);
    const del = vi.fn(async (key: string) => { store.delete(key); });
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
    await vi.resetModules();
    const freshRouter = await import("./index");
    await expect(freshRouter.chat({ GEMINI_API_KEY1: "kv-first", KEY_HEALTH: kv }, {
      provider: "gemini", messages: [{ role: "user", content: "second isolate" }],
    })).rejects.toThrow(/temporarily cooling down/);
    expect(get).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("cools down exhausted xAI API credits and does not hammer the same key", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response("payment required", { status: 402 }));
    vi.stubGlobal("fetch", fetchMock);
    const env = { Grok_API_KEY1: "billing-xai", XAI_API_ENABLED: "true" };
    await expect(chat(env, { messages: [{ role: "user", content: "hi" }] }))
      .rejects.toThrow(/retry_after_ms=3600000.*billing_or_quota_exhausted/);
    await expect(chat(env, { messages: [{ role: "user", content: "hi" }] }))
      .rejects.toThrow(/temporarily cooling down/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("returns provider request IDs and only provider-reported cost metadata", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      id: "req_usage_123",
      model: "openrouter/test-model",
      choices: [{ message: { content: "metered response" } }],
      usage: { prompt_tokens: 12, completion_tokens: 7, cost: 0.00042 },
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ OPEN_ROUTER_KEY1: "usage-key" }, {
      messages: [{ role: "user", content: "meter this" }],
    });
    expect(result.request_id).toBe("req_usage_123");
    expect(result.usage).toMatchObject({ input_tokens: 12, output_tokens: 7, cost_usd: 0.00042 });
  });

  it("does not invent a provider cost when the response omits billing metadata", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: "Gemini response" }] } }],
      usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4 },
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ GEMINI_API_KEY1: "usage-key" }, {
      provider: "gemini", messages: [{ role: "user", content: "meter this" }],
    });
    expect(result.request_id).toBeTruthy();
    expect(result.usage).toMatchObject({ input_tokens: 9, output_tokens: 4, cost_usd: null });
  });

  it("keeps null billing metadata unknown and normalizes invalid token counters", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      id: "req_null_cost",
      choices: [{ message: { content: "response" } }],
      usage: { prompt_tokens: -3, completion_tokens: "not-a-number", cost: null },
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ OPEN_ROUTER_KEY1: "usage-key" }, {
      messages: [{ role: "user", content: "meter this" }],
    });
    expect(result.usage).toEqual({ input_tokens: 0, output_tokens: 0, cost_usd: null });
  });

  it("uses the provider request header when a response body has no request ID", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: "Gemini response" }] } }],
      usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 3 },
    }), { status: 200, headers: { "x-goog-request-id": "google-request-456" } }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ GEMINI_API_KEY1: "usage-key" }, {
      provider: "gemini", messages: [{ role: "user", content: "meter this" }],
    });
    expect(result.request_id).toBe("google-request-456");
  });

  it("does not leak key values from provider diagnostics", async () => {
    const fetchMock = vi.fn(async (url: string | URL) => new Response(null, { status: String(url).includes("api.x.ai") ? 402 : 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await verifyProviderKeys(elevenKeys);
    expect(result).toHaveLength(11);
    expect(result.find(item => item.provider === "xai")?.status).toBe("billing_or_quota");
    expect(JSON.stringify(result)).not.toContain('"g1"');
    expect(JSON.stringify(result)).not.toContain('"x1"');
  });
});

describe("cross-provider tool calling", () => {
  const tools = [{
    name: "memory.search", description: "Search the authenticated owner memory store",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
  }];

  it("parses OpenAI-compatible function calls and serializes tool history", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      id: "tool-call-request",
      choices: [{ message: { content: null, tool_calls: [{ id: "call-memory-1", type: "function", function: { name: "mantu_memory_search", arguments: '{"query":"photosynthesis"}' } }] } }],
      usage: { prompt_tokens: 15, completion_tokens: 4 },
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ OPEN_ROUTER_KEY1: "tool-test-key" }, {
      messages: [{ role: "system", content: "Use tools safely" }, { role: "user", content: "Find my notes" }], tools,
    });
    expect(result.tool_calls).toEqual([{ id: "call-memory-1", name: "memory.search", arguments: { query: "photosynthesis" } }]);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.tools[0].function.name).toBe("mantu_memory_search");
    expect(body.tool_choice).toBe("auto");

    const followupFetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      choices: [{ message: { content: "Found two notes." } }],
      usage: { prompt_tokens: 20, completion_tokens: 6 },
    }), { status: 200 }));
    vi.stubGlobal("fetch", followupFetch);
    await chat({ OPEN_ROUTER_KEY1: "tool-test-key" }, {
      messages: [
        { role: "system", content: "Use tools safely" },
        { role: "user", content: "Find my notes" },
        { role: "assistant", content: "", tool_calls: result.tool_calls, provider_message: { parts: [{ functionCall: { name: "mantu_memory_search", args: { query: "photosynthesis" } }, thoughtSignature: "gemini-signature-must-not-leak" }] } },
        { role: "tool", tool_call_id: "call-memory-1", name: "memory.search", content: '{"matches":[]}' },
      ], tools,
    });
    const followupBody = JSON.parse(followupFetch.mock.calls[0][1].body as string);
    expect(followupBody.messages[2].tool_calls[0].function.arguments).toBe('{"query":"photosynthesis"}');
    expect(followupBody.messages[3]).toMatchObject({ role: "tool", tool_call_id: "call-memory-1", name: "mantu_memory_search" });
    expect(followupBody.messages[2]).not.toHaveProperty("provider_message");
  });

  it("groups all parallel Gemini function responses in one matching user turn", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: "Both searches completed." }] } }],
      usageMetadata: { promptTokenCount: 14, candidatesTokenCount: 6 },
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await chat({ GEMINI_API_KEY1: "gemini-tool-key" }, {
      provider: "gemini",
      messages: [
        { role: "user", content: "Search two topics" },
        {
          role: "assistant", content: "",
          tool_calls: [
            { id: "gem-call-1", name: "memory.search", arguments: { query: "biology" } },
            { id: "gem-call-2", name: "memory.search", arguments: { query: "chemistry" } },
          ],
          provider_message: { parts: [
            { functionCall: { name: "mantu_memory_search", args: { query: "biology" } }, thoughtSignature: "sig-a" },
            { functionCall: { name: "mantu_memory_search", args: { query: "chemistry" } }, thoughtSignature: "sig-b" },
          ] },
        },
        { role: "tool", tool_call_id: "gem-call-1", name: "memory.search", content: '{"matches":[{"topic":"biology"}]}' },
        { role: "tool", tool_call_id: "gem-call-2", name: "memory.search", content: '{"matches":[{"topic":"chemistry"}]}' },
      ],
      tools,
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.contents[1].parts).toHaveLength(2);
    expect(body.contents[2]).toMatchObject({ role: "user" });
    expect(body.contents[2].parts).toHaveLength(2);
    expect(body.contents[2].parts.map((part: any) => part.functionResponse.name)).toEqual(["mantu_memory_search", "mantu_memory_search"]);
  });

  it("parses Gemini function calls and sends function declarations", async () => {
    const geminiMessage = { role: "model", parts: [{ functionCall: { name: "mantu_memory_search", args: { query: "biology" } }, thoughtSignature: "preserve-this-signature" }] };
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      candidates: [{ content: geminiMessage }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 },
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({ GEMINI_API_KEY1: "gemini-tool-key" }, {
      provider: "gemini", messages: [{ role: "user", content: "Search memory" }], tools,
    });
    expect(result.tool_calls[0]).toMatchObject({ name: "memory.search", arguments: { query: "biology" } });
    expect(result.provider_message).toEqual(geminiMessage);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.tools[0].functionDeclarations[0].name).toBe("mantu_memory_search");

    const followupFetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: "Found the biology note." }] } }],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5 },
    }), { status: 200 }));
    vi.stubGlobal("fetch", followupFetch);
    await chat({ GEMINI_API_KEY1: "gemini-tool-key" }, {
      provider: "gemini",
      messages: [
        { role: "user", content: "Search memory" },
        { role: "assistant", content: "", tool_calls: result.tool_calls, provider_message: result.provider_message! },
        { role: "tool", tool_call_id: result.tool_calls[0].id, name: "memory.search", content: '{"matches":[]}' },
      ],
      tools,
    });
    const followupBody = JSON.parse(followupFetch.mock.calls[0][1].body as string);
    expect(followupBody.contents[1]).toEqual(geminiMessage);
    expect(followupBody.contents[2].parts[0].functionResponse.name).toBe("mantu_memory_search");
  });
});

describe("runtime request admission", () => {
  it("rejects malformed requests before any provider request is sent", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(chat({ GEMINI_API_KEY1: "test-key" }, {
      messages: [{ role: "system", content: "system only" }],
    })).rejects.toThrow("model_user_message_required");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects excessive message payloads before provider routing", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(chat({ GEMINI_API_KEY1: "test-key" }, {
      messages: [{ role: "user", content: "x".repeat(32_001) }],
    })).rejects.toThrow("model_message_invalid");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("provider outage fallback integration", () => {
  it("falls back after a provider outage and retains request usage metadata", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("temporarily unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: "fallback-req-1",
        model: "openrouter/free",
        choices: [{ message: { content: "fallback response" } }],
        usage: { prompt_tokens: 21, completion_tokens: 13 },
      }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await chat({
      GEMINI_API_KEY1: "gemini-test-key",
      OPEN_ROUTER_KEY1: "openrouter-test-key",
    }, { messages: [{ role: "user", content: "run fallback test" }] });
    expect(result).toMatchObject({
      provider: "openrouter", content: "fallback response", request_id: "fallback-req-1",
      fallback_count: 1, usage: { input_tokens: 21, output_tokens: 13, cost_usd: null },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});


describe("Gemini function schema compatibility and provider diagnostics", () => {
  it("strips JSON-Schema-only constraints from Gemini function declarations", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: "ready" }] } }],
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await chat({ GEMINI_API_KEY1: "gemini-schema-key" }, {
      provider: "gemini",
      messages: [{ role: "user", content: "Use the tool schema" }],
      tools: [{
        name: "workflow.handoff",
        description: "Delegate a task",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string", minLength: 5, maxLength: 4000, pattern: "safe" },
            context: { type: "object", properties: { note: { type: "string", maxLength: 100 } }, additionalProperties: false },
            evidence_refs: { type: "array", items: { type: "string", minLength: 1 }, maxItems: 50, uniqueItems: true },
          },
          required: ["prompt"],
          additionalProperties: false,
        },
      }],
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    const schema = body.tools[0].functionDeclarations[0].parameters;
    expect(schema).toEqual({
      type: "object",
      properties: {
        prompt: { type: "string" },
        context: { type: "object", properties: { note: { type: "string" } } },
        evidence_refs: { type: "array", items: { type: "string" } },
      },
      required: ["prompt"],
    });
  });

  it("preserves a bounded safe provider error detail for diagnosing non-retryable requests", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      error: { message: "Invalid JSON payload received. Unknown name \"minLength\" at functionDeclarations[0].parameters.properties.prompt." },
    }), { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(chat({ GEMINI_API_KEY1: "diagnostic-key" }, {
      provider: "gemini",
      messages: [{ role: "user", content: "diagnose" }],
    })).rejects.toThrow(/request_or_model_not_supported:Invalid JSON payload received/);
  });
});
