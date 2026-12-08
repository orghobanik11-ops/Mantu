import { createAuthClient } from "@neon/auth";

const authUrl = typeof window !== "undefined"
  ? new URL("/api/auth", window.location.origin).toString()
  : process.env.NEXT_PUBLIC_NEON_AUTH_URL
    ?? "https://ep-dry-tooth-bitrs33u.neonauth.c-5.ap-southeast-1.aws.neon.tech/mantu/auth";

export const authClient = createAuthClient(authUrl);

type JwtClientResult = {
  data?: { token?: string } | null;
  error?: { message?: string } | null;
};

export async function getApiToken(): Promise<string | undefined> {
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
