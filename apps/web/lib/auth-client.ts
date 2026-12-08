import { createAuthClient } from "@neondatabase/auth";

const authUrl = process.env.NEXT_PUBLIC_NEON_AUTH_URL
  ?? "https://ep-dry-tooth-bitrs33u.neonauth.c-5.ap-southeast-1.aws.neon.tech/mantu/auth";

export const authClient = createAuthClient(authUrl);
