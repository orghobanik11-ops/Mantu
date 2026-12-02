# Mantu API

Cloudflare Worker API source for the Mantu Personal AI OS.

## Routes

- `GET /` — service identity.
- `GET /health` — service state, database configuration, and provider-key counts (never values).
- `GET /__mantu_diag` — protected database connectivity check; requires `Authorization: Bearer <MANTU_DIAGNOSTIC_TOKEN>`.
- `GET /__mantu_diag?verify_providers=1` — protected per-key verification for Gemini, xAI Grok, and OpenRouter. Returns key slot names and validity status only, never credentials.
- `POST /chat` — Neon Auth JWT-protected AI chat, Master Brain task assessment, provider fallback, and message persistence.
- `GET /conversations` — authenticated conversation list.
- `GET /agents` — authenticated system and user agent registry.
- `POST /tasks` — create a persisted background workflow and enqueue it.
- `GET /tasks/:id` — authenticated task/workflow status.
- `GET /workflows` — authenticated recent workflow activity.
- `GET /conversations/:id/messages` — authenticated conversation history.
- `GET /memories` and `POST /memories` — authenticated user memory retrieval and storage.

## Runtime configuration

- `DATABASE_URL`: Neon pooled connection string for the least-privilege `mantu_app` role.
- Gemini: numbered `GEMINI_API_KEY*` Worker Secrets.
- xAI Grok: numbered `GROK_API_KEY*` Worker Secrets (the first existing slot may be `Grok_API_KEY1`).
- OpenRouter: numbered `OPEN_ROUTER_KEY*` Worker Secrets.
- `MANTU_DIAGNOSTIC_TOKEN`: protects diagnostics.

Neon Auth JWT signatures are verified against the branch JWKS endpoint. Provider credentials remain server-side. User-owned rows are selected and mutated only after mapping the authenticated subject to an application user.

## Deployment note

This source is not live until the monorepo is bundled and deployed to the Cloudflare Worker. The current GitHub deploy workflow requires the repository secret `CLOUDFLARE_API_TOKEN` and repository variable `CLOUDFLARE_ACCOUNT_ID`. A skipped deployment is not a successful runtime deployment.
