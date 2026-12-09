# Phase 3 — Autonomous Engineering Agent

Status: active implementation. Phase 3.0 source-level reconciliation, ownership matrix, and threat model are documented; the production/staging Neon storage branch mapping is corrected on this branch. Phase 3.1's secretless PR runner smoke test passed on commit `fae4ae92c111be77aa59a47aef36fab93b173a60` (68 test files, 1,139 tests; API typecheck/build, Web build, Learning Core typecheck, storage syntax, immutable runner image and workflow security contract all passed). The downloaded artifact's SHA-256 sidecar was independently recomputed and matched. OIDC claim verification, Worker-side Ed25519 signing primitives, immutable `runner-patches/` object storage, the task-bound runner session table (migration 011), and the OIDC claim endpoint are implemented on the Phase 3 branch. Migration 011 is applied only to the isolated Neon development branch `br-steep-mouse-bi1mcpar`. The Neon Function still needs redeployment for the new runner-object route; staging secrets, finalizer callback, signed attestation persistence, and a trusted workflow_dispatch remain open.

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
- A trusted runner-to-Worker evidence callback and Worker-signed attestation; the current PR runner emits unsigned artifacts only.
- Live Cloudflare Queue handler wired to the consumer and reviewed executor.
- Worker-controlled trust configuration and a secure attestation-signing boundary.
- Scoped GitHub App credentials and end-to-end branch-only executor wiring.
- Live notifications and operational reconciliation visibility.
- Full staging E2E proving the complete plan → queue → isolated execution → evidence → independent review → feature-branch commit → durable checkpoint flow.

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
1. Initial slice added: `.github/workflows/engineering-runner.yml` provides manual dispatch from the trusted `main` ref, validates run/task UUIDs, restricts the source ref to `main` or `mantu/engineering/<run-id>`, verifies the exact SHA is the current head of that ref, and runs the exact six-command validation allowlist required by the attestation verifier (dependency installation uses `npm install`, matching the repository CI because the repository currently has no `package-lock.json`) on an ephemeral GitHub-hosted Ubuntu runner. Pull requests run both a YAML/security-contract check and the same secretless ephemeral validation job against the PR head; PR artifacts are explicitly untrusted and cannot authorize commits. This workflow is not yet connected to the queue and does not accept arbitrary shell commands. Its JSON evidence report is explicitly unsigned and must not be trusted until the control plane verifies GitHub run identity/status and re-hashes retrieved artifact bytes.
2. Pin the runner image by digest and record image/toolchain identity.
3. For the GitHub-hosted runner MVP, outbound network cannot be default-denied; compensate by allowing only public repository snapshots and providing no provider, database, GitHub App or Cloudflare secrets. A later network-isolated sandbox must enforce default-deny egress.
4. Load only the approved repository snapshot and validated patch; reject symlinks, path traversal, oversized files and incomplete Git trees.
5. Execute the exact allowlisted CI commands separately with hard CPU, memory, process, disk, output and wall-time limits.
6. The workflow uses `ubuntu-24.04` plus the immutable `node:22.23.5-bookworm@sha256:452a97b71465cc1dfb61eddf8e5f3b6f156bab7de21f37d25d8a61eaccc24844` container, and records the host label, container OS, Node and npm versions. It emits a bounded JSON command-outcome manifest plus SHA-256 sidecar and uploads it as a task-scoped artifact with one-day retention.
7. A GitHub Actions OIDC verifier and tests are added. It binds the immutable owner/repository IDs, exact workflow path on `main`, environment, GitHub-hosted runner, allowed event, workflow/source SHA, run ID and attempt. It is not yet wired into a finalizer callback or replay store. The PR smoke test passed all six required commands and the sidecar digest matched the downloaded artifact. This remains unsigned transport only, not trusted evidence. A Neon private-storage gateway and Worker adapter now exist in source; the shared staging service token and live PUT/GET verification remain open.
7. Finalize the signing architecture. The signing key must not be readable by generated code, repository tests, dependencies or the sandbox's untrusted processes. If that cannot be demonstrated, keep runner attestations disabled.
8. Add adversarial tests for command injection, network exfiltration, cross-task access, artifact substitution, replay, timeout, cancellation and sandbox cleanup.

Acceptance: PR CI parsed the workflow and passed the secretless runner smoke test (run `48306812728`, 68 files / 1,139 tests). The artifact sidecar matched the independently recomputed manifest digest. A real workflow_dispatch from `main`, finalizer callback, task-bound evidence upload, trusted Worker-signed attestation persistence, failure/timeout paths, and adversarial cases remain unverified.

### Phase 3.2 — Live queue-to-worker integration
1. Wire the dedicated `mantu-engineering` queue handler to the existing lease-aware consumer.
2. Validate queue envelopes against durable owner/run/task state; queue messages are identifiers only, never authority.
3. Add lease renewal, pause/cancel checks, duplicate delivery handling and safe redelivery when persistence is unavailable.
4. Connect the isolated runner through a narrow typed executor interface.
5. Persist checkpoints, usage, artifact references, test evidence and audit events atomically where possible.
6. Keep dispatch and execution feature flags off by default until staging acceptance.

Acceptance: staging queue tests prove duplicate delivery is idempotent, stale leases cannot write, failed tasks retry only when transient, exhausted tasks dead-letter, and paused/cancelled/budget-exhausted runs do not dispatch.

### Phase 3.3 — Reviewed repository branch execution
1. Create/use a narrowly scoped GitHub App installation for only the Mantu repository and minimum required permissions.
2. Mint short-lived installation tokens restricted to the target repository and required permissions; never expose tokens to model prompts or sandbox processes.
3. Connect the validated patch policy, complete Git tree validation, expected-head check and non-force branch update.
4. Require trusted runner evidence plus two independent durable reviews for the exact base commit and patch digest.
5. Permit commits only to `mantu/engineering/<run-id>` branches; no default-branch writes.
6. Require owner approval before creating/updating a PR if that capability is enabled; never merge automatically.

Acceptance: positive and adversarial tests prove only the exact reviewed patch can be committed to the dedicated feature branch; stale head, symlink, missing evidence, reviewer disagreement, replay and scope escalation are rejected.

### Phase 3.4 — Run operations and dashboard
1. Surface current task, state, attempts, dependency blockers, budgets, provider usage, evidence, review verdict and last durable checkpoint.
2. Add owner-scoped pause/resume/cancel controls and explicit approval prompts for any elevated action.
3. Add durable notifications for blocked, failed, completed and approval-required runs.
4. Make reconciliation observable and safely repeatable; show last reconciliation and recovery outcomes.
5. Add retention/redaction rules for logs, patch artifacts and provider metadata.

Acceptance: UI and API tests verify owner isolation, lifecycle correctness, audit coverage, redaction and truthful status labels.

### Phase 3.5 — End-to-end staging acceptance and release review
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
