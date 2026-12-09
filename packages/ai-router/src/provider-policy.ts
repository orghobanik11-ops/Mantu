export type CatalogProviderId = "gemini" | "xai" | "openrouter";
export type ModelCapability = "chat" | "structured_output" | "tool_calling" | "vision" | "embeddings";
export type ProviderDescriptor = {
  id: CatalogProviderId;
  endpoint: string;
  credentialSlots: string[];
  optInRequired: boolean;
};
export type ModelDescriptor = {
  id: string;
  provider: CatalogProviderId;
  capabilities: ModelCapability[];
  lifecycle: "default" | "preview" | "deprecated";
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
};
export type ProviderCatalog = { version: string; providers: ProviderDescriptor[]; models: ModelDescriptor[] };
export type ModelRequestPolicy = {
  version: string;
  allowedProviders?: CatalogProviderId[];
  deniedProviders?: CatalogProviderId[];
  requiredCapabilities?: ModelCapability[];
  maxMessages?: number;
  maxMessageChars?: number;
  maxTotalChars?: number;
  maxOutputTokens?: number;
};
export type ModelToolDefinition = { name: string; description: string; parameters: Record<string, unknown> };
export type ModelToolCall = { id: string; name: string; arguments: Record<string, unknown> };
export type NormalizedModelRequest = {
  provider?: CatalogProviderId;
  model?: string;
  messages: Array<{
    role: "system" | "user" | "assistant" | "tool";
    content: string;
    name?: string;
    tool_call_id?: string;
    tool_calls?: ModelToolCall[];
    provider_message?: Record<string, unknown>;
  }>;
  tools?: ModelToolDefinition[];
  temperature?: number;
  max_tokens?: number;
  policyVersion: string;
};
export type CatalogValidation = { valid: boolean; errors: string[] };

const PROVIDER_ENDPOINTS: Record<CatalogProviderId, string> = {
  gemini: "https://generativelanguage.googleapis.com",
  xai: "https://api.x.ai",
  openrouter: "https://openrouter.ai",
};

/** Descriptors contain public metadata only; credential values never enter the catalog. */
export const DEFAULT_PROVIDER_CATALOG: ProviderCatalog = {
  version: "1",
  providers: [
    { id: "gemini", endpoint: PROVIDER_ENDPOINTS.gemini, credentialSlots: ["GEMINI_API_KEY"], optInRequired: false },
    { id: "xai", endpoint: PROVIDER_ENDPOINTS.xai, credentialSlots: ["GROK_API_KEY"], optInRequired: true },
    { id: "openrouter", endpoint: PROVIDER_ENDPOINTS.openrouter, credentialSlots: ["OPEN_ROUTER_KEY", "OPENROUTER_API_KEY"], optInRequired: false },
  ],
  models: [
    { id: "gemini-3.5-flash-lite", provider: "gemini", capabilities: ["chat", "tool_calling"], lifecycle: "default", contextWindow: null, maxOutputTokens: null },
    { id: "grok-4.7", provider: "xai", capabilities: ["chat"], lifecycle: "default", contextWindow: null, maxOutputTokens: null },
    { id: "openrouter/free", provider: "openrouter", capabilities: ["chat"], lifecycle: "default", contextWindow: null, maxOutputTokens: null },
  ],
};

const PROVIDERS = new Set<CatalogProviderId>(["gemini", "xai", "openrouter"]);
const CAPABILITIES = new Set<ModelCapability>(["chat", "structured_output", "tool_calling", "vision", "embeddings"]);
const ROLES = new Set(["system", "user", "assistant", "tool"]);
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function boundedInteger(value: unknown, minimum: number, maximum: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= minimum && (value as number) <= maximum;
}

export function validateProviderCatalog(catalog: ProviderCatalog): CatalogValidation {
  const errors: string[] = [];
  if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) return { valid: false, errors: ["catalog_invalid"] };
  if (typeof catalog.version !== "string" || !/^[a-zA-Z0-9._-]{1,40}$/.test(catalog.version)) errors.push("catalog_version_invalid");
  if (!Array.isArray(catalog.providers) || catalog.providers.length > 20 || !Array.isArray(catalog.models) || catalog.models.length > 500) {
    return { valid: false, errors: [...errors, "catalog_size_invalid"] };
  }
  const providerIds = new Set<string>();
  for (const provider of catalog.providers) {
    if (!provider || typeof provider !== "object" || !PROVIDERS.has(provider.id) ||
      typeof provider.endpoint !== "string" || !provider.endpoint.startsWith("https://") ||
      typeof provider.optInRequired !== "boolean" || !Array.isArray(provider.credentialSlots) ||
      provider.credentialSlots.length > 20 || provider.credentialSlots.some(slot => typeof slot !== "string" || !/^[A-Z][A-Z0-9_]{1,63}$/.test(slot))) {
      errors.push("provider_descriptor_invalid");
      continue;
    }
    if (providerIds.has(provider.id)) errors.push("provider_duplicate");
    providerIds.add(provider.id);
    let endpoint: URL | null = null;
    try { endpoint = new URL(provider.endpoint); } catch { /* reported below */ }
    if (!endpoint || endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.port ||
      endpoint.origin !== PROVIDER_ENDPOINTS[provider.id]) errors.push("provider_endpoint_not_allowed");
    if (new Set(provider.credentialSlots).size !== provider.credentialSlots.length) errors.push("provider_credential_slot_duplicate");
  }
  const modelIds = new Set<string>();
  for (const model of catalog.models) {
    if (!model || typeof model !== "object" || typeof model.id !== "string" ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(model.id) || !PROVIDERS.has(model.provider) ||
      !Array.isArray(model.capabilities) || model.capabilities.length > CAPABILITIES.size ||
      model.capabilities.some(capability => !CAPABILITIES.has(capability)) ||
      !["default", "preview", "deprecated"].includes(model.lifecycle) ||
      (model.contextWindow !== undefined && model.contextWindow !== null && !boundedInteger(model.contextWindow, 1, 10_000_000)) ||
      (model.maxOutputTokens !== undefined && model.maxOutputTokens !== null && !boundedInteger(model.maxOutputTokens, 1, 1_000_000))) {
      errors.push("model_descriptor_invalid");
      continue;
    }
    const key = model.id.toLowerCase();
    if (modelIds.has(key)) errors.push("model_duplicate");
    modelIds.add(key);
    if (!providerIds.has(model.provider)) errors.push("model_provider_missing");
    if (new Set(model.capabilities).size !== model.capabilities.length) errors.push("model_capability_duplicate");
  }
  return { valid: errors.length === 0, errors: [...new Set(errors)] };
}

