# Phase 2 — Master Brain and Agent Runtime

**Acceptance target: 100% of the Phase 2 completion gates below. Do not begin Phase 3 until every required gate has executable evidence.** This phase delivers the reusable Master Brain planning and bounded multi-agent runtime. It does not include the five upstream repositories' full runtime integrations; those remain a later integration package unless a narrowly scoped primitive is required here.

## Scope

1. Task understanding and complexity assessment; answer simple requests directly.
2. Adaptive planning depth and deterministic task decomposition.
3. Dependency-aware workflow validation, scheduling, parallelism and priority.
4. Agent manifests, registry, capability matching, availability and concurrency.
5. Specialist assignment and explicit agent-to-agent handoff contracts.
6. Deny-by-default tool authorization, risk ceilings and owner approval for high/critical actions.
7. Run/task/trace identity, deadlines, budgets, cancellation and bounded context.
8. Durable task lifecycle, progress, idempotency, retries, recovery and dead-letter behavior.
9. Reviewer handoff, evidence-based review, unresolved concerns and final aggregation.
10. API/UI integration sufficient to submit work, observe progress, approve gated actions and inspect results.
11. Security, owner isolation, observability, documentation and automated regression tests.

## User decisions to preserve

- The Master Brain chooses one or multiple agents dynamically according to task complexity.
- Planning depth adapts to task complexity.
- Agents may hand off work directly when a typed, authorized handoff is valid.
- The Master and an independent Reviewer validate aggregated results.
- Failures trigger a bounded retry, fallback or replanning decision.
- Work is split into small, verifiable tasks.
- The Master selects the provider/model; agents may suggest alternatives but cannot override policy.
- Shared tools and agent-specific skills are both supported.
- Safe actions may proceed automatically; sensitive, destructive, public, financial or otherwise high-impact actions require owner approval.
- The Platform must remain independent of Learning Master availability.

## Completion gates

### Gate A — Core logic
- [ ] Deterministic plan validation, cycle detection and dependency ordering.
- [ ] Complexity assessment and adaptive planning policy with Bengali/English coverage.
- [ ] Agent registry, manifest validation, capability matching and deterministic assignment.
- [ ] Typed handoff envelope, expiry, size limits and idempotency.
- [ ] Deny-by-default tool permissions and explicit approval gates.
- [ ] Execution context, trace propagation, deadline, budget and cancellation contracts.

### Gate B — Durable runtime
- [ ] Owner-scoped persistence for runs, tasks, agent manifests and permission policies.
- [ ] Queue-backed dispatch and lease-fenced task claims/completion.
- [ ] Concurrency limits, fairness, duplicate suppression and recovery.
- [ ] Structured progress and redacted operational errors.
- [ ] Bounded retry/fallback/replan policy and DLQ inspection/recovery.

### Gate C — Review and product integration
- [ ] Reviewer receives task output plus verifiable evidence, not hidden chain-of-thought.
- [ ] Reviewer can reject, request revision or approve with unresolved concerns recorded.
- [ ] Final synthesis cites task outputs and clearly distinguishes verified from unverified claims.
- [ ] Authenticated API and workspace UI expose run status, task graph, progress and approvals.
- [ ] User can cancel a run and safely resume recoverable work.

### Gate D — Verification and release readiness
- [ ] Unit tests for normal, boundary, malformed, concurrency, retry and authorization cases.
- [ ] API integration tests for owner isolation and queue lifecycle.
- [ ] End-to-end workflow test: prompt → plan → task dispatch → specialist handoff → review → persisted final response.
- [ ] Typecheck, build and repository CI evidence recorded.
- [ ] Staging validation only; no production deployment or PR merge without explicit owner approval.

## Existing implementation to reuse (not automatically counted complete)

- `packages/orchestrator/src/index.ts`: workflow plan validation, topological ordering, ready-task scheduling, task complexity assessment, Master Brain prompt, specialist categories and engineering task lifecycle primitives.
- `packages/orchestrator/src/agents.ts`: manifest validation, in-memory registry, capability/tool matching, risk-based tool authorization, bounded handoffs, assignment, execution context, deadline/cancellation, failure classification and progress events.
- `apps/api/src`: durable engineering run/task, dispatcher, consumer, dependency propagation, patch policy and GitHub adapter foundations.

