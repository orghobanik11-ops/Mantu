# Phase 3 — Autonomous Engineering Agent

Status (2026-12-10): Phase 3 source implementation and staging preparation are complete on branch head `c0bf2e35ff38447c3ed4f32760f0597ed2a1d004`. The queue consumer, isolated GitHub Actions runner, OIDC-bound lease sessions, manifest-bound Neon evidence storage, Worker-side Ed25519 attestations, independent Gemini/OpenRouter review, feature-branch-only GitHub commit/draft-PR path, durable activity feed, provider/evidence/review summaries, checkpoint indicators, and runner-log links are wired. Reliability fixes cover concurrent finalization handoff, commit/checkpoint crash recovery, exact task-lease fencing, and safe reuse of verified evidence on same-patch review retries.

Mantu CI push #4201 and pull-request #4202 passed. Engineering Runner push #350 and pull-request #351 both passed the workflow security contract and the full network-isolated validation job: dependency installation with scripts disabled, offline dependency rebuild, Neon Function bundle, API typecheck/build, Web build, Learning core typecheck, and the full regression suite. Validation runs in a pinned Node container with `--network=none`; OIDC claim and evidence-upload jobs were intentionally skipped on branch push, so trusted live E2E is still unverified.

The `mantu-staging` Worker is deployed at 100%; the queue consumer binding is configured while both dispatch and consumer flags remain false. The isolated Neon `phase3-staging` branch has the 30-minute session TTL and lease-binding migrations (013 and 014) applied; no runner sessions existed when they were applied. The Neon evidence Function is deployed.

**Only owner-controlled activation gates remain outside assistant execution:** grant the Mantu GitHub App Actions read/write permission; rotate the previously exposed evidence token, upload HMAC and matching Ed25519 key pair in Cloudflare/Neon; and explicitly authorize PR #10 merge after the final review. Once those are done, the assistant can run the trusted OIDC → evidence → signing → independent review → branch commit E2E and the queue/security failure matrix. No production merge, deployment, or autonomous execution is authorized.

Base: `main` at `de5240de1d121313e210948b4475c17ec21120f6` (Phase 1 + Phase 2 baseline).

## Goal

Turn the existing owner-scoped Engineering Agent planning/control surface into a usable, bounded, resumable engineering workflow that can execute approved tasks in an isolated environment, produce independently verifiable test evidence, and prepare branch-only code changes for human review.

This phase does **not** authorize autonomous PR merges, production deployment, production database changes, secret access, or policy self-modification. Those remain explicit owner-approval actions.

## Evidence-based starting point

Already present on `main`:
- Owner-scoped Engineering runs/tasks, lifecycle APIs and dashboard.
- Transactional outbox/queue-dispatch primitives, lease-aware consumer core, retry/recovery/reconciliation and budget accounting.
- Patch policy and GitHub branch/commit adapter primitives.
- Independent reviewer gate/provider adapter and durable review store.
- Signed runner-attestation verification and one-time persistence primitives.
- Staging/CI regression coverage for these framework-neutral components.

Still explicitly missing or unverified:
- Owner-approved GitHub App Actions read/write permission, required to dispatch the trusted workflow from the Worker.
- Owner rotation of the previously exposed evidence service token, upload HMAC secret, and matching Ed25519 key pair; secret bindings exist but their write-only values cannot be independently verified in chat.
- A trusted workflow_dispatch from `main` that completes the full OIDC claim, evidence upload/read/hash, Worker signature, durable attestation, independent review, and branch-only commit path on the isolated staging stack.
- Live queue failure/recovery acceptance under duplicate delivery, lease expiry, provider outage, cancellation, pause, budget exhaustion, and dead-letter conditions.
- Final end-to-end staging acceptance and owner review/merge of PR #10.

## Work plan and acceptance gates

### Phase 3.0 — Baseline audit and threat model
Status: source-level inventory and threat model documented; staging/infrastructure acceptance remains open.

1. Reconcile every existing Engineering Agent module, migration, route, queue binding, feature flag and test against this plan. Evidence: `docs/architecture/phase-3-baseline-audit.md`.
2. Build a route/queue/credential/data ownership matrix and identify every trust boundary.
3. Review Cloudflare Containers/Sandbox current APIs and limits, GitHub App token scoping, and GitHub Actions runner security. Record a decision with links and explicit trade-offs. Initial decision: use ephemeral standard GitHub-hosted runners first because this repository is public and standard runner usage is free for public repositories; retain Cloudflare Containers as a later upgrade if measured requirements justify it.
4. Define the runner threat model: untrusted model patch, repository tests, dependency code, queue duplication, stale workers, malicious repository content, and compromised runner process.
5. Define exact budgets, timeouts, artifact limits, retry classes, cancellation behavior and rollout flags.

