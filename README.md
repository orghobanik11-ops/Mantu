# Mantu — Personal AI OS

Mantu is a personal, web-based AI operating system built around a Master Brain, provider routing, persistent memory, and a developer workspace.

## Implemented foundation

- Next.js 15 + TypeScript responsive workspace UI.
- Bubble-free chat layout, sidebar, composer, theme toggle, and activity panel.
- Neon Managed Better Auth sign-in and sign-up UI.
- Authenticated chat API with Neon JWT verification.
- Neon PostgreSQL persistence for users, conversations, messages, and model usage.
- Conversation history list and restore.
- User memory read/write API; saved memories are added to chat context as untrusted reference data.
- Background task creation and progress API, with Cloudflare Queue + dead-letter queue infrastructure.
- Adaptive specialist subagents (researcher, builder, connector, memory curator) run in parallel for complex workflows; dependency-gated Master Brain synthesis and Reviewer validation follow, with duplicate-delivery protection and per-agent usage/audit records.
- Private Neon Object Storage bucket mantu-files provisioned for future uploads (Worker S3 credentials still need to be wired).
- Live workflow activity list and background task submission in the chat UI.
- Multi-provider router detects all 11 configured keys: 4 Gemini, 5 xAI Grok, and 2 OpenRouter. Gemini and OpenRouter are enabled by default; xAI Grok API calls are opt-in via XAI_API_ENABLED=true to prevent unexpected charges. It rotates keys on rate limits, timeouts, invalid credentials, billing/quota errors, and provider outages; cooldowns are persisted in Cloudflare KV and automatically expire so recovered keys are retried.
- Master Brain task classification (low/medium/high), multilingual Bengali/English intent hints, and task-aware system policy.
- Unit tests for routing, fallback, orchestration, and Master Brain assessment.

## Current provider secret names

- Gemini: GEMINI_API_KEY1...
- xAI Grok: GROK_API_KEY1... (the first existing key may use mixed-case Grok_API_KEY1); API use may be billable depending on the xAI account's credit balance and terms.
- OpenRouter: OPEN_ROUTER_KEY1...
- Database: DATABASE_URL
- Diagnostics: MANTU_DIAGNOSTIC_TOKEN
- Provider health KV binding: KEY_HEALTH (MANTU_PROVIDER_HEALTH namespace)

Groq is not part of the active provider set.

Cloudflare deployment credentials and release steps: [docs/deployment/cloudflare.md](docs/deployment/cloudflare.md).

## Run locally

1. Copy apps/web/.env.example to apps/web/.env.local.
2. Confirm NEXT_PUBLIC_NEON_AUTH_URL points to the Neon Auth branch URL.
3. Set MANTU_API_URL to the deployed Mantu Worker URL.
4. Install and run:

```bash
npm install
npm run dev
```

Then open http://localhost:3000.

## API routes

- Worker GET /health: service and configured provider-key counts.
- Worker GET /__mantu_diag: protected database connectivity check.
- Worker POST /providers/verify: authenticated checks for all configured API keys (key values are never returned).
- Worker POST /dev/collaborate: optional authenticated development-only multi-provider collaboration (2–3 parallel specialists plus an independent reviewer), with per-call token bounds and usage metering. It is disabled by default and requires MANTU_DEV_COLLAB_ENABLED=true; xAI still separately requires XAI_API_ENABLED=true.

Example development request (after enabling the two flags in a non-production environment):

```json
{
  "task": "Review the Mantu provider failover and propose a tested improvement.",
  "roles": [
    { "id": "architecture", "provider": "gemini", "instruction": "Assess architecture and compatibility." },
    { "id": "implementation", "provider": "xai", "instruction": "Find a minimal implementation and edge cases." },
    { "id": "security", "provider": "openrouter", "instruction": "Review isolation, secrets, and cost controls." }
  ],
  "reviewer_provider": "gemini",
  "max_tokens": 1000
}
```

