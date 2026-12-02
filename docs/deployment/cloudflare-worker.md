# Cloudflare Worker deployment

## Current resources

- Worker: `mantu`
- Worker URL: `https://mantu.orghobanik11.workers.dev`
- Neon PostgreSQL: `mantu`
- KV namespace: `MANTU_PROVIDER_HEALTH`
- Queue: `mantu-tasks`
- Dead-letter queue: `mantu-tasks-dlq`

The Worker deployment configuration binds the KV namespace and both Queues. Wrangler attaches the queue consumer handlers when the Worker is deployed with `apps/api/wrangler.toml`. Do not attach queue consumers to the older dashboard-only Worker script: Cloudflare rejects that until the uploaded script contains a `queue()` handler.

## One-time GitHub deployment credential

The repository workflow uses the GitHub Actions secret `CLOUDFLARE_API_TOKEN`. Create a Cloudflare API token scoped to the Mantu account with the minimum permissions required to deploy and bind resources:

- Workers Scripts: Edit
- Workers KV Storage: Edit
- Queues: Edit
- Account Settings: Read (only if Wrangler requests it for account metadata)

Then add the token in GitHub:

1. Open repository Settings.
2. Open Secrets and variables → Actions.
3. Create a repository secret named `CLOUDFLARE_API_TOKEN`.
4. Paste the token as its value. Never commit it to the repository or paste it into chat.

After that, run the **Deploy Mantu Worker** workflow manually, or push a change under `apps/api/**`, `packages/ai-router/**`, `packages/db/**`, or `packages/orchestrator/**`.

The workflow fails explicitly if the secret is missing. After deployment it checks `/ready`, which opens a real Neon database connection and verifies the Queue and provider-health KV bindings. It also verifies the exact 4 Gemini / 5 Grok / 2 OpenRouter key distribution, six active free-first keys, and that the xAI billing guard remains off. `/health` is a lightweight configuration-only endpoint. This health check confirms configured secret presence, not that every provider key has active credit or a valid subscription. `XAI_API_ENABLED` is deliberately `false` by default; the five Grok keys are verified without sending billable generation requests. Change this flag to `true` only after confirming that xAI API usage is acceptable.

## Web application environment

When the Next.js web app is deployed, configure these server/client environment values:

- `MANTU_API_URL=https://mantu.orghobanik11.workers.dev`
- `NEXT_PUBLIC_NEON_AUTH_URL=https://ep-calm-moon-bilul6u6.neonauth.c-5.ap-southeast-1.aws.neon.tech/mantu/auth`

The API URL is server-only. The Neon Auth URL is public client configuration; it contains no secret.

## Authentication hardening

Neon Auth email/password sign-up now requires email OTP verification. The initial user count was zero when this was configured, so sign-up remains enabled temporarily to let the owner create the first account. After the owner account is created, disable public sign-up in Neon Auth settings; do not disable it before the first account exists. Production sign-in also requires adding the final web origin to Neon Auth trusted origins.

The deployment smoke test also verifies that exactly six free-first keys are active by default (four Gemini plus two OpenRouter), the xAI billing guard remains off, and the Queue producer plus provider-health KV bindings are present. Cloudflare queue consumers are attached by Wrangler from the config during deployment.
