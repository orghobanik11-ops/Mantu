export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ path: string[] }> };

async function proxy(request: Request, context: RouteContext) {
  const upstreamBase = process.env.NEON_AUTH_UPSTREAM_URL ?? process.env.NEXT_PUBLIC_NEON_AUTH_URL;
  if (!upstreamBase) return Response.json({ error: "auth_proxy_not_configured" }, { status: 503 });

  const { path } = await context.params;
  const requestUrl = new URL(request.url);
  const safePath = (path ?? []).map((part) => encodeURIComponent(part)).join("/");
  const target = new URL(safePath + requestUrl.search, upstreamBase.replace(/\/+$/, "") + "/");
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("content-length");
  headers.delete("accept-encoding");
  headers.set("x-forwarded-host", requestUrl.host);
  headers.set("x-forwarded-proto", requestUrl.protocol.slice(0, -1));

  const method = request.method.toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer();
  try {
    const upstream = await fetch(target, { method, headers, body, redirect: "manual", cache: "no-store" });
    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.set("cache-control", "no-store");
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders });
  } catch {
    return Response.json({ error: "auth_upstream_unavailable" }, { status: 502 });
  }
}

export async function GET(request: Request, context: RouteContext) { return proxy(request, context); }
export async function POST(request: Request, context: RouteContext) { return proxy(request, context); }
export async function PUT(request: Request, context: RouteContext) { return proxy(request, context); }
export async function PATCH(request: Request, context: RouteContext) { return proxy(request, context); }
export async function DELETE(request: Request, context: RouteContext) { return proxy(request, context); }
export async function OPTIONS(request: Request, context: RouteContext) { return proxy(request, context); }
