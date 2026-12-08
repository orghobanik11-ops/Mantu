export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const api = process.env.MANTU_API_URL;
  const authorization = request.headers.get("authorization");
  if (!api) return Response.json({ error: "api_not_configured" }, { status: 503 });
  if (!authorization?.startsWith("Bearer ")) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: "invalid_approval_id" }, { status: 400 });
  let body: { decision?: unknown; note?: unknown };
  try { body = await request.json() as typeof body; }
  catch { return Response.json({ error: "invalid_json" }, { status: 400 }); }
  try {
    const upstream = await fetch(new URL(`/approvals/${id}/decision`, api), {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify(body),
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
