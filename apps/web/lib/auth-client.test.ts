import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  moduleLoaded: false,
  createAuthClient: vi.fn(),
}));

vi.mock("@neon/auth", () => {
  mocks.moduleLoaded = true;
  return { createAuthClient: mocks.createAuthClient };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("browser-only Neon Auth initialization", () => {
  it("does not load the Neon Auth SDK while importing during SSR", async () => {
    vi.resetModules();
    const { getApiToken } = await import("./auth-client");

    expect(mocks.moduleLoaded).toBe(false);
    await expect(getApiToken()).resolves.toBeUndefined();
    expect(mocks.moduleLoaded).toBe(false);
    expect(mocks.createAuthClient).not.toHaveBeenCalled();
  });
});

describe("Mantu same-origin sign out", () => {
  it("posts to the auth proxy and confirms the server session is gone", async () => {
    vi.stubGlobal("window", {
      location: { origin: "https://mantu.test", search: "", pathname: "/" },
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), {
        status: 200, headers: { "content-type": "application/json" },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify(null), {
        status: 200, headers: { "content-type": "application/json" },
      }));
    vi.stubGlobal("fetch", fetchMock);

    const { signOutFromMantu } = await import("./auth-client");
    await expect(signOutFromMantu()).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/auth/sign-out");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: "POST",
      credentials: "include",
      cache: "no-store",
      body: "{}",
    });
    expect(fetchMock.mock.calls[1][0]).toBe("/api/auth/get-session");
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      method: "GET",
      credentials: "include",
      cache: "no-store",
    });
  });

  it("does not report success while the server still recognizes the session", async () => {
    vi.stubGlobal("window", {
      location: { origin: "https://mantu.test", search: "", pathname: "/" },
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        session: { id: "still-active" },
        user: { id: "user-1" },
      }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { signOutFromMantu } = await import("./auth-client");
    await expect(signOutFromMantu()).rejects.toThrow("server still recognizes this session");
  });

  it("surfaces an unsuccessful sign-out response", async () => {
    vi.stubGlobal("window", {
      location: { origin: "https://mantu.test", search: "", pathname: "/" },
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(
      JSON.stringify({ error: { message: "Session could not be revoked" } }),
      { status: 500, headers: { "content-type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    const { signOutFromMantu } = await import("./auth-client");
    await expect(signOutFromMantu()).rejects.toThrow("Session could not be revoked");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
