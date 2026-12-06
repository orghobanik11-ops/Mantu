# Mantu final engineering roadmap — 50-task batches

Status: planning baseline, not a completion report.

The total project estimate remains provisional at roughly 500–700 engineering deliverables. The working planning target is 600 tasks in 12 batches of 50. This is not a claim that 600 is exhaustive or that earlier 200 checklist items were 200 completed engineering tasks. Each task must have a concrete code/config/documentation deliverable and acceptance evidence; tests are part of a task's acceptance, not automatically separate tasks.

## Batch execution contract

- Work in batches of 50 numbered engineering tasks.
- For each task: inspect existing implementation, define acceptance criteria, implement the smallest safe change, add/update tests, run available validation, review the diff, and record evidence.
- A task is complete only when its acceptance criteria are met. If CI or deployment infrastructure is unavailable, mark validation blocked/unverified rather than passed.
- Do not count a test case, checklist line, or repeated code edit as a separate engineering task unless it delivers an independently useful capability.
- Reuse open-source projects only through the policy in [open-source-adoption.md](../architecture/open-source-adoption.md).
- Never merge, deploy, enable paid providers, add secrets, or apply production migrations without explicit owner approval.

## Batch 1 — Master Brain, orchestration and open-source integration foundation (Tasks 001–050)

### A. Baseline and traceability
001. Inventory all workspace packages, runtime targets, entrypoints and build scripts.
002. Map Platform and Learning Master data/control boundaries against the implemented routes.
003. Map every agent, tool, queue, scheduler and worker to its current implementation status.
004. Create a route-to-authentication/owner-scope matrix for all API endpoints.
005. Create a database schema-to-runtime ownership matrix, including dev-only migrations.
006. Create a feature-flag inventory with default values and activation dependencies.
007. Create a provider/model capability inventory without conflating API keys with teacher identities.
008. Create an external-service and secret inventory without exposing secret values.
009. Establish a capability-level completion ledger with evidence links and blocked states.
010. Reconcile prior progress counts against actual source, tests, CI and deployment evidence.

### B. Open-source discovery and safe reuse
011. Verify exact licenses and notices for the first candidate repositories.
012. Check maintenance/activity and security advisories for each shortlisted candidate.
013. Check Cloudflare Worker compatibility for candidate orchestration and MCP packages.
014. Compare LangGraph.js graph semantics with Mantu's current deterministic task planner.
015. Compare MCP tool/resource/prompt contracts with Mantu's planned connector manager.
016. Compare Mem0 memory patterns with Mantu's owner-scoped memory and privacy rules.
017. Review reusable open-source agent skills for provenance, prompt injection and licensing.
018. Create a pinned third-party dependency and attribution register.
019. Define a dependency update and vulnerability response process.
020. Produce an adoption decision for each candidate: adopt, adapt, reference-only or reject.

### C. Master Brain task understanding
021. Replace keyword-only intent classification with a typed, testable intent contract.
022. Separate user intent, task category, risk, complexity and execution mode.
023. Add multilingual intent fixtures covering Bengali and English requests.
024. Add ambiguity detection that asks only when a missing detail blocks safe execution.
025. Add explicit user-constraint extraction and persistence per run.
026. Add task success criteria and expected output contracts.
027. Add risk classification for read, write, external, destructive and paid actions.
028. Add approval requirements derived from risk and action scope.
029. Add a bounded planning-depth policy based on complexity and uncertainty.
030. Add plan validation for missing outputs, unsafe actions and unbounded scope.

### D. Planning and execution control
031. Add typed plan nodes for tool calls, agent handoffs, review and user approval.
032. Add strict schema validation for model-generated plans.
033. Add maximum task count, depth, fan-out and wall-time limits.
034. Add deterministic dependency validation and cycle rejection.
035. Add adaptive concurrency limits based on provider and runtime budgets.
036. Add fair scheduling so urgent work cannot starve normal tasks indefinitely.
037. Add cancellation propagation to active child tasks and tool calls.
038. Add pause/resume semantics with durable checkpoints.
039. Add retry classification separating transient, deterministic and policy failures.
040. Add retry budgets and fallback routing without repeating unsafe side effects.

### E. Agent registry and handoffs
041. Define a versioned specialist-agent manifest and capability schema.
042. Add agent capability discovery and eligibility checks.
043. Add explicit input/output schemas for each specialist.
044. Add typed handoff envelopes with run ID, task ID, provenance and deadline.
045. Add context minimization so agents receive only task-relevant data.
046. Add agent-specific tool permissions and deny-by-default access.
047. Add duplicate handoff/idempotency protection.
048. Add structured agent result and failure contracts.
049. Add independent Reviewer contracts and conflict/uncertainty reporting.
050. Add end-to-end orchestration tests for plan → handoff → result → review → final response.

## Later batch themes (provisional)

- Batch 2: Agent runtime, registry, handoffs, tool permissioning and reviewer.
- Batch 3: Provider/model registry, routing policies, budgets, evaluation and fallback.
- Batch 4: Learning Master discovery, ingestion, evidence and source provenance.
- Batch 5: Learning Master curriculum, teacher panel, debate and assessment.
- Batch 6: Learning Master practical execution, skill packages and verified publication.
- Batch 7: Memory, retrieval, knowledge graph and privacy controls.
- Batch 8: MCP/connectors, browser, files and external tool integrations.
- Batch 9: Coding/development engine, repository workspace, test runner and preview.
- Batch 10: Media workflows, voice/desktop and multimodal capabilities.
- Batch 11: User experience, dashboards, settings, observability and reliability.
- Batch 12: Security hardening, full integration, deployment readiness and end-to-end acceptance.

The later batch themes are intentionally provisional. The baseline audit in Tasks 001–020 may reorder, split, merge or replace tasks when evidence shows a better sequence. Do not preserve the 600 target at the expense of correctness.

## Focused 25-task execution — Tasks 176–200 (Learning Master curriculum and assessment)

### Scope and deliverables
176. Validate a bounded curriculum graph with deterministic topological ordering.
177. Reject duplicate, malformed, missing and self-referential prerequisite IDs.
178. Detect curriculum dependency cycles before scheduling.
179. Validate objective text, tags, level and estimated effort.
180. Bound curriculum graph size, prerequisite fan-in and node metadata.
181. Normalize objective-linked evidence with strict score/reliability/time bounds.
182. Reject malformed evidence and unknown reviewer/evidence-kind labels.
183. Deduplicate repeated evidence IDs before calculating mastery.
184. Calculate weighted objective scores using evidence reliability and evidence type.
185. Apply bounded reviewer weighting without treating model output as human verification.
186. Calculate an explicit confidence value separate from the score.
187. Require multiple independent evidence items before mastery status.
188. Mark old mastery evidence stale rather than silently retaining mastery.
189. Require prerequisite mastery and minimum confidence before unlocking dependent objectives.
190. Select overdue retrieval reviews before introducing new objectives.
191. Select learn/practice/remediate/review actions from the learner's evidence state.
192. Add a bounded spaced-repetition schedule with ease and interval limits.
193. Reset repetition progress after unsuccessful recall.
194. Validate and normalize learner feedback fields and control characters.
195. Compare mastery snapshots with conservative improvement/regression thresholds.
196. Require practical and human evidence before treating a mastery claim as human-review eligible.
197. Build a bounded assessment blueprint that allocates questions across objectives.
198. Validate question quality, answer-key bounds, difficulty and objective mapping.
199. Detect score stagnation from bounded, timestamped learning history without declaring inability.
200. Calculate transparent curriculum progress and enforce learning-plan time/objective budgets; record validation limitations.

