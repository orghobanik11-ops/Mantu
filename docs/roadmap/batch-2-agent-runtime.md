# Batch 2 — Agent runtime, registry, handoffs and permissions (Tasks 051–100)

Status: batch scope. A task is complete only when code, acceptance criteria and available validation evidence are recorded. Do not count this list itself as implementation.

## Registry and manifests
051. Define a versioned agent manifest schema.
052. Validate stable agent identifiers and human-readable metadata.
053. Validate capability names against a closed vocabulary.
054. Validate and deduplicate per-agent tool grants.
055. Validate availability states and bounded concurrency.
056. Validate deterministic priority values.
057. Implement an in-memory registry with defensive copies.
058. Reject duplicate agent registration.
059. Support safe manifest replacement with existence checks.
060. Resolve agents by all required capabilities and tool grants.

## Assignment and scheduling
061. Exclude disabled and maintenance agents from assignment.
062. Support explicit agent exclusions for routing.
063. Sort eligible agents deterministically by priority and ID.
064. Define typed task-to-agent assignment requirements.
065. Enforce per-agent concurrency in the execution service.
066. Add queue-aware load metrics to assignment decisions.
067. Add fairness and starvation protection for queued work.
068. Add capability mismatch failure codes.
069. Add deterministic no-agent-available handling.
070. Add assignment decision audit records at the service boundary.

## Handoff contracts
071. Define a typed handoff envelope.
072. Validate run, task, source, target and idempotency identifiers.
073. Reject self-handoffs.
074. Add creation and expiry timestamps.
075. Enforce maximum handoff lifetime.
076. Reject future-created and expired envelopes.
077. Bound serialized handoff payload size.
078. Require plain-object payloads.
079. Preserve provenance and evidence references in handoff payloads.
080. Add idempotent handoff persistence at the database boundary.

## Tool permissions and approval
081. Define closed tool-risk levels.
082. Implement deny-by-default tool authorization.
083. Make explicit deny override allow.
084. Enforce maximum risk allowed by policy.
085. Require approval for high and critical risk.
086. Support per-tool approval requirements.
087. Keep model-generated tool requests separate from permission grants.
088. Add owner-scoped tool policy lookup.
089. Add policy versioning and audit metadata.
090. Add permission regression tests for escalation attempts.

## Runtime and lifecycle
091. Define typed agent execution input/output contracts.
092. Propagate run/task/trace IDs across agent calls.
093. Add deadline propagation and remaining-budget checks.
094. Add cooperative cancellation checks between tool calls.
095. Add bounded context assembly for specialist agents.
096. Add structured progress events and redacted error codes.
097. Add retry classification for agent runtime failures.
098. Add duplicate result suppression and idempotent completion.
099. Add reviewer handoff and unresolved-concern reporting.
100. Add end-to-end tests for registry → authorization → handoff → review.

## Current implementation snapshot

The following task groups have implementation in the Phase 2 branch, but are not accepted until their validation evidence is complete:

- **051–064:** versioned agent manifests, schema validation, immutable registry primitives, owner-scoped persistent agent configuration, capability/tool matching, availability filtering, deterministic priority ordering, and explicit assignment outcomes.
- **065, 070:** atomic per-agent capacity reservation when workflow tasks are created or handed off; active_task_count and capacity_reserved are maintained by the staging-applied database trigger. Assignment events record the selected agent ID and whether a capacity slot was reserved. Routing prefers higher-priority eligible agents, then the lowest active-task/capacity ratio and least-recently-assigned agent; active_task_count includes queued and in-flight states.
- **071–080:** bounded, expiring handoff envelopes; source/target identity and provenance fields; owner-scoped idempotent persistence; target capacity reservation; source suspension/resume; queue delivery recovery.
- **081–090:** deny-by-default tool authorization, explicit-deny precedence, risk ceilings, owner approvals, reviewer read-only enforcement, and escalation regression tests. Tool policies are owner-scoped and deny-by-default. A database trigger now assigns server-controlled versions/timestamps and writes owner-scoped audit events on policy create/update; approval/denial decisions retain their separate audit records.
- **091–099:** typed execution context, trace/run/task identity, deadlines and tool-call budgets, lease-fenced model/tool loops, cancellation through lease revocation, structured progress/events, redacted failures, bounded retries, idempotent completion, independent Reviewer outcomes and unresolved-claim reporting.

The current task-assignment service reserves a slot only when an enabled matching agent has capacity. If no slot is available (or no matching registry entry exists), it records an unassigned fallback rather than incrementing a registered agent's counter; this fallback is visible in the assignment audit event. Detailed queue counters/oldest-queue-age metrics, cross-priority queue aging/starvation policy, and an explicit user-facing no-agent-available policy remain open review items. Handoff evidence references are bounded, validated, deduplicated and preserved in the durable payload and event history.

**Task 100 remains open:** complete end-to-end validation for registry → authorization → handoff → result → Reviewer → persisted response, including real queue delivery and approval resume. An opt-in authenticated staging script is available as `npm run test:phase2:staging`; it requires an explicit confirmation flag and creates one staging workflow, so it has not been run without the owner's token/approval.

Validation status: focused regression tests have been authored/updated, and the staging database has the capacity migration/trigger applied with a read-only counter-consistency check showing no drift. Tests/typechecks/builds and authenticated staging E2E remain unverified because GitHub-hosted jobs are failing before runner allocation (no steps or logs). Do not report tests as passing.

## Implementation notes
- Tasks 051–060 and 071–078 receive a framework-neutral TypeScript foundation in `packages/orchestrator/src/agents.ts`.
- Tool authorization is implemented as a pure deny-by-default policy function; durable owner-scoped policy lookup and audit remain service-layer work.
- Handoff parsing is bounded and expiring; persistence, queue delivery and lease fencing remain separate runtime work.
- Do not introduce a second orchestration framework just to implement these primitives. Compare upstream patterns, then keep Mantu's execution contracts explicit.
