import { afterEach, describe, expect, it, vi } from "vitest";
import { runMultiProviderCollaboration } from "./collaboration";

afterEach(() => vi.unstubAllGlobals());

describe("multi-provider development collaboration", () => {
  it("runs independent specialists and returns a separate reviewer synthesis", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Gemini implementation plan" }] } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "OpenRouter security review" } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "Independent review: add tests" } }] }), { status: 200 }));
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
});