### Implementation evidence
- Added `packages/learning-core/src/learning-progression.ts` with curriculum DAG validation, normalized evidence, weighted mastery/confidence, stale-evidence handling, prerequisite gating, adaptive action selection, spaced repetition, feedback validation, mastery comparison, human-review eligibility, assessment blueprint/item validation, stagnation detection, progress summaries and plan-budget checks.
- Added `packages/learning-core/src/learning-progression.test.ts` with 27 focused regression cases covering valid and adversarial graph/evidence/mastery/scheduling/assessment inputs.
- Exported the new contracts from `packages/learning-core/src/index.ts`.
- Existing Learning Master contracts in `index.ts` are reused for foundational curriculum generation, quiz draft parsing/grading, practical task/rubric validation and independent teacher review summaries; this batch does not duplicate those implementations.

### Acceptance status and limits
- **25/25 task scopes have implementation/test foundations recorded**, not 25 accepted tasks. The work is pure domain logic and does not yet persist learner mastery, schedule durable review jobs, personalize against a live learner profile, or wire assessment generation to teacher providers.
- Mastery scores and thresholds are transparent heuristics, not a scientific certification of expertise. The human-review eligibility helper is a gate signal only; it does not perform a human review.
- Tests are authored but not executed in this connected workflow. Typecheck/CI acceptance remains unverified.
- No database migration, production secret, provider activation, merge or deployment was performed.

## Focused 25-task execution — Tasks 201–225 (practical skill execution and verified publication)

201. Define owner-scoped practical run identity and lifecycle validation.
202. Enforce an explicit practical execution state machine.
203. Bound practical retries and prevent retrying beyond the declared attempt budget.
204. Validate submitted skill artifacts using content-addressed digests.
205. Restrict artifact locator types and reject unsafe URLs.
206. Require immutable commit identities for repository-backed skill evidence.
207. Define a versioned skill-package manifest with objective and provenance metadata.
208. Require declared skill objectives and bounded prerequisite lists.
209. Reject duplicate objective, prerequisite, artifact and evidence identifiers.
210. Require explicit license metadata before skill verification.
211. Define acceptance-check records with evidence references.
212. Require every skill acceptance check to reference trusted evidence.
213. Block skill verification when any required acceptance check fails.
214. Calculate a transparent acceptance score without treating it as mastery certification.
215. Gate knowledge publication on verified/corroborated status and a high confidence threshold.
216. Require multiple distinct evidence records for publication.
217. Require independent reviewer identities for publication.
218. Require practical evidence before publishing applied-skill claims.
219. Require human review and license clearance before publication.
220. Validate publication records and prevent a published record with insufficient reviewers.
221. Define semantic version increments for compatible and breaking skill changes.
222. Define rollback readiness and require active runs to drain before rollback.
223. Build owner-scoped skill execution context with artifact allowlisting.
224. Enforce bounded execution steps and absolute deadlines.
225. Record CI runner failure evidence and a fail-closed recovery procedure; do not suppress required checks.

### Implementation evidence
- Added `packages/learning-core/src/skill-publication.ts` for practical-run lifecycle, artifact validation, skill manifests, trusted-evidence acceptance gates, knowledge publication controls, semantic versioning, rollback readiness and bounded owner-scoped execution contexts.
- Added `packages/learning-core/src/skill-publication.test.ts` with 26 focused test cases covering valid and adversarial lifecycle, artifacts, manifest, verification, publication, versioning and execution-budget inputs.
- Exported the new contracts from `packages/learning-core/src/index.ts`.
- Added `docs/operations/ci-runner-failure-2026-12-06.md` with the available GitHub Actions evidence and recovery steps.

### CI failure investigation
- The previous run's test job concluded `failure`, but the job API returned no steps; the steps endpoint was empty and log download returned BlobNotFound.
- The workflow's first step is checkout. No evidence shows any checkout, install, typecheck, build or test command ran. This is an infrastructure/runner-level failure with insufficient diagnostics, not a demonstrated application test failure.
- No workflow checks were disabled or bypassed. A subsequent commit requests a fresh run; its runner assignment and logs must be inspected before any code-level CI fix can be justified.

### Acceptance status and limits
- **25/25 task scopes have implementation/test/documentation foundations recorded**, not 25 accepted tasks. The contracts are not yet backed by durable DB records, an isolated practical artifact runner, a live skill registry, publication queue or production UI/API wiring.
- Skill verification and publication helpers are policy gates, not proof that a real practical artifact ran successfully or that a human actually reviewed it. Callers must supply trusted evidence and truthful review flags from authenticated systems.
- Tests are authored but not executed locally. CI runner failure remains unresolved; the new commit should trigger another workflow run, but its result is not yet known.
- No schema migration, provider activation, secret change, production deployment or PR merge was performed.

## Focused 25-task execution — Tasks 226–250 (adaptive practical learning engine)

226. Define a bounded practical exercise contract with objective, difficulty and time estimate.
227. Validate weighted rubric dimensions and require a 100-point total.
228. Reject malformed, duplicate or self-referential exercise prerequisites.
229. Create owner-scoped practice attempts with bounded attempt numbering.
230. Enforce a closed practice lifecycle state machine.
231. Validate learner response identity and criterion-answer structure.
232. Reject duplicate criterion responses and unsafe artifact URLs.
233. Bound individual and aggregate learner response size.
234. Validate that every exercise rubric criterion has exactly one result.
235. Calculate deterministic weighted practice scores from rubric evidence.
236. Require every required criterion to pass before accepting a practice attempt.
237. Validate evaluator identity, evidence and score consistency.
238. Require independent reviewer identities and providers before consensus comparison.
239. Detect score and per-criterion disagreement between independent reviews.
240. Build bounded, actionable feedback with explicit confidence.
241. Identify objective-linked gaps from rubric evidence.
242. Generate time-bounded remediation activities for identified gaps.
243. Adapt exercise difficulty only after a minimum sample of recent scores.
244. Detect recurring error categories from bounded learner history.
245. Generate reflection prompts tied to performance and gaps.
246. Create content-addressed practice evidence linked to owner, exercise and attempt.
247. Calculate skill trends from chronological score samples with conservative thresholds.
248. Prioritize overdue retrieval practice and validate learner practice-plan budgets.
249. Summarize practice progress, choose safe next actions and flag anomalous submission patterns without asserting misconduct.
250. Calculate curriculum objective coverage and total practice workload.

