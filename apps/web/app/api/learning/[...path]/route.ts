import { env } from "cloudflare:workers";

type RouteContext = { params: Promise<{ path: string[] }> };

async function forward(request: Request, context: RouteContext) {
  const { path } = await context.params;
  const route = path.join("/");
  const allowedRoute = ["overview", "curricula", "jobs", "knowledge", "teachers", "evidence", "conversations", "chat", "assessments", "practical-assessments", "engineering-runs"].includes(route)
    || /^knowledge\/[0-9a-f-]{36}\/review$/i.test(route)
    || /^assessments\/[0-9a-f-]{36}\/submit$/i.test(route)
    || /^practical-assessments\/[0-9a-f-]{36}\/(submit|review|approve|execute)$/i.test(route)
    || /^conversations\/[0-9a-f-]{36}\/messages$/i.test(route)
    || /^engineering-runs\/[0-9a-f-]{36}(?:\/(pause|resume|cancel))?$/i.test(route);
  if (!allowedRoute) return Response.json({ error: "not_found" }, { status: 404 });

  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return Response.json({ error: "unauthorized" }, { status: 401 });

  const headers = new Headers({ authorization });
  const init: RequestInit = { method: request.method, headers, cache: "no-store" };
  if (request.method === "POST") {
    const body = await request.text();
    if (body.length > 40_000) return Response.json({ error: "request_too_large" }, { status: 413 });
    headers.set("content-type", "application/json");
    init.body = body;
  }

  try {
    // Same-account Worker-to-Worker requests must use a Service Binding.
    // A public workers.dev fetch can fail at Cloudflare's edge with error 1042.
    const upstreamUrl = new URL(`/learning/${route}`, "https://mantu-api.internal");
    const upstream = await env.MANTU_API.fetch(new Request(upstreamUrl, init));
    const responseHeaders = new Headers();
    responseHeaders.set("content-type", upstream.headers.get("content-type") ?? "application/json");
    responseHeaders.set("cache-control", "no-store");
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch {
    return Response.json({ error: "api_unavailable" }, { status: 502 });
  }
}

export async function GET(request: Request, context: RouteContext) {
  return forward(request, context);
}

export async function POST(request: Request, context: RouteContext) {
  return forward(request, context);
}
