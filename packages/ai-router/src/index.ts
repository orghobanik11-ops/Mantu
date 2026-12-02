export type ProviderName = "gemini" | "xai" | "openrouter";
export type RouterEnv = { [key: string]: string | undefined; ALLOW_PAID_XAI_API?: string };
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
  xai: "grok-4.3",
  openrouter: "openrouter/free",
};

function numberedKeys(env: RouterEnv, pattern: RegExp): string[] {
  return Object.entries(env)
    .filter(([name, value]) => pattern.test(name) && !!value?.trim())
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }))
    .map(([, value]) => value as string);
}

function candidates(env: RouterEnv, requested?: ProviderName, model?: string): Candidate[] {
  const all: Candidate[] = [
    ...numberedKeys(env, /^GEMINI_API_KEY\d*$/i)
      .map(key => ({ provider: "gemini" as const, key, model: model || DEFAULT_MODELS.gemini })),
    ...(env.ALLOW_PAID_XAI_API?.toLowerCase() === "true"
      ? numberedKeys(env, /^GROK_API_KEY\d*$/i).map(key => ({ provider: "xai" as const, key, model: model || DEFAULT_MODELS.xai }))
      : []),
    ...numberedKeys(env, /^OPEN_?ROUTER_?KEY\d*$/i)
      .map(key => ({ provider: "openrouter" as const, key, model: model || DEFAULT_MODELS.openrouter })),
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
      signal: AbortSignal.timeout(30_000),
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
    signal: AbortSignal.timeout(30_000),
  });
}

export async function chat(env: RouterEnv, input: RouteRequest) {
  if (input.provider === "xai" && env.ALLOW_PAID_XAI_API?.toLowerCase() !== "true") {
    throw new Error("xai_api_disabled_paid_provider: set ALLOW_PAID_XAI_API=true only after explicitly enabling paid xAI billing");
  }
  const routes = candidates(env, input.provider, input.provider ? input.model : undefined);
  if (!routes.length) throw new Error(input.provider ? `No configured API key for ${input.provider}` : "No free AI provider API keys are configured");
  const failures: Array<{ provider: ProviderName; status?: number; reason: string }> = [];
  for (const route of routes) {
    try {
      const response = await callCandidate(route, input);
      if (!response.ok) {
        failures.push({ provider: route.provider, status: response.status, reason: `provider_http_${response.status}` });
        continue;
      }
      const payload = await response.json() as Record<string, any>;
      const content = route.provider === "gemini"
        ? (payload.candidates?.[0]?.content?.parts ?? []).map((part: { text?: string }) => part.text ?? "").join("")
        : payload.choices?.[0]?.message?.content ?? "";
      if (!content) {
        failures.push({ provider: route.provider, reason: "empty_model_response" });
        continue;
      }
      const rawUsage = payload.usage ?? payload.usageMetadata ?? {};
      const actualModel = typeof payload.model === "string"
        ? payload.model
        : typeof payload.modelVersion === "string" ? payload.modelVersion : route.model;
      return {
        provider: route.provider,
        model: actualModel,
        content: typeof content === "string" ? content : JSON.stringify(content),
        usage: {
          input_tokens: Number(rawUsage.prompt_tokens ?? rawUsage.promptTokenCount ?? 0),
          output_tokens: Number(rawUsage.completion_tokens ?? rawUsage.candidatesTokenCount ?? 0),
        },
        fallback_count: failures.length,
      };
    } catch {
      failures.push({ provider: route.provider, reason: "network_or_response_error" });
    }
  }
  throw new Error(`All configured model routes failed: ${JSON.stringify(failures)}`);
}

export function providerStatus(env: RouterEnv) {
  return {
    gemini: numberedKeys(env, /^GEMINI_API_KEY\d*$/i).length,
    xai: numberedKeys(env, /^GROK_API_KEY\d*$/i).length,
    xai_enabled: env.ALLOW_PAID_XAI_API?.toLowerCase() === "true",
    openrouter: numberedKeys(env, /^OPEN_?ROUTER_?KEY\d*$/i).length,
  };
}


export async function verifyProviderKeys(env: RouterEnv) {
  const groups = [
    { provider: "gemini", pattern: /^GEMINI_API_KEY\d*$/i, endpoint: "https://generativelanguage.googleapis.com/v1beta/models", headers: (key: string) => ({ "x-goog-api-key": key }) },
    { provider: "xai", pattern: /^GROK_API_KEY\d*$/i, endpoint: "https://api.x.ai/v1/models", headers: (key: string) => ({ Authorization: `Bearer ${key}` }) },
    { provider: "openrouter", pattern: /^OPEN_?ROUTER_?KEY\d*$/i, endpoint: "https://openrouter.ai/api/v1/models", headers: (key: string) => ({ Authorization: `Bearer ${key}` }) },
  ] as const;
  const results = await Promise.all(groups.flatMap(group =>
    Object.entries(env)
      .filter(([name, value]) => group.pattern.test(name) && !!value?.trim())
      .map(async ([name, key]) => {
        if (group.provider === "xai" && env.ALLOW_PAID_XAI_API?.toLowerCase() !== "true") {
          return { provider: group.provider, key_name: name, status: "disabled_paid_provider", http_status: null };
        }
        try {
          const response = await fetch(group.endpoint, {
            method: "GET",
            headers: group.headers(key as string),
            signal: AbortSignal.timeout(12_000),
          });
          return {
            provider: group.provider,
            key_name: name,
            status: response.ok ? "valid" : response.status === 401 || response.status === 403 ? "invalid" : "unavailable",
            http_status: response.status,
          };
        } catch {
          return { provider: group.provider, key_name: name, status: "unavailable", http_status: null };
        }
      })
  ));
  return results;
}
