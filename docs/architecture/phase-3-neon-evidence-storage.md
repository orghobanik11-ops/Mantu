# Phase 3 — Neon private evidence storage decision

Status (2026-12-10): the private Neon Function gateway and Worker-side storage adapter are implemented and covered by regression tests on `phase-3/autonomous-engineering-agent`. The function bundle is deployed only to isolated Neon development branch `br-steep-mouse-bi1mcpar` with a dev-only service token. Latest successful runner validation #261 passed 76 test files / 1,192 tests, API typecheck/build, web build, and Learning Core typecheck. Live staging HTTP PUT/GET verification remains blocked: the `phase-1-staging` database branch has no `learning` schema, and the deployed staging Worker has no evidence service token or other Phase 3 secret bindings. Production was not changed.

## Decision

Use the existing private Neon Object Storage bucket `mantu-files` through the existing `mantufiles` Neon Function. Do not enable Cloudflare R2 or add a second object-storage provider for Phase 3.

Neon already hosts the database and a private, branch-scoped `mantu-files` bucket. The file function already owns the S3 credentials inside Neon. The Cloudflare API Worker should not receive raw S3 credentials, and the GitHub runner must never receive storage credentials.

## Request flow

1. The API Worker verifies the task-scoped HMAC upload capability and the live DB lease.
2. The API Worker recomputes the evidence or patch SHA-256 and exact size before calling the Neon Function over HTTPS.
3. The API Worker authenticates to the Neon Function using `ENGINEERING_EVIDENCE_SERVICE_TOKEN`. This secret is shared only by the trusted Worker and the Neon Function.
4. The Neon Function validates the canonical `runner-evidence/` or `runner-patches/` key, token, byte limit (10 MiB), content type, expected byte count, and SHA-256.
5. The Neon Function checks that the key does not already exist. It refuses all existing-key writes; retries must read the existing bytes and verify them against the immutable DB manifest.
6. Reads return bytes only after the Neon Function checks stored metadata, actual length, and SHA-256. The Worker reader also enforces the manifest's exact byte ceiling.
7. The Neon DB manifest remains the authority for evidence objects; patch objects are accepted only when their immutable key/digest matches the task lease-bound `runnerPatch` checkpoint.

## Code added

- `apps/storage-function/src/engineering-evidence.mjs`: bounded, authenticated private-object PUT/GET gateway.
- `apps/storage-function/src/index.mjs`: internal route registration; user file routes remain JWT-authenticated and separate.
- `apps/api/src/engineering-runner-neon-storage.ts`: Worker-side adapter; no AWS SDK credentials in the Worker.
- `apps/api/src/engineering-runner-patch-store.ts`: immutable patch object persistence and task-checkpoint digest binding; runner patch objects are capped at 512 KiB.
- `apps/api/src/engineering-runner-neon-storage.test.ts`: adapter tests.
- `apps/storage-function/src/engineering-evidence.test.ts`: service auth, size/digest validation, immutable conflict, verified read, and missing-object tests. The bundle is deployed only to the isolated development Neon branch for later live verification.
- `.github/workflows/engineering-runner.yml`: Node syntax check for the new storage gateway and full regression suite.

## Environment isolation

- The repository's Neon branch records identify `br-green-poetry-bif4ealm` as the default `main` branch and `br-wispy-truth-bifce53z` as the `phase-1-staging` branch.
- The Phase 3 branch's `apps/api/wrangler.toml` maps the default Worker `NEON_FILES_FUNCTION_URL` to the `main` branch Function (`br-green-poetry-bif4ealm`) and the `staging` environment to the `phase-1-staging` Function (`br-wispy-truth-bifce53z`).
- This is the intended source-configuration mapping only; it does not prove that either deployed Worker currently has the same runtime binding. Verify deployed Worker bindings before any staging activation. No deployment was performed by this documentation correction.

## Secrets and release gate

The following values must be configured as secrets, never committed:
- `ENGINEERING_EVIDENCE_SERVICE_TOKEN` on the staging Neon Function and staging API Worker (same random value, at least 32 bytes).
- Existing `ENGINEERING_UPLOAD_HMAC_SECRET` on the staging API Worker.
- Existing `ENGINEERING_RUNNER_CONTROL_SECRET` on the staging API Worker until the OIDC handoff replaces it.

The token must not be placed in workflow inputs, repository files, logs, or the runner environment. Runtime staging tests must verify authorized PUT/GET, unauthorized access, duplicate-key rejection, digest mismatch rejection, and that no production object is touched. Production secrets and production deployments remain out of scope until staging acceptance passes.

## Failure behavior

- Missing/short token: 401/503, no S3 access.
- Invalid key, size, content type, or digest: 400/413/415, no object write.
- Existing key: 409; Worker may recover only after re-reading and hashing the exact stored bytes.
- Storage failure or integrity failure: bounded 502; DB manifest remains pending/untrusted.
- No delete endpoint is exposed for runner object.
