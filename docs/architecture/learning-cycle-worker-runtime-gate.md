# Learning Cycle Worker database runtime gate

## Why this boundary exists

The Learning Cycle repository, outbox publisher and queue consumer require a transaction-capable Postgres pool. The current API database helper is stateless Neon HTTP SQL; it is not interchangeable with a checked-out Pool client. A type-compatible mock does not prove that a Cloudflare Worker can open, pin, use and release a real database session.

No driver is selected or wired by this document. Do not infer that a Node TCP `pg` Pool is supported in Workers, or that a Neon serverless WebSocket Pool is configured merely because a local type implements `connect()`.

## Read-only capability probe

`probeLearningCyclePool` checks one checked-out client: begin a transaction, confirm `read committed`, validate PostgreSQL 10+, acquire a transaction-scoped advisory lock, roll back, and release. It does not query or mutate application tables. It returns only a bounded status/reason and never includes driver error text, credentials or connection strings.

A successful probe proves only these database-session capabilities at probe time. It does not prove Worker compatibility, migration state, queue delivery or concurrency correctness.

## Activation gate

`evaluateLearningCycleRuntimeGate` is a pure fail-closed checklist. It requires positive verification of all of the following:

- pool probe succeeded, including rollback and advisory lock;
- migrations 009 and 010 were reviewed and applied to the intended isolated database;
- the queue binding exists;
- the consumer is actually wired to the Worker queue handler;
- a non-production Worker deployment was verified;
- the database secret is configured in the runtime without exposing its value;
- an end-to-end publish → queue → source-event check → receipt/side-effect → acknowledgement test passed.

The gate does not change feature flags, apply migrations, set secrets or deploy resources. A missing or false prerequisite blocks activation. Production activation remains a separate approval.

## Required real-runtime validation before wiring

- Select and pin a Worker-compatible Neon/Postgres driver based on current Cloudflare and Neon documentation.
- Verify exact Worker runtime support, WebSocket/TCP transport requirements, compatibility flags and connection lifecycle.
- Confirm one transaction stays on one physical backend session across BEGIN, reads/writes, COMMIT/ROLLBACK.
- Verify pool sizing and connection reuse under Worker isolate concurrency; do not create an unbounded pool per request.
- Exercise advisory locks, row locks, `SKIP LOCKED`, JSONB equality, timestamp parsing and rollback against an isolated Neon branch.
- Run two independent clients concurrently against the same owner/cycle and prove command serialization, event uniqueness and exactly one outbox record.
- Run concurrent dispatchers and consumers; prove leases fence stale acknowledgements and receipts prevent duplicate side effects.
- Test queue send success followed by uncertain database acknowledgement, Worker termination, connection loss mid-transaction, lock timeout and retry exhaustion.
- Capture sanitized latency/error metrics and ensure no SQL, credentials or personal payloads are logged.

## Current status

This is a capability probe and activation contract only. It is not wired into `/ready`, a queue handler or a cron. No driver was added, no real Worker pool was instantiated, no migration 009/010 was applied, and no real Neon concurrency or end-to-end queue test was run. Queue consumers and outbox publishing remain unactivated.
