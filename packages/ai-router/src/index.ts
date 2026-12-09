import { normalizeModelRequest, type ModelToolCall, type ModelToolDefinition } from "./provider-policy";

export type ProviderName = "gemini" | "xai" | "openrouter";
type KVStore = { get(key: string): Promise<string | null>; put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>; delete(key: string): Promise<void> };
export type RouterEnv = { [key: string]: string | KVStore | undefined; KEY_HEALTH?: KVStore; XAI_API_ENABLED?: string };
export type ChatMessage = { role: "system" | "user" | "assistant" | "tool"; content: string; name?: string; tool_call_id?: string; tool_calls?: ModelToolCall[]; provider_message?: Record<string, unknown> };
export type RouteRequest = {
  messages: ChatMessage[];
  model?: string;
  temperature?: number;
  max_tokens?: number;
  provider?: ProviderName;
  tools?: ModelToolDefinition[];
};
type Candidate = { provider: ProviderName; keyName: string; keyId: string; key: string; model: string };
type Failure = { provider: ProviderName; key_name: string; status?: number; reason: string; detail?: string; retry_after_ms?: number };

// Provider cooldowns are stored in KV so all Worker isolates share temporary failure state;
// the local map is only a fast cache.
const keyCooldowns = new Map<string, number>();
export function resetProviderCooldownCache() { keyCooldowns.clear(); }
// Free-tier model endpoints have longer tail latency; keep a bounded per-provider
// timeout while allowing the router enough time to try the next configured provider.
const PROVIDER_REQUEST_TIMEOUT_MS = 25_000;
const PROVIDER_REQUEST_DEADLINE_MS = 52_000;

const DEFAULT_MODELS: Record<ProviderName, string> = {
  gemini: "gemini-3.5-flash-lite",
  xai: "grok-4.7",
  openrouter: "openrouter/free",
};
const KEY_PATTERNS: Record<ProviderName, RegExp> = {
  gemini: /^GEMINI_API_KEY\d*$/i,
  xai: /^GROK_API_KEY\d*$/i,
  openrouter: /^OPEN_?ROUTER_(?:API_)?KEY\d*$/i,
};

function numberedKeys(env: RouterEnv, pattern: RegExp): Array<{ name: string; value: string }> {
  return Object.entries(env)
    .filter(([name, value]) => pattern.test(name) && typeof value === "string" && !!value.trim())
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }))
    .map(([name, value]) => ({ name, value: value as string }));
}
function candidates(env: RouterEnv, requested?: ProviderName, model?: string): Candidate[] {
  const xaiEnabled = env.XAI_API_ENABLED?.toLowerCase() === "true";
  if (requested === "xai" && !xaiEnabled) return [];
  const providers: ProviderName[] = requested ? [requested] : xaiEnabled ? ["gemini", "openrouter", "xai"] : ["gemini", "openrouter"];
  return providers.flatMap(provider => numberedKeys(env, KEY_PATTERNS[provider]).map(item => ({
    provider, keyName: item.name, keyId: item.name, key: item.value, model: model || DEFAULT_MODELS[provider],
  })));
}
function providerToolName(name: string): string {
  // Provider function-name validators differ; expose a stable identifier-safe alias
  // and translate it back to the application tool ID after parsing the response.
  return `mantu_${name.replace(/[^A-Za-z0-9_]/g, "_").replace(/_+/g, "_")}`;
}
function internalToolName(name: string, tools?: ModelToolDefinition[]): string {
  return tools?.find(tool => providerToolName(tool.name) === name)?.name ?? name;
}

