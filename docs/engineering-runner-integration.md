# Engineering Runner Integration and Enablement Gate

## Current safety state

The Engineering Queue producer exists, but a reviewed isolated runner and a production queue consumer are not wired. The API therefore hard-codes `ENGINEERING_CONSUMER_WIRED = false`. Do not change this constant or set `ENGINEERING_DISPATCH_ENABLED=true` as a substitute for completing the integration.

The consumer core, Ed25519 attestation verifier, lease-fenced artifact manifest, bounded R2 read adapter, immutable R2 upload adapter, artifact reader interface, independent review store, and feature-branch-only GitHub executor are implemented as primitives. The R2 read adapter accepts only canonical `runner-evidence/` keys and enforces the 10 MiB limit while streaming. The upload adapter verifies byte length and SHA-256 before using conditional create, refusing to overwrite an existing object. The capability and upload handlers are now wired as Worker routes in code, but the R2 bucket binding, secrets, migrations, and real runner are not configured, so this is not yet a deployed end-to-end runner. A short-lived HMAC upload-capability issuer and verifier now bind the runner's permission to one owner, run, task, lease token, attestation, object key, SHA-256 digest, and byte length. The issuer reserves the manifest under the live lease before minting a token; ready or conflicting reservations do not receive a token. Tokens are limited to five minutes and the HMAC secret remains Worker-side. The Worker now exposes `POST /engineering/runner/artifacts/capability` for a separately authenticated runner-control identity to reserve one live-lease manifest and receive a five-minute, one-object HMAC token. It rejects unknown request fields and bounds JSON input while streaming. The Worker also exposes `PUT /engineering/runner/artifacts` as a capability-only upload route. It requires the dedicated R2 bucket, Learning DB URL, and a Worker-side HMAC secret; rechecks the live lease and manifest; new uploads require a pending manifest, while retries against a ready manifest are idempotent only after verifying both the retried request body and the existing R2 object against the signed digest and size; requires `application/octet-stream` and exact Content-Length; reads the request stream with a hard byte ceiling; verifies SHA-256; performs immutable conditional create; and finalizes the manifest. If finalization fails, the object remains pending and is not trusted by the manifest-backed reader. A retry may recover that immutable object only by reading it back through the bounded R2 stream and recomputing the exact signed SHA-256 and size before attempting manifest finalization again; after successful finalization, a duplicate retry returns an idempotent success only after re-verifying both the retried body and stored object. Invalid or oversized request streams are cancelled and rejected. The handler never overwrites an existing object. This route is not live until the dedicated bucket and secret are configured, and it does not make the Engineering Queue consumer available.

## Task-count budget invariant

Migration `008_engineering_task_plan_invariants.sql` adds a database trigger that serializes task inserts by updating the parent run row, checks the current task-row count against `max_tasks`, and rejects inserts beyond the run budget. The parent-row version change is intentional: it prevents a stale `REPEATABLE READ` planner from relying on an old count snapshot; such a transaction must retry after a serialization failure.

The trigger also requires stable task IDs and identical task content for an idempotent `(run_id, sequence)` retry. An identical retry returns `NULL` from the `BEFORE INSERT` trigger to suppress the duplicate row operation; the caller must then read the already-existing task if it needs the row value. A retry with different identity or content is rejected. The trigger validates that dependencies already exist in the same run, rejects duplicate/self dependencies, and detects dependency cycles on edge updates. Task run/owner/sequence identity is immutable after insertion, preventing updates from bypassing the insert budget check. Plans must therefore insert tasks in topological order. A second trigger prevents reducing `max_tasks` below the number of already planned task rows. The migration also revokes direct `DELETE` on `learning.engineering_tasks` from `mantu_app`: task rows are the durable budget-accounting unit, so deleting rows and refilling the plan must not bypass the cap. Deleting a parent run can still use the foreign-key cascade.

