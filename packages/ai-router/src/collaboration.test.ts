import { afterEach, describe, expect, it, vi } from "vitest";
import { runMultiProviderCollaboration } from "./collaboration";

afterEach(() => vi.unstubAllGlobals());

describe("multi-provider development collaboration", () => {
  it("runs independent specialists and returns a separate reviewer synthesis", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Gemini implementation plan" }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "OpenRouter security review" } }], usage: { prompt_tokens: 20, completion_tokens: 10, cost: 0.001 } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "Independent review: add tests" } }], usage: { prompt_tokens: 30, completion_tokens: 15, cost: 0.002 } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await runMultiProviderCollaboration({
      GEMINI_API_KEY1: "gemini-test",
      OPEN_ROUTER_KEY1: "openrouter-test",
    }, {
      task: "Design a safe provider failover improvement",
      roles: [
        { id: "architect", provider: "gemini", instruction: "Assess architecture and implementation." },
        { id: "security", provider: "openrouter", instruction: "Assess security and failure modes." },
      ],
    });
    expect(result.status).toBe("completed");
    expect(result.agents).toHaveLength(2);
    expect(result.review.status).toBe("completed");
    expect(result.synthesis).toBe("Independent review: add tests");
    expect(result.agents[0].usage).toEqual({ inputTokens: 10, outputTokens: 5, costUsd: null });
    expect(result.agents[1].usage).toEqual({ inputTokens: 20, outputTokens: 10, costUsd: 0.001 });
    expect(result.review.usage).toEqual({ inputTokens: 30, outputTokens: 15, costUsd: 0.002 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(result)).not.toContain("gemini-test");
  });

  it("rejects more than three parallel specialist roles", async () => {
    await expect(runMultiProviderCollaboration({}, {
      task: "test",
      roles: [
        { id: "one", provider: "gemini", instruction: "one" },
        { id: "two", provider: "openrouter", instruction: "two" },
        { id: "three", provider: "gemini", instruction: "three" },
        { id: "four", provider: "openrouter", instruction: "four" },
      ],
    })).rejects.toThrow("collaboration_requires_two_or_three_roles");
  });

  it("does not expose xAI when it has not been explicitly enabled", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await runMultiProviderCollaboration({ GEMINI_API_KEY1: "g" }, {
      task: "test",
      roles: [
        { id: "research", provider: "gemini", instruction: "research" },
        { id: "xai-review", provider: "xai", instruction: "review" },
      ],
      reviewerProvider: "gemini",
    });
    expect(result.agents.find(agent => agent.id === "xai-review")?.status).toBe("failed");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("uses Grok when the owner has explicitly enabled xAI", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "Gemini architecture findings" } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "Grok independent implementation findings" } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "Reviewer synthesis including Grok findings" } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await runMultiProviderCollaboration({
      GEMINI_API_KEY1: "gemini-test",
      GROK_API_KEY1: "grok-test",
      OPEN_ROUTER_KEY1: "openrouter-test",
      XAI_API_ENABLED: "true",
    }, {
      task: "Review a bounded Mantu provider-routing change",
      roles: [
        { id: "architect", provider: "gemini", instruction: "Assess architecture." },
        { id: "independent-review", provider: "xai", instruction: "Find implementation risks." },
      ],
      reviewerProvider: "openrouter",
    });
    expect(result.status).toBe("completed");
    expect(result.agents.find(agent => agent.provider === "xai")?.status).toBe("completed");
    expect(result.agents.find(agent => agent.provider === "xai")?.content).toContain("Grok independent");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(result)).not.toContain("grok-test");
  });

});
