# Phase 1 — Core Mantu Platform

**Status: IN PROGRESS — isolated staging database and file-storage readiness now pass; authenticated end-to-end and real-mailbox checks remain.**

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

- The application Worker is deployed to isolated Cloudflare `mantu-staging`. After the owner added secrets, Cloudflare reports `DATABASE_URL`, `Gemini_Api_Key`, and `OpenRouter_Api_Key` as secret bindings and created a new deployed Worker version. Secret values are hidden, so their validity cannot be inferred from the binding list alone. The current external runtime health probe could not be completed from this execution environment; do not infer database connectivity or readiness from secret presence.
- Staging uses Neon branch `phase-1-staging`, private `mantu-files` bucket, a dedicated task queue and dead-letter queue, and a dedicated KV namespace. The staging Worker intentionally omits the Dynamic Worker Loader binding because Cloudflare returned error 10195 stating that Dynamic Workers require a paid plan; Phase 1 core chat/task operation does not require that later-phase sandbox binding.
- The Neon `mantufiles` function has a completed Node.js 24 deployment (`6`) with bundled CommonJS dependencies behind an ESM Fetch-handler entrypoint and branch-specific Auth JWKS. An authenticated staging smoke test passed: upload 201, download content verified, cross-user access 404, delete 204, and unauthenticated access 401. Test files and temporary Auth users were cleaned up.
- Neon Auth email/password signup, sign-out, sign-in, and session restore passed in staging while email verification was temporarily disabled for the automated test. Email verification is now restored and required; the OTP email-verification step itself has not been completed against a real mailbox.
- The latest successful Cloudflare Workers Build (`be164a16-ca5c-40c4-9007-89b3292fc576`, source commit `d0516144f85c9a863df78527834b75b433b07ef3`) passed the Next.js production build, **119 Phase 1 tests across 7 files**, storage-function syntax check, API and Learning Core typechecks, staging Wrangler dry-run, and staging deploy. The post-secret runtime gate passed: `/health` reported the database and task queue configured; `/ready` reported `database=connected`, `file_storage=connected`, platform ready, task queue and provider-health KV configured; all five unauthenticated route guards returned 401. Staging Worker version `f007e0b0-7f8b-46cc-9f91-818256044945` received the deployment. The new tests verify scheduled recovery re-enqueues only never-claimed stale tasks whose dependencies are complete, preserves the Reviewer handoff, and does not fail the cron event when Queue sends fail.
- GitHub Actions continues to fail before hosted-runner allocation: the latest Mantu CI attempt (run `47996206193`, attempt 5) completed in about one second with `runner_id=0`, no runner name, and no steps; the attempt jobs endpoint returned zero jobs and log download returned `BlobNotFound`. This is runner-allocation infrastructure failure, not a test assertion failure. Cloudflare Workers Builds has also intermittently left new builds queued without runner timestamps. Cloudflare feedback was submitted for the queueing issue (submission `c3da99a8-71fa-4fb6-82a8-1e27b06e328d`).
### Staging-only secret provisioning — names present; values still require runtime verification

The following secret bindings are now present on `mantu-staging` (verified by Cloudflare API; secret values were not read):

- `DATABASE_URL`: present; must be validated by a successful deployed Worker database health/readiness check.
- `Gemini_Api_Key`: present; code matches provider-key names case-insensitively.
- `OpenRouter_Api_Key`: present; code matches provider-key names case-insensitively.

The Cloudflare deployment history shows a new 100%-traffic version created after the secret updates. The staging Auth JWKS URL and Neon file-function URL are already configured. Do not copy production secrets into staging.

- **Remaining hard blockers:** successful `/ready` now proves the staging Worker's Platform database and private file storage are reachable after secret provisioning; it does not prove authenticated app flows. A scheduled recovery sweep for never-claimed, stale queued Platform tasks has been added to the Phase 1 branch, with regression tests for specialist/master dispatch and Reviewer handoff. That latest code commit is awaiting its own Cloudflare build/deploy validation (`be164a16-ca5c-40c4-9007-89b3292fc576`). Authenticated chat/history, queue execution/retry/restart recovery, deployed Memory CRUD, provider verification/fallback, real-mailbox OTP, and app-Worker file-proxy E2E remain unverified. The Neon staging branch itself is queryable and contains the expected Platform tables. No production secrets were copied or changed.
- The repository-wide suite previously reported 17 failures and 966 passes in later-phase Learning Master/Learning Core tests; these remain non-blocking for Phase 1 and are not counted as Phase 1 tests. The latest GitHub Actions run (47991679699) failed before runner steps/logs were created, so it provides no new test evidence. Real-mailbox OTP verification and desktop/mobile browser E2E are also still outstanding.

## Safety boundary

Do not merge this PR, deploy to the live `mantu` Worker, change secrets, enable xAI paid API usage, or apply production database migrations without explicit owner approval. Use an isolated staging Worker and non-production credentials for runtime verification.