Migration 008 is source-only and has **not** been applied to any database. Before enabling task planning, apply it only to an isolated development branch and add database-backed tests for: exactly-at-limit plans; over-limit plans; two concurrent planners racing for the final slot under the supported transaction isolation levels; identical idempotent retry with stable IDs (the duplicate INSERT is suppressed and the original row remains unchanged, including when the caller uses `RETURNING`); conflicting retry content; cross-run/missing/self/duplicate dependencies; multi-node cycle rejection; and attempts to lower `max_tasks` below the existing task count; direct task deletion is denied to `mantu_app`, while parent-run cascade deletion remains functional. Keep the Engineering dispatch gate closed until these tests pass.

## Dependency-failure propagation invariant

Dispatcher and recovery reconciliation now distinguish runnable queued tasks from queued tasks whose dependencies are not all completed. When no runnable task remains but non-terminal work is still present, the run is marked `blocked` rather than being left `running`. This is a run-level safety signal. The bounded propagation pass below additionally rewrites queued and retry-wait descendants of terminally unavailable dependencies to `blocked`.

The bounded propagation pass is implemented in `engineering-dependency-propagation.ts` and is called from the scheduled maintenance path after lease recovery and run-budget reconciliation, before any eligible outbox dispatch. It selects candidate runs, locks task rows first in stable order and then locks their run rows, matching worker claims/completion/retries, recovery, budget reconciliation, provider-usage metering, durable review persistence, runner-attestation recording, and artifact reservation writes. Lease-fenced paths that need both rows use separate materialized task-lock and run-lock CTEs rather than an unordered `FOR UPDATE OF task, run`. It then derives the recursive dependency closure from the locked rows, and marks only queued/retry-wait descendants in non-terminal runs of missing or terminally unavailable dependencies (`failed`, `cancelled`, or `blocked`) as `blocked`. It clears lease fields, stores a bounded machine-readable reason, appends one audit event per changed task, and recalculates the run while preserving unrelated runnable branches. Task claims now lock the task and then re-lock/recheck the run before changing the task; completion and retry paths use the same explicit task-then-run sequence. Run cancellation commits the run-level cancelled fence first, then clears task leases and pending outbox rows in a second idempotent statement, so it never holds a run lock while waiting for task locks. Recovery and dispatch-exhaustion reconciliation also recheck that the run remains queued/running before writing its state, preventing a stale maintenance snapshot from reopening a cancelled run. These state fences still require database-backed concurrency verification.

The source-level unit tests cover recursive propagation, independent runnable branches, scheduled invocation, bounded batch validation, lease clearing, audit writes, task-before-run lock ordering, non-terminal run rechecks, and live-lease handling. They are not a substitute for database-backed tests. Required database-backed tests on an isolated disposable database: (1) a failed dependency blocks its direct queued dependent; (2) a three-level dependency chain blocks every queued descendant; (3) a missing dependency ID blocks the referencing task without affecting unrelated tasks; (4) a cancelled/blocked dependency propagates the same way; (5) an unrelated runnable branch remains queued and dispatchable; (6) a retry_wait descendant is blocked and its lease fields are cleared; (7) an already claimed/live-leased task is not rewritten; (8) a terminal run is not reopened or mutated; (9) two maintenance transactions racing with task completion do not block a now-completed dependency; and (10) concurrent maintenance invocations complete without a run/task lock-order deadlock; (11) cancellation racing with a task claim either fences the claim or cancels the claimed lease without reopening the run; (12) cancellation racing with completion/retry does not deadlock and leaves the run cancelled; and (13) a recovery or dispatch-exhaustion snapshot cannot reopen a cancelled run. Capture resulting task/run rows and audit-event counts for each case. Do not use EXPLAIN ANALYZE as a substitute for these tests because the statement has data-modifying CTEs. Keep the dispatch gate closed until these tests pass.

## Required trust boundaries

1. **Orchestrator/API Worker** — owns user identity, task/run budgets, task leases, the trusted Ed25519 public key, and the read-only artifact-storage credential. It must never receive the runner private signing key.
2. **Isolated runner** — executes one claimed task in a disposable environment. Its private signing key stays inside the runner secret store. It must not receive the database owner credential, Cloudflare deployment credentials, or unrestricted repository credentials.
3. **Evidence object storage** — use a dedicated private bucket for Engineering evidence, not the general user-upload bucket. Objects must be create-only, immutable, task-scoped, and capped at 10 MiB. Upload and read credentials must be separate.
4. **Learning database** — the runner may reserve/finalize only its task's artifact manifest using a lease-scoped interface. It must not receive broad database-owner access.

