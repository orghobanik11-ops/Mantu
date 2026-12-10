# Phase 3 — GitHub Actions OIDC runner trust model

Status (2026-12-10): the Phase 3 branch contains the OIDC claim verifier, task-bound session store and claim endpoint, finalization callback, manifest-bound evidence upload/read path, Worker-only Ed25519 signing and persisted attestations, migrations 011–013, and the separated GitHub Actions claim/test/finalizer jobs. Engineering Runner workflow #275 passed the security-contract and ephemeral-validation jobs, including API typecheck/build, web build, Learning Core typecheck, and 1,197 tests across 77 files. Neon Function bundle build and root-entrypoint checks passed in workflow #272. OIDC claim and evidence-upload jobs remain intentionally skipped for pull-request events. The isolated Phase 3 development DB branch has the additive signed-attestation column/checks verified. The existing `phase-1-staging` DB branch now has the additive base Learning schema and migrations 002–008 and 011: 21 Learning/Engineering tables, empty engineering runs/tasks, and verified `mantu_app` privileges. The default `main` DB branch remains unchanged and has no Learning schema. The staging Worker still lacks `LEARNING_DATABASE_URL`, an Engineering Queue binding, and Phase 3 secrets; the Cloudflare staging consumer and dispatch flags remain fail-closed. The staging Neon `mantufiles` Function is active but lacks `ENGINEERING_EVIDENCE_SERVICE_TOKEN`; the isolated Phase 3 dev Function's last deployment failed because the uploaded ZIP lacked a root entrypoint. CI now validates and publishes a correctly structured bundle artifact, but the Neon Function has not yet been redeployed. The live `workflow_dispatch`, replay/timeout acceptance, evidence PUT/GET, and end-to-end staging flow remain pending. Because the verifier deliberately pins the trusted workflow to `main`, a real OIDC acceptance run requires the reviewed workflow to be present on `main`; running the PR branch cannot satisfy that trust policy. No production resources or production migrations/deployments were changed.

Status (2026-12-10): the Phase 3 branch contains the OIDC claim verifier, task-bound session store and claim endpoint, finalization callback, manifest-bound evidence upload/read path, Worker-only Ed25519 signing and persisted attestations, migrations 011–013, and the separated GitHub Actions claim/test/finalizer jobs. Engineering Runner workflow #261 completed successfully: its security-contract and ephemeral-validation jobs passed, including API typecheck/build, web build, Learning Core typecheck, and 1,192 tests across 76 files. The OIDC claim and evidence-upload jobs were intentionally skipped for the `pull_request` event. Neon verification found `phase3-engineering-dev-20261209` had migration 011 but lacked `signed_attestations`. To make the isolated dev branch compatible with the current Worker code without dropping its existing constraints, an additive transaction added the `signed_attestations` column plus two new checks (array bound ≤20 and exactly seven attestations before `verified`); both checks were read back and verified. The branch retains its 15-minute expiry constraint, which matches the current session-claim code. The separate `phase3-oidc-migration-check` validation branch has migration 012's signed-attestation constraint but retains the 15-minute limit; `phase3-runner-session-clean-migration-test` has both the signed-attestation constraint and the 30-minute expiry constraint (migrations 012–013). Neither the default `main` branch nor `phase-1-staging` currently has the `learning` schema. These validation branches are not staging or production targets; staging schema promotion remains a separate approval-gated operation. A Cloudflare account audit found no active consumer attached to either engineering queue, and the deployed `mantu-staging` Worker has no `ENGINEERING_QUEUE` binding or Phase 3 secret bindings. Its `LEARNING_DATABASE_URL` and runner/GitHub App/evidence secrets are therefore not configured. The live `workflow_dispatch`, replay/timeout acceptance, and staging end-to-end flow remain pending. Because the verifier deliberately pins the trusted workflow to `main`, a real OIDC acceptance run requires this reviewed workflow to be present on `main`; running the PR branch cannot satisfy that trust policy. No production resources or database migrations were changed.

## Decision

Do not put a GitHub PAT, GitHub App private key, Neon S3 key, Cloudflare token, or general control secret into the test runner. Use GitHub Actions OIDC for runner-to-Worker identity, and keep the test job itself secretless.

The repo was created after GitHub's immutable OIDC subject rollout date. The verifier therefore binds both the immutable repository and owner IDs, not just the mutable names:
- repository: `orghobanik11-ops/Mantu`
- repository ID: `1480627544`
- owner ID: `337343749`
- expected subject for the `mantu-engineering-runner` environment: `repo:orghobanik11-ops@337343749/Mantu@1480627544:environment:mantu-engineering-runner`

The verifier also checks issuer, dedicated audience, exact workflow path on `main`, `refs/heads/main`, event type, GitHub-hosted runner, environment, workflow SHA, run ID and attempt. It uses GitHub's published OIDC JWKS and rejects malformed, expired, mismatched, or unverifiable tokens.

## Intended workflow separation

1. **Claim/control job:** trusted workflow code only; obtains OIDC and asks the Worker for one eligible task. It does not execute repository code or receive provider, DB, storage, or write credentials.
2. **Test job:** checks out the exact base SHA, applies a task patch supplied by the Worker, and runs the fixed validation allowlist. It has read-only repository permissions, no OIDC permission, and no secrets.
3. **Evidence finalizer:** runs only after successful tests; obtains a fresh OIDC token, submits the evidence bundle, and lets the Worker verify the run/task binding, persist the immutable artifact, and sign attestations with a Worker-held private key.
4. **Branch commit job:** separate and only after Reviewer approval; receives a narrowly scoped, short-lived `GITHUB_TOKEN` with `contents: write`, fetches the approved patch again from the Worker, and writes only to the dedicated `mantu/engineering/<run-id>` branch. It never executes the candidate code.

The Worker remains the source of truth for task leases, budgets, patch digests, reviewer decisions, artifact manifests, and attestation signatures. The GitHub OIDC token proves which trusted workflow run is calling; it does not itself prove tests passed. The finalizer can only run after the GitHub job dependency succeeds.

## Trigger strategy

For the first no-GitHub-App version, use a GitHub Actions scheduled poller plus manual `workflow_dispatch`. The Worker exposes a claim endpoint and records the GitHub run ID/attempt against the task lease. A poller can run no more frequently than every five minutes, and GitHub documents that scheduled runs may be delayed or dropped during high load. If that latency becomes unacceptable, add a GitHub App dispatcher later rather than a long-lived personal access token.

## Release gates

- OIDC verifier unit tests must pass.
- A real workflow run from `main` must present the expected immutable subject and environment claims.
- Worker must reject PR tokens, fork tokens, other workflows, other branches, wrong repository IDs, wrong environment, stale run attempts, and replayed `jti` values.
- Test job must have no `id-token: write`, no write token, and no secrets.
- Evidence finalizer must be a separate job with no checkout of candidate code.
- The Worker must sign Ed25519 attestations itself; the runner never receives the signing private key.
- Branch commit must be a separate Reviewer-gated job with only `contents: write` and no test execution.

## References

- GitHub OIDC token claims and immutable subject format: https://docs.github.com/en/actions/concepts/security/openid-connect-token-claims
- GitHub scheduled workflow limits and delayed runs: https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows
