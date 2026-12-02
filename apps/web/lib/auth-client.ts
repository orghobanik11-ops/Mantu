import { createAuthClient } from "@neondatabase/auth";

const authUrl = process.env.NEXT_PUBLIC_NEON_AUTH_URL;
if (!authUrl) {
  throw new Error("NEXT_PUBLIC_NEON_AUTH_URL is not configured");
}

export const authClient = createAuthClient(authUrl);
