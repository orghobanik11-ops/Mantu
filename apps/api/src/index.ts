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
      const configured = providerStatus(env);
      return json({
        service: "mantu-api",
        status: "ok",
        database: env.DATABASE_URL ? "configured" : "not_configured",
        providers_configured: {
          gemini: configured.gemini > 0,
          xai_grok: configured.xai > 0,
          groq: configured.groq > 0,
          openrouter: configured.openrouter > 0,
        },
      });
    }
