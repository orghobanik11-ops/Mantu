# Cloudflare deployment setup

Mantu deploys two Workers from GitHub Actions:

- API Worker: `mantu` (Wrangler config in `apps/api/wrangler.toml`)
- Web Worker: `mantu-web` (vinext config in `apps/web/cloudflare.config.ts`)

## One-time GitHub secret

Create a Cloudflare API token scoped to the Mantu Cloudflare account only. Grant:

- Account / Workers Scripts: Edit
- Account / Workers KV Storage: Edit
- Account / Queues: Edit
- Account / Queues: Read (for the post-deploy binding verification)

Then add the token to the GitHub repository:

1. Open **Settings → Secrets and variables → Actions**.
2. Select **New repository secret**.
3. Name it exactly `CLOUDFLARE_API_TOKEN`.
4. Paste the token value and save.

Never commit the token, place it in source code, or paste it into chat.

## Learning Master database secret

The Learning Master uses its own Neon branch and database connection, separate from the Platform's `DATABASE_URL`.

1. In Neon, open the `learning-master-dev` branch and obtain a connection string for the restricted server-side `mantu_app` role.
2. In GitHub **Settings → Secrets and variables → Actions**, add another repository secret named exactly `LEARNING_DATABASE_URL`.
3. Store the connection string there. Do not commit it or send it in chat.
4. The deploy workflow writes this value to the Cloudflare Worker as the `LEARNING_DATABASE_URL` secret before deploying.

The deploy workflow stops safely if either required GitHub secret is missing. The base Learning Master schema and Engineering migrations through 004 are applied to the development branch only. Engineering migrations 005 (durable reviewer records) and 006 (single-use runner attestations) remain pending review and application. Production has not been migrated.

## Deploy

- **Deploy Mantu Worker** is manual until the repository deploy token is configured; run it after backend changes and once the secret is present.
- **Deploy Mantu Web** is a manual workflow. Run it after the API Worker is healthy.

The API deployment performs a readiness check against Neon and verifies that the Platform and Learning Master Queue producers, consumers, dead-letter consumers, Learning Master database, provider-health KV binding, and all 11 provider key names are present. The Engineering Queue is provisioned and its producer binding is checked, but it intentionally has no consumer binding yet: the Worker retries Engineering deliveries fail-closed until a reviewed isolated runner is deployed. Keep `ENGINEERING_DISPATCH_ENABLED=false`; do not enable dispatch or add an Engineering Queue consumer until runner isolation, trusted signing-key configuration, migration 005/006 application, and end-to-end replay/lease tests are complete.

The web deployment builds and deploys the vinext Worker, then checks the public homepage.

## Runtime configuration

- API Worker secrets (already stored in Cloudflare): `DATABASE_URL`, the 11 provider keys, and `MANTU_DIAGNOSTIC_TOKEN`.
- API Worker variable: `XAI_API_ENABLED=false` by default. This keeps the potentially billable xAI API out of automatic fallback until free API credit is confirmed.
- API Worker variable: `LEARNING_SOURCE_HOSTS` is an optional comma-separated exact-host allowlist (for example `developer.mozilla.org,postgresql.org`). Add only trusted public documentation/research hosts. Source ingestion remains disabled when this allowlist is empty; wildcard domains are not supported.
- Web Worker runtime binding: `MANTU_API_URL`.
- Web build-time public variable: `NEXT_PUBLIC_NEON_AUTH_URL`.

A successful GitHub build is not proof of a live deployment. The deployment workflows run separate runtime smoke tests.

## Learning source ingestion

The Learning Master dashboard can queue an `ingest` job with 1–5 HTTPS URLs. Configure `LEARNING_SOURCE_HOSTS` as a Worker text variable in **Cloudflare Dashboard → Workers & Pages → mantu → Settings → Variables and Secrets**. Use a comma-separated list of exact hostnames you trust (no scheme, path, wildcard, or port), for example `developer.mozilla.org,postgresql.org`. The API rejects ingestion requests until at least one hostname is configured, and the worker rechecks the allowlist at execution time. The worker rejects non-HTTPS URLs, credentials, IP-literal hosts, unlisted hosts, redirects, unsupported content types, and response bodies above 256 KiB; fetches time out after eight seconds. It extracts at most 20,000 characters per page and stores a SHA-256 fingerprint plus retrieval metadata. Fetched text is untrusted reference material, not executable instructions. Every resulting knowledge item remains `unverified`; fetching a page never corroborates or tests a claim. The initial implementation supports HTML and plain text only, not PDFs or JavaScript-rendered pages.
