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

## Learning Master API

- `GET /learning/overview` — authenticated counts for curricula, jobs, assessments, and verified knowledge.
- `GET /learning/curricula` and `POST /learning/curricula` — list curricula or create a four-stage fundamentals-to-advanced curriculum.
- `GET /learning/jobs` and `POST /learning/jobs` — inspect jobs or enqueue an idempotent learning task for an owned curriculum topic.
- `GET /learning/knowledge` — list evidence-reviewed knowledge items. Teacher-generated lesson output is stored separately and remains `unverified`.

Learning jobs use the independent `mantu-learning` Queue and `mantu-learning-dlq`, not the Platform task queue. The worker claims jobs with expiring leases, stores teacher sessions and audit events, and uses bounded exponential retries. It never promotes a teacher response to verified knowledge. The current worker generates lesson/research-plan/practice/assessment drafts; independent web-source ingestion and evidence verification are separate capabilities still to be integrated.

Before deployment, create both Cloudflare Queues:
```sh
npx wrangler queues create mantu-learning
npx wrangler queues create mantu-learning-dlq
```

Apply `packages/learning-core/schema.sql` to a dedicated development branch after confirming the base `public.app_users(id)` contract. The hourly cron is configured, but `LEARNING_AUTORUN_ENABLED` is deliberately `false` by default to prevent unexpected provider usage. Enable it only after the schema and both queues are provisioned and usage limits are set.

### Practical skill assessments

- `GET|POST /learning/practical-assessments` — list assessments or atomically create an owner-scoped draft skill, bounded practical challenge, and audit record.
- `POST /learning/practical-assessments/:id/submit` — validate and store one artifact per task, with strict size/type limits. Revisions are allowed after a review requests changes.
- `POST /learning/practical-assessments/:id/review` — request independent Gemini and OpenRouter static reviews. Reviewer evidence must quote text present in the submitted artifact; distinct providers, evidence, and no unresolved concerns/limitations are required for approval readiness.
- `POST /learning/practical-assessments/:id/approve` — the authenticated owner must explicitly acknowledge static-review-only approval. The skill is marked `approved` with an audit record and explicit `sandbox_execution=not_available` metadata.

This is not a code sandbox: submitted code is never executed, and URL artifacts are not fetched. Static-review approval is not runtime-tested skill mastery. Artifacts are currently stored in bounded JSONB fields in the Learning database, not object storage. The Learning Master dashboard now exposes challenge creation, artifact submission/revision, independent review, and explicit static-review approval. An isolated execution sandbox remains future work.

## Deployment note

This source is not live until the monorepo is bundled and deployed to the Cloudflare Worker. The current GitHub deploy workflow requires the repository secret `CLOUDFLARE_API_TOKEN`. A skipped deployment is not a successful runtime deployment.


## Practical code execution

- `POST /learning/practical-assessments/:id/execute` runs only submitted `code` artifacts as synchronous JavaScript in fresh Dynamic Worker isolates.
- The guest module is separate from the runner module. It receives only a bounded console object; no Worker env bindings or application secrets are passed to it.
- Outbound networking is disabled with `globalOutbound: null`; CPU is capped at 50 ms and the host wait at 2 seconds. Code is capped at 8 KB and at most three code artifacts are executed per assessment request.
- Execution is owner-scoped, atomically claimed, persisted as runtime evidence, and audited. Runtime output never changes skill status or verified-knowledge status.
- The `LOADER` Worker Loader binding is configured in Wrangler. Until the Worker is deployed and runtime smoke-tested in a non-production environment, the endpoint must be treated as unavailable.
- This tier is synchronous JavaScript only. It is not a shell, Python/TypeScript runner, package installer, browser, or build environment.
