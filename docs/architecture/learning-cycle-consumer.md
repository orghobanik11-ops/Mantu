# Learning Cycle queue consumer

## Delivery and atomicity

The publisher sends an at-least-once message with a stable idempotency key. Each consumer has a distinct, validated name. The consumer inserts a receipt keyed by `(consumer_name, idempotency_key)` and applies its projection/domain side effect using the same Postgres transaction client. It acknowledges the queue delivery only after commit.

A duplicate with an identical envelope and JSON event is acknowledged without rerunning the side effect. Reuse of a key with different event identity or payload is treated as a conflict and retried for operator inspection; it is never silently accepted. Receipt insertion rolls back when the side effect fails.

Malformed messages are sent to an injected dead-letter queue before acknowledgement. If no DLQ is configured, or DLQ delivery fails, the message is retried. The DLQ payload intentionally contains only a bounded reason code and receipt timestamp, not untrusted message contents.

## Runtime boundary

- The consumer is a dependency-injected transaction handler, not a deployed Cloudflare Queue consumer.
- It requires a transaction-capable Postgres Pool. The current `@mantu/db` package exposes stateless Neon HTTP SQL and does not provide this Pool.
- Migration 010 is a draft and remains unapplied. It depends on migration 009's Learning Cycle event table.
- The injected `apply` callback must use the supplied transaction client only. External network calls or non-transactional side effects inside it would break atomicity; use a further transactional outbox for such effects.
- Queue acknowledgement happens after commit. If acknowledgement itself is lost, redelivery is safe through the receipt.
- Mock tests validate orchestration and SQL intent, not Postgres isolation, foreign-key behavior, Neon WebSocket compatibility or Cloudflare Queue runtime behavior.

## Safe rollout

Review migrations 009 and 010 together on an isolated branch, implement and test the transaction-capable Pool lifecycle in the Worker runtime, wire a dedicated queue consumer and DLQ binding, then run concurrent duplicate-delivery integration tests before enabling any producer or deployment.

## Envelope compatibility and integrity hardening

- The consumer validates the exact publisher idempotency format: `cycle-event:<lowercase-owner-uuid>:<lowercase-cycle-id>:<lowercase-event-id>`. This is the key emitted by `cycleEventIdempotencyKey` in Learning Core; arbitrary keys are rejected before SQL.
- Both the outer envelope and the domain event reject unknown fields. Objective event types require a bounded `objectiveId`; non-objective events must not carry one.
- Event timestamps must be canonical ISO strings (round-tripping through `toISOString()`). The raw JSON body and normalized serialized envelope are each bounded to 16 KiB before database work.
- Receipt rows enforce the same stable idempotency-key formula and objective-event shape in SQL. The application role receives select/insert only; receipts are append-only.
- These checks were added after comparing the consumer contract with the actual Learning Core publisher. The earlier illustrative test key was not publisher-compatible; tests now use the exact production key format.


## Source authenticity, conflict handling and Postgres timestamp compatibility

- Before inserting a receipt, the consumer locks and verifies the committed outbox row and source event. The stable key, owner/cycle/event identity, event type, aggregate version, timestamp and exact JSONB event payload must all match the queued envelope.
- A missing or mismatched source record is a deterministic poison message. The transaction is rolled back; the message is acknowledged only after a safe metadata-only DLQ send succeeds. If the DLQ is unavailable, it is retried.
- Reuse of an existing consumer idempotency key with a different stored payload is also a deterministic conflict and follows the same DLQ-first rule. Transient database errors continue to retry.
- The outbox publisher validates every claimed row against the canonical publisher key and event identity before sending. Corrupt rows are fenced to dead-letter state without queue delivery.
- PostgreSQL drivers may decode `timestamptz` as a native `Date`, not a string. The publisher now accepts either a valid Date or parseable timestamp string and normalizes both to canonical ISO for comparison with the JSON event.
- Migration 010 was fully rewritten after review found a malformed duplicated SQL fragment. The current draft is a single complete CREATE TABLE statement with identity, event-shape, key, FK and append-only privilege constraints. It remains unapplied.

