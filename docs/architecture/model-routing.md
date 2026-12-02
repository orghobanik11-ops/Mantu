# Mantu Model Routing

## Provider adapters
The shared router supports four providers:
- Google Gemini: `https://generativelanguage.googleapis.com/v1beta` using the native `generateContent` format and `x-goog-api-key` header.
- xAI Grok: `https://api.x.ai/v1` using OpenAI-compatible chat completions.
- Groq: `https://api.groq.com/openai/v1` using OpenAI-compatible chat completions.
- OpenRouter: `https://openrouter.ai/api/v1` using OpenAI-compatible chat completions.

## Cloudflare Worker secret names
Configure keys as Worker secrets, never as plaintext vars or frontend environment values:
- Gemini: `GEMINI_API_KEY`, optional additional keys `GEMINI_API_KEY1`, `GEMINI_API_KEY2`.
- xAI: `GROK_API_KEY`, `Grok_API_KEY1`, `GROK_API_KEY2`.
- Groq: `GROQ_API_KEY`, `GROQ_API_KEY1`, `GROQ_API_KEY2`.
- OpenRouter: `OPENROUTER_API_KEY`.

The existing Worker account currently has three xAI/Grok key secrets and does not yet have verified Gemini, Groq, or OpenRouter secrets. A configured secret is not proof that its key is valid.

## Routing rules
1. A manually selected provider is strict: only keys for that provider are tried.
2. Automatic mode tries configured providers in deterministic order: Gemini, xAI, Groq, then OpenRouter.
3. Multiple keys for one provider are tried in configured order as fallbacks.
4. Automatic fallback uses each provider's own default model; a manual model override is applied only to the explicitly selected provider.
5. Authentication, rate-limit, server, and network failures move to the next candidate.
6. Key values and raw provider error bodies are never returned to clients.
7. Before production rollout, add per-user quotas, request timeouts, bounded retries, usage accounting, cancellation, and user authentication.

## Current implementation boundary
The provider router is implemented in `packages/ai-router` with unit tests. The deployed Worker has not yet been wired to this package, so the repository implementation and live API runtime must not be treated as the same deployment.


## Active account configuration (2026-12-02)
The user has xAI Grok credentials configured, but does not have Groq credentials. Treat Groq as unavailable/inactive for the current account. The router may retain its generic Groq adapter for future optional use, but it must not be described as configured or tested. Do not ask the user to create or supply Groq credentials unless they later choose to add Groq.