### Implementation evidence
- Added `packages/learning-core/src/learning-practice.ts` with practical exercise/rubric validation, attempt lifecycle, response validation, deterministic scoring, evaluator validation/consensus, feedback, gap detection, remediation, adaptive difficulty, recurring error detection, reflection prompts, content-addressed evidence, skill trend/confidence, due-practice queue, plan budgets, progress summary, next-action selection, anomaly flags, workload and objective coverage.
- Added `packages/learning-core/src/learning-practice.test.ts` with focused tests for valid and adversarial inputs across the new contracts.
- Exported the new module from `packages/learning-core/src/index.ts`.

### Acceptance status and limits
- **25/25 task scopes have implementation/test foundations recorded**, not 25 accepted tasks. The new helpers are domain-level contracts; they are not yet connected to a persistent practice-attempt store, actual sandbox runner, provider evaluation orchestration, learner UI, or a durable review scheduler.
- Evaluator agreement is a disagreement signal, not proof of evaluator independence or truth. Identity/provider independence must be established by authenticated orchestration. Practice scores do not certify mastery.
- Anomaly flags are for review only and must not be used alone to accuse a learner of misconduct.
- Tests are authored but have not been run locally. CI remains the acceptance gate; the previous hosted runner failure had no step logs. No CI bypass, schema migration, provider activation, secret change, production deployment or PR merge was performed.

## Focused 25-task execution — Tasks 251–275 (consent-aware learner profile and adaptive session planning)

251. Define an owner-scoped learner profile contract with monotonic version identity.
252. Validate bounded language, explanation-style, session-length and difficulty preferences.
253. Validate learner goals, priorities, target dates and duplicate identifiers.
254. Enforce complete learner-profile validation, including timestamps and consent state.
255. Create version-one learner profiles with defensive copies of nested data.
256. Add optimistic version checks to prevent stale profile overwrites.
257. Restrict profile updates to an explicit allowlist of mutable fields.
258. Require explicit personalization consent before profile-derived adaptation.
259. Validate bounded, evidence-linked learner signals and reject duplicate signals.
260. Derive strength, gap and stale signals only from supplied mastery and evidence references.
261. Build bounded learner snapshots from profile, mastery and signal inputs.
262. Enforce owner matching when validating learner snapshot access.
263. Remove personalization signals from snapshots when consent is disabled.
264. Generate evidence-linked learning recommendations from allowed learner signals.
265. Rank recommendations deterministically with explicit goal priority and gap handling.
266. Build session plans that respect the learner's time budget and report deferred objectives.
267. Validate structured learner feedback with owner, objective, timestamp and bounded comment.
268. Apply preference adaptation only when explicit consent is present.
269. Detect stale learner profiles using a bounded configurable age threshold.
270. Provide a privacy-oriented profile export that redacts owner identity and accessibility notes.
271. Gate personalization on both owner identity and explicit consent.
272. Calculate curriculum readiness from required objectives without overstating mastery.
273. Summarize progress counts and average scores without making certification claims.
274. Restrict generated learning actions to an explicit objective allowlist.
275. Add regression coverage and document persistence, authentication and runtime-integration boundaries.

### Implementation evidence
- Added `packages/learning-core/src/learner-profile.ts` with profile/preference/goal validation, owner-scoped profile creation, optimistic version updates, consent-aware snapshots, evidence-linked signal derivation, deterministic recommendation ranking, time-bounded session planning, feedback validation/adaptation, profile staleness, privacy redaction, readiness checks, progress summaries and action allowlists.
- Added `packages/learning-core/src/learner-profile.test.ts` with focused valid/adversarial cases for profile lifecycle, version conflicts, consent, ownership, evidence, planning budgets, feedback, redaction and readiness.
- Exported the new contracts from `packages/learning-core/src/index.ts`.

### Acceptance status and limits
- **25/25 task scopes have implementation and test foundations recorded; this is not 25 accepted tasks.** The module is framework-neutral domain logic and is not yet connected to authenticated profile APIs, durable database storage, a learner-facing preference UI, or a scheduled personalization worker.
- Signals are derived only from supplied mastery and evidence references; they do not prove learner traits or infer sensitive attributes. Preference changes from feedback are applied only with explicit consent.
- The privacy export is a domain helper, not a complete account data-export or deletion workflow. Durable retention, deletion and access control remain API/database responsibilities.
- Tests are authored but have not been executed in this connected workflow. The latest hosted CI run has a failed test job with no step metadata/logs available, so this is not evidence of a code-level failure or a passing validation. No CI bypass, schema migration, provider activation, secret change, production deployment or PR merge was performed.


## Batch 9 — Tasks 276–300: Learning-cycle orchestration

1. Learning-cycle aggregate contract and bounded identity validation.
2. Owner and curriculum scoping.
3. Versioned lifecycle state.
4. Curriculum DAG validation at cycle creation.
5. Stable prerequisite-first objective ordering.
6. Prerequisite links persisted in each cycle objective.
7. Mastery-based objective pre-completion threshold.
8. Planned-to-active transition.
9. Active-to-paused transition.
10. Paused-to-active resume transition.
11. Owner-checked lifecycle transitions.
12. Optimistic version checks on objective operations.
13. Single in-progress objective enforcement.
14. Ready-objective selection.
15. Prerequisite-aware objective unlocking.
16. Evidence-linked objective completion.
17. Evidence identity and objective binding.
18. Evidence timestamp and reliability bounds.
19. Minimum score/reliability completion gate.
20. Blocked-objective transition.
21. Versioned cycle cancellation.
22. Automatic terminal completion when all objectives complete.
23. Owner-scoped next-objective query.
24. Progress summary and terminal-state inspection.
25. Owner-scoped audit-event validation.


- Added `packages/learning-core/src/learning-cycle.ts` with a bounded, owner-scoped learning-cycle contract and lifecycle state machine: planned, active, paused, completed and cancelled.
- Cycle creation validates the curriculum DAG, stores prerequisite links, uses stable topological objective ordering, and only pre-completes objectives when supplied mastery meets explicit score, confidence and evidence-count thresholds.
- Added owner-scoped start, pause, resume and cancellation transitions; optimistic version checks; single-active-objective enforcement; prerequisite-aware readiness; and blocked-objective handling.
- Objective completion requires linked, well-formed, time-valid learning evidence and at least one observation meeting the minimum score/reliability gate. Completion unlocks only objectives whose prerequisites are all complete.
- Added owner-scoped next-objective and progress summaries, terminal-state checks, and audit-event validation.
- Added `packages/learning-core/src/learning-cycle.test.ts` with 24 focused test cases covering lifecycle, ownership, optimistic concurrency, prerequisite unlocking, evidence thresholds, cancellation and summaries.
- Exported the new module from `packages/learning-core/src/index.ts`.

### Acceptance status and limits

