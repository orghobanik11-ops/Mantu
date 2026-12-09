import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as listDeadLetters } from "./route";
import { POST as retryDeadLetter } from "./[id]/retry/route";

const taskId = "77777777-7777-4777-8777-777777777777";

describe("dead-letter web proxy routes", () => {
  const originalApi = process.env.MANTU_API_URL;

  beforeEach(() => {
    process.env.MANTU_API_URL = "https://mantu-api.test";
  });

  afterEach(() => {
    if (originalApi === undefined) delete process.env.MANTU_API_URL;
    else process.env.MANTU_API_URL = originalApi;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fails closed when the API origin is not configured", async () => {
    delete process.env.MANTU_API_URL;
    const response = await listDeadLetters(new Request("https://mantu.test/api/dead-letters"));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "api_not_configured" });
  });

  it("requires a bearer session before listing owner-scoped dead letters", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await listDeadLetters(new Request("https://mantu.test/api/dead-letters"));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards the bearer token without caching and preserves the API response", async () => {
    const body = JSON.stringify({ dead_letters: [{ task_id: taskId }] });
    const fetchMock = vi.fn().mockResolvedValue(new Response(body, {
      status: 200, headers: { "content-type": "application/json; charset=utf-8" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const response = await listDeadLetters(new Request("https://mantu.test/api/dead-letters", {
      headers: { authorization: "Bearer owner-session" },
    }));
    expect(fetchMock).toHaveBeenCalledWith(new URL("/dead-letters", "https://mantu-api.test"), {
      method: "GET",
      headers: { authorization: "Bearer owner-session" },
      cache: "no-store",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.text()).toBe(body);
  });

  it("requires a bearer session before retrying a dead-letter task", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await retryDeadLetter(new Request(`https://mantu.test/api/dead-letters/${taskId}/retry`, {
      method: "POST",
    }), { params: Promise.resolve({ id: taskId }) });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects malformed task IDs before forwarding a retry", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await retryDeadLetter(new Request("https://mantu.test/api/dead-letters/not-a-uuid/retry", {
      method: "POST", headers: { authorization: "Bearer owner-session" },
    }), { params: Promise.resolve({ id: "not-a-uuid" }) });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_dead_letter_id" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards authenticated retry requests to the exact task route", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ retried: true }), {
      status: 200, headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const response = await retryDeadLetter(new Request(`https://mantu.test/api/dead-letters/${taskId}/retry`, {
      method: "POST", headers: { authorization: "Bearer owner-session" },
    }), { params: Promise.resolve({ id: taskId }) });
    expect(fetchMock).toHaveBeenCalledWith(new URL(`/dead-letters/${taskId}/retry`, "https://mantu-api.test"), {
      method: "POST",
      headers: { authorization: "Bearer owner-session" },
      cache: "no-store",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ retried: true });
  });
});
