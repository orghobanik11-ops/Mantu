# Learning Master AI data model

The Learning Master has its own `learning` schema. Platform conversations, messages, memories and agent workflow tables remain separate.

## Apply procedure

1. Create/use a Neon development branch.
2. Inspect the existing `public.app_users(id)` table and confirm UUID type.
3. Apply `schema.sql` using an administrative migration connection.
4. Verify all tables and indexes exist.
5. Add server-side route tests and owner-scoped queries before exposing any endpoint.
6. Only then promote the migration to the production branch through the normal reviewed release process.

The migration is additive and idempotent. It is deliberately not executed automatically by Worker startup.

## Isolation

- Every user-owned record is scoped by `owner_user_id`.
- Platform and Learning Master use separate tables and memory namespaces.
- Learning records retain evidence provenance, confidence, verification state and versions.
- Teacher output is not accepted as verified knowledge by default.
- Knowledge/skills move to Platform only through an explicit publication proposal and approval.
- No secrets, credentials, raw private conversations or unlicensed source dumps belong in the knowledge store.

## Continuous learning

`learning.jobs` persists job status, idempotency key, retry count, worker lease, schedule and checkpoint. Consumers must claim jobs atomically, renew leases, and resume from checkpoint. Expired leases should be re-queued by a scheduled sweeper. Configure Cloudflare Queues/Workers only after the schema and consumer tests are ready.

## Deferred

Vector embeddings, external vector DB, GPU model training, model-weight storage and autonomous production self-editing are not part of this first migration.
