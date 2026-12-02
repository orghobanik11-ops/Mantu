# Mantu Model Routing

## Active provider set
Mantu is configured for the API keys currently present in the user's Cloudflare Worker:
- Google Gemini: four keys, `GEMINI_API_KEY1` through `GEMINI_API_KEY4`.
- xAI Grok: five keys, `Grok_API_KEY1` and `GROK_API_KEY2` through `GROK_API_KEY5`.
- OpenRouter: one key, `OPEN_ROUTER_KEY1`.

That is ten provider-key secrets visible in Cloudflare at the time of verification, plus `DATABASE_URL` and the protected diagnostic token. The user referred to eleven API keys; the currently listed Worker secrets expose ten provider-key slots. Do not invent or assume an eleventh key. Use every verified key above; reconcile the missing slot only if it appears in the Worker secret list later.

## API formats
- Gemini uses the native `generateContent` endpoint and `x-goog-api-key` header.
- xAI Grok uses `https://api.x.ai/v1/chat/completions` with bearer auth.
- OpenRouter uses `https://openrouter.ai/api/v1/chat/completions` with bearer auth.

## Routing rules
1. Automatic mode tries configured keys in order: Gemini keys 1-4, Grok keys 1-5, then OpenRouter key 1.
2. A manually selected provider is strict and only tries that provider's configured keys.
3. A failed key moves to the next key; when all keys for one provider fail, routing continues to the next provider in automatic mode.
4. Groq is not configured and is excluded from the active router.
5. Provider key values are never returned to clients.
6. The deployed Worker is not considered integrated until it runs the repository router and passes runtime diagnostics.
