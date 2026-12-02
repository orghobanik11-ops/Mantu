export const runtime = "nodejs";

export async function POST(request: Request) {
  const api = process.env.MANTU_API_URL;
  const authorization = request.headers.get("authorization");
  if (!api) return Response.json({ error: "api_not_configured" }, { status: 503 });
  if (!authorization?.startsWith("Bearer ")) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = await request.text();
  if (body.length > 40_000) return Response.json({ error: "request_too_large" }, { status: 413 });
  try {
    const upstream = await fetch(new URL("/chat", api), {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body,
      cache: "no-store",
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { "content-type": upstream.headers.get("content-type") ?? "application/json", "cache-control": "no-store" },
    });
  } catch {
    return Response.json({ error: "api_unavailable" }, { status: 502 });
  }
}

export async function GET(request: Request) {
  const api = process.env.MANTU_API_URL;
  const authorization = request.headers.get("authorization");
  if (!api) return Response.json({ error: "api_not_configured" }, { status: 503 });
  if (!authorization?.startsWith("Bearer ")) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    const upstream = await fetch(new URL("/conversations", api), {
      headers: { authorization }, cache: "no-store",
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { "content-type": upstream.headers.get("content-type") ?? "application/json", "cache-control": "no-store" },
    });
  } catch {
    return Response.json({ error: "api_unavailable" }, { status: 502 });
  }
}
