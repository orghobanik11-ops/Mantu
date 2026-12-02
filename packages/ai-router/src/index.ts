export type ProviderName = "gemini" | "xai" | "openrouter";
export type RouterEnv = {
  GEMINI_API_KEY1?: string; GEMINI_API_KEY2?: string; GEMINI_API_KEY3?: string; GEMINI_API_KEY4?: string;
  Grok_API_KEY1?: string; GROK_API_KEY2?: string; GROK_API_KEY3?: string; GROK_API_KEY4?: string; GROK_API_KEY5?: string;
  OPEN_ROUTER_KEY1?: string;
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
  openrouter: "openai/gpt-4o-mini",
};

function candidates(env: RouterEnv, requested?: ProviderName, model?: string): Candidate[] {
  const all: Candidate[] = [
    ...[env.GEMINI_API_KEY1, env.GEMINI_API_KEY2, env.GEMINI_API_KEY3, env.GEMINI_API_KEY4]
      .filter((v): v is string => !!v.trim())
      .map(key => ({ provider: "gemini" as const, key, model: model || DEFAULT_MODELS.gemini })),
    ...[env.Grok_API_KEY1, env.GROK_API_KEY2, env.GROK_API_KEY3, env.GROK_API_KEY4, env.GROK_API_KEY5]
      .filter((v): v is string => !!v.trim())
      .map(key => ({ provider: "xai" as const, key, model: model || DEFAULT_MODELS.xai })),
    ...(env.OPEN_ROUTER_KEY1?.trim() ? [{ provider: "openrouter" as const, key: env.OPEN_ROUTER_KEY1, model: model || DEFAULT_MODELS.openrouter }] : []),
  ];
  return requested ? all.filter(x => x.provider === requested) : all;
}

function geminiContents(messages: ChatMessage[]) {
  const system = messages.filter(m => m.role === "system").map(m => m.content).join("\n\n");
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
  const base = route.provider === "xai" ? "https://api.x.ai/v1" : "https://openrouter.ai/api/v1";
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
    gemini: [env.GEMINI_API_KEY1, env.GEMINI_API_KEY2, env.GEMINI_API_KEY3, env.GEMINI_API_KEY4].filter(v => !!v?.trim()).length,
    xai: [env.Grok_API_KEY1, env.GROK_API_KEY2, env.GROK_API_KEY3, env.GROK_API_KEY4, env.GROK_API_KEY5].filter(v => !!v?.trim()).length,
    openrouter: Number(Boolean(env.OPEN_ROUTER_KEY1?.trim())),
  };
}
