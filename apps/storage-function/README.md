# Mantu File Storage

This function runs on the Neon main branch beside Postgres and the private `mantu-files` Object Storage bucket.

## Routes

- `GET /health` — readiness and storage-binding presence (never returns credentials).
- `GET /files` — list the authenticated user's uploaded files.
- `POST /files` — multipart upload with field name `file`; maximum 25 MB.
- `GET /files/:id/download` — returns a 10-minute presigned download URL.
- `DELETE /files/:id` — deletes the authenticated user's object and metadata row.
- `PUT /internal/engineering/runner-objects` — internal service-token-only, bounded, digest-verified, create-only runner object upload for immutable `runner-evidence/` and `runner-patches/` keys; requires `x-object-key`, `x-evidence-size-bytes`, and `x-content-sha256` headers.
- `GET /internal/engineering/runner-objects` — internal service-token-only evidence and patch read; verifies stored size and SHA-256 before returning bytes.

## Runtime

Neon injects `DATABASE_URL`, `NEON_AUTH_JWKS_URL`, and branch-scoped `AWS_*` storage credentials when Object Storage is enabled on the branch. The function verifies the Neon Auth JWT itself, maps its subject to `public.app_users`, and scopes every file operation to that user's `user_id`.

The S3 client uses path-style addressing, the private `mantu-files` bucket, and short-lived presigned downloads. Object keys for user files are namespaced by user ID and file UUID. The Postgres `public.files` table stores metadata only; file bytes stay in Object Storage. The internal runner object gateway uses the same branch-local bucket and keeps the AWS credentials inside Neon. It requires `ENGINEERING_EVIDENCE_SERVICE_TOKEN` (at least 32 random bytes) configured as a Neon Function secret and the identical value configured as a secret on the matching Cloudflare API Worker. The token is never placed in GitHub Actions or passed to the runner.

## Deploy

Deploy slug: `mantufiles`, runtime: `nodejs24`. Deploy the function separately to the production and staging Neon branches. Set the matching invocation URL in the default and staging sections of `apps/api/wrangler.toml` respectively. Configure the service token independently in each branch/function and its matching Cloudflare Worker environment; never reuse a production token in staging.
