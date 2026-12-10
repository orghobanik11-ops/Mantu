# Autonomous Engineering Agent — Architecture and Safety Contract

## Purpose

The Mantu Engineering Agent is a bounded, resumable engineering workflow that can continue through queued tasks without relying on a ChatGPT conversation remaining open. It is a Mantu Platform capability, not an unrestricted self-modifying process.

The agent must make progress in short, independently verifiable units. Each unit ends with a durable checkpoint so a worker restart, provider outage, or deployment interruption does not erase progress.

## Non-goals

- It must not promise uninterrupted execution for a fixed number of hours. Runtime depends on queue availability, provider quotas, configured budgets, and infrastructure limits.
- It must not merge pull requests, deploy production, modify production databases, change billing, or access/print secrets autonomously.
- It must not treat model-generated code, test claims, or reviewer output as trusted evidence.
- It must not modify its own safety policy or grant itself additional permissions.

## Execution model

1. An owner creates an engineering run with a goal, repository, allowed branch, task budget, time budget, and permitted operations.
2. The planner converts the goal into small tasks with explicit acceptance criteria, dependencies, and a maximum attempt count.
3. A queue message carries only an opaque task ID and owner ID. The worker reloads authoritative task state from the database.
4. A worker atomically claims one eligible task using a lease and unique worker token. Duplicate deliveries must not cause duplicate commits or duplicate provider charges.
5. The worker reads only the approved repository and branch. Model output is a proposed patch, never an instruction to bypass policy.
6. The patch is applied in an isolated workspace. The worker runs the repository's declared checks with bounded CPU, memory, wall time, output, and no network by default.
7. A separate reviewer checks the diff against the task acceptance criteria, security policy, and test evidence. Reviewer disagreement or unsupported claims cause a blocked/revision state, not automatic approval.
8. A successful task stores its diff/commit reference, test results, reviewer result, usage, and audit event in one durable checkpoint. Eligible dependent tasks are then enqueued.
9. Failed tasks use bounded exponential backoff with jitter. Exhausted or non-retryable tasks move to a dead-letter/blocked state and notify the owner.
10. The run pauses when its budget is exhausted, approval is required, credentials are missing, or the owner cancels it.

## Suggested durable records

### engineering_runs

- id, owner_user_id, goal, repository, base_ref, work_branch
- status: draft | queued | running | paused | blocked | completed | failed | cancelled
- max_tasks, max_attempts_per_task, max_runtime_seconds, max_provider_cost
- tasks_completed, tasks_failed, budget_used, created_at, updated_at, completed_at

### engineering_tasks

- id, run_id, owner_user_id, sequence, title, instructions, acceptance_criteria
- depends_on (bounded task ID list), status: queued | claimed | implementing | testing | reviewing | completed | retry_wait | blocked | failed | cancelled
- attempts, max_attempts, next_run_at, lease_expires_at, worker_id
- checkpoint (JSONB, bounded and schema-validated), result (bounded), last_error
- commit_sha, created_at, updated_at, completed_at

### engineering_audit_events

Append-only owner-scoped events for run creation, task planning, claim, patch proposal, test execution, review, retry, approval request, cancellation, and completion. Never store API keys or raw secret values.

## State and concurrency invariants

- Every transition is validated against an explicit state machine.
- A task may be claimed only when queued/retry-eligible or when its prior lease has expired.
- Every worker write is conditional on the current worker_id/lease token; stale workers cannot overwrite a newer attempt.
- Task creation and initial queue intent are atomic (transactional outbox or equivalent); a crash cannot leave a task permanently queued without a dispatch record.
- Queue delivery is at-least-once; task processing is idempotent.
- A run cannot exceed its task, time, or provider-cost budget. Budget checks happen before each model call and before dispatching more work.
- A cancelled or paused run cannot dispatch new tasks. In-flight work must stop at the next safe checkpoint.
- A dependency must be completed before its dependent task is claimable.

## Permissions and approval gates

Allowed by default:
- Read the approved repository and selected branch.
- Create or update a dedicated feature branch.
- Write commits only to that feature branch after checks pass.
- Run allowlisted local tests and static analysis in a no-network sandbox.
- Open/update a draft pull request and attach evidence, if the owner has enabled that permission.

Always require explicit owner approval:
- Merge any pull request.
- Deploy to production or change production infrastructure.
- Apply production database migrations or destructive data changes.
- Read, rotate, reveal, or modify provider credentials and other secrets.
- Add network egress, install arbitrary dependencies, or run shell scripts outside the approved sandbox profile.
- Increase budgets, expand repository scope, or grant new permissions.

