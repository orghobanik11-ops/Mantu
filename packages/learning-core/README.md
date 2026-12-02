# Learning Master AI data model

The Learning Master has its own `learning` schema; the base Learning Master migration creates 13 tables and additive migration 002 adds 3 autonomous-engineering tables (16 total after both migrations). Its conversations and messages are separate from Platform conversations, messages, memories and agent workflow tables.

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

The Learning Core provides structural primitives for practical assessments: bounded challenge parsing, task and acceptance-criteria validation, weighted rubrics that total 100 points, artifact completeness/type/size checks, and independent-review summaries. The authenticated Worker API now exposes `GET|POST /learning/practical-assessments`, `POST /learning/practical-assessments/:id/submit`, `POST /learning/practical-assessments/:id/review`, and `POST /learning/practical-assessments/:id/approve`. Challenge creation atomically creates a draft skill, practical assessment, and audit event. Artifacts are stored in the owner-scoped `learning.assessments.answers` JSONB field; this is bounded database storage, not object/blob storage.

The review endpoint asks Gemini and OpenRouter independently for evidence-backed static reviews, checks that cited evidence excerpts actually occur in the submitted artifacts, and requires two distinct reviewers/providers. Unresolved concerns or limitations prevent approval readiness. A passing review never auto-approves a skill. The owner must explicitly acknowledge that the review was static-only before the API can set the skill to `approved`; the approval record states `sandbox_execution=not_available`. No code is executed and no URL artifact is fetched. Failed reviews can be revised and resubmitted. The Next.js Learning Master dashboard exposes practical challenge creation, artifact submission/revision, independent review, and explicit static-review approval. An isolated execution sandbox remains future work. A static-review approval must not be described as sandbox-tested or runtime-verified.

## Deferred

Vector embeddings, external vector DB, GPU model training, model-weight storage and autonomous production self-editing are not part of this first migration.


## Practical runtime boundary

The Learning Core exposes a fixed JavaScript sandbox policy and validates code artifacts before execution. The initial runner supports synchronous JavaScript only, at most three artifacts per assessment, 8 KB per artifact, 50 ms CPU, a 2 second host timeout, and no outbound network. Execution output is evidence only and does not promote a skill to tested/mastered or knowledge to verified. See `docs/architecture/practical-execution-sandbox.md` for the runtime boundary and rollout gates.

## Autonomous Engineering Agent foundation

The additive migration `migrations/002_autonomous_engineering.sql` creates owner-scoped engineering runs, dependency-aware tasks, and a transactional dispatch outbox. It is separate from Learning Master jobs and Platform workflow tables. The authenticated API exposes `GET|POST /learning/engineering-runs`, `GET /learning/engineering-runs/:id`, and `POST /learning/engineering-runs/:id/(pause|resume|cancel)`; creation validates task IDs, dependency graphs, protected-branch restrictions, acceptance criteria, and bounded task/time/cost budgets. Initial ready tasks are written to the outbox in the same SQL statement as the run and task records. Pause/resume/cancel are owner-scoped and audited; resume rechecks the time/task/cost budgets and re-enqueues dependency-ready tasks idempotently.

**Important:** this is the durable planning/API foundation only. The migration has not been applied automatically, outbox dispatch is not yet connected to a dedicated engineering queue, and no repository patch execution is enabled. Do not describe a run as executing until the queue dispatcher, lease-aware worker, isolated patch runner, independent reviewer, and operational credentials have been configured and tested. Migration 002 has now been applied and verified on `learning-master-dev`: all three tables and the `mantu_app` SELECT/INSERT/UPDATE privileges are present. Production remains untouched.
