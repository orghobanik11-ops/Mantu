type RouteContext = { params: Promise<{ id: string }> };

async function forward(request: Request, context: RouteContext, method: "PATCH" | "DELETE") {
  const { id } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return Response.json({ error: "invalid_memory_id" }, { status: 400 });
  }
  const api = process.env.MANTU_API_URL;
  const authorization = request.headers.get("authorization");
  if (!api) return Response.json({ error: "api_not_configured" }, { status: 503 });
  if (!authorization?.startsWith("Bearer ")) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = method === "PATCH" ? await request.text() : undefined;
  if (body && body.length > 10_000) return Response.json({ error: "request_too_large" }, { status: 413 });
  try {
    const upstream = await fetch(new URL(`/memories/${id}`, api), {
      method,
      headers: { authorization, ...(body ? { "content-type": "application/json" } : {}) },
      body,
      cache: "no-store",
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        "content-type": upstream.headers.get("content-type") ?? "application/json",
        "cache-control": "no-store",
      },
    });
  } catch {
    return Response.json({ error: "api_unavailable" }, { status: 502 });
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  return forward(request, context, "PATCH");
}

export async function DELETE(request: Request, context: RouteContext) {
  return forward(request, context, "DELETE");
}