The initial release should not automatically open pull requests until GitHub App permissions and patch-sandbox isolation are verified.

## Retry and recovery

- Retry only transient failures (provider timeout/rate limit, temporary queue/database errors, runner interruption).
- Use exponential backoff with jitter and a hard maximum delay.
- Do not retry policy violations, invalid patches, missing approvals, invalid credentials, or deterministic test failures without a new patch.
- Expired leases may be reclaimed, but all writes from the old worker token must fail.
- Dead-letter handling must persist a final reason and audit event before acknowledging the message.
- A scheduled reconciler should find queued tasks with no dispatch record, expired leases, and runs whose counters disagree with task state.

## Observability

Expose run status, current task, completed/failed counts, next retry time, last checkpoint, provider usage, estimated cost, and approval blockers. Logs must be structured, bounded, owner-scoped, and redacted. The UI must distinguish model proposal, test evidence, reviewer verdict, and human approval.

## Rollout stages

1. Foundation: schema, state machine, idempotency keys, leases, budget accounting, audit events, queue dispatch/outbox, and reconciler.
2. Dry-run planner: create plans and checkpoints without repository writes; owner inspects the plan.
3. Sandbox validation: apply a patch to a disposable workspace and run bounded tests; no commit permission.
4. Feature-branch commits: enable branch-only writes after independent review and checks pass.
5. Draft PR workflow: optionally create/update draft PRs and attach test evidence.
6. Long-running operation: add scheduled reconciliation, pause/resume/cancel, cost/time limits, notifications, and operational dashboards.
7. Production controls: remain manual-approval-only; no autonomous production deployment.

## Acceptance criteria for the first usable release

- Duplicate queue deliveries do not create duplicate task attempts or commits.
- Expired leases can be recovered without allowing stale workers to write.
- A worker crash after patching but before checkpointing is safely recoverable.
- Every run is bounded by owner-configured task, time, and cost budgets.
- Pause, resume, and cancel are owner-scoped and audited.
- A task cannot complete without required test and reviewer evidence.
- No merge, production deployment, production migration, or secret access can occur without explicit approval.
- A run can resume after worker restarts and continue from its last durable checkpoint.


## Implementation status — 2026-12-03