These are implementation foundations. Phase 2 is not accepted until service wiring, durable owner-scoped runtime integration, reviewer path, authenticated product integration and required validation evidence are complete.

## Explicitly deferred

- Full runtime adoption of Orca, T3 Code, Superpowers, Anthropic Skills and Plannotator.
- Learning Master autonomous learning and publication.
- Broad connector catalogue and advanced voice/media workflows.
- Production deployment, paid-provider activation and production schema changes.

## Implementation progress (2026-12-08)

Implemented on the Phase 2 branch, pending CI execution and staging acceptance:

- Shared task profiling is isolated in `task-profile.ts`; deterministic workflow graph creation is implemented in `planner.ts`.
- The authenticated `POST /tasks` path uses the shared planner rather than constructing a second, duplicated plan shape.
- English/Bengali planner tests cover direct simple execution, complex specialist fan-out, reviewer dependency, and malformed prompt boundaries.
- Owner-scoped workflow cancellation is available through `POST /workflows/:id/cancel`; pending tasks are cancelled, terminal tasks are preserved, and the action is audited in the same SQL statement.
- The web workspace exposes a confirmation-gated Cancel action.
- CI now has a blocking Phase 2 regression command.

Additional implementation completed after the initial progress entry:

- Durable approval persistence now has an action digest, owner-scoped idempotency key, expiry, dispatch tracking, and audit fields.
- The approval service pauses a running task in `waiting_approval`; an owner decision atomically approves/rejects it, transitions the task, and records an audit event.
- Approved task queue delivery is retried by the scheduled recovery pass when the initial send is missing or ambiguous. Expired requests fail the suspended task and stop the affected workflow.
- Authenticated API routes and a workspace approval panel support owner review and decisions.
- Persistent owner-specific agent manifests and deny-by-default tool policies can be registered/updated. Task planning prefers the owner's enabled role override over the global default, and the configured agent system prompt is applied during execution.
- Staging Neon now has migrations `0002_workflow_approvals.sql` and `0003_agent_registry_owner_unique.sql` applied. Approval create/decision/expiry SQL shapes were checked with non-executing query plans.

Workflow progress/evidence implementation added:

- Versioned migration `0004_workflow_events.sql` creates an append-only, owner-scoped event table with task/workflow indexes and idempotency keys.
- Workflow creation, queueing, task start, workflow start, specialist completion, Master Brain completion, reviewer completion, retry, approval wait/decision/expiry, cancellation, and dead-letter failure are recorded as bounded events.
- Authenticated `GET /workflows/:id/events` checks workflow ownership before returning a bounded chronological event window.
- The workspace now displays the recent workflow event timeline and can refresh it.
- Staging Neon migration `0004_workflow_events.sql` is applied; schema/index presence and a non-executing event-insert query plan were verified.

Execution controls and lease recovery implementation added:

- Versioned migration `0005_workflow_execution_leases.sql` adds workflow deadlines, adaptive token ceilings, retry limits, task lease tokens/expiry, and per-task token counters.
- New workflows receive complexity-based limits: low (10 minutes / 10k tokens), medium (20 minutes / 20k tokens), high (30 minutes / 40k tokens), with a maximum of three attempts per task.
- Queue claims issue database lease tokens; task/reviewer completion and retry writes are fenced by the token and live lease.
- Token usage is recorded after specialist, Master Brain, and Reviewer model calls. Concurrent calls update the workflow budget atomically; budget/deadline exhaustion fails the workflow and cancels remaining work.
- Scheduled recovery requeues expired running/reviewing leases within the retry/deadline/budget ceiling; exhausted runs fail with audit and event records. Approved-but-undispatched tasks are retried separately.
- Workflow list API and workspace now expose token usage, deadline, and waiting-for-approval state.
- Staging Neon migration `0005_workflow_execution_leases.sql` is applied. Non-executing EXPLAIN plans were checked for token accounting and expired-lease recovery.

