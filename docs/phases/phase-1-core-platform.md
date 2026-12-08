# Phase 1 — Core Mantu Platform

**Status: IN PROGRESS — API staging and the 120-test Phase 1 suite are green. Web build/typecheck are green, but frontend staging deployment is blocked by the Cloudflare Build trigger being bound to the existing `mantu-web` script; authenticated E2E and real-mailbox OTP remain unverified.**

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
| Release | Changes isolated on Phase 1 branch and Draft PR | Successful CI with actual job steps/logs, followed by owner-approved staging verification |

## Current verification evidence

- Latest successful Cloudflare Workers Build: `ea38110e-2f5b-487a-bfff-8a0cce7dfe57`, source commit `12545f35ce25e2909ddbd6c2c43dbd81a61804c0`. It passed the Next.js production build, **120 Phase 1 tests across 7 files**, storage-function syntax check, API and Learning Core typechecks, Wrangler staging dry-run, and staging API Worker deployment.
- Latest staging API Worker version: `4072f5c6-d7d4-470a-8586-54a3d6caa025`. Build's post-deploy checks passed: `/health` reported database and task queue configured; `/ready` reported `database=connected`, `file_storage=connected`, platform ready, task queue and provider-health KV configured; all five unauthenticated route guards returned 401.
- Cloudflare deployment API independently confirms version `4072f5c6-d7d4-470a-8586-54a3d6caa025` receives 100% of staging traffic. The staging Worker has server-side bindings for database, Gemini/OpenRouter secrets, auth JWKS, file-function URL, private task queue, and provider-health KV. Secret values were not read.
- Cloudflare confirms the staging task queue has the `mantu-staging` Worker as producer and consumer, with a dedicated DLQ consumer; retry settings are configured. Queue message processing still requires an authenticated end-to-end task run.
- Neon confirms isolated `phase-1-staging` branch, private `mantu-files` bucket, and deployed `mantufiles` function (active deployment status completed). The earlier isolated storage smoke test passed upload 201, content download, cross-user denial 404, delete 204, and unauthenticated denial 401.
- Neon Auth staging configuration is independently confirmed: email/password enabled, sign-up enabled, OTP verification required on sign-up and sign-in, shared email sender configured, and staging app origin trusted. A real mailbox OTP has not been verified.
- The staging database schema contains the Platform tables and owner-scope constraints/indexes. Aggregate counts for app users, conversations, messages, memories, tasks, workflows and usage were all zero at the time of inspection; no real user content was exposed in these checks.
- Conversation history returns the newest 200 owner-scoped messages in chronological order. Local web defaults target isolated staging Neon Auth and Mantu API endpoints, avoiding accidental production use.
- Recovery regression tests verify scheduled recovery re-enqueues only never-claimed stale tasks whose dependencies are complete, preserves Reviewer handoff, and does not fail the cron event when Queue sends fail.
- GitHub Actions previously failed before hosted-runner allocation (runner_id=0, no runner name or steps). Cloudflare's build/test/deploy path is green; do not report GitHub Actions as passing.
- **Staging frontend is not serving the app yet.** A dedicated `mantu-web-staging` Worker bootstrap script now exists and its Neon Auth origin is trusted, but it currently serves only a 503 placeholder. The existing Cloudflare Web Build trigger is bound to the `mantu-web` script tag; its CI runner overrode the config's `mantu-web-staging` name and deployed to `mantu-web`, after which the smoke test failed with HTTP 404. The previous `mantu-web` version was restored to 100% traffic. To prevent recurrence, that trigger's deploy command is now disabled and it is CI/build-only until a dedicated staging Build trigger can be provisioned. No staging frontend deployment or browser E2E has passed.
- The Dynamic Worker Loader binding is intentionally absent: Cloudflare returned error 10195 indicating Dynamic Workers require a paid plan. Phase 1 core chat/task routes do not depend on that later-phase sandbox capability.
- Repository-wide later-phase Learning Master/Learning Core tests previously had 17 failures and 966 passes; they are not part of the Phase 1 test command and are not counted as Phase 1 test evidence.

## Remaining acceptance blockers

1. Provision a Cloudflare Workers Build trigger dedicated to `mantu-web-staging`, deploy the actual frontend to that isolated Worker, and run desktop/mobile browser E2E for sign-up, OTP, session restore, chat/history, Files, Memory, and settings.
2. Complete authenticated staging E2E for chat/history, task enqueue-to-completion, queue retry/restart recovery, deployed Memory CRUD, provider key verification/fallback, and application Worker-to-file-function proxy.
3. Verify real-mailbox email OTP. This requires access to the owner's mailbox; do not bypass the required verification setting.
4. GitHub Actions runner allocation remains an external CI infrastructure issue. Cloudflare's web build/typecheck and 120-test Phase 1 suite pass; API staging deploy/readiness pass. Frontend deploy is deliberately disabled on the wrongly bound trigger until the isolated staging trigger is ready.

## Safety boundary

Do not merge this PR, deploy to the live `mantu` Worker, change production secrets, enable xAI paid API usage, or apply production database migrations without explicit owner approval. Continue only on isolated staging and non-production credentials. Phase 1 is not accepted until all remaining acceptance blockers above have verifiable evidence.