Implemented in the current feature branch:
- Pure lifecycle primitives and tests for allowed task transitions, transient-only retries, bounded retry delay, idempotency keys, lease ownership, and task/time/cost dispatch budgets.
- Additive migration `002_autonomous_engineering.sql` for owner-scoped runs, dependency-aware tasks, and transactional outbox. Applied and catalog/privilege-verified on Neon branch `learning-master-dev` only.
- Authenticated owner-scoped APIs to create/list/get runs and pause/resume/cancel them. Plan validation rejects unknown dependencies and cycles; run creation writes tasks and initial ready-task outbox records in one SQL statement.
- Next.js Engineering Agent page for saving plans and managing run lifecycle.
- Scheduled transactional-outbox dispatcher: claims up to 10 eligible ready-task events per five-minute tick using `FOR UPDATE SKIP LOCKED`, publishes idempotency metadata to the dedicated `mantu-engineering` queue, uses a 120-second dispatch lease, bounded exponential retry, and skips paused/cancelled/completed tasks. Dispatch is feature-flagged off by default until a dedicated consumer is deployed; queue delivery remains at-least-once.
- Lease-fenced worker primitives: strict queue-envelope validation, atomic owner/run/task/outbox/dependency/budget checks before claim, unique lease tokens, bounded lease renewal, and checkpoint writes that require the same unexpired lease. These primitives are not yet wired to a repository executor or live queue consumer. Completion atomically records the result, creates outbox rows for newly unblocked dependents, and reconciles run state; retry transitions are bounded, lease-fenced, and generate the next idempotency key.
- Lease-aware consumer core: added `engineering-consumer.ts` with strict poison-message handling, duplicate-delivery acknowledgement, atomic lease claim, injected executor contract, lease renewal/checkpoint callbacks and lease-bound provider-usage metering, bounded retry scheduling, secret-safe failure codes, completion fencing, sequential batches capped at ten messages per invocation, and queue redelivery when database persistence is unavailable. Regression tests cover success, duplicate/invalid deliveries, missing executor, retries, stale leases, uncertain completion, invalid worker configuration, and bounded sequential batch processing. Provider usage metadata rejects control characters in model and request identifiers. The executor is intentionally injected and is not connected to a live Cloudflare Queue handler; no task can execute until a reviewed isolated executor is supplied.
- Independent review gate core: added a fail-closed two-reviewer policy requiring distinct reviewer IDs and providers, matching patch SHA-256 digests computed deterministically from the validated patch set and expected base commit, acceptance-criteria coverage, and passing test evidence independently supplied by the trusted runner (reviewers cannot invent evidence hashes or omit a trusted test result). A block verdict, unsupported claims, patch mismatch, malformed evidence, or unresolved major/critical finding blocks approval. The branch commit executor now invokes this gate before any repository read/write operation, and tests verify that missing reviews or patches changed after review cannot reach GitHub. A provider-backed reviewer adapter now exists in `engineering-review-provider.ts`: it calls Gemini and OpenRouter independently, parses a strict JSON review contract, derives reviewer IDs from provider request IDs, and attaches the validated patch digest and supplied runner-evidence records after parsing. It now requires an injected lease-bound usage recorder, persists each provider's reported cost/request ID/token counts before accepting that review, and requires the recorder to confirm an actual ledger write. Missing price metadata, stale-lease rejection, or usage persistence failure blocks the review; unknown cost is never silently treated as zero. Its output can now be persisted through `engineering-review-store.ts` and the lease-bound `persistReview` callback exposed by the consumer context. The store requires the current unexpired task lease and a matching provider-usage ledger row for the exact provider/model/request ID; it binds the record to the task, run, base SHA, patch digest, and response digest, and accepts only exact idempotent retries. `engineering-review-executor.ts` composes the provider calls, lease renewal before usage recording, and lease renewal before durable review persistence. The executor and persistence primitive are covered by unit tests, but neither is yet called by a live Engineering worker. Additive migration `005_engineering_reviews.sql` defines the durable table but has not been applied to the development or production database. The `trustedTestEvidence` input remains an upstream trust boundary: until an isolated runner produces and cryptographically authenticates these records, callers must not be allowed to supply arbitrary evidence.
- Expired-lease recovery: the five-minute scheduled handler now reclaims up to 25 expired task leases per tick using row locks, fences stale workers by clearing their lease token, schedules bounded exponential retries with idempotent outbox events, marks exhausted tasks failed, updates run counters/status, and writes audit events. This recovery path is active when the Learning database binding exists; dispatch remains separately feature-flagged.
- Dispatch exhaustion reconciliation: when an outbox record reaches the ten-attempt dispatch limit, the dispatcher now atomically marks its still-queued task failed, clears any stale lease fields, increments the owning run's failure counter, reconciles the run state, and writes an audit event. This prevents a task from remaining queued forever after its event can no longer be published.
- Run budget reconciliation: the scheduled reconciler now detects active runs that have exhausted their runtime, provider-cost, or task-count budget. It atomically moves the run to `blocked`, blocks all remaining non-terminal tasks, clears lease tokens to fence in-flight workers, and records the exact budget reason and affected task count in the audit log. Reconciliation is bounded to 25 runs per tick.
- Provider usage metering: each Engineering Agent provider request can now be recorded against its active task lease with provider/model, request ID, cost, and token counts. A new append-only usage ledger enforces one charge per `(run_id, request_id)`; insertion and `engineering_runs.budget_used` increment happen atomically. Replayed callbacks do not double-charge, invalid metadata is rejected, and the existing scheduled budget reconciler blocks runs after their recorded cost reaches the configured cap. Migration `003_engineering_provider_usage.sql` was applied and verified on the isolated Neon `learning-master-dev` branch only; the usage table, unique request index, run index, and `mantu_app` table privileges were confirmed. Production remains unchanged. The router may return `cost_usd: null` when a provider does not report a trustworthy price; a future executor must not coerce that value to zero or claim the call is fully budget-metered. It must fail closed or block the run pending an explicit, verified pricing source.
- Cost precision: engineering run budgets and provider-usage ledger amounts use `numeric(18,8)` and provider costs are persisted to eight decimal places, preserving sub-cent charges instead of rounding them to zero. Additive migration `004_engineering_usage_precision.sql` was applied on the isolated Neon `learning-master-dev` branch only; production remains unchanged.
- Terminal-state consistency: when the final successful task completes, the worker now preserves a `failed` run outcome if any sibling task previously failed; a partially failed run can no longer be mislabeled as completed.
- Dispatcher and lease primitive unit tests cover publication, send failure, stale leases, bounded retries, message validation, duplicate/ineligible claims, and checkpoint size/ownership gates.
- `/ready` reports whether the Engineering Queue binding is configured and whether dispatch is disabled/enabled; the dispatch feature flag remains off by default.