Send it to `POST /dev/collaborate` with the user's Neon Auth bearer token. The response contains each specialist's findings, reviewer synthesis, sanitized model/request metadata, token usage, and the number of usage rows recorded. This endpoint provides analysis only: it does not write repository files, run shell commands, or deploy code.
- Worker POST /chat: authenticated AI chat and persistence.
- Worker GET /conversations: authenticated conversation list.
- Worker GET /conversations/:id/messages: authenticated conversation history.
- Worker GET /learning/overview, GET|POST /learning/curricula, GET|POST /learning/jobs, GET /learning/knowledge, and GET /learning/teachers: authenticated, owner-scoped Learning Master operations using the isolated LEARNING_DATABASE_URL.
- Worker GET|POST /learning/conversations, GET /learning/conversations/:id/messages, and POST /learning/chat: separate Learning Master chat and conversation history. Chat compares independent teacher drafts and is rate-limited to 10 user messages per minute.
- Worker POST /learning/evidence and POST /learning/knowledge/:id/review: attach source metadata/excerpts and explicitly review unverified candidates. Guarded source ingestion accepts 1–5 owner-submitted HTTPS URLs from exact hostname allowlists, extracts HTML/plain text, fingerprints content, and stores it as unverified evidence. It does not perform open-web discovery or broad crawling.
- Learning Queue consumers persist teacher sessions and unverified knowledge candidates; independent external evidence and practical verification are still required before knowledge can be used by the Platform.
- Worker GET|POST /memories: authenticated user memory read/write.
- Next.js proxies Platform chat, Learning Master chat, conversations, evidence, and memories to the Worker without exposing provider keys.

## Deployment and verification boundary

The repository contains the Worker implementation and a GitHub Actions deployment workflow. The currently deployed Cloudflare Worker still needs the latest monorepo bundle deployed before the new authenticated Platform and Learning Master chat routes are live. GitHub Actions deployment is skipped unless the repository has the required Cloudflare deployment credentials. Never treat a passing unit test as proof of a live Worker runtime connection.

## Engineering roadmap and open-source reuse

- The full project is tracked in evidence-based batches of 50 engineering tasks: [Mantu 50-task roadmap](docs/roadmap/50-task-batches.md). The 600-task target is provisional; completion is measured by deliverables and validation, not checklist counts.
- Third-party repositories, code, packages and skills are evaluated under the [open-source adoption and license policy](docs/architecture/open-source-adoption.md). No repository is copied wholesale or treated as approved merely because it is public/free.

## Planned next stages

- Autonomous Engineering Agent foundation: owner-scoped durable runs/tasks/outbox, dependency and budget validation, pause/resume/cancel APIs, lease recovery/reconciliation, and a dashboard at `/engineering`. The schema is applied only to `learning-master-dev`. Feature-flagged queue dispatch, lease-aware consumer core, guarded GitHub branch adapter/executor, deterministic patch-review gate, and Gemini/OpenRouter reviewer adapter now exist as primitives. A live Cloudflare Queue consumer, authenticated isolated runner evidence, durable review records, scoped GitHub App credentials, and end-to-end worker wiring remain pending; no task is yet executing autonomously. See [the architecture and safety contract](docs/architecture/autonomous-engineering-agent.md).
- Agent registry, handoffs, reviewer stage, and live task graph.
- Open-web source discovery, broad crawling, and independent verification pipeline beyond owner-submitted allowlisted URLs.
- Practical runtime execution has an initial JavaScript-only tier: owner-scoped practical code artifacts run in fresh Cloudflare Dynamic Worker isolates with no app bindings or outbound network, a 50 ms CPU cap, 2 s host timeout, and bounded source/output. Runtime output is stored as untrusted evidence and never automatically verifies mastery. Python/TypeScript, shell/build execution, dependency installation, and runtime mastery gates remain deferred. Objective multiple-choice checks remain server-graded; static Gemini/OpenRouter reviews and explicit static-only human approval remain separate.
- Connector/MCP manager and broader research pipeline.
- Isolated coding sandbox, preview, and controlled deployment.
- Voice and desktop companion.

Security baseline: provider keys stay server-side; JWT signatures are verified; user data is scoped by authenticated identity; external content is untrusted; destructive or production actions require approval.
