async function forward(request: Request) {
  const api = process.env.MANTU_API_URL;
  const authorization = request.headers.get("authorization");
  if (!api) return Response.json({ error: "api_not_configured" }, { status: 503 });
  if (!authorization?.startsWith("Bearer ")) return Response.json({ error: "unauthorized" }, { status: 401 });
  const url = new URL(request.url);
  const init: RequestInit = {
    method: request.method,
    headers: { authorization },
    cache: "no-store",
  };
  if (request.method === "POST") {
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return Response.json({ error: "content_type_must_be_json" }, { status: 415 });
    }
    const body = await request.text();
    if (new TextEncoder().encode(body).byteLength > 16_384) {
      return Response.json({ error: "request_body_too_large" }, { status: 413 });
    }
    init.headers = { authorization, "content-type": "application/json" };
    init.body = body;
  }
  try {
    const upstream = await fetch(new URL("/engineering/runs" + url.search, api), init);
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

export async function GET(request: Request) {
  return forward(request);
}

export async function POST(request: Request) {
  return forward(request);
}
