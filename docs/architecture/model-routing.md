# Mantu Model Routing

## Provider adapters
The shared router supports OpenAI-compatible endpoints:
- xAI Grok: `https://api.x.ai/v1`
- Groq: `https://api.groq.com/openai/v1`
- OpenRouter: `https://openrouter.ai/api/v1`

Gemini requires a dedicated adapter because its request/response format differs; it is intentionally not mislabeled as OpenAI-compatible.

## Routing rules
1. A manually selected provider is strict: only keys for that provider are tried.
2. Automatic mode tries configured providers in deterministic order.
3. Multiple keys for one provider are rotated in configured order as fallbacks.
4. Authentication, rate-limit, server, and network failures move to the next candidate.
5. No key value is returned to clients; diagnostics expose only status and HTTP code.
6. Add per-user quotas, request timeouts, bounded retries, usage accounting, and cancellation before production rollout.
