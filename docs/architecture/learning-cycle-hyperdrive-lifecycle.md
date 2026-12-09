# Learning Cycle Hyperdrive client lifecycle hardening

## Scope

The Hyperdrive adapter is an injected driver boundary, not a production database connection by itself. This follow-up hardens the lifecycle of each checked-out logical client without selecting a driver or adding runtime credentials.

## Per-client operation rules

- Each checkout owns exactly one driver client; transaction statements remain pinned to it.
- Query text must be non-empty and at most 64 KiB. Parameter arrays are limited to 1,000 entries and remain parameterized; the adapter never interpolates values.
- Calls on one logical client are serialized. This avoids overlapping protocol operations on a single node-postgres client.
- Calling release() immediately closes admission to new queries. A query already executing is allowed to finish; queued queries are rejected, and driver end() waits until the active operation settles.
- Concurrent release callers share one close operation. A failed close is not retried implicitly because the connection's state is uncertain.
- A failed query does not poison the operation queue; later queries may proceed until release begins.
- Query results must contain a rows array and either a null or non-negative safe-integer row count.

## Failure semantics

- Driver factory/connect failures are normalized to learning_cycle_hyperdrive_connect_failed; driver messages and connection strings are not propagated.
- Invalid query input and malformed driver results have stable error codes.
- Release failures remain contained by the shared Pool helper, so they cannot turn an already committed transaction into an apparent failed transaction.
- A commit error remains an uncertain outcome. Callers must retry with the existing command/event idempotency key rather than assuming rollback succeeded.

## Validation boundary

The adapter tests use injected fake clients. They cover query serialization, release while a query is active, queued-query rejection, concurrent release, invalid SQL bounds, malformed row counts, query failure recovery and error redaction. These are unit-level contract tests only.

Still required before runtime use:
1. Add and pin a supported Worker-compatible pg dependency after checking the current Cloudflare compatibility guidance.
2. Instantiate the actual driver against a non-production Hyperdrive binding.
3. Verify session pinning and connection reuse behavior in a deployed Worker.
4. Run real Neon transaction, rollback, advisory-lock, concurrency and uncertain-commit tests.
5. Confirm connection limits, timeouts and shutdown behavior under the actual Worker lifecycle.
6. Obtain independent review and explicit approval before applying migrations or deploying/enabling Learning Cycle runtime.

No driver dependency, binding, secret, migration, deployment or feature flag is changed by this hardening.
