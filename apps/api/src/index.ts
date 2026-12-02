import { providerStatus } from "@mantu/ai-router";
import { checkDatabase } from "@mantu/db";

type Env = {
  DATABASE_URL?: string;
  GEMINI_API_KEY?: string; GEMINI_API_KEY1?: string; GEMINI_API_KEY2?: string;
  GROK_API_KEY?: string; Grok_API_KEY1?: string; GROK_API_KEY2?: string;
  GROQ_API_KEY?: string; GROQ_API_KEY1?: string; GROQ_API_KEY2?: string;
  OPENROUTER_API_KEY?: string;
  MANTU_DIAGNOSTIC_TOKEN?: string;
};

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  },
});

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      let database: "connected" | "not_configured" | "unavailable" = "not_configured";
      if (env.DATABASE_URL) {
        try {
          await checkDatabase(env.DATABASE_URL);
          database = "connected";
        } catch {
          database = "unavailable";
        }
      }
      const configured = providerStatus(env);
      return json({
        service: "mantu-api",
        status: "ok",
        database,
        providers_configured: {
          gemini: configured.gemini > 0,
          xai_grok: configured.xai > 0,
          groq: configured.groq > 0,
          openrouter: configured.openrouter > 0,
        },
      });
    }

    if (url.pathname === "/__mantu_diag" && request.method === "GET") {
      const token = env.MANTU_DIAGNOSTIC_TOKEN;
      if (!token || request.headers.get("authorization") !== `Bearer ${token}`) {
        return new Response("Not found", { status: 404 });
      }
      let database: "connected" | "not_configured" | "unavailable" = "not_configured";
      if (env.DATABASE_URL) {
        try {
          await checkDatabase(env.DATABASE_URL);
          database = "connected";
        } catch {
          database = "unavailable";
        }
      }
      return json({
        service: "mantu-api",
        database,
        provider_key_counts: providerStatus(env),
      });
    }

    if (url.pathname === "/" && request.method === "GET") {
      return json({ name: "Mantu", message: "Mantu API is running", health: "/health" });
    }

    return json({ error: "not_found" }, 404);
  },
};