Acceptance: source inventory, ownership matrix, threat model, and testable security invariants are recorded. Remaining gate: verify infrastructure-backed evidence storage and a signing boundary in staging; do not enable the consumer or dispatch flag before those are proven.

### Phase 3.1 — Isolated runner and evidence production
1. `.github/workflows/engineering-runner.yml` provides manual dispatch from the trusted `main` ref, validates run/task UUIDs, restricts the target to an exact `mantu/engineering/<run-id>` branch head, and runs the seven-command validation allowlist required by the attestation verifier on an ephemeral GitHub-hosted runner using a pinned Node container. Pull requests run a security-contract check and a separate secretless validation job; PR artifacts are untrusted and cannot authorize commits. The Worker-side dispatcher and queue consumer are wired to this workflow in source, but runtime flags remain off until owner gates and staging E2E pass.
2. Pin the runner image by digest and record image/toolchain identity.
3. For the GitHub-hosted runner MVP, outbound network cannot be default-denied; compensate by allowing only public repository snapshots and providing no provider, database, GitHub App or Cloudflare secrets. A later network-isolated sandbox must enforce default-deny egress.
4. Load only the approved repository snapshot and validated patch; reject symlinks, path traversal, oversized files and incomplete Git trees.
5. Execute the exact allowlisted CI commands separately with hard CPU, memory, process, disk, output and wall-time limits.
6. The workflow uses `ubuntu-24.04` plus the immutable `node:22.23.5-bookworm@sha256:452a97b71465cc1dfb61eddf8e5f3b6f156bab7de21f37d25d8a61eaccc24844` container, and records the host label, container OS, Node and npm versions. It emits a bounded JSON command-outcome manifest plus SHA-256 sidecar and uploads it as a task-scoped artifact with one-day retention.
7. The GitHub Actions OIDC verifier is wired to the Worker claim and finalization endpoints. It binds immutable owner/repository IDs, exact workflow path on `main`, environment, GitHub-hosted runner, allowed event, workflow/source SHA, run ID and attempt. The Worker verifies task-scoped artifact bytes, SHA-256, runtime/command context, and persists Ed25519-signed attestations. PR validation remains secretless and is never trusted as production evidence. A Neon private-storage gateway and Worker adapter now exist in source; the shared staging service token and live PUT/GET verification remain open.
7. Finalize the signing architecture. The signing key must not be readable by generated code, repository tests, dependencies or the sandbox's untrusted processes. If that cannot be demonstrated, keep runner attestations disabled.
8. Add adversarial tests for command injection, network exfiltration, cross-task access, artifact substitution, replay, timeout, cancellation and sandbox cleanup.

Acceptance: the security-contract and ephemeral validation jobs pass in CI. The trusted workflow_dispatch, OIDC claim, task-bound upload, Neon read-back, Worker signature, and finalizer callback remain a live staging gate because the owner-controlled GitHub App permission and secret rotation are still pending.

### Phase 3.2 — Live queue-to-worker integration

Implementation status: the Worker queue handler, durable consumer, executor, outbox dispatcher, retry/recovery paths, and staging queue bindings are wired in source and provisioned in staging. `ENGINEERING_CONSUMER_ENABLED` and `ENGINEERING_DISPATCH_ENABLED` remain false. Live duplicate-delivery, DLQ, lease-expiry, cancellation, pause, and budget-exhaustion acceptance is still pending.

1. Wire the dedicated `mantu-engineering` queue handler to the existing lease-aware consumer.
2. Validate queue envelopes against durable owner/run/task state; queue messages are identifiers only, never authority.
3. Add lease renewal, pause/cancel checks, duplicate delivery handling and safe redelivery when persistence is unavailable.
4. Connect the isolated runner through a narrow typed executor interface.
5. Persist checkpoints, usage, artifact references, test evidence and audit events atomically where possible.
6. Keep dispatch and execution feature flags off by default until staging acceptance.

