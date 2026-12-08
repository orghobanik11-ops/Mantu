import type { BetterAuthVanillaAdapterInstance } from "@neon/auth/vanilla/adapters";
import type { VanillaBetterAuthClient } from "@neon/auth/types";

type BrowserAuthClient = VanillaBetterAuthClient;

let browserAuthClientPromise: Promise<BrowserAuthClient> | undefined;

function getBrowserAuthClient(): Promise<BrowserAuthClient> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Neon Auth is only available in the browser."));
  }
  if (!browserAuthClientPromise) {
    const authUrl = new URL("/api/auth", window.location.origin).toString();
    // The Neon Auth SDK has browser-only module initialization (crypto UUID
    // generation and BroadcastChannel setup). Keep the runtime import inside
    // this browser-only function so Cloudflare Worker SSR never evaluates it.
    browserAuthClientPromise = import("@neon/auth").then(({ createAuthClient }) =>
      createAuthClient<BetterAuthVanillaAdapterInstance>(authUrl),
    );
  }
  return browserAuthClientPromise;
}

function createLazyAuthProxy(path: PropertyKey[] = []): any {
  return new Proxy(function lazyAuthMethod() {}, {
    get(_target, property) {
      if (property === "then") return undefined;
      if (property === Symbol.toStringTag) return "NeonAuthClient";
      return createLazyAuthProxy([...path, property]);
    },
    apply(_target, _thisArg, args) {
      return getBrowserAuthClient().then((client) => {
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
        return value.apply(parent, args);
      });
    },
  });
}

// Every auth method is invoked asynchronously, so a deep lazy proxy lets the
// browser import the SDK on first use without evaluating it in Worker SSR.
export const authClient = createLazyAuthProxy() as BrowserAuthClient;

type JwtClientResult = {
  data?: { token?: string } | null;
  error?: { message?: string } | null;
};

export async function getApiToken(): Promise<string | undefined> {
  if (typeof window === "undefined") return undefined;

  // The JWT plugin action is omitted by the SDK's exported client type.
  const client = authClient as unknown as {
    token: () => Promise<JwtClientResult>;
  };
  const result = await client.token();
  if (result.error) throw new Error(result.error.message || "Could not obtain an authenticated API token.");
  return typeof result.data?.token === "string" ? result.data.token : undefined;
}
