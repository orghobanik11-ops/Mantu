# Learning Cycle transactional store adapter

## Purpose

`packages/learning-core/src/learning-cycle-store.ts` defines a repository port and an orchestration function. It is deliberately independent of Neon, Drizzle, Workers, or a particular API framework. It is not itself a database adapter.

## Required transaction sequence

1. Begin one database transaction and load the owner-scoped aggregate with a row lock (`SELECT ... FOR UPDATE`) or an equivalent serializable compare-and-swap strategy.
2. Look up the event by `(owner_id, cycle_id, event_id)`. If it exists, compare the stored command fingerprint. An exact replay returns the current aggregate without executing domain logic again; a reused ID with a different command is a conflict.
3. Validate the authenticated server-side owner, aggregate version, lifecycle state and command timestamp.
4. Run the pure domain transition and validate the resulting aggregate/event binding.
5. Update the aggregate using `WHERE owner_id = ? AND id = ? AND version = expected_version`; require exactly one affected row.
6. Insert the event with a unique `(owner_id, cycle_id, event_id)` key and its command fingerprint.
7. Insert the outbox row with a unique idempotency key and the new aggregate version.
8. Commit all three writes together. Any event/outbox failure must roll back the aggregate update as well.

## Suggested relational constraints

- `learning_cycles`: primary key `(owner_id, id)`; `version >= 1`; bounded status vocabulary.
- `learning_cycle_events`: unique `(owner_id, cycle_id, event_id)` and foreign key `(owner_id, cycle_id)` to the aggregate.
- `learning_cycle_outbox`: unique `idempotency_key`; unique `(owner_id, cycle_id, event_id)`; foreign key to the event.
- Index event history by `(owner_id, cycle_id, occurred_at, event_id)` for stable keyset pagination.
- Apply row-level authorization or equivalent owner predicates to every read and write; never derive authorization from a body-supplied owner ID.

## Concurrency and delivery

- A row lock serializes commands for one cycle. The version predicate remains necessary as defense in depth and for adapters using optimistic concurrency.
- Concurrent duplicate submissions must result in one committed event/outbox record. The losing transaction should read the winner's event and return an idempotent replay only if the fingerprint matches.
- The outbox dispatcher must claim rows with a lease, deliver at least once, and pass the idempotency key to consumers. Consumers must be idempotent.
- A queue publish timeout is an uncertain outcome, not proof of failure. Keep the outbox record pending and retry delivery; never repeat the aggregate transition.
- Event history pagination uses `(occurred_at, event_id)` as a stable cursor and a bounded page size.

## Current implementation boundary

- The repository interface, command fingerprint, transactional orchestration, aggregate/event/outbox consistency checks, replay behavior, and event-page request validation are implemented as framework-neutral code.
- The test suite uses an in-memory transactional fake to exercise orchestration behavior. It does not prove Neon transaction isolation, SQL constraints, RLS, Worker retry semantics, or actual concurrent transactions.
- No Neon migration, database adapter, API route, outbox dispatcher, queue consumer, deployment, or production activation was added in this batch.
- Before acceptance, implement a real adapter, add database-level unique constraints, and run integration tests for concurrent duplicates, stale versions, transaction rollback, uncertain commits, owner isolation, and outbox redelivery.
## Shared transaction-capable Pool boundary (Batch 18)

- `apps/api/src/learning-cycle-pool.ts` now defines the shared `LearningCycleSqlPool` / `LearningCycleSqlClient` contract used by the aggregate repository, outbox dispatcher and queue consumer.
- The boundary validates `connect()`, validates the acquired client's `query()` and `release()`, normalizes connection-acquisition errors without returning driver details, and safely releases clients without masking the original transaction result.
- `withLearningCycleTransaction` uses one checked-out client for BEGIN, isolation setup, caller work and COMMIT; failures attempt ROLLBACK. A failed COMMIT remains an uncertain outcome and must be retried using the same command/event idempotency identity.
- The Neon repository now validates complete persisted aggregates and strict event shapes, including canonical ISO timestamps, known event types, objective-ID requirements, bounded fingerprints and Learning Core's exact outbox idempotency-key formula. Event pagination rejects malformed cursors and malformed stored rows.
- The outbox and consumer use the same checked Pool boundary. A post-send outbox acknowledgement connection failure is intentionally treated as uncertain delivery; the lease expires and consumer deduplication remains mandatory.
- Migration 009's draft adds exact publisher-key checks, strict event JSON shape/objective constraints, a safe aggregate-version comparison (no cast of untrusted JSON text), bounded attempts, and a trigger that checks outbox event type/timestamp/key against its immutable source event.
- Consumer DLQ records now preserve the original source envelope only when it can be serialized within 16 KiB; oversized or unserializable inputs are explicitly omitted.

## Runtime compatibility boundary

This is still a transaction contract, not a live Neon Pool runtime. `packages/db` currently creates stateless `neon()` HTTP SQL and Drizzle's `neon-http` driver. The API package has `@neondatabase/serverless`, but there is no verified Worker-compatible Pool factory, WebSocket transport configuration, pool lifecycle strategy or live connection test in this branch. The new boundary deliberately accepts an injected Pool; it does not pretend the existing HTTP SQL client supports multi-statement transactions. Do not wire it into Worker request handlers until Worker compatibility, connection limits, transaction behavior and shutdown/reuse semantics are verified on an isolated non-production environment.
