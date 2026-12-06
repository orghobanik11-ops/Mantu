# Learning Cycle pool readiness and Hyperdrive binding hardening

## Pool capability probe

The capability probe now reports distinct, bounded failure reasons for transaction begin, isolation inspection, server-version inspection, unsupported Postgres versions, advisory-lock support, rollback and client release. It performs no application-table reads or writes. A client release failure blocks readiness; successful SQL checks alone are not enough to report ready.

## Runtime activation gate

The activation gate now requires a complete ready probe record: a safe-integer Postgres server version at or above 10, read-committed isolation, advisory-lock confirmation and successful rollback. All independent activation prerequisites still require literal boolean true; truthy strings are not accepted.

## Hyperdrive connection binding

The injected adapter validates the connection string before invoking the driver factory. It accepts postgres/postgresql URL schemes with a hostname and database path, rejects fragments, whitespace/control characters and oversized values (over 4 KiB), and does not include connection details in validation errors. Query options remain allowed for SSL/application settings.

## Tests and remaining acceptance

Regression tests cover release failure, separate isolation/version diagnostics, no follow-on probes after begin failure, malformed runtime-gate evidence, and valid/invalid Hyperdrive URLs. These are authored tests only; they have not been executed in this workflow.

Still required: a pinned Worker-compatible driver, a real non-production Hyperdrive binding, deployed Worker connection tests, real Neon transaction/concurrency checks, and end-to-end queue delivery. No dependency, secret, binding, migration, feature flag or deployment is changed here.
