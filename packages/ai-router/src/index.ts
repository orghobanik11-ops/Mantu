export type ProviderName = "gemini" | "xai" | "groq" | "openrouter";
export type RouterEnv = {
  GEMINI_API_KEY?: string; GEMINI_API_KEY1?: string; GEMINI_API_KEY2?: string;
  GROK_API_KEY?: string; Grok_API_KEY1?: string; GROK_API_KEY2?: string;
  GROQ_API_KEY?: string; GROQ_API_KEY1?: string; GROQ_API_KEY2?: string;
  OPENROUTER_API_KEY?: string;
};
export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
export type RouteRequest = {
  messages: ChatMessage[];
  model?: string;
  temperature?: number;
  max_tokens?: number;
  provider?: ProviderName;
};
type Candidate = { provider: ProviderName; key: string; model: string };

const DEFAULT_MODELS: Record<ProviderName, string> = {
  gemini: "gemini-2.5-flash",
  xai: "grok-3-mini",
  groq: "llama-3.3-70b-versatile",
  openrouter: "openai/gpt-4o-mini",
};

function candidates(env: RouterEnv, requested?: ProviderName, model?: string): Candidate[] {
  const all: Candidate[] = [
    ...[env.GEMINI_API_KEY, env.GEMINI_API_KEY1, env.GEMINI_API_KEY2].filter((v): v is string => !!v)
      .map(key => ({ provider: "gemini" as const, key, model: model || DEFAULT_MODELS.gemini })),
    ...[env.GROK_API_KEY, env.Grok_API_KEY1, env.GROK_API_KEY2].filter((v): v is string => !!v)
      .map(key => ({ provider: "xai" as const, key, model: model || DEFAULT_MODELS.xai })),
    ...[env.GROQ_API_KEY, env.GROQ_API_KEY1, env.GROQ_API_KEY2].filter((v): v is string => !!v)
      .map(key => ({ provider: "groq" as const, key, model: model || DEFAULT_MODELS.groq })),
    ...(env.OPENROUTER_API_KEY ? [{ provider: "openrouter" as const, key: env.OPENROUTER_API_KEY, model: model || DEFAULT_MODELS.openrouter }] : []),
  ];
  return requested ? all.filter(x => x.provider === requested) : all;
}

function geminiContents(messages: ChatMessage[]) {
  const system = messages.filter(m => m.role === "system").map(m => m.content).join("\\n\\n");
  const contents = messages.filter(m => m.role !== "system").map(m => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
  if (system) return { contents, systemInstruction: { parts: [{ text: system }] } };
  return { contents };
}

async function callCandidate(route: Candidate, input: RouteRequest): Promise<Response> {
  if (route.provider === "gemini") {
    const body = {
      ...geminiContents(input.messages),
      generationConfig: {
        ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
        ...(input.max_tokens !== undefined ? { maxOutputTokens: input.max_tokens } : {}),
      },
    };
    return fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(route.model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": route.key },
      body: JSON.stringify(body),
    });
  }
  const base = route.provider === "xai" ? "https://api.x.ai/v1"
    : route.provider === "groq" ? "https://api.groq.com/openai/v1"
    : "https://openrouter.ai/api/v1";
  return fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${route.key}`,
      "Content-Type": "application/json",
      ...(route.provider === "openrouter" ? { "HTTP-Referer": "https://mantu.local", "X-Title": "Mantu Personal AI OS" } : {}),
    },
    body: JSON.stringify({
      model: route.model,
      messages: input.messages,
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.max_tokens !== undefined ? { max_tokens: input.max_tokens } : {}),
    }),
  });
}

export async function chat(env: RouterEnv, input: RouteRequest) {
  const routes = candidates(env, input.provider, input.provider ? input.model : undefined);
  if (!routes.length) throw new Error(input.provider ? `No configured API key for ${input.provider}` : "No AI provider API keys are configured");
  const failures: Array<{ provider: ProviderName; status?: number; reason: string }> = [];
  for (const route of routes) {
    try {
      const response = await callCandidate(route, input);
      if (!response.ok) {
        failures.push({ provider: route.provider, status: response.status, reason: `provider_http_${response.status}` });
        continue;
      }
      return { provider: route.provider, model: route.model, response: await response.json(), fallback_count: failures.length };
    } catch {
      failures.push({ provider: route.provider, reason: "network_or_response_error" });
    }
  }
  throw new Error(`All configured model routes failed: ${JSON.stringify(failures)}`);
}

export function providerStatus(env: RouterEnv) {
  return {
    gemini: [env.GEMINI_API_KEY, env.GEMINI_API_KEY1, env.GEMINI_API_KEY2].filter(Boolean).length,
    xai: [env.GROK_API_KEY, env.Grok_API_KEY1, env.GROK_API_KEY2].filter(Boolean).length,
    groq: [env.GROQ_API_KEY, env.GROQ_API_KEY1, env.GROQ_API_KEY2].filter(Boolean).length,
    openrouter: Number(Boolean(env.OPENROUTER_API_KEY)),
  };
}