- **25/25 task scopes have implementation/test/documentation foundations recorded; they are not 25 accepted tasks.** These are framework-neutral contracts only; no durable cycle/event persistence, API endpoints, learner UI, scheduler, provider execution, or transactional outbox integration was added.
- Evidence validation checks structure and declared reliability; it does not independently authenticate the reviewer or prove artifact quality. Durable identity, authorization, replay protection and event atomicity remain service/database responsibilities.
- Tests are authored but have not been executed in this connected workflow. Hosted CI must run successfully before this batch can be marked verified. No migration, provider activation, secret change, deployment, PR merge or CI bypass was performed.


## Batch 10 — Tasks 301–325: Learning-cycle bug fixes and resilience

301. Enforce required start timestamps for active, paused and completed cycles.
302. Reject terminal timestamps on active and paused cycles.
303. Reject completed/cancelled timestamp contradictions.
304. Enforce objective completion timestamp/status consistency.
305. Reject self-referential objective prerequisites.
306. Fix malformed null objective records causing validator exceptions.
307. Fix malformed prerequisite entries causing validator exceptions.
308. Reject duplicate mastery records for the same objective.
309. Reject mastery records that reference objectives outside the curriculum.
310. Guard null/non-object cycle creation input with stable errors.
311. Guard null/non-object objective-completion input with stable errors.
312. Remove an unreachable duplicate identifier check from objective start.
313. Validate objective identifiers before block operations.
314. Add a retry transition for recoverable in-progress attempts.
315. Preserve attempt counts when scheduling retries.
316. Add prerequisite-gated unblock for blocked objectives.
317. Keep blocked objectives blocked until all prerequisites are complete.
318. Add owner-scoped single-objective reads with defensive copies.
319. Add bounded objective pagination (maximum 100 records per page).
320. Return defensive copies from paginated objective reads.
321. Bind audit events to the exact cycle identity.
322. Reject events outside the cycle's creation/update time window.
323. Reject audit events referencing objectives outside the cycle.
324. Add regression tests for malformed data, timestamp invariants, retry/unblock, ownership and pagination.
325. Record remaining persistence, API integration and runtime acceptance gaps.

### Bug-fix and verification status

- Hardened the Learning Cycle validator against malformed nested records and inconsistent lifecycle timestamps.
- Added explicit mastery-to-curriculum mapping checks to prevent duplicate or unrelated mastery records from silently influencing a cycle.
- Added retry/unblock contracts and owner-scoped, bounded read helpers.
- Added regression coverage for the newly found defects. Test cases are authored but have not been executed in this workflow; CI remains the acceptance gate.
- These are framework-neutral contracts, not durable transactional persistence. Event uniqueness/replay prevention, database compare-and-swap, authenticated owner identity, API wiring and scheduler integration remain service-level work.
- **25/25 task scopes have implementation/test/documentation foundations recorded; they are not 25 accepted or CI-verified tasks.** No migrations, deployment, provider activation, secret change, PR merge or CI bypass were performed.

## Batch 11 — Tasks 326–350: Learning Cycle integrity and command/event contracts

326. Prevent mastery-based pre-completion when any prerequisite remains incomplete.
327. Preserve the evidence count supporting mastery-based pre-completion.
328. Require every ready objective to have completed prerequisites.
329. Require every completed objective to have completed prerequisites.
330. Reject locked objectives whose prerequisites are already complete.
331. Enforce at most one in-progress objective per cycle.
332. Restrict in-progress objectives to active or paused cycles.
333. Require at least one attempt for an in-progress objective.
334. Require evidence support for every completed objective.
335. Prevent non-completed objectives from retaining mastery-evidence counts.
336. Reject evidence identifiers reused across multiple objectives.
337. Bound objective completion timestamps to the aggregate update window.
338. Bound cycle start timestamps to creation/update timestamps.
339. Bound cycle completion and cancellation timestamps to the aggregate window.
340. Validate objective identifiers according to emitted lifecycle event semantics.
341. Define a bounded, owner-scoped command envelope.
342. Build stable owner/cycle/event idempotency keys.
343. Check command owner and cycle identity before a transition.
344. Reject stale expected versions before a transition.
345. Reject command objective references outside the cycle.
346. Enforce lifecycle-specific allowed command transitions.
347. Validate bounded event batches against their aggregate.
348. Reject duplicate event IDs in a batch.
349. Require chronological event ordering and provide an owner-scoped progress checkpoint.
350. Document the database transaction, uniqueness, outbox and authentication guarantees still required.

### Implementation evidence

- Hardened `packages/learning-core/src/learning-cycle.ts` with prerequisite-aware mastery pre-completion, evidence-count provenance, objective/cycle state invariants, timestamp bounds, event-shape checks, command-envelope validation, stable idempotency-key construction, optimistic-version/lifecycle checks, bounded event-batch validation and owner-scoped checkpoints, and safe cancellation of an in-progress objective without losing attempt history.
- Added regression coverage in `packages/learning-core/src/learning-cycle.test.ts`; the file now contains 76 authored test cases covering the new invariants and command/event contracts.
- Added `docs/architecture/learning-cycle-integrity.md` describing the domain-layer guarantees and the transactional persistence requirements that remain outside these helpers.

### Acceptance status and limits

- **25/25 task scopes have implementation/test/documentation foundations recorded; this is not 25 accepted or verified tasks.** No local test runner is available in this connected workflow, so the 76 test cases are authored but not executed.
- The command and event helpers do not authenticate owners, persist state, enforce database uniqueness, provide transactions/distributed locks, or atomically write an outbox. These remain mandatory API/repository work.
- No database migration, API route, scheduler, queue consumer, provider activation, secret change, deployment, PR merge or CI bypass was performed.
- A successful CI run and independent review are still required before acceptance.
## Batch 12 — Tasks 351–375: Learning Cycle transactional repository boundary

351. Define a framework-neutral transactional Learning Cycle repository port.
352. Require owner-scoped aggregate reads under a transaction/lock.
353. Add persisted event lookup before executing a command.
354. Build a stable command fingerprint including expected version and timestamp.
355. Reject reuse of an event ID for a different command fingerprint.
356. Bind command execution to the authenticated owner supplied by the server.
357. Reject stale aggregate versions before invoking domain transition logic.
358. Validate lifecycle and command preconditions before transition execution.
359. Validate transition result aggregate identity and ownership.
360. Require exactly one aggregate-version increment per accepted command.
361. Validate persisted event owner, cycle and command identity.
362. Validate event type and objective identity against the command.
363. Canonicalize and validate event timestamps against the command.
364. Define an expected-version compare-and-swap aggregate write contract.
365. Append the domain event in the same transaction as the aggregate update.
366. Insert an idempotent outbox record in the same transaction.
367. Require rollback when event or outbox persistence fails.
368. Return exact duplicate commands as replays without rerunning domain logic.
369. Reject corrupted persisted event data during replay.
370. Bind outbox delivery identity to owner, cycle and event.
371. Return defensive aggregate copies from command execution.
372. Define a bounded owner-scoped event-history page request.
373. Validate keyset pagination cursors and limits.
374. Document SQL uniqueness, row-lock/CAS, RLS and at-least-once outbox delivery requirements.
375. Record the remaining real-adapter, database and concurrency integration acceptance work.

