type Env = {
  DATABASE_URL?: string;
  GROK_API_KEY?: string;
  Grok_API_KEY1?: string;
  GROK_API_KEY2?: string;
  MANTU_DIAGNOSTIC_TOKEN?: string;
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });

async function checkProvider(name: string, key: string | undefined, endpoint: string) {
  if (!key) return { name, status: "missing" };
  try {
    const response = await fetch(endpoint, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}` },
    });
    return {
      name,
      status: response.ok
        ? "valid"
        : response.status === 401
          ? "invalid_key"
          : response.status === 429
            ? "rate_limited"
            : "provider_error",
      http_status: response.status,
    };
  } catch {
    return { name, status: "network_error" };
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      return json({
        service: "mantu-api",
        status: "ok",
        database_configured: Boolean(env.DATABASE_URL),
        providers_configured: {
          xai_grok: Boolean(env.GROK_API_KEY || env.Grok_API_KEY1 || env.GROK_API_KEY2),
        },
      });
    }

    if (url.pathname === "/__mantu_diag" && request.method === "GET") {
      const token = env.MANTU_DIAGNOSTIC_TOKEN;
      if (!token || request.headers.get("authorization") !== `Bearer ${token}`) {
        return new Response("Not found", { status: 404 });
      }

      const checks = await Promise.all([
        checkProvider("GROK_API_KEY", env.GROK_API_KEY, "https://api.x.ai/v1/models"),
        checkProvider("Grok_API_KEY1", env.Grok_API_KEY1, "https://api.x.ai/v1/models"),
        checkProvider("GROK_API_KEY2", env.GROK_API_KEY2, "https://api.x.ai/v1/models"),
      ]);

      return json({
        service: "mantu-api",
        database_url_present: Boolean(env.DATABASE_URL),
        provider_key_checks: checks,
      });
    }

    if (url.pathname === "/" && request.method === "GET") {
      return json({ name: "Mantu", message: "Mantu API is running", health: "/health" });
    }

    return json({ error: "not_found" }, 404);
  },
};