Not implemented yet:
- Live Cloudflare Queue handler wired to the lease-aware consumer core, plus a reviewed isolated executor. `engineering-consumer.ts` is a framework-neutral core only; readiness correctly reports `engineering_consumer: not_wired`. The Worker now explicitly retries `mantu-engineering` and its DLQ before the generic platform-task handler, so accidental consumer binding cannot misroute engineering envelopes; regression tests cover both queue names. This is a fail-closed guard, not a live consumer.
- Scoped GitHub App credentials, a real isolated build/test runner, and a live Cloudflare Queue handler. The GitHub commit primitive verifies Worker-issued signed runner-evidence attestations against the exact run/task/owner/base/patch context and consumes each attestation through the lease-fenced durable one-time store before repository reads or writes. The private signing key remains in the trusted Worker; GitHub Actions receives no signing key.
- Live run notifications and automatic reconciliation.

Until those components are deployed and verified, the dashboard is a durable planning/control surface only. A saved run is not an executing engineering agent.


## Repository patch policy foundation

- Added a pure, fail-closed patch-set validator at `apps/api/src/engineering-patch-policy.ts` as groundwork for the future repository executor.
- It currently permits only source/documentation roots (`apps/`, `packages/`, `docs/`) and a narrow text-source extension set. It rejects traversal/absolute paths, hidden and protected directories, migrations, generated output, dependency/deployment manifests, secret-like files, duplicate paths, unknown fields, binary NUL content, and oversized patch sets.
- Limits are 20 files per patch set, 128 KiB per file, and 512 KiB aggregate content. Delete operations cannot carry replacement content.
- Added regression tests for accepted edits, traversal, protected paths/files, invalid operations, duplicates, and size limits.
- This validator is **not yet connected to a live executor** and is not a substitute for an isolated workspace, GitHub branch permissions, test execution, or independent review. The Engineering Queue consumer remains disabled/deferred.

### Repository patch boundary

The initial patch-policy module accepts only bounded source/documentation paths under `apps/`, `packages/`, and `docs/`. It rejects manifests, deployment configuration, migrations, generated output, hidden paths, credentials, ambiguous Windows names, and case-insensitive duplicate targets. Before applying a patch, the executor must also load a recursive Git tree snapshot and call `validateEngineeringPatchTreeTargets`: symlink targets and symlink ancestors are rejected, every parent must be present as a real Git tree directory, duplicate tree paths are rejected, add operations require a missing target, and update/delete operations require an existing regular Git blob. The executor must reject truncated or otherwise incomplete recursive tree responses before passing entries to this validator. This tree check is mandatory; lexical path validation alone is not sufficient to authorize a repository write.

A framework-neutral commit orchestration primitive now exists in `apps/api/src/engineering-github-executor.ts`. It accepts only `mantu/engineering/<run-id>` feature branches, checks the expected branch head, rejects truncated or mismatched tree snapshots, validates all patch targets, builds blobs and a single Git tree/commit, and asks its adapter to update the ref without force. A concurrent non-fast-forward branch advance must be rejected; the adapter must not force-push. Unit tests cover branch restrictions, stale heads, incomplete trees, symlink ancestors, deletion metadata, commit failures, and rejected ref updates.

A concrete GitHub REST adapter now exists in `apps/api/src/engineering-github-adapter.ts`. It reads only dedicated engineering feature branches, validates returned commit/tree SHAs, creates bounded blobs/trees/commits, validates direct adapter inputs and rejects unsafe tree paths, verifies the expected ref head before update, uses non-force ref updates, rejects redirects, applies a 15-second request timeout, enforces response limits while streaming (including responses without Content-Length), and never logs credentials. Adapter tests cover request construction, credential headers, malformed/oversized streamed responses, unsafe inputs, and stale ref detection.

Neither module is wired to a live Engineering worker or API route. Runtime credential storage/scoping, isolated repository test execution, independent patch review, and end-to-end verification are still absent. The executor must not be exposed as a live task capability until those components are implemented and verified. No automatic merge or deployment is permitted.

## Durable independent reviewer records

Migration `005_engineering_reviews.sql` adds owner-scoped durable reviewer records.
Each record is bound to the exact task, base commit SHA, canonical patch SHA-256,
provider/model/request identity, verdict, acceptance-criteria coverage, findings,
unsupported claims, trusted test-evidence references, and a response digest.
A foreign key requires the corresponding provider request to exist in the metered
usage ledger, so a reviewer response cannot be persisted as an unmetered review.
Uniqueness constraints prevent a second record for the same task/patch/provider,
reviewer identity, or provider request. These rows are evidence, not approval:
the application must recompute the independent-review gate for the exact patch
and base pair under the current task lease before the GitHub executor may commit.
The migration is additive and has not been applied to production.


## Signed runner attestation — verification primitive only

