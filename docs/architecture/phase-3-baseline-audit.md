# Phase 3.0 — Baseline inventory, ownership matrix, and threat model

Status: source and staging audit refreshed on 2026-12-10 at branch head `c0bf2e35ff38447c3ed4f32760f0597ed2a1d004`. Mantu CI #4201/#4202 and Engineering Runner #350/#351 passed. Runner #344 passed the workflow security contract and full validation in a pinned `--network=none` container, including offline dependency rebuild and full regression. The dashboard exposes durable audit activity, provider usage, evidence summaries, reviewer verdicts, checkpoint state, and GitHub runner-log links. The Phase 3 Worker, queue, and Neon evidence Function are provisioned; migrations 013/014 are applied to `phase3-staging`. Runtime consumer/dispatch flags remain disabled, and trusted live E2E is not yet proven.

## Scope and method

Reviewed the repository tree, API Worker routes and environment contract, Wrangler bindings, engineering worker/consumer/dispatcher/recovery modules, runner artifact and attestation modules, GitHub patch/commit adapter, reviewer persistence/executor, migrations 002–008 and 011–014, regression tests, and CI workflow. The implementation baseline is `main`; new Phase 3 runner workflow work is on `phase-3/autonomous-engineering-agent`.

## Component inventory

| Capability | Current source of truth | Status |
|---|---|---|
| Owner-scoped run/task API and dashboard | `apps/api/src/learning.ts`, `apps/web/app/engineering/page.tsx`, migrations 002–008 | Implemented owner-scoped run/task controls, activity notifications, provider/evidence/review summaries, checkpoint indicators, and runner-log links |
| Durable task plan/outbox | `engineering-worker.ts`, `engineering-dispatcher.ts`, migration 002 and 008 | Implemented; dispatch feature-flagged |
| Queue claim, lease, checkpoint, retry and metering | `engineering-worker.ts`, `engineering-consumer.ts`, `index.ts` | Consumer and reviewed executor wired in source; staging queue is attached; runtime flags remain disabled |
| Recovery and budget/dependency reconciliation | `engineering-recovery.ts`, `engineering-run-reconciliation.ts`, `engineering-dependency-propagation.ts` | Scheduled maintenance wired in Worker |
| Runner evidence schema and Ed25519 verification | `engineering-runner-attestation.ts`, `engineering-runner-attestation-store.ts` | Verification primitives and persistence tests |
| Artifact manifest/read/upload/capability | `engineering-runner-artifact*.ts`, `engineering-runner-upload*.ts`, `engineering-runner-neon-storage.ts`, `apps/storage-function/src/engineering-evidence.mjs` | Worker routes and bounded Neon private-storage gateway are implemented; Phase 3 staging Function is deployed; secret values require owner rotation and live PUT/GET verification remains open |
| Independent reviewer gate | `engineering-review-gate.ts`, `engineering-review-provider.ts`, `engineering-review-store.ts`, `engineering-review-executor.ts` | Two-reviewer primitives and durable persistence |
| GitHub branch-only patch commit | `engineering-patch-policy.ts`, `engineering-github-executor.ts`, `engineering-github-adapter.ts`, `engineering-github-app.ts` | Scoped GitHub App token minting and branch-only executor are wired; App is installed on this repository; Actions read/write permission and live E2E remain pending |
| Queue consumer handler | `apps/api/src/index.ts`, `engineering-consumer-config.ts` | `ENGINEERING_CONSUMER_WIRED = true`; staging queue binding is attached; `ENGINEERING_CONSUMER_ENABLED=false` keeps execution fail-closed |
| Outbox dispatcher | `apps/api/src/index.ts`, `engineering-dispatcher.ts` | Cron maintenance invokes only when dispatch gate allows; gate remains closed |
| Runner orchestration | `.github/workflows/engineering-runner.yml`, `engineering-runner-dispatch.ts`, `engineering-github-app.ts` | Worker-to-GitHub workflow dispatch and OIDC claim/finalization paths are wired in source; trusted live dispatch remains unverified |
| Runner validation isolation | `.github/workflows/engineering-runner.yml` | Pinned Node container | Dependency download uses `--ignore-scripts`; dependency rebuild, typechecks, builds, and regression tests run inside `--network=none`; OIDC claim/upload remain separate trusted jobs |
| Notifications and operational visibility | `learning.ts`, Engineering dashboard, `audit_events` | Durable owner-scoped audit events are surfaced as notifications; latest recovery/reconciliation, provider usage, evidence, reviewer verdicts, and runner links are visible |

