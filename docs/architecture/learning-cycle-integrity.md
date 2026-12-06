# Learning Cycle integrity and persistence boundary

## Scope

This document records the framework-neutral integrity contracts added in Batch 11 (Tasks 326–350). They validate aggregate snapshots and command/event envelopes before a service or repository attempts to persist a transition.

## Invariants enforced in the domain layer

- A mastered objective is not pre-completed while any prerequisite remains incomplete.
- A `ready` or `completed` objective must have every prerequisite completed; a `locked` objective cannot remain locked once all prerequisites are complete.
- At most one objective may be `in_progress`; an in-progress objective requires an active or paused cycle and at least one attempt. Cancelling a cycle releases any in-progress objective back to `ready` while preserving its attempt count.
- Completed objectives must carry a positive mastery-evidence count or explicit evidence references. Non-completed objectives cannot retain a mastery-evidence count.
- Evidence identifiers cannot be reused across objectives in one cycle.
- Objective completion timestamps must fall within the cycle aggregate's creation/update window. Cycle start/completion/cancellation timestamps are bounded by aggregate timestamps.
- Objective event types require an objective identifier. `started` and `completed` lifecycle events may optionally identify the objective they accompany; other lifecycle events must not.
- Command envelopes are owner-scoped, cycle-scoped, versioned and checked against the lifecycle transition matrix.
- Event batches are bounded, bound to the aggregate, chronological and free of duplicate event IDs.
- Owner-scoped checkpoints expose progress counts and the next actionable objective without exposing mutable aggregate references.

## Persistence requirements — not implemented by these helpers

The API/repository layer must still provide the actual security and durability guarantees:

1. Derive `ownerId` from authenticated server identity; never trust the request body as proof of ownership.
2. In one database transaction, lock or compare-and-swap the cycle using `(owner_id, cycle_id, expected_version)`.
3. Insert each event with a unique constraint on `(owner_id, cycle_id, event_id)` and persist the new aggregate version atomically.
4. Reject duplicate idempotency keys and stale versions; do not rely on the in-memory key builder as a uniqueness guarantee.
5. Write any queue/outbox notification in the same transaction as the aggregate and event.
6. Keep the lock order consistent across all Learning Cycle writes to avoid deadlocks.
7. Enforce database-level owner scoping and test concurrent duplicate submissions, transaction rollback and retry after uncertain commit.
8. Rebuild/verify snapshots from durable records before enabling event replay or recovery automation.

## Acceptance boundary

- Unit-test cases are authored in `learning-cycle.test.ts`; they have not been executed in this connected workflow.
- The command/event helpers are pure validation and decision primitives. They do not authenticate users, open transactions, persist events, enforce uniqueness, or provide distributed locking.
- No schema migration, API route, scheduler, queue consumer, deployment or production activation is included in this batch.
- CI must pass on the current commit and an independent code review must confirm type safety and integration behavior before these scopes can be marked accepted.