`apps/api/src/engineering-runner-attestation.ts` now defines a fail-closed Ed25519 verification primitive for runner evidence. The signed payload binds an attestation ID, run/task/owner IDs, base commit SHA, canonical patch digest, exact command, successful exit code, evidence SHA-256, and a short issuance/expiry window. The verifier rejects unknown payload fields, malformed keys/signatures, failed commands, expired or overlong statements, and any mismatch against the expected task and patch context. The trusted raw public key is an explicit verifier input and must come only from worker-controlled configuration; it must never be accepted from a queue message, patch, runner output, or user input.

The accepted command set is an exact seven-command allowlist: storage-function syntax check, API typecheck, API build, web build, Learning Core typecheck, the complete `npm test` suite, and the trusted task-patch helper's Node test suite. The verifier and durable persistence boundary reject commands outside this list, and the commit primitive requires one unique attestation for every required command. Evidence SHA-256 values must also be distinct within a task; migration 006 creates a unique `(task_id, evidence_sha256)` index so the same evidence artifact cannot be relabelled as multiple checks across retries. The commit executor independently rejects duplicate evidence digests. The trusted upload job queries GitHub Actions run/job records, verifies the workflow run and every required job/step conclusion, and creates evidence JSON in a fresh job. The Worker independently retrieves and hashes those exact bytes before signing. This attests GitHub-recorded step success and task-bound metadata; it does not currently retain raw test logs.

The GitHub commit primitive now calls this verifier with the exact run/task/owner/base/patch expectation, then requires successful one-time consumption through `recordRunnerAttestation` before it constructs trusted review evidence. The consumer exposes that callback under the active task lease, and migration `006_engineering_runner_attestations.sql` adds a unique attestation-ID record. The current implementation uses a control-plane attestation model: the Ed25519 private key is a Cloudflare Worker secret and is never sent to GitHub Actions, the task patch, the queue, or model providers. The Worker accepts evidence only through the separate upload OIDC audience/environment, reloads the live owner-scoped runner session, retrieves each manifest-bound artifact, recomputes its SHA-256, validates the exact task/base/patch/command/exit-code context, and only then signs the evidence statement. This signature is the trusted Worker's attestation that it verified runner evidence; it is not a signature created by the runner itself. The upload job uses `actions: read` to check the `workflow_dispatch` run, `main` ref, workflow SHA, run attempt, claim/validation job conclusions, and each required validation step before it creates evidence bytes in its own fresh job. It does not download or trust a report written by the job that executes untrusted patch code. The public key is deployment-controlled and is used by the commit/review path to verify the Worker-issued statement. Migration audit (2026-12-10): the default `main` and `phase-1-staging` branches have no `learning` schema; `phase3-engineering-dev` has the runner tables but is missing `signed_attestations`; `phase3-oidc-migration-check` has `signed_attestations` but retains the 15-minute session TTL; and `phase3-runner-session-clean-migration-test` has the signed-attestation column and 30-minute TTL. These are development/validation branches, not an approved production target. The canonical staging/production database target has not yet been migrated.

### Pre-activation configuration checklist (verified 2026-12-10)

The Cloudflare Workers `mantu` and `mantu-staging` currently do not expose the Phase 3 secrets required by the API routes. Before staging activation, configure the selected database branch and matching secrets without enabling dispatch:

- `LEARNING_DATABASE_URL`: connection string for the explicitly selected branch after migrations 011–013 are verified.
- `ENGINEERING_EVIDENCE_SERVICE_TOKEN`: at least 32 random characters; the same value must be stored on the Worker and its branch-local Neon Function `mantufiles`.
- `ENGINEERING_UPLOAD_HMAC_SECRET` and `ENGINEERING_RUNNER_CONTROL_SECRET`: separate random secrets, each at least 32 characters.
- `ENGINEERING_RUNNER_ATTESTATION_PRIVATE_KEY`: Ed25519 PKCS#8 private key, base64 encoded; `ENGINEERING_RUNNER_ATTESTATION_PUBLIC_KEY`: matching public key in the format expected by the verifier.
- `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, and `GITHUB_APP_PRIVATE_KEY`: scoped GitHub App credentials for branch and commit operations.
- GitHub repository variable `MANTU_ENGINEERING_API_URL`: the staging Worker URL, currently `https://mantu-staging.orghobanik11.workers.dev`.
- GitHub Environments `mantu-engineering-runner` and `mantu-engineering-runner-upload`: restrict deployments to the trusted `main` workflow ref; the upload environment must remain distinct from the claim environment.

