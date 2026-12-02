# Mantu File Storage

This function runs on the Neon main branch beside Postgres and the private `mantu-files` Object Storage bucket.

## Routes

- `GET /health` — readiness and storage-binding presence (never returns credentials).
- `GET /files` — list the authenticated user's uploaded files.
- `POST /files` — multipart upload with field name `file`; maximum 25 MB.
- `GET /files/:id/download` — returns a 10-minute presigned download URL.
- `DELETE /files/:id` — deletes the authenticated user's object and metadata row.

## Runtime

Neon injects `DATABASE_URL`, `NEON_AUTH_JWKS_URL`, and branch-scoped `AWS_*` storage credentials when Object Storage is enabled on the branch. The function verifies the Neon Auth JWT itself, maps its subject to `public.app_users`, and scopes every file operation to that user's `user_id`.

The S3 client uses path-style addressing, the private `mantu-files` bucket, and short-lived presigned downloads. Object keys are namespaced by user ID and file UUID. The Postgres `public.files` table stores metadata only; file bytes stay in Object Storage.

## Deploy

Deploy slug: `mantufiles`, runtime: `nodejs24`. After deployment, set the function's invocation URL as `NEON_FILES_FUNCTION_URL` in `apps/api/wrangler.toml` and deploy the API Worker.
