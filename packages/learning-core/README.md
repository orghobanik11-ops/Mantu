# Learning Master AI data model

The Learning Master has its own `learning` schema (13 tables). Its conversations and messages are separate from Platform conversations, messages, memories and agent workflow tables.

## Apply procedure

1. Create/use a Neon development branch.
2. Inspect the existing `public.app_users(id)` table and confirm UUID type.
3. Apply `schema.sql` using an administrative migration connection.
4. Verify all tables and indexes exist.
5. Configure the branch's restricted `mantu_app` connection as the Worker secret `LEARNING_DATABASE_URL`.
6. The development branch `learning-master-dev` has been created and this schema has been applied and privilege-checked there. The default/production branch is unchanged.
7. Only promote the migration to production through the normal reviewed release process.

The migration is additive and idempotent. It is deliberately not executed automatically by Worker startup.

## Isolation

- Every user-owned record is scoped by `owner_user_id`, including chat messages through a composite conversation/owner foreign key.
- Direct Learning Master chat stores its own conversation history, compares independent teacher drafts, and is limited to 10 user messages per minute.
- Platform and Learning Master use separate tables and memory namespaces.
- Learning records retain evidence provenance, confidence, verification state and versions.
- Teacher output is not accepted as verified knowledge by default.
- Source excerpts can be submitted with publisher, URL, license and SHA-256 fingerprint, then reviewed by the owner. Guarded ingestion accepts 1–5 owner-submitted HTTPS URLs from exact operator allowlisted hostnames, rejects redirects and unsafe targets, caps response bodies at 256 KiB and times out after eight seconds. Fetched material is stored as unverified evidence and treated as untrusted input.
- Knowledge/skills move to Platform only through an explicit publication proposal and approval.
- No secrets, credentials, raw private conversations or unlicensed source dumps belong in the knowledge store.

## Continuous learning

`learning.jobs` persists job status, idempotency key, retry count, worker lease, schedule and checkpoint. The dedicated `mantu-learning` Queue consumer claims jobs atomically, uses expiring worker leases, retries failures with bounded backoff, routes exhausted deliveries to `mantu-learning-dlq`, and persists teacher sessions plus explicitly unverified knowledge candidates. The hourly trigger is present but automatic learning remains disabled unless `LEARNING_AUTORUN_ENABLED=true`. Direct chat is separately available through the Learning Master UI and stores messages in `learning.conversations` and `learning.messages`. The Cloudflare Queue resources exist; the Worker still needs its deployment credentials and Learning Master database secret configured before consumers become live.

## Assessment and skill gates

The `assess` job produces a bounded JSON multiple-choice knowledge check. The API validates the question schema, stores the answer key server-side, exposes only prompts/options to the learner, and grades submissions deterministically on the server using the curriculum topic's mastery threshold. A passing knowledge check moves a topic into `practicing`; it does not mark the topic mastered, mark a skill tested, or promote knowledge.

The Learning Core also provides structural primitives for practical assessments: bounded challenge parsing, task and acceptance-criteria validation, weighted rubrics that total 100 points, artifact completeness/type/size checks, and independent-review summaries. A submission is not a pass merely because its shape is valid. Reviewer summaries require evidence, two distinct reviewers and two distinct providers, and reject unresolved major concerns or limitations. Even a positive summary only makes an artifact eligible for a separate human approval step; it never changes a skill to `tested` or `approved`. These primitives are not yet wired to learner-facing API routes, persistent submission records, or a code-execution sandbox.

A practical skill verification workflow still requires authenticated submission/review APIs, durable artifact storage, sandboxed execution where appropriate, audit history, and explicit human approval.

## Deferred

Vector embeddings, external vector DB, GPU model training, model-weight storage and autonomous production self-editing are not part of this first migration.