The private `mantu-files` Neon Object Storage bucket exists on main, staging, and Phase 3 development branches. The `mantufiles` Function is deployed on main and staging, but the evidence service token is not configured on those deployments. A Phase 3 development-branch deployment attempt is currently failed because its uploaded bundle had no root `index.mjs`/ `index.js` entry point. The staging Worker also has not yet been deployed with the Engineering Queue producer/consumer binding; the remote staging Engineering Queue currently has no producer or consumer.

Keep `ENGINEERING_DISPATCH_ENABLED`, `ENGINEERING_CONSUMER_ENABLED`, and `LEARNING_AUTORUN_ENABLED` false until the database, Worker secrets, Neon Function token, GitHub App, queue binding, and staging end-to-end acceptance tests all pass.

### Attestation replay-boundary hardening — 2026-12-03

- The durable store validates the attestation ID as a UUID before issuing SQL and inserts only while the task lease is live and the parent run is running.
- Persistence uses a generic conflict-safe insert. Any uniqueness collision (attestation ID or the task/evidence digest pair) returns `recorded: false`; the executor fails closed on that result rather than treating a replay as fresh evidence.
- Regression tests use distinct attestation IDs for the duplicate-evidence-digest case and verify malformed IDs are rejected before database access. The consumer-level test also asserts the conflict-safe SQL boundary.
- CI for commit `92d9354` passed on both push and pull-request workflows, including API typecheck/build, web build, Learning Core typecheck, and the full unit-test suite. This validates the current primitives only; it does not mean the isolated runner or live Engineering consumer is deployed.


## Isolated runner activation gate — 2026-12-03

The runner workflow and OIDC-bound evidence upload path are implemented, but the end-to-end activation gate remains closed. The GitHub-hosted validation job is ephemeral, uses a pinned container, receives no application/database/Cloudflare/provider secrets, has no `id-token: write`, and is limited to the workflow's read-only repository permission. It still has outbound network access, so it is not yet a default-deny network sandbox. Do not enable autonomous queue dispatch until the remaining isolation, storage, database migration, budget, and staging acceptance tests pass.

### Required runner contract

1. **Ephemeral isolation:** the current implementation uses a GitHub-hosted ephemeral runner job with a pinned container and no application secrets or write credentials in the validation job. This is a useful first isolation boundary, not a dedicated hardened sandbox. Before production, verify resource limits, container/host separation, writable-path isolation, cancellation cleanup, and the absence of privileged host access.
2. **Default-deny network:** the current validation job still uses outbound network access for dependency installation and builds. Keep autonomous dispatch disabled until egress is restricted to approved dependency sources or a documented risk decision is approved. Never pass secrets or write-capable credentials to the validation job, and do not let a patch change the runner image, bootstrap command, network policy, or trust configuration.
3. **Pinned execution identity:** record the runner image digest, runner version, source commit, toolchain versions, and exact command in the evidence manifest. The seven required commands must execute as separate bounded processes; evidence must be derived from GitHub's recorded successful step conclusions, not a model claim or an untrusted summary string.
4. **Evidence bytes, not only a digest:** the trusted upload job creates a bounded machine-readable evidence object for each required successful step and uploads it through a short-lived OIDC-scoped capability. The Worker retrieves the exact manifest-bound object, enforces size/type limits, recomputes SHA-256 over the bytes, and signs only after task/command/runtime checks pass. Raw stdout/stderr log retention is not implemented yet; do not describe the current evidence as raw test logs.
5. **Signing-key custody and OIDC role separation:** the current trust model keeps the Ed25519 private key only in the Cloudflare Worker secret store; GitHub Actions never receives it. The session-claim job and evidence-upload job use distinct GitHub OIDC audiences and GitHub Environments, so a token minted for claiming a task cannot authorize artifact upload or finalization. The Worker validates repository ID, owner ID, workflow ref, workflow SHA, source ref, event, runner environment, audience, subject, and environment. Before production, add key IDs plus rotation/revocation, and test environment protection and branch restrictions. Never expose signing material to model prompts, task patches, queue bodies, runner processes, or application logs.
6. **Task binding:** the runner obtains run/task/owner/base/patch values from an authenticated, short-lived task handoff. It independently recomputes the canonical patch digest from the exact applied patch set and refuses a mismatch. It must not trust identity or digest values supplied only by the patch author.
7. **One-time evidence lifecycle:** persist each verified attestation under the current live lease, then require all seven unique commands and unique artifact digests for the same task/base/patch before review and commit. A partial attempt must be discarded and a retry must produce fresh attestations and artifacts; never reuse a consumed attestation after a failed or interrupted attempt.
8. **Operational fail-closed behavior:** missing trust key, artifact storage, sandbox limits, required evidence, current lease, or reviewer records must defer/block the task without repository writes. The live consumer must have bounded batch size, queue redelivery, lease renewal, cancellation handling, structured redacted logs, and a kill switch independent of the dispatcher flag.