## Required runner execution contract

For each task, the runner must:

1. Receive a validated queue envelope and claim a live task lease through the consumer.
2. Create an ephemeral workspace from the exact expected base commit. Do not mount host paths, Docker sockets, deployment credentials, or persistent workspaces.
3. Apply only patches accepted by `engineering-patch-policy.ts`; reject migrations, deployment configuration, dependency manifests, secrets, hidden paths, symlinks, and paths outside the approved roots.
4. Run every command in `ENGINEERING_REQUIRED_RUNNER_COMMANDS` in a clean, bounded environment. Record exact command, exit code, timestamps, and bounded output. A successful attestation is permitted only for exit code zero.
5. Hash the exact evidence bytes with SHA-256, reserve the canonical manifest row under the current lease, upload to the dedicated bucket using create-only semantics, then finalize the manifest under the same live lease.
6. Sign the canonical attestation payload with Ed25519 inside the runner. The payload must bind run, task, owner, base SHA, patch SHA, command, evidence digest, and short validity window.
7. Return only bounded structured results and signed attestations. Never return secrets, raw environment variables, or unrestricted logs.

The consumer must independently verify the signature using its worker-controlled public key, re-read the ready manifest object, recompute the evidence digest, and persist the attestation under the active lease. A runner-supplied digest or URL is never sufficient evidence.

## Independent review and repository write gate

- Obtain two durable reviews from distinct providers and distinct request IDs.
- Persist provider usage before accepting reviewer output.
- Load the reviews again from the database for the exact base SHA and patch SHA.
- Only the reviewed GitHub executor may write to `mantu/engineering/<run-id>`; it must use a non-force branch update and reject stale heads.
- Never write to the default branch, deploy, merge, or apply database migrations from the runner.

## Enablement checklist

Do not enable dispatch until every item is verified:

- [ ] A separate runner service is deployed with disposable, resource-limited execution.
- [ ] Runner egress is restricted to required provider, GitHub, and evidence-storage endpoints.
- [ ] A dedicated private Engineering evidence bucket exists and is not shared with user uploads.
- [ ] Upload and read credentials are distinct, scoped, stored as secrets, and absent from logs.
- [x] A Worker-side capability issuer checks the live task lease and reserved manifest before minting a single-object HMAC upload token; the upload route streams and enforces the signed byte limit in code.
- [ ] Configure the dedicated `ENGINEERING_EVIDENCE_BUCKET` binding, `ENGINEERING_UPLOAD_HMAC_SECRET`, and separate `ENGINEERING_RUNNER_CONTROL_SECRET` as Worker/runner secrets, then verify both routes against a private development bucket and live development lease.
- [ ] The runner private signing key and API trusted public key are generated and independently checked.
- [ ] Development-only migrations 005, 006, and 007 have been reviewed and applied to the isolated development database.
- [ ] Manifest reserve/upload/finalize/read has end-to-end tests, including expired lease, duplicate key, digest mismatch, oversize object, cross-owner access, and recovery of a previously created immutable object, idempotent retry after finalization, and cancellation of invalid or oversized request streams.
- [ ] The actual Queue consumer is bound and uses the reviewed executor, trusted public key, and manifest-backed reader.
- [ ] Failure, redelivery, duplicate delivery, lease expiry, budget exhaustion, and worker shutdown have been tested.
- [ ] Health/readiness reports the consumer as wired only after the deployed consumer is verified.
- [ ] A human explicitly approves enabling Engineering dispatch.

Until all checks pass, keep the dispatch gate closed. A configured Queue binding alone is not proof that a consumer exists.

- Read-only `EXPLAIN (FORMAT JSON)` planning of the propagation statement succeeded against the isolated Neon development branch. `ANALYZE` was not used, so no CTE updates or audit inserts were executed; this validates SQL parsing/planning only, not runtime locking or data behavior.
