# Batch 13 — Tasks 376–400: Neon Learning Cycle persistence adapter

376. Add an additive aggregate table with owner-scoped composite identity and JSON aggregate integrity checks.
377. Add immutable event storage with owner/cycle/event uniqueness and aggregate foreign keys.
378. Add a transactional outbox with a unique idempotency key and event foreign key.
379. Add stable owner/cycle/time/event indexes for event history and pending outbox lookup.
380. Implement a concrete transaction-capable Neon Pool adapter; do not use stateless HTTP SQL for multi-step transactions.
381. Begin one SQL transaction per repository command and release the client in every outcome.
382. Roll back the full transaction on transition, event, outbox or commit-path errors.
383. Lock owner-scoped aggregate rows with SELECT FOR UPDATE before reading current state.
384. Validate UUID identities before passing them to SQL casts.
385. Decode and validate JSON aggregate rows rather than trusting database driver return types.
386. Reject persisted aggregate owner/id mismatch.
387. Implement event lookup by composite owner/cycle/event key.
388. Decode stored event JSON and retain its command fingerprint for exact replay.
389. Implement version-fenced aggregate updates with an expected-version predicate.
390. Require one affected row for a successful aggregate save.
391. Insert event rows with conflict-safe uniqueness and return an explicit inserted result.
392. Insert outbox rows in the same transaction with conflict-safe uniqueness.
393. Preserve rollback semantics when event/outbox inserts lose a uniqueness race.
394. Implement owner-scoped event keyset pagination with a bounded 1–100 page size.
395. Validate cursor timestamp and event UUID before querying.
396. Order event history by (occurred_at, event_id) for stable pagination.
397. Document the distinction between Neon HTTP query API and transaction-capable Pool.
398. Add adapter tests for SQL order, owner scoping, rollback, release and malformed rows.
399. Record deployment compatibility, pool lifecycle and migration prerequisites.
400. Keep migration unapplied and the API route/outbox publisher disabled until separate review and approval.

## Implementation evidence

- Added `apps/api/src/learning-cycle-neon-store.ts`: a concrete adapter over a transaction-capable Neon Pool client, with owner-scoped row locking, aggregate/event decoding, expected-version writes, unique event/outbox inserts, rollback/release handling and keyset event history.
- Added `packages/learning-core/migrations/009_learning_cycle_store.sql`: additive aggregate, event and outbox tables with composite keys, JSON identity/version checks, foreign keys, event-payload/type consistency checks, append-only event-log permissions and bounded query indexes. The event vocabulary constraint matches the current Learning Cycle domain. This migration is a draft only and has not been applied to any Neon branch.
- The adapter intentionally accepts a Pool-like interface rather than the existing stateless `neon()` HTTP SQL function. The current `@mantu/db` factory only exposes HTTP SQL; this batch does not silently pretend that interface supports multi-statement transactions. A transaction-scoped advisory lock is acquired before replay lookup so concurrent commands for the same aggregate cannot both miss the first event.
- Added `apps/api/src/learning-cycle-neon-store.test.ts` with eight adapter regression cases for begin/commit, rollback, release, advisory-lock ordering, owner-scoped SQL, invalid identities, malformed JSON and bounded keyset pagination. These tests are authored, not executed.
- No API endpoint, Pool construction/lifecycle wiring, outbox publisher, queue consumer, deployment or database migration application was added. The adapter is not yet used by runtime routes. Acceptance remains pending actual Neon transaction integration tests, Worker compatibility review for Pool/WebSocket lifecycle, successful CI, independent review and explicit approval before any migration is applied.

## Validation snapshot

- The latest push triggered deploy workflow run `47657444457`, which reported failure, but GitHub returned an empty jobs list. There is no job/step/log evidence from which to determine whether the failure occurred in runner provisioning, workflow setup or code execution.
- No successful Mantu CI run or executed test output is available for this batch. The eight adapter tests are authored only; they are not marked passed.
- PR #5 remains Draft/Open. Migration `009` remains unapplied; no Pool binding, API route, outbox publisher, queue consumer or deployment was activated.


## Follow-up correction in Batch 14

A contract audit found that Learning Core cycle/event IDs are bounded slugs, not UUIDs. The original draft migration and adapter had incorrectly treated those IDs as UUIDs. Batch 14 corrected migration 009 and the adapter to use text slug IDs while retaining UUID validation for owner IDs and lease tokens. Migration 009 remains unapplied; this correction has not been validated against a live database.