Typed agent-to-agent handoff implementation added:

- Versioned migration `0006_workflow_handoffs.sql` stores owner-scoped handoff envelopes, immutable payload digests, idempotency keys, expiry, target/source queue delivery state, and result.
- A handoff can be created only from a live source task lease to an enabled, owner/global target agent with available concurrency capacity. Self-handoffs, reviewer/master targets, invalid payloads, and overlong TTLs are rejected.
- The source task is suspended as `waiting_handoff`; a target specialist task is created and queued.
- On target completion, the handoff result is attached to the suspended source task and that source task is requeued with the result in its bounded context.
- Scheduled recovery retries pending target/source queue deliveries. Expired handoffs fail their source/target tasks and workflow; cancellation, deadline, token-budget, and retry exhaustion also close pending handoffs.
- Authenticated `POST /workflows/:id/handoffs` and web proxy are available. Staging migration `0006_workflow_handoffs.sql` is applied; create and completion SQL plans were checked without executing mutations.

Bounded model/tool execution is now wired into the platform Queue path for specialist, Master Brain, and Reviewer agents. The current allowlisted tools are owner-scoped memory search, approval-gated memory save, and approval-gated specialist handoff. Tool policy is checked before schema exposure and again at execution; tool-call rounds, payload sizes, context, and token accounting are bounded. No arbitrary GitHub, filesystem, deployment, financial, or public action is enabled. Those require separate reviewed adapters and explicit approval policies.

Not yet accepted as complete:

- GitHub Actions runs currently fail before any job step starts (`runner_id=0`, empty runner name, zero steps). This is an infrastructure failure; it is not evidence that tests pass.
- Tool-loop unit tests have been added to the Phase 2 suite, but they have not yet been executed against the repository build. Queue-level approval-resume, handoff-resume, and full prompt-to-final-response E2E tests still need execution evidence.
- The dedicated Engineering Queue consumer remains fail-closed and must not be enabled until its isolated runner trust boundary is completed.
- End-to-end staging verification remains outstanding.

No Phase 2 completion gate should be marked complete solely from implementation presence; require executable test and staging evidence.

## Working rule

Keep each subsystem modular and integration-ready. Aim for 80–95% robust Phase 2 readiness; record deferred polish and cross-phase integration explicitly rather than prematurely declaring 100%. Do not merge or deploy production without owner approval.


Tool execution integration added after the initial progress entry:

- `workflow-agent-loop.ts` runs a bounded model → tool → model cycle for specialist, Master Brain, and Reviewer agents.
- Each model response is charged against the active task lease and workflow token budget before any tool can pause or release that lease.
- Owner-approved `memory.save` resumes the queued task; the deterministic task/tool/arguments idempotency key lets the resumed model invocation complete the exact previously approved action without creating a second approval.
- `workflow.handoff` suspends the source task, dispatches the target specialist, and resumes the source with the handoff result through the existing durable handoff recovery path.
- Reviewer defaults remain read-only (`memory.search`); moderate-risk tools are not exposed unless an agent's validated policy explicitly allows them, and approval remains required.
- Added bounded-loop regression tests and included them, plus provider tool-calling tests, in `test:phase2`. Execution results are pending.


Agent tool loop and reviewer contract added:

- `workflow-agent-loop.ts` now wires a bounded model → tool → model cycle into the platform Queue consumer for specialist, Master Brain, and Reviewer agents.
- Tool schemas are exposed only after manifest/policy checks and every invocation is checked again. Reviewer agents are enforced read-only even if an owner manifest requests a moderate-risk tool.
- Safe memory search runs without approval. All moderate-risk catalog actions (`memory.save` and `workflow.handoff`) require owner approval, even when a custom policy omits an approval flag.
- Model token usage is recorded against the live task lease before executing tools, so a tool that pauses for approval or handoff cannot bypass budget accounting.
- Approval resume reruns the task against a deterministic task/tool/arguments key; the approved action can proceed without creating a duplicate approval or memory record.
- Reviewer output now has a bounded structured decision (`approved`, `revised`, `needs_attention`, or `unstructured`), final answer, concerns, and unverified claims. Specialist task references are retained in workflow result metadata and the workspace shows review outcomes, concerns, and unverified claims.
- Added unit tests for bounded tool-loop behavior, reviewer read-only policy, moderate-risk approval requirements, and structured reviewer parsing. The blocking Phase 2 test command includes these suites plus provider tool-calling tests.

