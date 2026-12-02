export const runtime = "nodejs";

async function proxy(request: Request, method: "GET" | "POST") {
  const api = process.env.MANTU_API_URL;
  const authorization = request.headers.get("authorization");
  if (!api) return Response.json({ error: "api_not_configured" }, { status: 503 });
  if (!authorization?.startsWith("Bearer ")) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    const headers: Record<string, string> = { authorization };
    const contentType = request.headers.get("content-type");
    if (contentType) headers["content-type"] = contentType;
    const body = method === "POST" ? await request.arrayBuffer() : undefined;
    if (body && body.byteLength > 26 * 1024 * 1024) {
      return Response.json({ error: "request_too_large" }, { status: 413 });
    }
    const upstream = await fetch(new URL("/files", api), {
      method, headers, body, cache: "no-store",
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        "content-type": upstream.headers.get("content-type") ?? "application/json",
        "cache-control": "no-store",
      },
    });
  } catch {
    return Response.json({ error: "file_storage_unavailable" }, { status: 502 });
  }
}

export async function GET(request: Request) {
  return proxy(request, "GET");
}

export async function POST(request: Request) {
  return proxy(request, "POST");
}
