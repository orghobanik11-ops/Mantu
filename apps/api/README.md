# Mantu API

Cloudflare Worker API foundation.

## Endpoints
- `GET /` — service identity.
- `GET /health` — non-secret configuration health.
- `GET /__mantu_diag` — protected provider-key validation; requires the diagnostic bearer token.
- `POST /v1/chat/completions` — planned integration point for the shared model router.

Provider credentials are Worker Secrets only. Never expose them to browser code or logs.