### Implementation evidence

- Added `packages/learning-core/src/learning-cycle-store.ts` with a transaction/unit-of-work repository port, command fingerprinting, owner-scoped command orchestration, optimistic-version/lifecycle checks, transition-result validation, event append and outbox insertion contracts, exact replay short-circuiting, corrupted-event rejection and bounded event-page request validation.
- The orchestration validates that aggregate, event and outbox writes occur through one repository transaction. Event/outbox persistence failures throw so a conforming adapter must roll back all writes.
- Added `packages/learning-core/src/learning-cycle-store.test.ts` with 26 authored tests using an in-memory transactional fake, including replay, owner mismatch, stale version, CAS failure, event/outbox rollback, malformed command and cursor cases.
- Exported the store contracts from `packages/learning-core/src/index.ts` and added `docs/architecture/learning-cycle-store-adapter.md` with the required database transaction sequence and constraints.

### Acceptance status and limits

- **25/25 task scopes have implementation/test/documentation foundations recorded; they are not 25 accepted or database-verified tasks.** The 26 test cases are authored but have not been executed in this connected workflow.
- No concrete Neon adapter, SQL migration, database unique constraint, RLS policy, API route, outbox dispatcher or queue consumer is included. The repository interface documents requirements; it does not itself make an arbitrary adapter transactional.
- The in-memory fake verifies orchestration and rollback expectations only. It does not prove database isolation, concurrent duplicate behavior or production security.
- Latest Mantu CI run `47655491105` for this batch completed as failure, but its job returned `steps: null`, the step endpoint returned an empty list, and the log artifact returned `BlobNotFound`. This is insufficient evidence to identify a code failure or a successful test run; runner/diagnostic recovery is still required.
- No migration, provider activation, secret change, deployment, PR merge or CI bypass was performed. A successful CI run, real database integration tests and independent review remain required.

## Batch 15 — Tasks 426–450: Learning Cycle consumer idempotency

426. Define a bounded queue-consumer envelope for Learning Cycle events.
427. Validate owner UUIDs and cycle/event slug identifiers before database access.
428. Validate the event vocabulary and aggregate-version lower bound.
429. Bind event owner, cycle, event ID, type and timestamp to the envelope.
430. Reject malformed JSON and non-object payloads deterministically.
431. Require an explicit consumer namespace for deduplication.
432. Add a durable receipt schema unique by consumer and idempotency key.
433. Bind each receipt to the original owner/cycle/event foreign key.
434. Persist the event payload and aggregate version in the receipt.
435. Detect idempotency-key reuse with changed identity or payload.
436. Insert the receipt and invoke the side-effect callback in one transaction.
437. Roll back the receipt when the side effect fails.
438. Acknowledge queue delivery only after successful transaction commit.
439. Acknowledge exact duplicate deliveries without reapplying side effects.
440. Retry transient database and side-effect failures with a bounded delay.
441. Route malformed messages to an injected dead-letter queue before acknowledgement.
442. Retry poison messages when DLQ delivery is unavailable or fails.
443. Keep untrusted malformed message bodies out of DLQ metadata.
444. Validate consumer names and reject unsafe namespaces before DB access.
445. Keep independent consumer receipt namespaces.
446. Document that callback side effects must use the supplied transaction client.
447. Document transactional outbox requirements for external side effects.
448. Document Neon Pool/runtime incompatibility with the current stateless HTTP database helper.
449. Add focused tests for duplicates, rollback, identity mismatch, DLQ and retry behavior.
450. Record the remaining runtime wiring, migrations and real concurrency acceptance gates.

### Implementation evidence

- Added `apps/api/src/learning-cycle-consumer.ts` with strict envelope validation, consumer-specific receipt insertion, exact-payload duplicate detection, transactional side-effect callback, post-commit acknowledgement, bounded retry behavior and fail-closed DLQ handling.
- Added `apps/api/src/learning-cycle-consumer.test.ts` with 10 authored tests covering commit-before-ack, duplicate suppression, idempotency conflicts, rollback, malformed payloads, DLQ success/failure, identity binding and consumer namespace validation.
- Added draft migration `packages/learning-core/migrations/010_learning_cycle_consumer_receipts.sql`, which creates durable per-consumer receipts linked to the source Learning Cycle event.
- Added `docs/architecture/learning-cycle-consumer.md` documenting the at-least-once delivery contract, transaction boundary and safe rollout.
- The handler is intentionally injected and is not wired to a Cloudflare Queue binding or live Neon Pool. The current `@mantu/db` package uses stateless Neon HTTP SQL; no transaction-capable Pool runtime or WebSocket compatibility has been established.

### Acceptance status and limits

- **25/25 task scopes have implementation/test/documentation foundations recorded; they are not accepted or verified tasks.** Tests are authored but have not been executed in this connected workflow.
- Migration 010 is unapplied and depends on unapplied migration 009. No database schema, queue consumer, DLQ binding, provider, secret, deployment or production setting was changed.
- Mock tests do not establish Postgres isolation, real concurrent deduplication, Neon Pool support in Workers or Cloudflare Queue delivery semantics. A real isolated Neon integration test and independent review remain required.


## Batch 16 — Tasks 451–475: Publisher-compatible consumer integrity

451. Compare the queue consumer envelope against the actual Learning Core publisher.
452. Enforce the exact stable `cycle-event:<owner>:<cycle>:<event>` idempotency-key format.
453. Normalize owner UUID and slug identity casing consistently for key validation.
454. Reject unknown fields in the queue envelope.
455. Reject unknown fields in the embedded domain event.
456. Enforce objective identifiers for objective lifecycle event types.
457. Reject objective identifiers on non-objective event types.
458. Require canonical ISO-8601 event timestamps.
459. Bound raw queue payload bytes before JSON parsing.
460. Bound normalized serialized message size before database access.
461. Keep all envelope validation ahead of acquiring a database connection.
462. Retry safely when the transaction pool cannot acquire a client.
463. Add regression coverage for publisher-key compatibility and mismatch.
464. Add regression coverage for unknown envelope fields.
465. Add regression coverage for objective-event shape.
466. Add regression coverage for non-canonical timestamps.
467. Add regression coverage for oversized raw JSON bodies.
468. Add regression coverage for database connection acquisition failure.
469. Add a SQL constraint matching the Learning Core idempotency-key algorithm.
470. Add SQL constraints binding objective event payload shape to event type.
471. Make consumer receipts append-only for the application role.
472. Keep receipt writes limited to select/insert privileges.
473. Document the corrected publisher/consumer contract and prior fixture mismatch.
474. Review consumer message fields against the domain event union.
475. Record that real Postgres, Pool runtime and concurrency validation remain acceptance gates.

