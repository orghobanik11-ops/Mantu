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