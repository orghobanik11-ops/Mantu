# Phase 1 — Core Mantu Platform

**Status: IN PROGRESS — latest code is built and deployed to isolated staging; authenticated application E2E, real-mailbox OTP, and desktop/mobile browser checks remain.**

Phase 1 delivers a usable, owner-authenticated Mantu Platform. Learning Master and other later systems may be present in the shared repository, but the Platform must remain usable without depending on Learning Master availability.

## Acceptance criteria

| Area | Implementation state | Required evidence before acceptance |
|---|---|---|
| Authentication | Neon Auth sign-up, sign-in, email verification, session restore and sign-out are implemented | Complete sign-up/sign-in/sign-out smoke test in isolated staging, including required email OTP |
| Chat and history | Authenticated chat, persisted conversations/messages, history list and conversation restore are implemented | Authenticated end-to-end chat, reload, history and restore tests |
| Master Brain | Task assessment, bounded specialist planning, reviewer selection and background task APIs are implemented | Queue-backed workflow test from prompt through final persisted response |
| Provider routing | Gemini/OpenRouter default routing, opt-in xAI, key rotation, cooldowns and provider verification endpoint are implemented | Verify every configured key from authenticated staging; confirm fallback and cooldown behavior |
| Usage tracking | Successful calls persist provider/model and token counts; failed attempts record bounded error code and latency | Execute success/failure/reviewer telemetry tests; provider-reported USD cost is not currently a column in the Platform usage table |
| Memory | Owner-scoped create/read/update/delete API and workspace Memory Library are implemented; saved content is passed to chat as untrusted reference data | Execute deployed CRUD, owner-isolation and chat-context tests |
| Files | Authenticated file list/upload/download/delete UI and API proxy are implemented | Verify Neon file function and private bucket end-to-end through the application Worker proxy |
| Background work | Durable task queue, progress/status APIs, retry and dead-letter handling are implemented | Verify enqueue, execution, retry, terminal state and restart recovery against deployed non-production Worker |
| Workspace controls | Conversation search, Files and Memory navigation, theme control, account settings and sign-out | Responsive browser smoke test on desktop and mobile |
| Readiness isolation | Platform readiness no longer requires Learning Master's database/queue; both subsystem states are reported separately | Test Platform chat and task submission while Learning Master is unavailable |
| Security | API routes authenticate requests and scope user-owned data; provider credentials are server-side | Run full auth/ownership/security regression suite and inspect runtime logs for secret leakage |
| Release | Changes isolated on Phase 1 branch and Draft PR | Successful CI with actual job steps/logs, followed by owner-approved staging verification |

## Current verification evidence

- Latest successful Cloudflare Workers Build: `ea38110e-2f5b-487a-bfff-8a0cce7dfe57`, source commit `12545f35ce25e2909ddbd6c2c43dbd81a61804c0`. It passed the Next.js production build, **120 Phase 1 tests across 7 files**, storage-function syntax check, API and Learning Core typechecks, Wrangler staging dry-run, and staging deployment.
- Latest staging Worker version: `4072f5c6-d7d4-470a-8586-54a3d6caa025`. Post-deploy checks passed: `/health` reported database and task queue configured; `/ready` reported `database=connected`, `file_storage=connected`, platform ready, task queue and provider-health KV configured; all five unauthenticated route guards returned 401.
- Conversation history now returns the newest 200 owner-scoped messages in chronological order. Local web defaults target isolated staging Neon Auth and Mantu API endpoints, avoiding accidental production use.
- Recovery regression tests verify scheduled recovery re-enqueues only never-claimed stale tasks whose dependencies are complete, preserves Reviewer handoff, and does not fail the cron event when Queue sends fail.
- Neon private file-storage function is deployed and isolated staging smoke test passed: upload 201, downloaded content verified, cross-user access denied 404, delete 204, unauthenticated access denied 401. Temporary test files and users were cleaned up.
- Neon Auth signup/session restore/sign-out/sign-in previously passed while email verification was temporarily disabled for automated testing. Email verification is restored and required; real-mailbox OTP has not been verified.
- Staging secrets are provisioned by name (`DATABASE_URL`, Gemini key, OpenRouter key); secret values were not read. Database and file-storage connectivity are independently verified. Live provider-key verification and fallback against real provider responses remain outstanding.
- Staging uses Neon branch `phase-1-staging`, private `mantu-files` bucket, dedicated task queue/DLQ, and dedicated KV namespace.
- The Dynamic Worker Loader binding is intentionally not present in staging: Cloudflare returned error 10195 indicating Dynamic Workers require a paid plan. Phase 1 core chat/task routes do not depend on that later-phase sandbox capability.
- GitHub Actions has previously failed before hosted-runner allocation (runner_id=0, no runner name or steps). The Cloudflare Workers Build path is green with full build/test/deploy logs; do not report GitHub Actions as passing.
- Repository-wide later-phase Learning Master/Learning Core tests previously had 17 failures and 966 passes; they are not part of the Phase 1 test command and are not counted as Phase 1 test evidence.

## Remaining acceptance blockers

1. Authenticated staging application E2E for chat/history, task enqueue-to-completion, queue retry/restart recovery, deployed Memory CRUD, provider verification/fallback, and application Worker-to-file-function proxy.
2. Real-mailbox email OTP verification. This requires access to a real mailbox; do not bypass the required verification setting.
3. Desktop and mobile browser E2E for responsive UI, auth/session restoration, chat, history, Files, Memory, and settings.
4. GitHub Actions runner allocation remains an external CI infrastructure issue; Cloudflare's build/test/deploy pipeline is currently successful.

## Safety boundary

Do not merge this PR, deploy to the live `mantu` Worker, change production secrets, enable xAI paid API usage, or apply production database migrations without explicit owner approval. Continue only on isolated staging and non-production credentials. Phase 1 is not accepted until all remaining acceptance blockers above have verifiable evidence.