### Implementation evidence

- Hardened `apps/api/src/learning-cycle-consumer.ts` to compare against the exact `cycleEventIdempotencyKey` emitted by Learning Core, reject unknown envelope/event fields, validate objective-event shape, require canonical ISO timestamps, bound raw and normalized payload sizes to 16 KiB, and retry when Pool connection acquisition fails.
- Updated `apps/api/src/learning-cycle-consumer.test.ts` to use the real publisher key and added regression cases for wrong keys, unknown fields, objective-event shape, timestamp canonicalization, oversized raw payloads and connection acquisition failure. The file now contains 16 authored test cases.
- Tightened draft migration `010_learning_cycle_consumer_receipts.sql` with publisher-key and objective-event SQL checks, and revoked update/delete privileges to keep receipt records append-only.
- Updated `docs/architecture/learning-cycle-consumer.md` with the actual publisher contract and validation boundary.

### Acceptance status and limits

- **25/25 task scopes have implementation/test/documentation foundations recorded; they are not accepted or verified tasks.** Tests have not been executed in this connected workflow.
- The migration remains unapplied. The handler remains dependency-injected and is not connected to a real Neon Pool or Cloudflare Queue consumer.
- SQL checks and mocks do not prove database concurrency, Neon Pool support in the Worker runtime, or queue acknowledgement semantics. A real isolated Neon integration run, concurrency tests and successful CI remain required.


## Batch 17 — Tasks 501–525: Learning Cycle delivery integrity and bug fixes

501. Repair the malformed draft consumer-receipt migration as one complete SQL definition.
502. Recheck migration 010's event foreign key against migration 009's composite event primary key.
503. Enforce the canonical Learning Core idempotency-key formula in the receipt schema.
504. Enforce fail-closed objective-event payload constraints in SQL.
505. Keep consumer receipts append-only for the application role.
506. Verify the queue envelope against the committed outbox row before receipt insertion.
507. Verify the exact committed source event JSONB payload, not just event identifiers.
508. Bind source verification to owner, cycle, event, type and aggregate version.
509. Bind source verification to the persisted event timestamp.
510. Lock the outbox source row during consumer receipt processing.
511. Roll back and dead-letter deterministic source-event mismatches.
512. Retry source mismatch delivery when the DLQ is unavailable.
513. Route idempotency-key reuse with a different payload to the DLQ.
514. Retry deterministic conflict handling when the DLQ is unavailable.
515. Preserve retry behavior for transient database failures.
516. Validate outbox event owner/cycle/event identity against the claimed row.
517. Validate the publisher idempotency key before queue send.
518. Validate event type and objective identifier shape before queue send.
519. Validate event time against the persisted outbox time.
520. Dead-letter corrupt outbox records without publishing them.
521. Accept native JavaScript Date values returned by PostgreSQL timestamp parsers.
522. Reject invalid native Date values before queue send.
523. Align the outbox test fixture with Learning Core's real idempotency-key format.
524. Add regression coverage for source mismatch, conflict DLQ, timestamp Date parsing and poisoned outbox rows.
525. Record remaining runtime, real database concurrency and CI acceptance gates.

### Implementation evidence

- Rewrote `packages/learning-core/migrations/010_learning_cycle_consumer_receipts.sql` after review exposed a malformed duplicated SQL fragment. The replacement is a complete single table definition with the source-event FK, canonical idempotency key, event-shape checks, owner index and append-only application grants.
- Hardened `apps/api/src/learning-cycle-consumer.ts` to lock and verify the exact committed outbox/source-event record (including owner/cycle/event/type/version/time and JSONB payload) before creating a receipt or applying a side effect.
- Deterministic source-event and idempotency conflicts now roll back and go to the DLQ; failure to deliver to the DLQ retries without acknowledging.
- Hardened `apps/api/src/learning-cycle-outbox.ts` to validate each claimed event against its durable row and the publisher's canonical idempotency key. It now accepts valid native `Date` values as well as timestamp strings from Postgres drivers.
- Updated consumer tests to 19 authored cases and outbox tests to 16 authored cases, including source authenticity, conflict/DLQ behavior, corrupt event rows and native Date timestamps.
- Updated the consumer architecture documentation with the corrected source-of-truth and timestamp contracts.

### Acceptance status and limits

- **25/25 task scopes have implementation/test/documentation foundations recorded; they are not accepted or verified tasks.** Tests have not been executed in this connected workflow.
- Migration 010 remains draft/unapplied and depends on draft migration 009. The queue publisher and consumer are still not wired to a live Worker runtime or transaction-capable Neon Pool.
- Mock tests do not prove Postgres row-lock behavior, transaction isolation, concurrent redelivery, Cloudflare Queue acknowledgement semantics or Worker Pool compatibility. Isolated Neon integration/concurrency tests and successful CI are still required.


## Batch 18 — Tasks 526–550: shared transaction boundary and persistence integrity

526. Define one shared transaction-capable SQL Pool/client contract for Learning Cycle persistence.
527. Reject missing or malformed Pool objects before database work.
528. Normalize Pool connection-acquisition errors without leaking driver messages.
529. Validate acquired client query/release methods and safely release malformed clients.
530. Ensure release errors cannot mask transaction outcomes or original failures.
531. Add a single-client transaction helper for BEGIN/isolation/work/COMMIT.
532. Attempt rollback after callback or commit errors while preserving the original failure.
533. Document uncertain commit outcomes and require idempotent retries.
534. Refactor the Neon aggregate repository to use the shared transaction boundary.
535. Refactor outbox dispatch to use the shared checked Pool/client boundary.
536. Refactor consumer receipt processing to use the shared checked Pool/client boundary.
537. Validate persisted aggregate records with Learning Core's full aggregate validator.
538. Validate persisted event identity, vocabulary and allowed JSON fields.
539. Require canonical ISO event timestamps and objective identifiers for objective events.
540. Bound and validate stored command fingerprints.
541. Enforce Learning Core's exact event idempotency key before outbox insertion.
542. Reject malformed aggregate, event and outbox write records with stable errors.
543. Validate event pagination inputs before connecting.
544. Require canonical event-page cursors.
545. Validate every persisted event returned by history pagination.
546. Align the outbox retry-cap constant with the documented 1,280-second maximum.
547. Preserve bounded source envelopes in consumer DLQ records for diagnosis.
548. Omit oversized/unserializable DLQ source payloads safely.
549. Harden migration 009's aggregate-version, event-shape, attempt-count and idempotency constraints.
550. Add a database trigger to bind outbox identity/type/time/key to its source event and document remaining runtime acceptance gates.

### Implementation evidence

