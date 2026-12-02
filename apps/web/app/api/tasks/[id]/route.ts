export async function GET(request: Request) {
  const api = process.env.MANTU_API_URL;
  const authorization = request.headers.get("authorization");
  if (!api) return Response.json({ error: "api_not_configured" }, { status: 503 });
  if (!authorization?.startsWith("Bearer ")) return Response.json({ error: "unauthorized" }, { status: 401 });
  const id = new URL(request.url).pathname.split("/").at(-1);
  if (!id) return Response.json({ error: "invalid_task_id" }, { status: 400 });
  try {
    const upstream = await fetch(new URL(`/tasks/${id}`, api), { headers: { authorization }, cache: "no-store" });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { "content-type": upstream.headers.get("content-type") ?? "application/json", "cache-control": "no-store" },
    });
  } catch {
    return Response.json({ error: "api_unavailable" }, { status: 502 });
  }
}
