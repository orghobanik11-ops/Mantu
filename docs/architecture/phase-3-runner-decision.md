# Phase 3 runner decision — budget-first execution

Status: proposed implementation decision for Phase 3.1; validate in CI before enabling queue dispatch.

Date: 2026-12-09

## Decision

Use a standard GitHub-hosted Ubuntu Actions runner as the first disposable task-validation environment for Montu's public repository. Keep the existing Cloudflare Worker as the browser-facing API/control plane and Neon as the durable task/run store.

Do not provision a dedicated VM, always-on worker, or paid Cloudflare Container for the first milestone. Revisit Cloudflare Containers only if the task workload requires capabilities or resource limits that Actions cannot safely provide.

## Why this fits the current budget

- The repository is currently public.
- GitHub documents standard GitHub-hosted runner usage as free for public repositories.
- Each validation job runs on an ephemeral hosted VM and is discarded after the job.
- Montu already has GitHub Actions CI, so this avoids introducing another paid compute service.
- The existing Neon database remains the durable source of task state; no new database is required.

Official references:
- https://docs.github.com/en/actions/concepts/billing-and-usage
- https://docs.github.com/en/billing/concepts/product-billing/github-actions
- https://developers.cloudflare.com/containers/platform/pricing/

## Trust boundaries and non-negotiable controls

1. The runner workflow is dispatched from the trusted default branch; it checks out only an exact, validated 40-character commit SHA.
2. The runner receives no provider API keys, database credentials, Cloudflare token, GitHub App private key, or write-capable token.
3. Workflow permissions are read-only (contents: read); checkout credential persistence is disabled.
4. No arbitrary shell command, package script, branch name, or test command is accepted as workflow input.
5. The workflow has a hard wall-clock timeout and uploads only a short-lived, task-scoped evidence artifact.
6. Treat repository source, package lifecycle scripts, tests, generated patches, logs and artifacts as untrusted.
7. Do not trust runner-produced claims or signatures. The control plane must independently download/re-hash evidence and apply its own verification before any review or GitHub write.
8. GitHub branch writes remain in the trusted control plane, with narrowly scoped short-lived credentials and exact patch/base checks.
9. Queue dispatch remains disabled until the authenticated dispatch, callback, idempotency, lease, cancellation, and evidence-verification paths pass staging E2E.

## Limitations accepted for the first milestone

- Standard GitHub-hosted runners have outbound network access; this is not a network-isolated sandbox.
- Public repository code and dependencies can execute during install/build/test, so no secrets or private source snapshots may be present in the runner.
- This first workflow validates a fixed allowlist of repository checks; it is not yet a general-purpose interactive terminal or arbitrary remote code execution service.
- GitHub Actions artifacts are temporary transport/evidence, not the durable system of record.

## Upgrade trigger

Consider Cloudflare Containers or another dedicated sandbox only when measured workloads need stronger network controls, custom system packages, longer execution, higher resource limits, or a more direct interactive execution protocol. Compare actual monthly usage first; Cloudflare Containers are billed by active CPU, provisioned memory and disk, with included usage on the Workers Paid plan.

## Acceptance gates

- Workflow dispatch rejects malformed UUIDs and non-hex commit IDs.
- Workflow can validate an exact commit using only read-only permissions and no secrets.
- Runner timeout and failure are visible in the job result.
- Evidence artifacts are scoped to run/task and have short retention.
- Control plane independently verifies evidence bytes and metadata before accepting it.
- No queue or automatic GitHub write is enabled by this workflow alone.
