# Mantu Model Routing

## Configured provider inventory
The Cloudflare Worker has eleven AI provider secrets:
- Google Gemini: 4 keys — `GEMINI_API_KEY1` through `GEMINI_API_KEY4`.
- xAI Grok: 5 keys — `Grok_API_KEY1` and `GROK_API_KEY2` through `GROK_API_KEY5`.
- OpenRouter: 2 keys — `OPEN_ROUTER_KEY1` and `OPEN_ROUTER_KEY2`.

All eleven keys are discovered and included in per-key diagnostics. Gemini (4) and OpenRouter (2) are eligible for automatic routing by default. The five Grok keys remain configured but require the explicit paid-usage opt-in described below. Groq is not configured. Secret values never appear in diagnostics, logs, source code, or responses.

## Default models and endpoints
- Gemini: `gemini-2.5-flash`, native `generateContent`.
- xAI Grok: `grok-4.7`, OpenAI-compatible `/v1/chat/completions`.
- OpenRouter: `openrouter/free`, OpenAI-compatible `/api/v1/chat/completions`.
- xAI API is usage-based; free access to the consumer Grok app does not itself mean API requests are free. The router will use configured Grok API keys as requested, but an account without API credits may return a billing/quota error. Check the account's actual billing/credits before relying on free usage. Official model list and pricing: https://docs.x.ai/developers/models and API quickstart: https://docs.x.ai/developers/quickstart

## Adaptive key rotation and recovery
1. Automatic routing tries Gemini, then OpenRouter. The five configured xAI Grok keys are detected and verified, but Grok API calls are disabled by default because xAI API usage is credit-funded and billed separately from the consumer Grok app. Set `XAI_API_ENABLED=true` only after explicitly deciding to use xAI API credits; once enabled, Grok is the final automatic fallback and can also be selected manually. Manual provider selection stays within that provider's keys.
2. HTTP 401/403 marks a key as unauthorized and cools it for five minutes; the system tries the next key.
3. HTTP 402 marks billing/credits exhausted and cools that key for one hour; other providers continue.
4. HTTP 429 observes `Retry-After` when present, otherwise cools the key for one minute.
5. HTTP 408/425, 5xx, timeout, and network failures trigger short cooldowns and fallback to another key/provider. Each attempt is capped at 8 seconds and one Worker request uses at most a 24-second model-routing budget; untried keys remain available on the next request.
6. HTTP 404 model/endpoint mismatches are isolated to that route and do not disable other providers.
7. HTTP 400/422 invalid request errors stop fallback because repeating the same malformed request on other keys will not fix it.
8. Cooldowns are temporary and stored in Cloudflare KV, so separate Worker isolates can share recovery state. A key becomes eligible again after its cooldown and can recover automatically. If every key is cooling, Mantu waits until the earliest cooldown expires and returns HTTP 503 with a `Retry-After` header; it does not probe keys early or hammer an exhausted provider. When all attempted keys fail, the router returns the earliest recovery window. Queue consumers use that recovery window for their next retry (capped at one hour) instead of retrying every 30 seconds.
9. The router reports safe key slot names and failure classes only; never logs or returns credential values.
10. Provider diagnostics can verify each key without returning its value.

## Provider usage metadata
Successful model calls expose a provider request identifier (provider response ID or request header, with a generated unique fallback) and normalized input/output token counts. A USD cost is returned only when the provider response explicitly reports a finite non-negative cost; otherwise it is `null`. Mantu must not infer a zero-dollar call or fabricate prices from token counts. Engineering-run usage rows can use the request identifier for idempotency when the engineering executor is connected to the router; this metadata addition alone does not yet connect the Engineering Agent to live provider calls.

Provider usage normalization accepts only non-negative safe-integer token counts (invalid/missing counters become zero) and preserves missing or null cost as unknown (`null`). Request IDs prefer provider response IDs and request headers before generating a unique fallback. These fields are telemetry, not proof that a provider billed a particular amount; budget accounting must use only an explicitly reported cost.

## Important billing distinction
An xAI/Grok app subscription or free app quota is separate from xAI developer API billing. xAI's API is usage-based and may require prepaid credits. Mantu does not assume that a key is free simply because it exists. The user's five configured Grok keys are preserved and verified, but generation requests stay disabled until `XAI_API_ENABLED=true` is deliberately configured. Account billing/quota responses are handled without crashing the workflow.
