# Provider routing operations runbook

This runbook covers diagnosis and recovery for the Mantu model router. It does not authorize enabling a provider, changing secrets, deploying a Worker, or spending API credits.

## Safety boundaries
- Keep API key values in server-side secret storage. Never paste them into issues, logs, chat, telemetry, or screenshots.
- xAI is opt-in. Do not set `XAI_API_ENABLED=true` unless the account owner has explicitly confirmed billing/free-credit conditions and approved the change.
- The router reports cost only when the provider returns billing metadata. A null cost is unknown, not zero.
- Do not change production routing policy during an incident without the owner's approval.

## Triage
1. Check the provider/model inventory and configured credential-slot names. Inventory must never include credential values.
2. Separate failure classes:
   - `invalid_credentials`: verify secret name, scope, rotation and provider account access.
   - `quota_exhausted`: check account quota/billing with the provider; do not repeatedly retry.
   - `rate_limited`: honor provider retry-after/cooldown and reduce concurrency.
   - `timeout` / `provider_unavailable`: inspect provider status and network health; use only an already-approved fallback.
   - `invalid_request`: inspect model compatibility and request limits; do not treat it as a transient outage.
3. Inspect bounded, redacted routing diagnostics. Never emit authorization headers, API key values, cookies, raw provider response bodies or user prompts.
4. Confirm whether the issue is key-specific or model/provider-wide before clearing cooldown state.

## Recovery
- Wait for the reported cooldown/retry window before retrying quota or rate-limit failures.
- For credential failures, verify secret metadata out-of-band, rotate only with explicit approval, and never log the replacement value.
- For model retirement, select a currently supported model only after checking capability compatibility and owner policy.
- If all approved routes are unavailable, fail closed with a stable error; do not silently enable a paid provider.
- Record incident time, provider/model, stable error code, policy version and request correlation ID. Omit secrets and prompt contents.

## Validation and rollback
- Exercise outage simulations in non-production tests.
- Compare shadow-evaluation output only as non-authoritative evidence; it must not alter production decisions.
- Roll back policy/catalog changes by restoring the previous reviewed version. Keep the change record and validation evidence.
- Deployment, secret changes, provider opt-in and production policy updates require explicit owner approval.
