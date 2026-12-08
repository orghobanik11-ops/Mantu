# Phase 1 — Core Mantu Platform

**Status: IN PROGRESS — not accepted as complete.**

Phase 1 delivers a usable, owner-authenticated Mantu Platform. Learning Master and other later systems may be present in the shared repository, but the Platform must remain usable without depending on Learning Master availability.

## Acceptance criteria

| Area | Implementation state | Required evidence before acceptance |
|---|---|---|
| Authentication | Neon Auth sign-up, sign-in, email verification, session restore and sign-out are implemented | Complete sign-up/sign-in/sign-out smoke test in isolated staging |
| Chat and history | Authenticated chat, persisted conversations/messages, history list and conversation restore are implemented | End-to-end chat, reload, history and restore tests |
| Master Brain | Task assessment, bounded specialist planning, reviewer selection and background task APIs are implemented | Queue-backed workflow test from prompt through final persisted response |
| Provider routing | Gemini/OpenRouter default routing, opt-in xAI, key rotation, cooldowns and provider verification endpoint are implemented | Verify every configured key from the authenticated staging session; confirm fallback and cooldown behavior |
| Usage tracking | Successful calls persist provider/model and token counts; failed attempts now record a bounded error code and latency | Execute success/failure/reviewer telemetry tests; provider-reported USD cost is not currently a column in the Platform usage table |
| Memory | Owner-scoped create/read/update/delete API and workspace Memory Library are implemented; saved content is passed to chat as untrusted reference data | Execute owner-isolation and CRUD tests; verify saved memory appears in relevant chat context |
| Files | Authenticated file list/upload/download/delete UI and API proxy are implemented | Verify the Neon file function and private bucket end-to-end in staging |
| Background work | Durable task queue, progress/status APIs, retry and dead-letter handling are implemented | Verify enqueue, execution, retry, terminal state and restart recovery against a deployed non-production Worker |
| Workspace controls | Conversation search, Files and Memory navigation, theme control, account settings and sign-out are implemented | Responsive UI smoke test on desktop and mobile |
| Readiness isolation | Platform readiness no longer requires Learning Master's database/queue; both subsystem states are reported separately | Test Platform chat and task submission while Learning Master is unavailable |
| Security | API routes authenticate requests and scope user-owned data; provider credentials are server-side | Run full auth/ownership/security regression suite and inspect runtime logs for secret leakage |
| Release | Changes are isolated on this Phase 1 branch and a Draft PR | Successful CI with actual job steps/logs, followed by owner-approved staging verification |

## Current verification blockers

- The currently deployed Cloudflare Worker is older than this source branch and does not expose the current Platform routes. No production deployment has been performed.
- Isolated staging resources now exist: Neon branch `phase-1-staging`, Cloudflare Worker `mantu-staging` (currently a safe placeholder), dedicated task and dead-letter queues, and a dedicated KV namespace. The application Worker has not yet been deployed to that Worker because its staging-only `DATABASE_URL` and provider secrets still need to be provisioned.
- The Neon `mantufiles` function now has a completed Node.js 24 deployment (`6`) with bundled CommonJS dependencies behind an ESM Fetch-handler entrypoint and branch-specific Auth JWKS. Its live health endpoint and authenticated upload/download/delete flow still need HTTP smoke tests.
- GitHub Actions runner provisioning failed before runner allocation on both `ubuntu-latest` and `ubuntu-slim`; no steps or job logs were produced. This points to an account/hosted-runner availability or billing restriction rather than a source-level failure. The connector cannot read the account billing annotation, so the exact account-side cause remains unconfirmed.
- The isolated `test:phase1` regression suite has passed **113 tests**. The Next.js production build, API TypeScript check, and Learning Core TypeScript check have also passed in Cloudflare Workers Builds. The repository-wide suite reports **17 failures and 966 passes** in later-phase Learning Master/Learning Core tests; those failures remain visible as a non-blocking diagnostic and are not counted as Phase 1 tests.
- The final staging smoke run is checking the Neon file-function health endpoint, branch-specific Auth JWKS, and Wrangler staging dry-run. Provider credentials have not been live-verified from the current authenticated Platform runtime.
- Staging Neon Auth is configured for email/password with email verification, and the private `mantu-files` bucket is present. Runtime verification still requires the staging Worker deployment and test credentials.

## Safety boundary

Do not merge this PR, deploy to the live `mantu` Worker, change secrets, enable xAI paid API usage, or apply production database migrations without explicit owner approval. Use an isolated staging Worker and non-production credentials for runtime verification.