## Route, queue, credential, and data ownership matrix

| Surface | Authority / owner | Credential boundary | Current gate |
|---|---|---|---|
| Authenticated Engineering run/task API | Authenticated owner; DB checks owner ID | Existing user session/JWT verification in API | Owner-scoped |
| `POST /engineering/runner/artifacts/capability` | Trusted runner-control caller; DB verifies owner/run/task/live lease | `ENGINEERING_RUNNER_CONTROL_SECRET` authenticates caller; Worker-only `ENGINEERING_UPLOAD_HMAC_SECRET` signs one-object capability | Returns 503 until DB and secrets configured |
| `PUT /engineering/runner/artifacts` | One pending manifest under live lease | Short-lived HMAC capability binds owner/run/task/lease/attestation/key/digest/size; HMAC secret remains Worker-side | Returns 503 until DB, R2 binding and HMAC secret configured |
| `mantu-staging-engineering` queue | Queue message is an identifier envelope only; DB remains authority | Cloudflare Queue binding; no authority from message fields alone | Staging producer/consumer and DLQ are provisioned; consumer and dispatch flags remain false |
| Scheduled dispatcher/reconciler | Worker cron; durable Neon rows are authoritative | Worker-side `LEARNING_DATABASE_URL`; staging queue producer binding | Cron and queue wiring exist; dispatch flag false, consumer flag false |
| Runner workflow | GitHub Actions workflow and exact checked-out SHA | Validation job is secretless and read-only; OIDC permission is limited to trusted claim/upload jobs; checkout credentials disabled | Manual dispatch workflow exists; PR CI validates the secretless path, but trusted OIDC live E2E is unverified |
| GitHub branch commit | Trusted API/control plane only | Short-lived scoped GitHub App installation token; never enters model prompt or runner | App and token minting are wired; Actions permission and trusted branch-commit E2E remain pending |
| Reviewer persistence | Lease-fenced DB writes for exact base SHA + patch digest | Provider credentials stay in trusted Worker; usage recorded under lease | Unit-tested primitives; full live orchestration not verified |
| Evidence store | Existing private Neon `mantu-files` bucket via `mantufiles` Neon Function; Neon manifest is durable index | Worker-only service token and HMAC; Neon Function keeps S3 credentials; artifact content is untrusted until independently read/hash-checked | Phase 3 staging Function is deployed; session TTL and lease-binding migrations 013/014 are applied; owner must rotate secrets and live upload/read/hash verification remains open |

## Verified safety invariants and limits

- Queue envelopes contain IDs and idempotency metadata, not executable commands or authority.
- Task claim is atomic and fenced by owner/run/task, outbox identity, dependency completion, run state, task count, time and cost budgets.
- Worker writes require the active lease token; stale leases cannot renew, checkpoint, meter, persist reviews, record attestations or complete tasks.
- The consumer core handles poison messages, duplicate/ineligible deliveries, bounded retry, persistence failure redelivery and bounded sequential batches (maximum 10).
- The dispatcher publishes at-least-once; idempotency and DB lease claims provide deduplication.
- The scheduled Worker runs lease recovery, run-budget reconciliation and dependency-failure propagation before considering outbox dispatch.
- Patch validation restricts allowed paths and regular-file modes; GitHub executor requires exact expected head, complete non-truncated tree, approved patch digest, required runner attestations, two independent persisted reviews, dedicated `mantu/engineering/<run-id>` branch and non-force ref update.
- Runner artifact upload uses a one-object short-lived capability, exact content length, bounded streaming, SHA-256 verification and immutable conditional create. Manifest finalization is required before artifact reads are trusted.
- API currently hard-codes `ENGINEERING_CONSUMER_WIRED = false`; Wrangler defines the engineering producer but no `mantu-engineering` consumer. `ENGINEERING_DISPATCH_ENABLED` is false in base and staging vars. Do not change either gate until the live runner, evidence callback and staging E2E pass.

- Wrangler's default Worker URL and staging override were crossed: the default Worker pointed to the staging Neon branch (`br-green-poetry-bif4ealm`), while the staging Worker pointed to production (`br-wispy-truth-bifce53z`). The Phase 3 branch now maps default/production to `br-wispy-truth-bifce53z` and staging to `br-green-poetry-bif4ealm`. This is a config-only correction; no Worker deployment was performed in this audit. Keep this endpoint/branch pairing covered by release checks.
- Runner MVP uses a GitHub-hosted ephemeral VM but has outbound network access. It is not a default-deny network sandbox. Therefore no secrets, private source, or signing key may be placed in that job. GitHub documentation describes hosted runners as ephemeral clean VMs and warns against running untrusted code on persistent self-hosted runners; see https://docs.github.com/en/actions/reference/security/secure-use.
- GitHub Actions artifact attestation is an available provenance mechanism for public repositories on Free plans, but it requires additional workflow permissions and OIDC. Do not confuse a GitHub artifact attestation with Montu's application-level runner attestation; the two have separate trust purposes. See https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations.

