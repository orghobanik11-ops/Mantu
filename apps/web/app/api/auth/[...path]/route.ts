import { createNeonAuth } from "@neon/auth/next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ path: string[] }> };
type AuthHandlers = ReturnType<ReturnType<typeof createNeonAuth>["handler"]>;

let handlers: AuthHandlers | undefined;

function getAuthHandlers(): AuthHandlers {
  if (handlers) return handlers;

  const baseUrl = process.env.NEON_AUTH_UPSTREAM_URL ?? process.env.NEXT_PUBLIC_NEON_AUTH_URL;
  const cookieSecret = process.env.NEON_AUTH_COOKIE_SECRET;
  if (!baseUrl) throw new Error("NEON_AUTH_UPSTREAM_URL is not configured.");
  if (!cookieSecret || cookieSecret.length < 32) {
    throw new Error("NEON_AUTH_COOKIE_SECRET must be configured with at least 32 characters.");
  }

  const auth = createNeonAuth({
    baseUrl,
    cookies: { secret: cookieSecret },
  });
  handlers = auth.handler();
  return handlers;
}

export function GET(request: Request, context: RouteContext) {
  return getAuthHandlers().GET(request, context);
}

export function POST(request: Request, context: RouteContext) {
  return getAuthHandlers().POST(request, context);
}

export function PUT(request: Request, context: RouteContext) {
  return getAuthHandlers().PUT(request, context);
}

export function PATCH(request: Request, context: RouteContext) {
  return getAuthHandlers().PATCH(request, context);
}

export function DELETE(request: Request, context: RouteContext) {
  return getAuthHandlers().DELETE(request, context);
}
