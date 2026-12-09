# Batch 14 — Tasks 401–425: Learning Cycle outbox delivery

401. Align database cycle/event identifiers with Learning Core's bounded slug identifiers; reserve UUID validation for owner identity and lease tokens.
402. Rebuild the unapplied migration with matching aggregate/event/outbox key types and explicit event vocabulary constraints.
403. Enforce event JSON identity/type consistency against relational columns.
404. Add transactional outbox lease state invariants for leased and delivered records.
405. Add bounded diagnostic error codes to outbox records; never persist raw queue/provider exceptions.
406. Claim due outbox rows atomically with `FOR UPDATE SKIP LOCKED`.
407. Expire and reclaim stale leases using database clock time.
408. Bound each dispatch invocation to at most ten records.
409. Increment attempts atomically when acquiring a lease.
410. Generate a unique fencing token for each lease.
411. Commit the claim transaction before making external queue calls.
412. Include stable idempotency key and event identity in queue messages.
413. Require downstream consumers to deduplicate by idempotency key (at-least-once delivery).
414. Acknowledge only when row ID, current lease token and unexpired lease all match.
415. Apply bounded exponential backoff after queue send failures.
416. Move exhausted deliveries to a terminal dead state.
417. Preserve lease expiry after an uncertain successful-send/database-ack failure.
418. Dead-letter malformed event payloads instead of retrying poison records forever.
419. Keep queue payloads bounded to the event envelope; do not include aggregate snapshots or secrets.
420. Keep queue publishing opt-in and unbound from Worker routes/schedules in this batch.
421. Add regression coverage for transaction order, SKIP LOCKED, stable idempotency, lease fencing and bounded batch.
422. Add regression coverage for queue failures, retry delay, exhaustion and stale acknowledgements.
423. Add regression coverage for uncertain acknowledgements and poison payload handling.
424. Document at-least-once delivery, deduplication obligations, lease expiry and operational recovery.
425. Record CI/database integration limitations and retain explicit approval gates for migration/deployment.

## Implementation evidence

- Corrected the unapplied migration `009_learning_cycle_store.sql`: cycle/event IDs are text slugs as required by Learning Core, while authenticated owner IDs remain UUIDs. Added event type/payload consistency, outbox lease-state constraints, bounded error storage, and an append-only event log for the application role.
- Corrected the Neon repository adapter to validate owner UUIDs separately from cycle/event slugs. Database lookups and keyset pagination no longer cast domain IDs to UUID. Added record-level validation before event/outbox writes.
- Added `apps/api/src/learning-cycle-outbox.ts`: atomic SKIP LOCKED claims, short claim transaction, per-lease fencing tokens, bounded batch size, queue send outside the transaction, fenced acknowledgements, exponential retry, terminal dead-letter handling and poison-payload handling.
- The dispatcher preserves a leased row after an uncertain successful-send/failed-ack path; lease expiry enables at-least-once retry and downstream idempotency prevents duplicate effects.
- Added `apps/api/src/learning-cycle-outbox.test.ts` with 11 focused cases, plus two slug-identifier adapter regression cases in `learning-cycle-neon-store.test.ts`. Tests are authored, not executed.
- No live queue binding, scheduled trigger, API route, Neon Pool construction, consumer deduplication handler or migration application was added. The dispatcher is an injected module only.
- Acceptance still requires a real Neon concurrency/integration test, queue consumer deduplication proof, Worker runtime compatibility review, successful CI, independent review and explicit deployment/migration approval.

## Validation snapshot

- Latest Mantu CI run `47659951465` failed at job `146114962932`; the job has `steps: null`, the step endpoint returned an empty list, and the log artifact returned `BlobNotFound`. This provides no evidence that checkout, install, typecheck or tests executed. Treat validation as inconclusive—not green and not a confirmed code failure. Tests in this batch remain authored, not executed.
- Migration `009` remains unapplied. PR #5 remains Draft/Open. No secrets, queue bindings, routes, schedules or production resources were changed.


## Latest validation refresh

- After the final schema/dispatcher corrections, Mantu CI run `47660103160` failed in job `146115448273`; the job reported `steps: null` and the step endpoint returned an empty list. The deploy workflow also failed with no usable job diagnostics. No test output exists, so this remains inconclusive and no test is claimed as passed.

- A later CI run for the adapter input-hardening commit `53aca18` (run `47660234544`, job `146115862876`) also reported failure with `steps: null` and an empty step endpoint. There are still no logs or test execution records; acceptance remains pending.
