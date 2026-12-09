import { handleAuthProxyRequest } from "@neon/auth/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ path: string[] }> };

async function proxy(request: Request, context: RouteContext) {
  const baseUrl = process.env.NEON_AUTH_UPSTREAM_URL ?? process.env.NEXT_PUBLIC_NEON_AUTH_URL;
  const cookieSecret = process.env.NEON_AUTH_COOKIE_SECRET;
  if (!baseUrl) return Response.json({ error: "auth_proxy_not_configured" }, { status: 503 });
  if (!cookieSecret || cookieSecret.length < 32) {
    return Response.json({ error: "auth_proxy_secret_not_configured" }, { status: 503 });
  }

  const { path } = await context.params;
  return handleAuthProxyRequest({
    request,
    path: (path ?? []).join("/"),
    baseUrl,
    cookieSecret,
  });
}

export function GET(request: Request, context: RouteContext) {
  return proxy(request, context);
}

export function POST(request: Request, context: RouteContext) {
  return proxy(request, context);
}

export function PUT(request: Request, context: RouteContext) {
  return proxy(request, context);
}

export function PATCH(request: Request, context: RouteContext) {
  return proxy(request, context);
}

export function DELETE(request: Request, context: RouteContext) {
  return proxy(request, context);
}
