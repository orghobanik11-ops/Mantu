# Phase 1 — Core Mantu Platform

**Status: IN PROGRESS — isolated web staging is deployed. The Next.js/vinext build, web typecheck, and 121-test Phase 1 suite pass. The signed-out login screen and auth proxy pass mobile and desktop browser smoke checks; real-mailbox OTP and authenticated workspace E2E remain.**

Phase 1 delivers a usable, owner-authenticated Mantu Platform. Learning Master and other later systems may be present in the shared repository, but the Platform must remain usable without depending on Learning Master availability.

## Acceptance criteria

| Area | Implementation state | Required evidence before acceptance |
|---|---|---|
| Authentication | Neon Auth sign-up, sign-in, email/password sign-up and sign-in without OTP, plus Google OAuth, session restore and sign-out are implemented | Complete email/password sign-up, sign-in, Google OAuth, sign-out, session restore and protected-route smoke tests in isolated staging |
| Chat and history | Authenticated chat, persisted conversations/messages, history list and conversation restore are implemented | Authenticated end-to-end chat, reload, history and restore tests |
| Master Brain | Task assessment, bounded specialist planning, reviewer selection and background task APIs are implemented | Queue-backed workflow test from prompt through final persisted response |
| Provider routing | Gemini/OpenRouter routing, fallback/cooldown controls, key-health tracking and verification endpoint are implemented | Verify configured keys from authenticated staging; confirm real fallback/cooldown behavior |
| Usage tracking | Successful calls persist provider/model and token counts; failed attempts record bounded error code and latency | Execute success/failure/reviewer telemetry tests; provider-reported USD cost is not currently a column in the Platform usage table |
| Memory | Owner-scoped create/read/update/delete API and workspace Memory Library are implemented; saved content is passed to chat as untrusted reference data | Execute deployed CRUD, owner-isolation and chat-context tests |
| Files | Authenticated file list/upload/download/delete UI and API proxy are implemented | Verify Neon file function and private bucket end-to-end through the application Worker proxy |
| Background work | Durable task queue, progress/status APIs, retry and dead-letter handling are implemented | Verify enqueue, execution, retry, terminal state and restart recovery against deployed non-production Worker |
| Workspace controls | Conversation search, Files and Memory navigation, theme control, account settings and sign-out | Responsive browser smoke test on deployed staging web frontend, desktop and mobile |
| Readiness isolation | Platform readiness no longer requires Learning Master's database/queue; both subsystem states are reported separately | Test Platform chat and task submission while Learning Master is unavailable |
| Security | API routes authenticate requests and scope user-owned data; provider credentials are server-side | Run full auth/ownership/security regression suite and inspect runtime logs for secret leakage |
| Release | Changes isolated on Phase 1 branch and Draft PR | Successful Cloudflare Build with actual job steps/logs, followed by authenticated owner-approved staging verification |

## Current verification evidence

