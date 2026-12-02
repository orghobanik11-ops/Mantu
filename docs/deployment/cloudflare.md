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

## Deploy

- **Deploy Mantu Worker** is manual until the repository deploy token is configured; run it after backend changes and once the secret is present.
- **Deploy Mantu Web** is a manual workflow. Run it after the API Worker is healthy.

The API deployment performs a readiness check against Neon and verifies that the Queue producer, task consumer, dead-letter consumer, provider-health KV binding, and all 11 provider key names are present.

The web deployment builds and deploys the vinext Worker, then checks the public homepage.

## Runtime configuration

- API Worker secrets (already stored in Cloudflare): `DATABASE_URL`, the 11 provider keys, and `MANTU_DIAGNOSTIC_TOKEN`.
- API Worker variable: `XAI_API_ENABLED=false` by default. This keeps the potentially billable xAI API out of automatic fallback until free API credit is confirmed.
- Web Worker runtime binding: `MANTU_API_URL`.
- Web build-time public variable: `NEXT_PUBLIC_NEON_AUTH_URL`.

A successful GitHub build is not proof of a live deployment. The deployment workflows run separate runtime smoke tests.
