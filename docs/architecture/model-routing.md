# Mantu Model Routing

## Active free-first provider set
The current Cloudflare Worker secret inventory contains eleven provider keys:
- Google Gemini: four keys, `GEMINI_API_KEY1` through `GEMINI_API_KEY4`.
- xAI Grok: five keys, `Grok_API_KEY1` and `GROK_API_KEY2` through `GROK_API_KEY5`.
- OpenRouter: two keys, `OPEN_ROUTER_KEY1` and `OPEN_ROUTER_KEY2`.

The key presence is not proof that API calls are free. xAI's official API pricing states that API usage is billed per token, so the five Grok keys are detected but **xAI API execution is disabled by default**. Only enable it by setting the Worker variable `ALLOW_PAID_XAI_API=true` after explicit user approval and confirming the account's billing/credits. Never automatically call the paid Grok API just because a key exists. See xAI API pricing: https://docs.x.ai/developers/pricing

## Free routing
- Gemini default: `gemini-2.5-flash`.
- OpenRouter default: `openrouter/free`, which dynamically routes to currently available free models rather than a paid model.
- Groq is not configured or included.
- xAI Grok remains a separately implemented optional provider, disabled by default.

OpenRouter free variants are rate-limited; its free-model page currently documents 20 requests/minute and 50 requests/day for free variants. https://openrouter.ai/collections/free-models/

## API formats
- Gemini uses native `generateContent` and `x-goog-api-key`.
- xAI Grok uses `https://api.x.ai/v1/chat/completions` with bearer auth, but only after the paid opt-in variable is explicitly enabled.
- OpenRouter uses `https://openrouter.ai/api/v1/chat/completions` with bearer auth and `openrouter/free` by default.

## Routing rules
1. Automatic mode tries configured Gemini keys in numeric order, then OpenRouter keys in numeric order.
2. xAI keys are excluded from automatic and manual routing unless `ALLOW_PAID_XAI_API=true`.
3. A manually selected provider is strict and only tries that provider's configured keys.
4. A failed key moves to the next key; after all keys for a provider fail, automatic routing continues to the next eligible free provider.
5. Numbered keys are discovered dynamically; the router currently detects 4 Gemini + 5 Grok + 2 OpenRouter = 11 keys.
6. Provider diagnostics return key slot names and status only, never key values.
7. The deployed Worker is not considered integrated until the monorepo bundle is deployed and runtime diagnostics pass.