- Added `apps/api/src/learning-cycle-pool.ts` and 12 focused tests. The shared boundary validates Pool/client shape, normalizes acquisition errors, safely releases, and provides one-client transaction handling with rollback attempts.
- Refactored `learning-cycle-neon-store.ts`, `learning-cycle-outbox.ts` and `learning-cycle-consumer.ts` to use the shared Pool boundary.
- Hardened persisted aggregate/event reads, strict event shape and timestamp validation, command fingerprint bounds, objective event requirements, outbox key formula, page cursor validation and malformed write input handling.
- Corrected the outbox retry constant to the effective documented cap of 1,280 seconds.
- Consumer DLQ records now include the original envelope only when bounded to 16 KiB; oversized payloads are omitted. Regression tests cover both paths.
- Expanded authored regression suites to 23 Neon store tests, 18 outbox tests and 21 consumer tests, in addition to 12 shared Pool tests. These are authored counts only; no successful execution evidence is available yet.
- Hardened the unapplied draft migration 009 with a safe JSON version comparison, event key/objective/timestamp checks, bounded delivery attempts, exact idempotency formula and source-event outbox trigger.

### Acceptance status and limits

- **25/25 task scopes have implementation/test/documentation foundations recorded; none are marked accepted from this batch.** Tests have not been executed in this connected workflow.
- This does not add a Worker-compatible Neon Pool factory. `@mantu/db` still exposes stateless Neon HTTP SQL; no Pool WebSocket transport or Worker runtime compatibility has been verified.
- Migration 009 remains draft/unapplied; migration 010 remains draft/unapplied. No real Postgres transaction, trigger, concurrency, queue redelivery or end-to-end integration tests have run.
- No API route, Worker queue consumer, scheduler, secret, migration application, deployment or PR merge was enabled.


## Batch 19 — Tasks 551–575: Worker pool capability probe and fail-closed activation

551. Define a read-only capability probe for the Learning Cycle transaction pool.
552. Validate that the supplied Pool exposes a connection acquisition function.
553. Normalize connection acquisition failures without exposing driver details.
554. Verify that a checked-out client can begin a database transaction.
555. Verify the active transaction isolation level is read committed.
556. Read and validate the PostgreSQL server version without querying application data.
557. Require PostgreSQL 10 or later for the advisory-lock hash function contract.
558. Verify transaction-scoped advisory-lock availability.
559. Always attempt rollback after a successfully started probe transaction.
560. Treat rollback failure as an unavailable Pool capability.
561. Release the checked-out client regardless of probe outcome.
562. Return only a bounded, secret-free readiness reason.
563. Prove the probe does not query or mutate Learning Cycle application tables.
564. Add tests for successful capability detection and client release.
565. Add tests for missing Pool, connection failure and transaction-begin failure.
566. Add tests for unsupported isolation and malformed/old server versions.
567. Add tests for unavailable advisory locks and failed rollback.
568. Define a separate activation gate rather than equating Pool capability with runtime readiness.
569. Require explicit verification that migration 009 is applied to the intended isolated database.
570. Require explicit verification that migration 010 is applied after migration 009.
571. Require a real queue binding and a wired consumer before activation.
572. Require a verified non-production Worker deployment and configured database secret.
573. Require successful end-to-end publish, source verification, receipt, side effect and acknowledgement evidence.
574. Document Worker-compatible driver selection, session pinning, connection limits and real Neon concurrency tests.
575. Keep all Learning Cycle runtime activation blocked until every prerequisite is independently verified.

### Implementation evidence

- Added `apps/api/src/learning-cycle-pool-probe.ts`: a read-only transaction capability probe that checks read-committed isolation, PostgreSQL version 10+, transaction advisory locks, rollback and client release. It does not touch application tables and emits only bounded failure reasons.
- Added `apps/api/src/learning-cycle-pool-probe.test.ts` with 15 authored test cases for success, malformed Pool, connection/begin failures, isolation/version rejection, advisory-lock failure, rollback failure, release behavior and no application-table access.
- Added `apps/api/src/learning-cycle-runtime-gate.ts`: a pure fail-closed activation checklist requiring the Pool probe, both migrations, queue binding, wired consumer, verified non-production deployment, configured database secret and end-to-end delivery evidence.
- Added `apps/api/src/learning-cycle-runtime-gate.test.ts` with 16 authored test cases for every blocker, all-prerequisite success, deterministic blocker ordering, defensive behavior and secret-free output.
- Added `docs/architecture/learning-cycle-worker-runtime-gate.md` documenting the difference between a compatible TypeScript interface and a real Worker-compatible database driver, the required session/concurrency checks, and activation prerequisites.

### Acceptance status and limits

- **25/25 task scopes have implementation/test/documentation foundations recorded; none are accepted or runtime-verified.** The 32 probe/gate test cases are authored only and have not been executed in this connected workflow.
- The probe and activation gate are not wired into `/ready`, queue handlers or cron triggers. No database driver was selected or added, and no real Cloudflare Worker Pool was instantiated.
- Migrations 009 and 010 remain unapplied. No real Neon concurrency, Postgres trigger, queue delivery or end-to-end test was run.
- The activation gate is advisory code until a trusted deployment process supplies independently verified prerequisite values. No feature flag was enabled, secret changed, migration applied, deployment performed or PR merged.


## Batch 20 — Tasks 576–600: Hyperdrive driver adapter and asynchronous connection lifecycle

576. Extend the shared SQL client contract to support asynchronous release.
577. Await client release in the shared single-client helper.
578. Await client release after transaction completion and rollback.
579. Await cleanup when a malformed Pool client is acquired.
580. Normalize synchronous and asynchronous release failures without masking work results.
581. Define a typed Hyperdrive binding contract containing only its connection string.
582. Define an injected native-driver client factory to keep Worker-specific dependencies at the boundary.
583. Reject missing/blank Hyperdrive bindings before creating a driver client.
584. Reject missing or malformed driver factories before connecting.
585. Create and connect one logical driver client per Pool checkout.
586. Normalize driver connection errors without exposing connection strings or credentials.
587. Attempt to close a driver client when connection setup fails.
588. Pin every transaction statement to the same checked-out logical driver client.
589. Forward parameterized SQL and values without interpolation or rewriting.
590. Validate driver query result row and row-count shape.
591. Reject queries after a logical client has been released.
592. Make logical client release idempotent.
593. Await the driver's asynchronous end/close operation.
594. Keep concurrent logical clients isolated from one another's transaction state.
595. Preserve rollback behavior and original transaction errors through the Hyperdrive adapter.
596. Ensure a driver close failure does not turn a committed database transaction into a false failure.
597. Record the Cloudflare-recommended Hyperdrive path for Neon in architecture documentation.
598. Record the documented minimum pg version and Worker Node compatibility requirements.
599. Avoid adding an unverified Hyperdrive resource ID, database credential or production binding.
600. Add adapter and async-cleanup regression coverage; keep live runtime acceptance explicitly separate.

### Implementation evidence

