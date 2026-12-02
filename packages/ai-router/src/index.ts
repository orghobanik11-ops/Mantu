export type ProviderName = "xai" | "groq" | "openrouter";
export type RouterEnv = {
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
type Candidate = { provider: ProviderName; key: string; model: string; base: string };

const DEFAULT_MODELS: Record<ProviderName, string> = {
  xai: "grok-3-mini",
  groq: "llama-3.3-70b-versatile",
  openrouter: "openai/gpt-4o-mini",
};

function candidates(env: RouterEnv, requested?: ProviderName, model?: string): Candidate[] {
  const all: Candidate[] = [
    ...[env.GROK_API_KEY, env.Grok_API_KEY1, env.GROK_API_KEY2].filter((v): v is string => !!v)
      .map(key => ({ provider: "xai" as const, key, model: model || DEFAULT_MODELS.xai, base: "https://api.x.ai/v1" })),
    ...[env.GROQ_API_KEY, env.GROQ_API_KEY1, env.GROQ_API_KEY2].filter((v): v is string => !!v)
      .map(key => ({ provider: "groq" as const, key, model: model || DEFAULT_MODELS.groq, base: "https://api.groq.com/openai/v1" })),
    ...(env.OPENROUTER_API_KEY ? [{ provider: "openrouter" as const, key: env.OPENROUTER_API_KEY, model: model || DEFAULT_MODELS.openrouter, base: "https://openrouter.ai/api/v1" }] : []),
  ];
  return requested ? all.filter(x => x.provider === requested) : all;
}

export async function chat(env: RouterEnv, input: RouteRequest) {
  const routes = candidates(env, input.provider, input.model);
  if (!routes.length) throw new Error(input.provider ? `No configured API key for ${input.provider}` : "No AI provider API keys are configured");
  const failures: Array<{ provider: ProviderName; status?: number; reason: string }> = [];
  for (const route of routes) {
    try {
      const response = await fetch(`${route.base}/chat/completions`, {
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
      if (!response.ok) {
        failures.push({ provider: route.provider, status: response.status, reason: (await response.text()).slice(0, 500) });
        if (response.status === 401 || response.status === 403 || response.status === 429 || response.status >= 500) continue;
        continue;
      }
      return { provider: route.provider, model: route.model, response: await response.json(), fallback_count: failures.length };
    } catch (error) {
      failures.push({ provider: route.provider, reason: error instanceof Error ? error.message : "network_error" });
    }
  }
  throw new Error(`All configured model routes failed: ${JSON.stringify(failures)}`);
}

export function providerStatus(env: RouterEnv) {
  return {
    xai: [env.GROK_API_KEY, env.Grok_API_KEY1, env.GROK_API_KEY2].filter(Boolean).length,
    groq: [env.GROQ_API_KEY, env.GROQ_API_KEY1, env.GROQ_API_KEY2].filter(Boolean).length,
    openrouter: Number(Boolean(env.OPENROUTER_API_KEY)),
  };
}