Acceptance: staging queue tests prove duplicate delivery is idempotent, stale leases cannot write, failed tasks retry only when transient, exhausted tasks dead-letter, and paused/cancelled/budget-exhausted runs do not dispatch.

### Phase 3.3 — Reviewed repository branch execution

Implementation status: the branch-only executor, patch policy, durable two-provider review gate, attestation consumption, scoped GitHub App token minting, and draft-PR adapter are implemented. The Mantu Engineering Agent App is installed only on this repository with Contents read/write and Pull requests read/write; Actions read/write is the remaining owner permission. Live dispatch/commit acceptance has not been run.

1. Create/use a narrowly scoped GitHub App installation for only the Mantu repository and minimum required permissions.
2. Mint short-lived installation tokens restricted to the target repository and required permissions; never expose tokens to model prompts or sandbox processes.
3. Connect the validated patch policy, complete Git tree validation, expected-head check and non-force branch update.
4. Require trusted runner evidence plus two independent durable reviews for the exact base commit and patch digest.
5. Permit commits only to `mantu/engineering/<run-id>` branches; no default-branch writes.
6. Require owner approval before creating/updating a PR if that capability is enabled; never merge automatically.

Acceptance: positive and adversarial tests prove only the exact reviewed patch can be committed to the dedicated feature branch; stale head, symlink, missing evidence, reviewer disagreement, replay and scope escalation are rejected.

### Phase 3.4 — Run operations and dashboard

Implementation status: owner-scoped run/task APIs, pause/resume/cancel, budgets, attempts, task status, and audit/recovery primitives exist. The dashboard now surfaces durable audit activity as notifications, latest reconciliation/recovery events, provider/model usage and cost, runner evidence counts/bytes, independent review verdicts, checkpoint indicators, and direct links to GitHub Actions runner logs. Raw runner logs remain retained by GitHub Actions rather than copied into the application database.

1. Surface current task, state, attempts, dependency blockers, budgets, provider usage, evidence, review verdict and last durable checkpoint.
2. Add owner-scoped pause/resume/cancel controls and explicit approval prompts for any elevated action.
3. Add durable notifications for blocked, failed, completed and approval-required runs.
4. Make reconciliation observable and safely repeatable; show last reconciliation and recovery outcomes.
5. Add retention/redaction rules for logs, patch artifacts and provider metadata.

Acceptance: UI and API tests verify owner isolation, lifecycle correctness, audit coverage, redaction and truthful status labels.

### Phase 3.5 — End-to-end staging acceptance and release review

Implementation status: staging Worker, Queue/DLQ, Neon staging branch, and Neon evidence Function are provisioned. Neon session TTL and lease-binding migrations 013/014 are applied on `phase3-staging`. Trusted live E2E remains blocked on the owner-controlled GitHub App permission, secret rotation, and PR merge; no production configuration is enabled.

1. Run unit tests, typechecks, builds, security/adversarial tests and database migration checks on an isolated Neon branch.
2. Run full staging E2E from owner-created run through queue, sandbox, test evidence, independent review, branch commit and dashboard checkpoint.
3. Test worker restart, queue redelivery, expired lease, provider outage, cost exhaustion, cancellation and artifact-store failure.
4. Verify production configuration remains unchanged and every activation flag is off unless explicitly approved.
5. Publish a capability-by-capability acceptance report with links to CI runs, commits, test evidence and remaining blockers.

Acceptance: all required gates pass in staging. Production rollout remains a separate, owner-approved operation.

## Explicitly out of scope for Phase 3

- Learning Master autonomous background learning and self-improvement.
- Broad open-web crawling/source discovery.
- MCP/connectors marketplace and unrelated external integrations.
- Video editing, voice/desktop companion and multimodal media pipelines.
- Merging PRs or deploying production automatically.
- Automatically enabling paid provider routes or expanding budgets.
- Treating the open upstream-project import PR or multi-provider collaboration PR as approved runtime capabilities; these require separate license/security/CI review and are not prerequisites for this core execution milestone.

## Working protocol

For every implementation task: inspect current code; define acceptance criteria; research official documentation and relevant upstream issues/PRs when blocked; implement the smallest safe change; add regression/adversarial tests; run checks; inspect the diff; repeat fixes until checks pass. If infrastructure or credentials prevent verification, mark the exact gate blocked/unverified rather than claiming success.

No migration is applied to production. No production secret is read or changed. No autonomous merge or production deployment is allowed.