function parseToolResult(content: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(content);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : { result: parsed };
  } catch {
    return { result: content };
  }
}
function geminiContents(messages: ChatMessage[]) {
  const system = messages.filter(m => m.role === "system").map(m => m.content).join("\n\n");
  const contents: Array<{ role: string; parts: unknown[] }> = [];
  let pendingFunctionResponses: unknown[] = [];
  const flushFunctionResponses = () => {
    if (!pendingFunctionResponses.length) return;
    contents.push({ role: "user", parts: pendingFunctionResponses });
    pendingFunctionResponses = [];
  };

  for (const message of messages.filter(item => item.role !== "system")) {
    if (message.role === "tool") {
      pendingFunctionResponses.push({
        functionResponse: { name: message.name ? providerToolName(message.name) : message.name, response: parseToolResult(message.content) },
      });
      continue;
    }
    flushFunctionResponses();
    if (message.role === "assistant" && message.provider_message && Array.isArray(message.provider_message.parts)) {
      contents.push({ role: "model", parts: message.provider_message.parts });
    } else if (message.role === "assistant" && message.tool_calls?.length) {
      contents.push({
        role: "model",
        parts: [
          ...(message.content ? [{ text: message.content }] : []),
          ...message.tool_calls.map(call => ({ functionCall: { name: providerToolName(call.name), args: call.arguments } })),
        ],
      });
    } else {
      contents.push({ role: message.role === "assistant" ? "model" : "user", parts: [{ text: message.content }] });
    }
  }
  flushFunctionResponses();
  return system ? { contents, systemInstruction: { parts: [{ text: system }] } } : { contents };
}
function geminiFunctionSchema(schema: Record<string, unknown>): Record<string, unknown> {
  // Gemini's function-declaration Schema is a constrained subset of JSON Schema.
  // Strip validation-only keywords that the Gemini API rejects (e.g. minLength,
  // maxLength, pattern, minItems, maxItems, uniqueItems, additionalProperties).
  const supported = new Set(["type", "description", "enum", "items", "properties", "required", "format", "nullable"]);
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (!supported.has(key)) continue;
    if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
      output.properties = Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, child]) => [
        name,
        child && typeof child === "object" && !Array.isArray(child)
          ? geminiFunctionSchema(child as Record<string, unknown>)
          : child,
      ]));
    } else if (key === "items" && value && typeof value === "object" && !Array.isArray(value)) {
      output.items = geminiFunctionSchema(value as Record<string, unknown>);
    } else {
      output[key] = value;
    }
  }
  return output;
}

function safeProviderErrorDetail(body: string): string {
  let message = body;
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown }; message?: unknown };
    if (typeof parsed.error?.message === "string") message = parsed.error.message;
    else if (typeof parsed.message === "string") message = parsed.message;
  } catch { /* retain bounded plain-text provider diagnostic */ }
  return message
    .replace(/\b(?:AIza|sk-|gh[pousr]_)[A-Za-z0-9._-]{12,}/g, "[redacted]")
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/\b(api[_-]?key|token|secret|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
    .replace(/https?:\/\/[^\s]+/g, "[provider-url]")
    .slice(0, 320);
}