### Activation acceptance tests

- A malicious patch cannot read host files, environment secrets, metadata endpoints, sibling task data, or signing keys.
- Network attempts from the test process fail unless an explicitly approved mirror is used.
- CPU, memory, process-count, disk, runtime, and output limits are enforced and tested at their boundaries.
- A forged signature, unknown/revoked key ID, stale lease, wrong task/base/patch, failed command, duplicate command, duplicate artifact digest, altered artifact bytes, missing artifact, or oversized artifact is rejected.
- The consumer recomputes artifact hashes from retrieved bytes and checks that the signed manifest matches the actual executed command and exit status.
- Runner interruption, queue redelivery, worker restart, and cancellation cannot create duplicate commits or let a stale worker persist evidence.
- An end-to-end staging run proves the complete chain from queue delivery through sandbox execution, artifact verification, durable attestations, two independent persisted reviews, feature-branch commit, and audit record. It must not merge or deploy.

**Do not enable the Engineering dispatcher or connect a live consumer until every activation acceptance test passes in staging and the owner explicitly approves the rollout.** Migrations 005 and 006 must be reviewed and applied separately to the intended development database before staging integration; production remains untouched without explicit approval.


### Artifact-storage compatibility decision — 2026-12-04

The existing `apps/storage-function` is a user-file service, not an Engineering evidence store. Its routes authenticate Neon Auth users, expose time-limited presigned downloads, and permit deletion; those semantics must not be reused for signed runner evidence.

The current Neon Object Storage documentation confirms private buckets, branch-scoped S3 credentials, and standard S3 client access. The documentation reviewed for this change does **not** establish that Neon Object Storage implements atomic `PutObject If-None-Match: *` conditional writes. Generic S3 compatibility is not sufficient evidence that this specific precondition is supported.

Therefore:
- Do not claim immutable artifact storage or ship an overwrite-prevention guarantee based only on generic S3 behavior.
- Before choosing the storage write protocol, run a hosted, non-production compatibility test against the actual Neon bucket: first conditional PUT succeeds; second PUT to the same key returns a precondition/conflict response and leaves the original bytes unchanged; concurrent conditional PUTs allow at most one writer; GET returns the original bytes and expected metadata.
- Keep the artifact bucket private. Do not use browser-facing presigned URLs for runner evidence.
- Keep the runner upload identity separate from the consumer read identity. Scope credentials to the minimum storage operations and keep them in deployment-controlled secret bindings; never place them in queue messages, model prompts, or repository content.
- Bind every object to canonical run/task/attestation UUIDs, enforce the 10 MiB cap before buffering, and have the consumer recompute SHA-256 from retrieved bytes before recording an attestation.
- If the hosted conditional-write test fails or remains inconclusive, choose a storage primitive with documented atomic create-only semantics or a dedicated append-only artifact service. Do not substitute a check-then-PUT sequence, because it has a race.

This is an architecture gate, not an implementation claim. No artifact endpoint, runner upload credential, bucket policy, or live consumer is enabled by this decision.


#### Confirmed S3 compatibility constraints

The Neon S3 compatibility reference was checked on 2026-12-04. It lists `PutObject`, `GetObject`, and `HeadObject`, but does not list conditional `PutObject` preconditions such as `If-None-Match: *`. It also states that bucket versioning is not enforced and Object Lock enforcement is limited. Therefore Neon Object Storage alone is not currently approved as the immutability boundary for runner evidence.

The private bucket remains useful as a private artifact transport/storage location, but integrity and immutability must be enforced above it:
- Keep an append-only Postgres artifact manifest keyed by `(run_id, task_id, attestation_id)`, with a unique constraint and immutable digest/size metadata.
- Serialize first-writer registration transactionally; a conflicting second registration must fail and must never replace the original manifest.
- Upload under a fresh, unguessable object key derived from the attestation ID. Do not accept a caller-supplied arbitrary key.
- On a retry, read and hash the already-registered object; accept only an exact byte-for-byte digest match. Never overwrite it.
- The consumer must retrieve by the manifest's canonical object key, enforce the 10 MiB limit, recompute SHA-256, and compare both manifest and signed attestation digests before recording evidence.
- Treat deletion or replacement by a storage administrator as an operational threat: restrict credentials, audit access, and retain the independent manifest/digest evidence. This does not equal provider-enforced WORM storage.

