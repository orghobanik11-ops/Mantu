import type { BetterAuthVanillaAdapterInstance } from "@neon/auth/vanilla/adapters";
import type { VanillaBetterAuthClient } from "@neon/auth/types";

type BrowserAuthClient = VanillaBetterAuthClient;

type BrowserAuthContext = {
  client: BrowserAuthClient;
};

let browserAuthContextPromise: Promise<BrowserAuthContext> | undefined;

function getBrowserAuthContext(): Promise<BrowserAuthContext> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Neon Auth is only available in the browser."));
  }
  if (!browserAuthContextPromise) {
    const authUrl = new URL("/api/auth", window.location.origin).toString();
    // The Neon Auth SDK has browser-only module initialization (crypto UUID
    // generation and BroadcastChannel setup). Keep the runtime import inside
    // this browser-only function so Cloudflare Worker SSR never evaluates it.
    // The public Neon Auth client factory returns the Better Auth adapter.
    // Neon documents the API JWT on the session's access_token field.
    browserAuthContextPromise = import("@neon/auth").then(({ createAuthClient }) => ({
      client: createAuthClient<BetterAuthVanillaAdapterInstance>(authUrl),
    }));
  }
  return browserAuthContextPromise;
}

function createLazyAuthProxy(path: PropertyKey[] = []): any {
  return new Proxy(function lazyAuthMethod() {}, {
    get(_target, property) {
      if (property === "then") return undefined;
      if (property === Symbol.toStringTag) return "NeonAuthClient";
      return createLazyAuthProxy([...path, property]);
    },
    apply(_target, _thisArg, args) {
      return getBrowserAuthContext().then(({ client }) => {
        let value: any = client;
        let parent: any = client;
        for (const property of path) {
          parent = value;
          value = value?.[property as keyof typeof value];
        }
        if (typeof value !== "function") {
          if (value === undefined) {
            throw new Error(`Neon Auth client method ${path.map(String).join(".")} is unavailable.`);
          }
          return value;
        }
        // Neon Auth exposes callable endpoint proxies. Reading `.apply` on one of
        // those proxies is interpreted as another endpoint path segment
        // (`/apply`), producing GET /sign-up/email/apply and HTTP 404.
        // Reflect.apply invokes the callable proxy without reading that property.
        return Reflect.apply(value, parent, args);
      });
    },
  });
}

// Every auth method is invoked asynchronously, so a deep lazy proxy lets the
// browser import the SDK on first use without evaluating it in Worker SSR.
export const authClient = createLazyAuthProxy() as BrowserAuthClient;

export type AuthSessionUser = {
  id: string;
  name?: string | null;
  email?: string | null;
  [key: string]: unknown;
};

export async function getAuthSession(options: { processOAuthVerifier?: boolean } = {}): Promise<{ user: AuthSessionUser | null }> {
  if (typeof window === "undefined") return { user: null };

  // Neon Auth's browser SDK exchanges its verifier on return from a social
  // provider. Run that one-time callback handling before reading our same-origin
  // session endpoint, which keeps SSR independent of browser-only SDK globals.
  const oauthVerifier = new URLSearchParams(window.location.search).get("neon_auth_session_verifier");
  if (options.processOAuthVerifier !== false && oauthVerifier) {
    const { client } = await getBrowserAuthContext();
    await client.getSession();
  }

  const response = await fetch("/api/auth/get-session", {
    method: "GET",
    credentials: "include",
    cache: "no-store",
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`Session check failed with HTTP ${response.status}.`);
  }

  const payload = await response.json();
  const data = payload && typeof payload === "object" && "data" in payload
    ? (payload as { data?: unknown }).data
    : payload;
  const user = data && typeof data === "object" && "user" in data
    ? (data as { user?: unknown }).user
    : data && typeof data === "object" && "session" in data
      ? (data as { session?: { user?: unknown } | null }).session?.user
      : null;
  return { user: (user ?? null) as AuthSessionUser | null };
}

export async function getApiToken(): Promise<string | undefined> {
  if (typeof window === "undefined") return undefined;

  // The Neon Auth SDK's documented API session contract exposes the JWT as
  // session.access_token. The opaque session cookie is never used as a bearer.
  const { client } = await getBrowserAuthContext();
  const result = await client.getSession();
  if (result?.error) {
    throw new Error(result.error.message || "Could not restore the authenticated session.");
  }
  const session = result?.data?.session;
  if (!session) return undefined;
  const token = (session as unknown as { access_token?: unknown }).access_token;
  if (typeof token === "string" && token.length > 0) return token;
  throw new Error("Neon Auth confirmed your sign-in but did not return an API JWT. Please refresh and sign in again.");
}

export async function signOutFromMantu(): Promise<void> {
  if (typeof window === "undefined") throw new Error("Sign out is only available in the browser.");
  // Use the same-origin auth proxy so the browser receives session-cookie clearing headers.
  const response = await fetch("/api/auth/sign-out", {
    method: "POST", credentials: "include", cache: "no-store",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  const raw = await response.text();
  let payload: any = null;
  try { payload = raw ? JSON.parse(raw) : null; } catch { /* Empty auth responses are valid. */ }
  if (!response.ok || payload?.error) {
    const detail = payload?.message || payload?.error?.message || payload?.error;
    throw new Error(detail || ("Sign out failed (HTTP " + response.status + ")."));
  }
  const session = await getAuthSession({ processOAuthVerifier: false });
  if (session.user) throw new Error("The server still recognizes this session. Please retry sign out.");
}