async function callCandidate(route: Candidate, input: RouteRequest, timeoutMs: number): Promise<Response> {
  if (route.provider === "gemini") {
    return fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(route.model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": route.key },
      body: JSON.stringify({
        ...geminiContents(input.messages),
        ...(input.tools?.length ? { tools: [{ functionDeclarations: input.tools.map(tool => ({
          name: providerToolName(tool.name), description: tool.description, parameters: geminiFunctionSchema(tool.parameters),
        })) }] } : {}),
        generationConfig: {
          ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
          ...(input.max_tokens !== undefined ? { maxOutputTokens: input.max_tokens } : {}),
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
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
      messages: input.messages.map(message => {
        const wireMessage = { ...message };
        delete wireMessage.provider_message;
        return message.role === "tool" && message.name
          ? { ...wireMessage, name: providerToolName(message.name) }
          : message.role === "assistant" && message.tool_calls?.length
          ? {
              ...wireMessage,
              tool_calls: message.tool_calls.map(call => ({
                id: call.id, type: "function",
                function: { name: providerToolName(call.name), arguments: JSON.stringify(call.arguments) },
              })),
            }
          : wireMessage;
      }),
      ...(input.tools?.length ? { tools: input.tools.map(tool => ({
        type: "function", function: { name: providerToolName(tool.name), description: tool.description, parameters: tool.parameters },
      })), tool_choice: "auto" } : {}),
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.max_tokens !== undefined ? { max_tokens: input.max_tokens } : {}),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
}
function retryAfterMs(response: Response, fallback: number): number {
  const raw = response.headers.get("retry-after");
  if (raw) {
    const seconds = Number(raw);
    if (Number.isFinite(seconds)) return Math.max(1_000, Math.min(seconds * 1000, 3_600_000));
    const date = Date.parse(raw);
    if (Number.isFinite(date)) return Math.max(1_000, Math.min(date - Date.now(), 3_600_000));
  }
  return fallback;
}
function classifyHttp(response: Response): { reason: string; cooldown: number; retryable: boolean } {
  const status = response.status;
  if (status === 401 || status === 403) return { reason: "invalid_or_unauthorized_key", cooldown: 5 * 60_000, retryable: true };
  if (status === 402) return { reason: "billing_or_quota_exhausted", cooldown: 60 * 60_000, retryable: true };
  if (status === 408 || status === 425) return { reason: "provider_timeout_or_busy", cooldown: 15_000, retryable: true };
  if (status === 429) return { reason: "rate_limited", cooldown: 60_000, retryable: true };
  if (status >= 500) return { reason: "provider_unavailable", cooldown: 20_000, retryable: true };
  if (status === 400 || status === 422) return { reason: "request_or_model_not_supported", cooldown: 0, retryable: false };
  if (status === 404) return { reason: "model_or_endpoint_not_found", cooldown: 60_000, retryable: true };
  return { reason: "provider_http_error", cooldown: 10_000, retryable: true };
}
async function setCooldown(env: RouterEnv, route: Candidate, duration: number) {
  if (duration <= 0) return;
  const until = Date.now() + duration;
  keyCooldowns.set(route.keyId, until);
  try {
    await env.KEY_HEALTH?.put(`provider-cooldown:${route.keyId}`, String(until), { expirationTtl: Math.max(60, Math.ceil(duration / 1000)) });
  } catch { /* isolate-local cooldown remains as a fallback */ }
}
async function getCooldownUntil(env: RouterEnv, route: Candidate): Promise<number> {
  const local = keyCooldowns.get(route.keyId) ?? 0;
  if (local > Date.now()) return local;
  try {
    const stored = await env.KEY_HEALTH?.get(`provider-cooldown:${route.keyId}`);
    const until = stored ? Number(stored) : 0;
    if (Number.isFinite(until) && until > Date.now()) {
      keyCooldowns.set(route.keyId, until);
      return until;
    }
    if (stored) await env.KEY_HEALTH?.delete(`provider-cooldown:${route.keyId}`);
  } catch { /* fall back to isolate-local state */ }
  keyCooldowns.delete(route.keyId);
  return 0;
}
function parseToolCalls(provider: ProviderName, payload: Record<string, any>, tools?: ModelToolDefinition[]): ModelToolCall[] {
  if (provider === "gemini") {
    const parts = payload.candidates?.[0]?.content?.parts ?? [];
    return parts.flatMap((part: any) => {
      const call = part?.functionCall;
      if (!call || typeof call.name !== "string" || !call.args || typeof call.args !== "object" || Array.isArray(call.args)) return [];
      return [{ id: crypto.randomUUID(), name: internalToolName(call.name, tools), arguments: call.args as Record<string, unknown> }];
    }).slice(0, 8);
  }
  const calls = payload.choices?.[0]?.message?.tool_calls ?? [];
  return calls.slice(0, 8).flatMap((call: any) => {
    if (typeof call?.id !== "string" || typeof call?.function?.name !== "string") return [];
    try {
      const args = JSON.parse(call.function.arguments ?? "{}");
      return args && typeof args === "object" && !Array.isArray(args)
        ? [{ id: call.id, name: internalToolName(call.function.name, tools), arguments: args as Record<string, unknown> }]
        : [];
    } catch { return []; }
  });
}
function geminiToolProviderMessage(payload: Record<string, any>, calls: ModelToolCall[]): Record<string, unknown> | undefined {
  if (!calls.length) return undefined;
  const content = payload.candidates?.[0]?.content;
  const parts = content?.parts;
  if (!content || !Array.isArray(parts)) throw new Error("gemini_tool_call_history_invalid");
  const functionParts = parts.filter((part: any) => part && part.functionCall !== undefined);
  if (functionParts.length !== calls.length || functionParts.length > 8) {
    throw new Error("gemini_tool_call_history_invalid");
  }
  for (let index = 0; index < functionParts.length; index += 1) {
    const call = functionParts[index].functionCall;
    if (call?.name !== providerToolName(calls[index].name) || !call.args || typeof call.args !== "object" || Array.isArray(call.args)
      || JSON.stringify(call.args) !== JSON.stringify(calls[index].arguments)) {
      throw new Error("gemini_tool_call_history_invalid");
    }
  }
  return content as Record<string, unknown>;
}
function parseContent(provider: ProviderName, payload: Record<string, any>): string {
  if (provider === "gemini") return (payload.candidates?.[0]?.content?.parts ?? []).map((part: { text?: string }) => part.text ?? "").join("");
  const value = payload.choices?.[0]?.message?.content ?? "";
  return typeof value === "string" ? value : Array.isArray(value) ? value.map((x: any) => x.text ?? "").join("") : "";
}
export async function chat(env: RouterEnv, input: RouteRequest) {
  const normalizedInput = normalizeModelRequest(input, { version: "1" });
  const routes = candidates(env, normalizedInput.provider, normalizedInput.provider ? normalizedInput.model : undefined);
  if (!routes.length && input.provider === "xai" && env.XAI_API_ENABLED?.toLowerCase() !== "true") throw new Error("xAI API is disabled to prevent unexpected paid usage; enable XAI_API_ENABLED only after confirming API billing or free credits");
  if (!routes.length) throw new Error(input.provider ? `No configured API key for ${input.provider}` : "No AI provider API keys are configured");
  const failures: Failure[] = [];
  const requestDeadline = Date.now() + PROVIDER_REQUEST_DEADLINE_MS;
  const cooldowns = await Promise.all(routes.map(async route => ({ route, until: await getCooldownUntil(env, route) })));
  const eligible = cooldowns.filter(item => item.until <= Date.now()).map(item => item.route);
  if (!eligible.length) {
    const retryAfter = Math.max(1_000, Math.min(...cooldowns.map(item => item.until - Date.now())));
    throw new Error(`All configured keys are temporarily cooling down; retry_after_ms=${retryAfter}`);
  }
  const attemptList = eligible;
  for (const route of attemptList) {
    const remainingMs = requestDeadline - Date.now();
    if (remainingMs < 1_000) {
      failures.push({ provider: route.provider, key_name: route.keyName, reason: "request_time_budget_exhausted" });
      break;
    }
    try {
      const response = await callCandidate(route, normalizedInput, Math.min(PROVIDER_REQUEST_TIMEOUT_MS, remainingMs));
      if (!response.ok) {
        const policy = classifyHttp(response);
        const responseBody = await response.text();
        const detail = safeProviderErrorDetail(responseBody);
        const cooldown = response.status === 429 ? retryAfterMs(response, policy.cooldown) : policy.cooldown;
        await setCooldown(env, route, cooldown);
        failures.push({ provider: route.provider, key_name: route.keyName, status: response.status, reason: policy.reason, ...(detail ? { detail } : {}), ...(cooldown ? { retry_after_ms: cooldown } : {}) });
        if (!policy.retryable) throw new Error(`MANTU_REQUEST_ERROR:${policy.reason}:${detail}`);
        continue;
      }
      const payload = await response.json() as Record<string, any>;
      const content = parseContent(route.provider, payload);
      const toolCalls = parseToolCalls(route.provider, payload, normalizedInput.tools);
      if (!content && !toolCalls.length) {
        await setCooldown(env, route, 10_000);
        failures.push({ provider: route.provider, key_name: route.keyName, reason: "empty_model_response", retry_after_ms: 10_000 });
        continue;
      }
      keyCooldowns.delete(route.keyId);
      try { await env.KEY_HEALTH?.delete(`provider-cooldown:${route.keyId}`); } catch {}
      const rawUsage = payload.usage ?? payload.usageMetadata ?? {};
      const actualModel = typeof payload.model === "string" ? payload.model
        : typeof payload.modelVersion === "string" ? payload.modelVersion : route.model;
      const providerRequestId = (typeof payload.id === "string" && payload.id.trim())
        || response.headers.get("x-request-id")?.trim()
        || response.headers.get("x-goog-request-id")?.trim()
        || crypto.randomUUID();
      const normalizeTokens = (value: unknown): number => {
        const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
        return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
      };
      const costValue = rawUsage.cost_usd !== undefined ? rawUsage.cost_usd : rawUsage.cost;
      const reportedCost = typeof costValue === "number" ? costValue
        : typeof costValue === "string" && costValue.trim() ? Number(costValue) : NaN;
      return {
        provider: route.provider, model: actualModel, content, request_id: providerRequestId,
        tool_calls: toolCalls,
        ...(route.provider === "gemini" && toolCalls.length
          ? { provider_message: geminiToolProviderMessage(payload, toolCalls)! } : {}),
        usage: {
          input_tokens: normalizeTokens(rawUsage.prompt_tokens ?? rawUsage.promptTokenCount),
          output_tokens: normalizeTokens(rawUsage.completion_tokens ?? rawUsage.candidatesTokenCount),
          cost_usd: Number.isFinite(reportedCost) && reportedCost >= 0 ? reportedCost : null,
        },
        fallback_count: failures.length,
        failed_keys: failures.map(f => ({ provider: f.provider, key_name: f.key_name, reason: f.reason, status: f.status ?? null })),
      };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("MANTU_REQUEST_ERROR:")) throw new Error(error.message.slice("MANTU_REQUEST_ERROR:".length));
      const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      const cooldown = timeout ? 20_000 : 10_000;
      await setCooldown(env, route, cooldown);
      failures.push({ provider: route.provider, key_name: route.keyName, reason: timeout ? "timeout" : "network_or_response_error", retry_after_ms: cooldown });
    }
  }
  const summary = failures.map(f => `${f.provider}:${f.reason}${f.status ? `(${f.status})` : ""}${f.detail ? `:${f.detail}` : ""}`).join(", ");
  const recoveryWindows = failures.map(failure => failure.retry_after_ms ?? 0).filter(value => value > 0);
  const retryAfter = recoveryWindows.length ? Math.min(...recoveryWindows) : 0;
  throw new Error(`All available model keys failed${retryAfter ? `; retry_after_ms=${retryAfter}` : ""}: ${summary}`);
}
export function providerStatus(env: RouterEnv) {
  const status = {
    gemini: numberedKeys(env, KEY_PATTERNS.gemini).length,
    xai: numberedKeys(env, KEY_PATTERNS.xai).length,
    xai_enabled: env.XAI_API_ENABLED?.toLowerCase() === "true",
    openrouter: numberedKeys(env, KEY_PATTERNS.openrouter).length,
    total: 0,
    active_total: 0,
  };
  status.total = status.gemini + status.xai + status.openrouter;
  status.active_total = status.gemini + status.openrouter + (status.xai_enabled ? status.xai : 0);
  return status;
}
export async function verifyProviderKeys(env: RouterEnv) {
  const groups = [
    { provider: "gemini", pattern: KEY_PATTERNS.gemini, endpoint: "https://generativelanguage.googleapis.com/v1beta/models", headers: (key: string) => ({ "x-goog-api-key": key }) },
    { provider: "xai", pattern: KEY_PATTERNS.xai, endpoint: "https://api.x.ai/v1/models", headers: (key: string) => ({ Authorization: `Bearer ${key}` }) },
    { provider: "openrouter", pattern: KEY_PATTERNS.openrouter, endpoint: "https://openrouter.ai/api/v1/models", headers: (key: string) => ({ Authorization: `Bearer ${key}` }) },
  ] as const;
  return Promise.all(groups.flatMap(group => Object.entries(env)
    .filter(([name, value]) => group.pattern.test(name) && typeof value === "string" && !!value.trim())
    .map(async ([name, key]) => {
      try {
        const response = await fetch(group.endpoint, { method: "GET", headers: group.headers(key as string), signal: AbortSignal.timeout(8_000) });
        const policy = classifyHttp(response);
        return {
          provider: group.provider, key_name: name,
          status: response.ok ? "valid" : response.status === 401 || response.status === 403 ? "invalid" : response.status === 402 ? "billing_or_quota" : response.status === 429 ? "rate_limited" : "unavailable",
          http_status: response.status,
          ...(response.status === 429 ? { retry_after_ms: retryAfterMs(response, policy.cooldown) } : {}),
        };
      } catch (error) {
        return { provider: group.provider, key_name: name, status: "unavailable", http_status: null, reason: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network_error" };
      }
    })));
}

export * from "./provider-policy";
export * from "./routing-budget";
export * from "./routing-observability";