A dedicated object-lock/WORM-capable store remains preferable if strict provider-enforced immutability is required. No runner storage credential or production route is enabled by this note.



### R2 evidence-storage route — 2026-12-04

Cloudflare R2 is the preferred next storage candidate for runner evidence, subject to account enablement and a hosted compatibility test. Unlike the currently provisioned Neon bucket, the reviewed R2 S3 API documents atomic conditional object creation with `If-None-Match: *`; the R2 Bucket Locks feature documents retention rules that can prevent overwrite and deletion for a configured duration or indefinitely.

Relevant provider references:
- [R2 S3 compatibility and conditional writes](https://developers.cloudflare.com/r2/api/s3/api/)
- [R2 Bucket Locks](https://developers.cloudflare.com/r2/buckets/object-locks/)

**Account prerequisite:** the connected Cloudflare account's R2 bucket-list API returned HTTP 403 with error 10042, indicating that R2 must first be enabled in the Cloudflare Dashboard. No R2 bucket was created by this work. Do not represent R2 as provisioned or usable until enablement and a successful bucket-list/create/read check are recorded.

Proposed activation sequence:
1. Enable R2 for the account in the Cloudflare Dashboard and confirm that the least-privilege API identity can list and create a non-production bucket.
2. Create a private, dedicated Engineering evidence bucket. Keep it separate from user uploads and public delivery.
3. Before enabling Bucket Locks, choose and document a retention period, deletion/legal-hold process, and operational owner. Do not configure indefinite retention without explicit owner approval; retention is a deliberate operational commitment.
4. Run hosted tests against the actual bucket: conditional create succeeds once; a second create for the same key fails with the documented precondition response; concurrent creates permit at most one winner; the original bytes remain unchanged; HEAD/GET return the expected size and bytes; and the configured lock prevents overwrite/delete for the selected retention window.
5. Use separate least-privilege runner-write and consumer-read credentials stored only as deployment secrets. Never expose credentials to queue messages, models, browser clients, repository patches, or logs.
6. Keep the transactional Postgres manifest as the authoritative mapping from `(run_id, task_id, attestation_id)` to the canonical object key, digest, and size. Enforce a unique identity, exact retry semantics, and append-only application permissions. Use a deterministic attestation-scoped key with conditional create, or a fresh upload key reserved by a transactional manifest; never use check-then-PUT.
7. The consumer reads only the manifest-selected object, enforces the 10 MiB limit, recomputes SHA-256 from the returned bytes, and compares the result with both the manifest and signed attestation before durable evidence insertion.

R2 Bucket Lock strengthens storage-level retention but does not replace the manifest, access controls, signed attestations, byte-level hash verification, or audit trail. A successful API enablement check is not a substitute for the hosted conditional-write and lock acceptance tests. Until those tests pass and the owner approves the retention policy, keep the Engineering consumer and dispatcher disabled.


### Latest implementation and CI verification (2026-12-10)

- Task completion and retry operations are separate lease-fenced functions again. A failed `runner-completed` review retry preserves the original stage and GitHub run identity, so it does not accidentally dispatch implementation work again.
- Runner patch object keys are bound to `patchObjectSha256` (the stored object's byte digest), not `patchSha256` (the canonical patch content digest).
- Dispatch is fail-closed until the queue consumer is both configured and enabled. Readiness distinguishes `not_wired`, `disabled`, and `enabled`; a disabled consumer blocks dispatch.
- Mantu CI run #4022 passed the blocking Phase 1, Phase 2, and Phase 3 regression suites, all Worker/Web/Neon Function builds, and the non-blocking full suite.
- Mantu Engineering Runner run #259 passed the workflow security contract and ephemeral validation job. Its full regression suite passed 1,192 tests across 76 files. The GitHub OIDC claim and evidence-upload jobs were skipped because this was a pull-request event; a real `workflow_dispatch` claim/upload/finalization run remains untested.
- The Phase 3 test script now allows the shell to expand its test-file glob. The built Neon Function artifact was inspected and contains root-level `index.mjs` and `package.json`, correcting the previous bundle-entrypoint packaging problem. It has not yet been deployed.
- Live Cloudflare queue audit: production `mantu-engineering` has a producer but no consumer; staging `mantu-staging-engineering` has neither producer nor consumer; the referenced `mantu-staging-engineering-dlq` queue does not yet exist. The staging Worker has not been deployed with the current queue bindings.

These CI results validate the branch's code and regression coverage, not live autonomous execution. Keep all execution flags disabled until the database branch, Worker/Neon secrets, GitHub App credentials, staging queue/DLQ bindings, and end-to-end OIDC/evidence/review flow are configured and verified.