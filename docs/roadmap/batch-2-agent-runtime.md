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

Implementation foundations have been added for task groups 051–064, 071–078, 081–087 and 091–097 (35 task scopes), in `packages/orchestrator/src/agents.ts`, with regression coverage in `packages/orchestrator/src/agents.test.ts`. These are implementation foundations—not accepted/completed tasks until validation and service integration are complete:

- Agent manifest validation, immutable in-memory registry, duplicate/replacement rules, capability/tool matching, availability filtering, deterministic priority ordering and concurrency-aware assignment.
- Deny-by-default tool authorization with explicit-deny precedence, risk ceiling and approval gates.
- Bounded, expiring handoff envelopes with identity, self-handoff, timestamp and payload validation.
- Specialist execution context allowlisting, trace/run/task identity, deadline and tool-call budgets, cancellation checks.
- Structured progress events, safe failure classification and stable result idempotency-key generation.
- Invalid requirement/load input regression coverage.

These are reusable core primitives, not a live multi-agent runtime. Durable owner-scoped registry/policy storage, queue delivery, service-level concurrency enforcement, audit persistence, result fencing, provider execution, reviewer integration and end-to-end runtime wiring remain open.

Validation status: tests were authored/updated but have not been run in this environment. The current PR head has no associated pull-request workflow run or status check yet; do not report tests as passing.
 
## Implementation notes
- Tasks 051–060 and 071–078 receive a framework-neutral TypeScript foundation in `packages/orchestrator/src/agents.ts`.
- Tool authorization is implemented as a pure deny-by-default policy function; durable owner-scoped policy lookup and audit remain service-layer work.
- Handoff parsing is bounded and expiring; persistence, queue delivery and lease fencing remain separate runtime work.
- Do not introduce a second orchestration framework just to implement these primitives. Compare upstream patterns, then keep Mantu's execution contracts explicit.
