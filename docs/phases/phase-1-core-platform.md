# Phase 1 — Core Mantu Platform

**Status: IN PROGRESS — isolated web staging is deployed and serving the app. The Next.js/vinext build, web typecheck, and 121-test Phase 1 suite pass. Auth proxy and unauthenticated API guard smoke tests pass; authenticated E2E, real-mailbox OTP, and desktop/mobile browser verification remain.**

Phase 1 delivers a usable, owner-authenticated Mantu Platform. Learning Master and other later systems may be present in the shared repository, but the Platform must remain usable without depending on Learning Master availability.

## Acceptance criteria

| Area | Implementation state | Required evidence before acceptance |
|---|---|---|
| Authentication | Neon Auth sign-up, sign-in, required email OTP verification, session restore and sign-out are implemented | Complete sign-up/OTP/sign-in/sign-out smoke test in isolated staging |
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

- Latest successful web Cloudflare Workers Build: `a37680c1-cdc5-4136-a0a2-e34d6fb2cf38`, source commit `d0704f492e6686d56290961192c7be4272f0ce33`. It passed the Next.js production build, vinext SSR/client build, web TypeScript check, and **121 Phase 1 tests across 8 files**, then deployed the actual frontend to the isolated `mantu-web-staging` Worker.
- Latest staging API Worker version: `783af931-256a-451c-90c0-039a493d6b5a`. Staging API checks passed: `/health` reported database and task queue configured; `/ready` reported `database=connected`, `file_storage=connected`, platform ready, task queue and provider-health KV configured; eight unauthenticated route guards returned 401.
- Cloudflare deployment API independently confirms version `4072f5c6-d7d4-470a-8586-54a3d6caa025` receives 100% of staging traffic. The staging Worker has server-side bindings for database, Gemini/OpenRouter secrets, auth JWKS, file-function URL, private task queue, and provider-health KV. Secret values were not read.
- Cloudflare confirms the staging task queue has the `mantu-staging` Worker as producer and consumer, with a dedicated DLQ consumer; retry settings are configured. Queue message processing still requires an authenticated end-to-end task run.
- Neon confirms isolated `phase-1-staging` branch, private `mantu-files` bucket, and deployed `mantufiles` function (active deployment status completed). The earlier isolated storage smoke test passed upload 201, content download, cross-user denial 404, delete 204, and unauthenticated denial 401.
- Neon Auth staging configuration is independently confirmed: email/password enabled, sign-up enabled, OTP verification required on sign-up and sign-in, shared email sender configured, and staging app origin trusted. A real mailbox OTP has not been verified.
- The staging database schema contains the Platform tables and owner-scope constraints/indexes. Aggregate counts for app users, conversations, messages, memories, tasks, workflows and usage were all zero at the time of inspection; no real user content was exposed in these checks.
- Conversation history returns the newest 200 owner-scoped messages in chronological order. Local web defaults target isolated staging Neon Auth and Mantu API endpoints, avoiding accidental production use.
- Recovery regression tests verify scheduled recovery re-enqueues only never-claimed stale tasks whose dependencies are complete, preserves Reviewer handoff, and does not fail the cron event when Queue sends fail.
- GitHub Actions previously failed before hosted-runner allocation (runner_id=0, no runner name or steps). Cloudflare's build/test/deploy path is green; do not report GitHub Actions as passing.
- - **Web staging is now deployed:** `https://mantu-web-staging.orghobanik11.workers.dev` runs Worker version `4c5a59b0-0a8b-4bed-a5c1-f910f1ff8ade` at 100% staging traffic. Browser Rendering verified `/` returns HTTP 200 with title `Mantu — Your Personal AI OS`, and no Next.js error shell. `/api/auth/get-session` returns HTTP 200 with `null` for a signed-out visitor; `/api/chat` returns the expected HTTP 401 without a bearer token. The auth proxy now uses Neon’s framework-neutral `handleAuthProxyRequest`, avoiding invalid forwarded-host headers and preserving Neon Auth cookie handling. A staging-only `NEON_AUTH_COOKIE_SECRET` is configured as a Worker secret; its value is not stored in the repository.
- A dedicated Cloudflare Workers Build configuration now targets the `mantu-web-staging` script. The old `mantu-web` build configuration has automatic builds disabled and its deploy command remains disabled, preventing accidental updates to the existing Worker. The previous `mantu-web` traffic allocation was not changed by this staging deployment.
- Browser-level authenticated flows have not yet passed: real-mailbox OTP, signed-in session persistence, authenticated chat/history, Files, Memory, task execution/recovery, provider fallback, and desktop/mobile responsive interaction remain unverified.
- The Dynamic Worker Loader binding is intentionally absent: Cloudflare returned error 10195 indicating Dynamic Workers require a paid plan. Phase 1 core chat/task routes do not depend on that later-phase sandbox capability.
- Repository-wide later-phase Learning Master/Learning Core tests previously had 17 failures and 966 passes; they are not part of the Phase 1 test command and are not counted as Phase 1 test evidence.

## Remaining acceptance blockers

1. Run desktop and mobile browser E2E on the deployed staging web app, including sign-up, OTP, session restore, chat/history, Files, Memory, and settings.
2. Complete authenticated staging E2E for chat/history, task enqueue-to-completion, queue retry/restart recovery, deployed Memory CRUD, provider key verification/fallback, and application Worker-to-file-function proxy.
3. Verify real-mailbox email OTP. This requires access to the owner's mailbox; do not bypass the required verification setting.
4. GitHub Actions runner allocation remains an external CI infrastructure issue. The isolated Cloudflare web build/typecheck/deploy and 121-test Phase 1 suite pass; staging API deploy/readiness pass.

## Safety boundary

Do not merge this PR, deploy to the live `mantu` Worker, change production secrets, enable xAI paid API usage, or apply production database migrations without explicit owner approval. Continue only on isolated staging and non-production credentials. Phase 1 is not accepted until all remaining acceptance blockers above have verifiable evidence.
