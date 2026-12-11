import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  moduleLoaded: false,
  createAuthClient: vi.fn(),
}));

vi.mock("@neon/auth", () => {
  mocks.moduleLoaded = true;
  return { createAuthClient: mocks.createAuthClient };
});

beforeEach(() => {
  vi.resetModules();
  mocks.createAuthClient.mockReset();
  mocks.moduleLoaded = false;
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

  it("does not replay an OAuth verifier while verifying sign-out", async () => {
    vi.stubGlobal("window", {
      location: { origin: "https://mantu.test", search: "?neon_auth_session_verifier=already-used", pathname: "/" },
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(null), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { signOutFromMantu } = await import("./auth-client");
    await expect(signOutFromMantu()).resolves.toBeUndefined();
    expect(mocks.createAuthClient).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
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

describe("Neon Auth API access token", () => {
  it("reads the JWT from the documented Neon Auth access_token field", async () => {
    vi.stubGlobal("window", {
      location: { origin: "https://mantu.test", search: "", pathname: "/" },
    });
    const getSession = vi.fn().mockResolvedValue({
      data: { session: { access_token: "test-jwt", userId: "user-1" }, user: { id: "user-1" } },
      error: null,
    });
    mocks.createAuthClient.mockReturnValue({ getSession });

    const { getApiToken } = await import("./auth-client");
    await expect(getApiToken()).resolves.toBe("test-jwt");
    expect(getSession).toHaveBeenCalledTimes(1);
    expect(mocks.createAuthClient).toHaveBeenCalledWith("https://mantu.test/api/auth");
  });

  it("returns no token when the SDK reports no active session", async () => {
    vi.stubGlobal("window", {
      location: { origin: "https://mantu.test", search: "", pathname: "/" },
    });
    mocks.createAuthClient.mockReturnValue({
      getSession: vi.fn().mockResolvedValue({ data: { session: null, user: null }, error: null }),
    });

    const { getApiToken } = await import("./auth-client");
    await expect(getApiToken()).resolves.toBeUndefined();
  });

  it("fails closed when a signed-in user has no API JWT", async () => {
    vi.stubGlobal("window", {
      location: { origin: "https://mantu.test", search: "", pathname: "/" },
    });
    mocks.createAuthClient.mockReturnValue({
      getSession: vi.fn().mockResolvedValue({
        data: { session: { userId: "user-1", access_token: null }, user: { id: "user-1" } },
        error: null,
      }),
    });

    const { getApiToken } = await import("./auth-client");
    await expect(getApiToken()).rejects.toThrow("Neon Auth confirmed your sign-in but did not return an API JWT");
  });

  it("surfaces SDK session errors without parsing an unrelated token response", async () => {
    vi.stubGlobal("window", {
      location: { origin: "https://mantu.test", search: "", pathname: "/" },
    });
    mocks.createAuthClient.mockReturnValue({
      getSession: vi.fn().mockResolvedValue({
        data: { session: null, user: null },
        error: { message: "Auth service unavailable" },
      }),
    });

    const { getApiToken } = await import("./auth-client");
    await expect(getApiToken()).rejects.toThrow("Auth service unavailable");
  });
});


describe("lazy Neon Auth method proxy invocation", () => {
  it("invokes sign-up and sign-in endpoint proxies without appending an apply route", async () => {
    vi.stubGlobal("window", {
      location: { origin: "https://mantu.test", search: "", pathname: "/" },
    });
    const signUpCall = vi.fn().mockResolvedValue({ data: { user: { id: "new-user" } }, error: null });
    const signInCall = vi.fn().mockResolvedValue({ data: { user: { id: "existing-user" } }, error: null });
    const endpoint = (call: ReturnType<typeof vi.fn>) => new Proxy(function endpoint() {}, {
      get(_target, property) {
        if (property === "then") return undefined;
        if (property === "apply") throw new Error("endpoint proxy .apply property must not be read");
        return undefined;
      },
      apply(_target, thisArg, args) {
        return Reflect.apply(call, thisArg, args);
      },
    });
    mocks.createAuthClient.mockReturnValue({
      signUp: { email: endpoint(signUpCall) },
      signIn: { email: endpoint(signInCall) },
    });

    const { authClient } = await import("./auth-client");
    const signUpInput = { name: "Test User", email: "signup@example.test", password: "not-a-real-password" };
    const signInInput = { email: "signin@example.test", password: "not-a-real-password" };
    await expect(authClient.signUp.email(signUpInput)).resolves.toMatchObject({ data: { user: { id: "new-user" } } });
    await expect(authClient.signIn.email(signInInput)).resolves.toMatchObject({ data: { user: { id: "existing-user" } } });

    expect(signUpCall).toHaveBeenCalledWith(signUpInput);
    expect(signInCall).toHaveBeenCalledWith(signInInput);
  });
});