Verification remains blocked, not passed:

- The latest GitHub Actions run for this branch failed before any job step started; both the test job and runner probe have no steps or runner allocation. This is hosted-runner provisioning evidence, not a test failure and not a passing test result.
- The tool loop and structured review have not yet been executed in staging. The required end-to-end approval-resume and handoff-resume flow remains unverified.


Provider tool-call compatibility hardening:

- Gemini `generateContent` tool turns preserve the original model message parts, including any provider thought signatures, and return function results in the documented user-role function-response turn. OpenAI-compatible requests strip Gemini-only provider metadata while retaining call IDs and typed tool results.
- Tool loops process all provider-returned parallel calls in original order (bounded by the router's eight-call ceiling), return matching tool results, and bound each result's context size.
- The model loop adds an explicit instruction that retrieved memories, tool outputs, and handoff payloads are untrusted reference data.
- Regression tests cover Gemini thought-signature round trips and OpenAI metadata isolation.

Implementation references reviewed (patterns only; no code copied): Google Cloud's Gemini function-calling guide; Google Cloud Tech's YouTube tool-calling loop walkthrough; OpenWOP and Conductor durable workflow patterns; MELRA's approval and execution-policy boundary.


Approval transparency:

- The owner approval API now returns the exact immutable action payload only within the authenticated owner's approval list. The workspace exposes it in an expandable review section before the owner approves or rejects.
- Rejected or expired approval results stop the tool loop immediately; they do not trigger another model turn that might continue the denied action.
- Memory-save validation rejects common API key, bearer, password, secret, token, GitHub, Slack, and JWT credential patterns.


Additional reliability and recovery hardening:

- Approval creation is fenced to the current unexpired task lease. Memory writes use an atomic owner/workflow/task lease check and lock the workflow/task rows before inserting, so a stale worker cannot save after losing its lease.
- Handoff idempotency is derived from task + tool + canonical arguments, not regenerated provider call IDs. Replayed pending handoffs re-suspend the source task; replayed completed handoffs return the stored result and continue the model loop instead of pausing forever.
- Every terminal workflow failure path now closes sibling pending approvals and clears active task leases: owner cancellation, approval rejection/expiry, handoff expiry, token/deadline exhaustion, and exhausted worker leases.
- A late owner decision first expires the exact overdue approval and fails the suspended workflow; it cannot leave an approval expired while its task remains stuck waiting.
- The Reviewer prompt explicitly requires the structured JSON contract (`decision`, `final_answer`, `concerns`, `unverified_claims`) and defines when to approve, revise, or request attention.
- Failed tasks are exposed through an owner-scoped dead-letter view/API. Owners can inspect bounded failure excerpts and retry eligible workflows at most twice, only while deadline and token budget remain and no denied/expired approvals or failed handoffs would be bypassed. A retry requeues the dependency graph, clears stale outputs, writes audit/event records, and dispatches ready tasks.
- New SQL shapes for approval expiry, approval creation, lease-fenced memory writes, handoff replay, and dead-letter retry were checked with non-mutating Neon EXPLAIN plans. Staging schema confirms the new approval payload and manual retry columns plus the failed-task index.

- Specialist concurrency is now reserved atomically against an agent row counter. A database trigger maintains active counts as tasks enter/leave queued, running, reviewing, approval-waiting, and handoff-waiting states; handoff task insertion uses a reservation flag to avoid double counting. Staging backfill was checked against live active-task counts (six agents, zero mismatches).
