# Learning Cycle transactional outbox operations

## Delivery contract

The Learning Cycle command repository inserts the event and its outbox row in the same database transaction as the aggregate version update. A committed outbox row is delivered at least once. The publisher claims a bounded batch using row locks with `SKIP LOCKED`, assigns a fresh lease token, commits, and only then performs queue I/O.

Queue messages contain the stable `idempotency_key`, owner/cycle/event identifiers, event type, aggregate version and event payload. A consumer must persist/deduplicate that key atomically with its own side effect. Queue delivery is not exactly-once.

## Lease and retry rules

- Lease duration: 90 seconds.
- Maximum rows per invocation: 10.
- Maximum send attempts: 8.
- Retry delay: exponential from 10 seconds, capped at 1,280 seconds.
- Acknowledgement and failure updates require the row ID, current lease token and an unexpired lease.
- Expired leases can be reclaimed by a later publisher invocation.
- Malformed event payloads are marked dead with a bounded safe error code.
- A queue send that succeeds while its database acknowledgement fails remains leased until expiry. It is not mislabeled as a queue-send failure; the next delivery is a possible duplicate and relies on consumer idempotency.

## Operational recovery

Inspect counts by status and age using the isolated database branch after migration review. Do not manually clear lease tokens or mark rows delivered without checking queue delivery and consumer deduplication. A dead record requires inspection of the event payload and a deliberate replay/reconciliation procedure; automatic replay of dead records is not implemented.

## Current limitations

The dispatcher is an injected module, not wired to a Worker queue binding, scheduled trigger, API route or consumer. The current database package exposes stateless Neon HTTP SQL, while this adapter requires a transaction-capable Pool client. Migration 009 is a draft and remains unapplied. No live Neon concurrency test, queue integration test or production delivery has been performed.