export function normalizeModelRequest(
  input: unknown,
  policy: ModelRequestPolicy,
): NormalizedModelRequest {
  if (!policy || typeof policy !== "object" || typeof policy.version !== "string" ||
    !/^[a-zA-Z0-9._-]{1,40}$/.test(policy.version)) throw new Error("model_policy_invalid");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("model_request_invalid");
  const value = input as Record<string, unknown>;
  const maxMessages = policy.maxMessages ?? 100;
  const maxMessageChars = policy.maxMessageChars ?? 32_000;
  const maxTotalChars = policy.maxTotalChars ?? 128_000;
  const maxOutputTokens = policy.maxOutputTokens ?? 32_768;
  if (![maxMessages, maxMessageChars, maxTotalChars, maxOutputTokens].every(Number.isSafeInteger) ||
    maxMessages < 1 || maxMessages > 200 || maxMessageChars < 1 || maxMessageChars > 128_000 ||
    maxTotalChars < 1 || maxTotalChars > 512_000 || maxOutputTokens < 1 || maxOutputTokens > 1_000_000) {
    throw new Error("model_policy_limits_invalid");
  }
  if (!Array.isArray(value.messages) || value.messages.length < 1 || value.messages.length > maxMessages) {
    throw new Error("model_messages_invalid");
  }
  let totalChars = 0;
  let hasUser = false;
  const messages = value.messages.map((message: unknown) => {
    if (!message || typeof message !== "object" || Array.isArray(message)) throw new Error("model_message_invalid");
    const item = message as Record<string, unknown>;
    if (typeof item.role !== "string" || !ROLES.has(item.role) || typeof item.content !== "string" ||
      item.content.length > maxMessageChars || CONTROL.test(item.content)) throw new Error("model_message_invalid");
    totalChars += item.content.length;
    if (item.role === "user") hasUser = true;
    const normalized: NormalizedModelRequest["messages"][number] = {
      role: item.role as "system" | "user" | "assistant" | "tool",
      content: item.content,
    };
    if (item.role === "tool") {
      if (typeof item.name !== "string" || !/^[a-z][a-z0-9_.-]{1,63}$/.test(item.name)
        || typeof item.tool_call_id !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(item.tool_call_id)) {
        throw new Error("model_tool_result_invalid");
      }
      normalized.name = item.name;
      normalized.tool_call_id = item.tool_call_id;
    }
    if (item.provider_message !== undefined) {
      if (item.role !== "assistant" || !item.provider_message || typeof item.provider_message !== "object" || Array.isArray(item.provider_message)
        || !Array.isArray((item.provider_message as Record<string, unknown>).parts)) {
        throw new Error("model_provider_message_invalid");
      }
      if (new TextEncoder().encode(JSON.stringify(item.provider_message)).byteLength > 32 * 1024) {
        throw new Error("model_provider_message_too_large");
      }
      normalized.provider_message = item.provider_message as Record<string, unknown>;
    }
    if (item.tool_calls !== undefined) {
      if (item.role !== "assistant" || !Array.isArray(item.tool_calls) || item.tool_calls.length < 1 || item.tool_calls.length > 8) {
        throw new Error("model_tool_calls_invalid");
      }
      normalized.tool_calls = item.tool_calls.map((call: unknown) => {
        if (!call || typeof call !== "object" || Array.isArray(call)) throw new Error("model_tool_call_invalid");
        const row = call as Record<string, unknown>;
        if (typeof row.id !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(row.id)
          || typeof row.name !== "string" || !/^[a-z][a-z0-9_.-]{1,63}$/.test(row.name)
          || !row.arguments || typeof row.arguments !== "object" || Array.isArray(row.arguments)) {
          throw new Error("model_tool_call_invalid");
        }
        if (new TextEncoder().encode(JSON.stringify(row.arguments)).byteLength > 12 * 1024) {
          throw new Error("model_tool_call_too_large");
        }
        return { id: row.id, name: row.name, arguments: row.arguments as Record<string, unknown> };
      });
    }
    return normalized;
  });
  let nonSystemSeen = false;
  for (const message of messages) {
    if (message.role === "system" && nonSystemSeen) throw new Error("model_message_order_invalid");
    if (message.role !== "system") nonSystemSeen = true;
  }
  if (totalChars > maxTotalChars || !hasUser) throw new Error(totalChars > maxTotalChars ? "model_request_too_large" : "model_user_message_required");
  const provider = value.provider;
  if (provider !== undefined && !PROVIDERS.has(provider as CatalogProviderId)) throw new Error("model_provider_invalid");
  const allowed = policy.allowedProviders;
  const denied = policy.deniedProviders ?? [];
  if (provider !== undefined && ((allowed && !allowed.includes(provider as CatalogProviderId)) || denied.includes(provider as CatalogProviderId))) {
    throw new Error("model_provider_not_allowed");
  }
  if (allowed && allowed.some(item => !PROVIDERS.has(item))) throw new Error("model_policy_provider_invalid");
  if (denied.some(item => !PROVIDERS.has(item))) throw new Error("model_policy_provider_invalid");
  const model = value.model;
  if (model !== undefined && (typeof model !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(model))) {
    throw new Error("model_id_invalid");
  }
  if (value.temperature !== undefined && (typeof value.temperature !== "number" || !Number.isFinite(value.temperature) || value.temperature < 0 || value.temperature > 2)) {
    throw new Error("model_temperature_invalid");
  }
  if (value.max_tokens !== undefined && !boundedInteger(value.max_tokens, 1, maxOutputTokens)) throw new Error("model_output_limit_invalid");
  let tools: ModelToolDefinition[] | undefined;
  if (value.tools !== undefined) {
    if (!Array.isArray(value.tools) || value.tools.length > 16) throw new Error("model_tools_invalid");
    const names = new Set<string>();
    tools = value.tools.map((tool: unknown) => {
      if (!tool || typeof tool !== "object" || Array.isArray(tool)) throw new Error("model_tool_invalid");
      const row = tool as Record<string, unknown>;
      if (typeof row.name !== "string" || !/^[a-z][a-z0-9_.-]{1,63}$/.test(row.name)
        || names.has(row.name) || typeof row.description !== "string" || !row.description.trim()
        || row.description.length > 1000 || !row.parameters || typeof row.parameters !== "object"
        || Array.isArray(row.parameters) || (row.parameters as Record<string, unknown>).type !== "object") {
        throw new Error("model_tool_invalid");
      }
      names.add(row.name);
      const serialized = JSON.stringify(row.parameters);
      if (new TextEncoder().encode(serialized).byteLength > 12 * 1024) throw new Error("model_tool_schema_too_large");
      return { name: row.name, description: row.description, parameters: row.parameters as Record<string, unknown> };
    });
  }
  if (tools) {
    const allowedTools = new Set(tools.map(tool => tool.name));
    for (const message of messages) {
      if (message.tool_calls?.some(call => !allowedTools.has(call.name))) throw new Error("model_tool_call_not_declared");
    }
  }
  return {
    ...(provider !== undefined ? { provider: provider as CatalogProviderId } : {}),
    ...(model !== undefined ? { model: model as string } : {}),
    messages,
    ...(tools ? { tools } : {}),
    ...(value.temperature !== undefined ? { temperature: value.temperature as number } : {}),
    ...(value.max_tokens !== undefined ? { max_tokens: value.max_tokens as number } : {}),
    policyVersion: policy.version,
  };
}

export function resolveCatalogModel(
  catalog: ProviderCatalog,
  request: NormalizedModelRequest,
  requiredCapabilities: ModelCapability[] = ["chat"],
): ModelDescriptor {
  const validation = validateProviderCatalog(catalog);
  if (!validation.valid) throw new Error("provider_catalog_invalid");
  const eligible = catalog.models.filter(model =>
    model.lifecycle !== "deprecated" &&
    (!request.provider || model.provider === request.provider) &&
    (!request.model || model.id === request.model) &&
    requiredCapabilities.every(capability => model.capabilities.includes(capability)),
  );
  if (!eligible.length) throw new Error(request.model ? "requested_model_unavailable_or_incompatible" : "no_compatible_model");
  if (request.model && eligible.length !== 1) throw new Error("requested_model_ambiguous");
  return { ...eligible[0], capabilities: [...eligible[0].capabilities] };
}