- Updated `apps/api/src/learning-cycle-pool.ts` so `release()` may be asynchronous and all shared cleanup paths await it. Malformed client cleanup is also awaited.
- Updated the Neon repository, outbox dispatcher, queue consumer and Pool capability probe to await client release on every path.
- Added `apps/api/src/learning-cycle-hyperdrive-pool.ts`, an injected Hyperdrive-to-Pool adapter. It creates one logical driver client per checkout, pins all queries to that client, validates query results, rejects post-release use, awaits `end()`, and attempts cleanup after connection failure.
- Added 12 authored Hyperdrive adapter tests and expanded the shared Pool tests to 14 authored cases, including async cleanup, failure redaction, transaction pinning, concurrent logical-client isolation and idempotent release.
- Added `docs/architecture/learning-cycle-hyperdrive-adapter.md` with the official Cloudflare Hyperdrive/Neon decision and a safe rollout checklist. Cloudflare currently recommends Hyperdrive for Neon Worker connections and recommends node-postgres with a minimum pg@8.16.3; the adapter remains driver-injected and does not bundle or instantiate pg.

### Acceptance status and limits

- **25/25 task scopes have implementation/test/documentation foundations recorded; none are accepted or runtime-verified.** The 26 adapter/Pool tests are authored only and have not been executed in this connected workflow.
- The adapter is not wired into the Worker entrypoint. No pg dependency, Hyperdrive binding ID, Neon Hyperdrive role, connection string, secret or Cloudflare resource was added.
- The current Wrangler config remains unchanged. The real driver factory, non-production Hyperdrive resource, Worker deployment, database migrations and isolated Neon concurrency/end-to-end tests remain gated.
- No production flag, migration, secret, deployment or PR merge was changed.


## Batch 21 — Tasks 601–625: Hyperdrive client lifecycle and query serialization

601. Audit the injected Hyperdrive adapter for concurrent query/release races.
602. Define a per-client operation queue to serialize driver protocol calls.
603. Reject new queries immediately when logical-client release begins.
604. Allow an already-running query to settle before closing the driver.
605. Reject queued-but-not-started queries after release begins.
606. Make concurrent release calls share one close operation.
607. Keep a failed close idempotent and avoid unsafe implicit close retries.
608. Ensure a failed query does not poison subsequent queued operations.
609. Validate SQL input as non-empty text.
610. Bound SQL statement length to 64 KiB.
611. Bound parameter arrays to 1,000 values.
612. Preserve parameterized query forwarding without interpolation.
613. Validate result rows as an array.
614. Validate rowCount as null or a non-negative safe integer.
615. Normalize driver factory exceptions without leaking connection details.
616. Preserve one checked-out driver client for all transaction statements.
617. Keep release failure containment at the shared Pool boundary.
618. Test concurrent query serialization on one logical client.
619. Test release during an active query.
620. Test rejection of queued queries after release starts.
621. Test concurrent release deduplication.
622. Test invalid SQL and excessive parameter bounds.
623. Test malformed row counts and query-failure recovery.
624. Document uncertain close/commit semantics and runtime acceptance requirements.
625. Keep actual driver selection, binding setup, migrations and deployment separately gated.

### Implementation evidence

- Hardened `apps/api/src/learning-cycle-hyperdrive-pool.ts` with a per-client serialized operation queue. Release closes query admission immediately, waits for active work, rejects queued work, and shares one driver close promise across callers.
- Added bounds for SQL text (64 KiB) and parameter count (1,000), plus strict query-result row-count validation.
- Added regression coverage for serialization, release/query races, concurrent release, invalid SQL bounds, malformed row counts, factory error redaction and recovery after a query failure.
- Added `docs/architecture/learning-cycle-hyperdrive-lifecycle.md` describing lifecycle rules, uncertain outcomes and real-runtime acceptance requirements.

### Acceptance status and limits

- **25/25 task scopes have implementation/test/documentation foundations recorded; none are accepted or runtime-verified.** The tests are authored only; they have not been executed in this connected workflow.
- The adapter still uses an injected fakeable driver factory. No pg dependency, actual Hyperdrive resource, connection string, secret, Worker binding, database migration, runtime activation or deployment was added.
- Unit tests cannot prove real node-postgres/Workers compatibility, Hyperdrive session pinning, Postgres concurrency, connection limits or end-to-end queue delivery. These require a non-production deployed integration and independent review.


## Batch 22 — Tasks 626–650: pool readiness and Hyperdrive binding validation

626. Audit the Postgres capability probe's failure classification and cleanup guarantees.
627. Distinguish transaction-begin failures from later capability-query failures.
628. Report transaction-isolation inspection failures with a stable reason.
629. Report server-version inspection failures with a stable reason.
630. Keep unsupported server versions distinct from query failures.
631. Preserve advisory-lock failure as an independent readiness blocker.
632. Preserve rollback failure as a readiness blocker.
633. Treat checked-out client release failure as a readiness blocker.
634. Ensure the probe attempts rollback after every successful BEGIN, including later query failures.
635. Keep probe output bounded and free of driver/credential messages.
636. Test client-release failure as a fail-closed result.
637. Test isolation-query failure classification and rollback.
638. Test server-version-query failure classification and rollback.
639. Test that a failed BEGIN prevents subsequent capability SQL.
640. Require a safe-integer Postgres server version in the runtime gate.
641. Require the documented minimum server version in the runtime gate.
642. Require read-committed isolation evidence in the runtime gate.
643. Require rollback and advisory-lock evidence together before readiness.
644. Preserve strict literal-boolean checks for independent prerequisites.
645. Test malformed, fractional, unsafe and unsupported version values.
646. Validate Hyperdrive connection URL protocol before creating a driver.
647. Require a hostname and non-empty database path.
648. Reject URL fragments, whitespace and control characters.
649. Bound Hyperdrive connection strings to 4 KiB while permitting query options.
650. Document probe, activation-gate and binding-validation limits.

### Implementation evidence

- Hardened `apps/api/src/learning-cycle-pool-probe.ts` to distinguish begin, isolation, version, advisory-lock, rollback and release failures. It now reports unavailable if client release fails, rather than claiming readiness after failed cleanup.
- Tightened `apps/api/src/learning-cycle-runtime-gate.ts` so a ready probe must include a supported safe-integer server version, read-committed isolation, advisory-lock confirmation and rollback confirmation. Existing prerequisite flags remain literal-true checks.
- Hardened `apps/api/src/learning-cycle-hyperdrive-pool.ts` to validate postgres/postgresql connection URLs, hostname, database path, fragment/control/whitespace rejection and a 4 KiB bound before invoking the injected driver factory.
- Added focused regression tests for probe diagnostics/cleanup, malformed readiness evidence and valid/invalid Hyperdrive connection strings.
- Added `docs/architecture/learning-cycle-pool-readiness-hardening.md`.

### Acceptance status and limits

- **25/25 task scopes have implementation/test/documentation foundations recorded; none are accepted or runtime-verified.** Tests are authored only and have not been executed here.
- The driver remains injected. No pg dependency, real Hyperdrive binding, secret, migration, feature activation or deployment was added.
- Real Worker/Hyperdrive compatibility, Neon concurrency and end-to-end queue delivery remain unverified and require non-production integration plus independent review.
