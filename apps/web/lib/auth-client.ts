import { createAuthClient } from "@neon/auth";
import type { BetterAuthVanillaAdapterInstance } from "@neon/auth/vanilla/adapters";
import type { VanillaBetterAuthClient } from "@neon/auth/types";

type BrowserAuthClient = VanillaBetterAuthClient;

let browserAuthClient: BrowserAuthClient | undefined;

function getBrowserAuthClient(): BrowserAuthClient {
  if (typeof window === "undefined") {
    throw new Error("Neon Auth is only available in the browser.");
  }
  if (!browserAuthClient) {
    const authUrl = new URL("/api/auth", window.location.origin).toString();
    browserAuthClient = createAuthClient<BetterAuthVanillaAdapterInstance>(authUrl);
  }
  return browserAuthClient;
}

// Keep Neon Auth construction out of the Worker module's global scope.
// The SDK initializes browser capabilities when createAuthClient runs, and
// doing that during SSR can invoke async I/O or randomness before a request
// handler exists. The proxy resolves the real client only on browser access.
export const authClient = new Proxy({} as BrowserAuthClient, {
  get(_target, property) {
    const client = getBrowserAuthClient();
    const value = Reflect.get(client, property, client);
    return typeof value === "function" ? value.bind(client) : value;
  },
});

type JwtClientResult = {
  data?: { token?: string } | null;
  error?: { message?: string } | null;
};

export async function getApiToken(): Promise<string | undefined> {
  if (typeof window === "undefined") return undefined;

  // Neon Auth includes Better Auth's JWT client plugin at runtime. Its plugin
  // action is currently omitted by the SDK's exported client type, so isolate
  // the cast here instead of spreading unsafe casts across the UI.
  const client = authClient as unknown as {
    token?: () => Promise<JwtClientResult>;
  };
  if (typeof client.token !== "function") return undefined;
  const result = await client.token();
  if (result.error) throw new Error(result.error.message || "Could not obtain an authenticated API token.");
  return typeof result.data?.token === "string" ? result.data.token : undefined;
}