- Latest successful web Cloudflare Workers Build: `fa446bf0-fa1a-4541-99a8-addff46b6f4e`, source commit `1a8b0b4f74b59abb58f4770d281cf047ade743d9`. It passed the Next.js production build, vinext SSR/client build, web TypeScript check, and **121 Phase 1 tests across 8 files**, then deployed the frontend to the isolated `mantu-web-staging` Worker.
- Latest staging API Worker version: `6abeec73-c7e2-41d7-a38a-b5cb4e95e2ee`. `/health` and `/ready` currently return HTTP 200; `/ready` reports `platform_status=ready`, `database=connected`, `file_storage=connected`, task queue and provider-health KV configured. Learning Master correctly remains `not_ready`/not configured without blocking Platform readiness. Eight unauthenticated route guards returned 401.
- Cloudflare deployment API independently confirms staging API version `6abeec73-c7e2-41d7-a38a-b5cb4e95e2ee` receives 100% of traffic. The staging Worker has server-side bindings for database, Gemini/OpenRouter secrets, auth JWKS, file-function URL, private task queue, and provider-health KV. Secret values were not read.
- Cloudflare confirms the staging task queue has the `mantu-staging` Worker as producer and consumer, with a dedicated DLQ consumer; retry settings are configured. Queue message processing still requires an authenticated end-to-end task run.
- Neon confirms isolated `phase-1-staging` branch, private `mantu-files` bucket, and deployed `mantufiles` function (active deployment status completed). The earlier isolated storage smoke test passed upload 201, content download, cross-user denial 404, delete 204, and unauthenticated denial 401.
- Neon Auth staging configuration is independently confirmed: email/password enabled, sign-up enabled, email verification is not required, and verification emails are disabled on sign-up/sign-in. Google social OAuth is configured using Neon's shared development credentials for staging only. Production Google OAuth requires the owner's own Google OAuth client ID and secret.
- The staging database schema contains the Platform tables and owner-scope constraints/indexes. Aggregate counts for app users, conversations, messages, memories, tasks, workflows and usage were all zero at the time of inspection; no real user content was exposed in these checks.
- Conversation history returns the newest 200 owner-scoped messages in chronological order. Local web defaults target isolated staging Neon Auth and Mantu API endpoints, avoiding accidental production use.
- Recovery regression tests verify scheduled recovery re-enqueues only never-claimed stale tasks whose dependencies are complete, preserves Reviewer handoff, and does not fail the cron event when Queue sends fail.
- GitHub Actions previously failed before hosted-runner allocation (runner_id=0, no runner name or steps). Cloudflare's build/test/deploy path is green; do not report GitHub Actions as passing.
- **Web staging is deployed:** `https://mantu-web-staging.orghobanik11.workers.dev` runs Worker version `cbee7b31-0fe6-4924-8f6f-dc0c3b119d58` at 100% staging traffic. Browser snapshots at mobile (390×844) and desktop (1440×900) viewports both show the signed-out login form, with HTTP 200, no Next.js error shell, and no sign-in-service error.
- `/api/auth/get-session` returns HTTP 200 with `null` for a signed-out visitor; `/api/auth/token` and `/api/chat` return the expected HTTP 401 without a session. The auth proxy uses Neon’s framework-neutral `handleAuthProxyRequest`, preserving cookie handling and avoiding invalid forwarded-host headers. A staging-only `NEON_AUTH_COOKIE_SECRET` is configured as a Worker secret; its value is not stored in the repository.
- The Neon Auth SDK is dynamically imported only in the browser because its module has browser-only global initialization; server-side session restore and JWT retrieval use same-origin auth endpoints. A regression test verifies the SDK is not loaded during Worker SSR.
- A dedicated Cloudflare Workers Build configuration targets the `mantu-web-staging` script. The old `mantu-web` Build configuration has automatic builds disabled and its deploy command remains disabled, preventing accidental updates to the existing Worker. The previous `mantu-web` traffic allocation was not changed by this staging deployment.
- Full signed-in flows have not yet passed: email/password sign-up and sign-in without OTP, Google OAuth redirect/callback, sign-out, session persistence, authenticated chat/history, Files, Memory, task execution/recovery, provider fallback, and responsive interactions within the authenticated workspace remain unverified.
- The Dynamic Worker Loader binding is intentionally absent: Cloudflare returned error 10195 indicating Dynamic Workers require a paid plan. Phase 1 core chat/task routes do not depend on that later-phase sandbox capability.
- Repository-wide later-phase Learning Master/Learning Core tests previously had 17 failures and 966 passes; they are not part of the Phase 1 test command and are not counted as Phase 1 test evidence.

## Remaining acceptance blockers

1. Complete desktop/mobile browser E2E on the deployed staging web app after sign-in, including email/password sign-up and sign-in without OTP, Google OAuth, session restore, chat/history, Files, Memory, and settings. The signed-out login screen has already been smoke-tested at both viewport sizes.
2. Complete authenticated staging E2E for chat/history, task enqueue-to-completion, queue retry/restart recovery, deployed Memory CRUD, provider key verification/fallback, and application Worker-to-file-function proxy.
3. Verify Google OAuth end-to-end on staging. Staging uses Neon's shared Google development credentials; production must use a dedicated Google OAuth client ID and secret.
4. GitHub Actions runner allocation remains an external CI infrastructure issue. The isolated Cloudflare web build/typecheck/deploy and 121-test Phase 1 suite pass; staging API deploy/readiness pass.

## Safety boundary

Do not merge this PR, deploy to the live `mantu` Worker, change production secrets, enable xAI paid API usage, or apply production database migrations without explicit owner approval. Continue only on isolated staging and non-production credentials. Phase 1 is not accepted until all remaining acceptance blockers above have verifiable evidence.