## Threat model

| Threat | Required control / fail-closed behavior |
|---|---|
| Prompt-injected task or malicious patch | Treat model output as data; strict patch schema/path policy; no arbitrary commands |
| Malicious dependency lifecycle script or test | Runner receives no secrets/private source; ephemeral VM; bounded runtime/output; artifact untrusted |
| Queue duplicate/replay | Durable outbox idempotency key plus atomic DB task lease; duplicate delivery cannot claim twice |
| Forged queue owner/run/task IDs | Reload authoritative rows and verify ownership/outbox/task relationships in DB |
| Stale worker after timeout/restart | Lease-token fencing on every write; recovery may reclaim only after expiry |
| Forged/replayed/substituted evidence | Bind attestation to owner/run/task/base SHA/patch digest; one-time attestation store; read artifact bytes and recompute digest/size |
| Upload token theft | Five-minute one-object HMAC capability, exact lease and object metadata, no reusable general storage token |
| Reviewer prompt injection or unsupported claims | Independent reviewers; persist exact base/patch digest; require agreement and verified test evidence |
| GitHub token escalation | Short-lived installation token scoped to one repo/minimum permissions; token only in trusted Worker; no runner/model access |
| Branch race or default-branch write | Dedicated branch regex, expected-head comparison, non-force update, no merge or production deployment |
| Budget exhaustion / task explosion | DB-enforced task cap; run time/cost limits; budget checks before claim and provider usage |
| Pause/cancel racing with queue worker | Run-state recheck and lock ordering; no new dispatch; lease-fenced writes fail after cancellation |
| Artifact store outage or partial finalize | Keep manifest pending/untrusted; retry idempotently only after re-hashing existing object; never overwrite |
| Secrets accidentally logged | Persist machine-readable failure codes; redact bounded logs; no raw exception text |
| Notification or dashboard data leak | Owner-scoped APIs, explicit audit trail, redact provider metadata and artifact contents |

## Resource and retry limits observed in source

- Queue dispatcher and consumer batches are bounded to 10 items.
- Task lease defaults to 300 seconds; accepted lease range is 30–900 seconds.
- Dispatcher lease is 120 seconds; dispatch attempts are bounded (10) with exponential backoff capped at 1,800 seconds.
- Consumer retry delay is exponential and capped at 1,800 seconds.
- Runner workflow timeout is 30 minutes; evidence artifact retention is one day.
- Runner evidence reader/upload adapters cap evidence at 10 MiB.
- Upload capabilities expire after five minutes and bind one object, one digest, and one byte length.
- Database run/task limits are enforced by migrations and the worker claim path; per-run planned task ceiling is 500.

## Open implementation gates (not waived by this audit)

1. Configure the same random `ENGINEERING_EVIDENCE_SERVICE_TOKEN` on the staging API Worker and staging `mantufiles` Neon Function, plus the existing upload HMAC secret; then verify bounded PUT/GET, unauthorized access, digest mismatch, and immutable retry behavior. No R2 activation is required.
2. Implement a trusted runner-control identity and workflow dispatch from the Worker using a narrowly scoped GitHub App; no dispatch-capable action is available in this connected GitHub tool session, so this cannot be tested from this session alone.
3. Produce application-level signed runner attestations without putting the signing key in the untrusted job. The signature boundary must remain outside arbitrary repository scripts/tests.
4. Wire the Cloudflare Queue consumer only after the above evidence callback and cancellation/lease/retry invariants are tested.
5. Complete scoped GitHub App token minting and branch-only commit E2E.
6. Complete trusted staging E2E and queue failure/recovery acceptance after the owner-controlled GitHub App permission, secret rotation, and PR merge gates.
7. Run full staging E2E and adversarial/database concurrency suite. No production DB, secrets, or deployment changed during this audit.

## Phase 3.0 disposition

Source-level baseline reconciliation, ownership matrix, trust-boundary inventory, and threat model are documented. The overall Phase 3.0 acceptance gate remains **partially open** until the remaining infrastructure/trust configuration facts are verified in staging. No runtime feature flag was enabled.
