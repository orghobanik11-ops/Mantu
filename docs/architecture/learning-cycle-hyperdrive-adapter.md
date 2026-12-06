# Hyperdrive adapter decision for Learning Cycle

## Decision

Use Cloudflare Hyperdrive as the preferred Worker-to-Neon transport for the Learning Cycle transactional repository, with a native PostgreSQL driver. Cloudflare's Neon integration guide explicitly recommends Hyperdrive over using the Neon serverless driver through Hyperdrive. Cloudflare's PostgreSQL guide recommends `node-postgres` (`pg`) and lists `pg@8.16.3` as the minimum supported version in its current documentation.

References:
- Cloudflare Neon integration: https://developers.cloudflare.com/workers/databases/third-party-integrations/neon/
- Cloudflare Hyperdrive PostgreSQL driver support: https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/
- Cloudflare Hyperdrive connection lifecycle: https://developers.cloudflare.com/hyperdrive/concepts/connection-lifecycle/

## Adapter shape

`apps/api/src/learning-cycle-hyperdrive-pool.ts` adapts a Hyperdrive binding's `connectionString` into the shared Learning Cycle Pool interface. A caller-supplied driver factory creates one logical client per checkout. All transaction statements use that same client; release awaits the driver's asynchronous `end()` call. Hyperdrive, not a process-global Worker Pool, owns the remote database connection pool.

The driver factory is injected deliberately. Unit tests use a fake client and prove adapter lifecycle behavior only; they do not claim that a real driver is supported in Workers.

## Runtime configuration requirements

- Create a dedicated least-privilege Neon role for Hyperdrive; use the direct/unpooled Neon connection string when creating the Hyperdrive configuration.
- Store the connection string only in the Cloudflare Hyperdrive resource; never commit it or put it in Worker vars.
- Add the resulting Hyperdrive binding ID to Wrangler only after the resource exists and its target branch/database/role have been verified.
- The current Wrangler compatibility date is `2026-12-02`. Cloudflare's current docs state that `nodejs_compat` and `nodejs_compat_v2` are enabled by default for compatibility dates from `2026-08-04`; do not add redundant flags without checking the actual Wrangler runtime behavior.
- When wiring the concrete driver, pin `pg` to at least `8.16.3`, add matching TypeScript types, and instantiate a new `Client` from `HYPERDRIVE.connectionString` for each request/queue invocation as Cloudflare documents.
- Ensure each checked-out logical client executes BEGIN, all reads/writes and COMMIT/ROLLBACK before it is ended. The shared adapter now awaits asynchronous release so `Client.end()` is not fire-and-forget.

## Why not add the binding now

No Hyperdrive resource ID or dedicated Neon role/connection string is present in the repository context. Creating a resource requires account-side configuration and database credentials. This change therefore adds the tested adapter boundary but does not add a guessed binding ID, create credentials, configure a secret, modify the Wrangler deployment, or enable queue processing.

## Required acceptance before activation

1. Create and verify a non-production Hyperdrive resource pointing to the isolated Learning Master development branch and a least-privilege role.
2. Add the real binding ID and concrete `pg` factory in a separately reviewed change.
3. Deploy only to a non-production Worker and run the read-only Pool probe.
4. Apply migrations 009 and 010 only after SQL review and explicit authorization.
5. Run concurrent same-cycle commands, competing outbox publishers, duplicate consumer deliveries, lease expiry and uncertain-commit recovery against the isolated Neon branch.
6. Run the full publish → Queue → source-event verification → receipt/side-effect → ack path; inspect logs and ensure no credentials or event payloads are exposed.
7. Keep production flags disabled until all acceptance evidence is reviewed.
