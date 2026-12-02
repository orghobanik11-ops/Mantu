# Master Brain / Orchestration Core

The orchestration package currently provides deterministic plan validation, dependency-cycle detection, ready-task scheduling, priority ordering, bounded retry backoff, and risk gating.

Production workflow execution will persist workflow/task checkpoints in Neon and dispatch bounded batches through Cloudflare Queues. Master and Reviewer validation remain separate stages. Agent handoff must preserve task IDs, dependencies, priority, inputs/outputs, retry count, and audit trail.

Concurrency is a policy input, not an unbounded agent count. Enforce account/provider quotas and prevent concurrent writes to the same workspace files unless isolated branches/worktrees are used. Cancellation and user-directed replanning must be supported.


## Seeded specialist registry

The Neon database contains six enabled system templates: Master Brain, Research Agent, Builder Agent, Reviewer Agent, Connector Agent, and Memory Curator. The authenticated `GET /agents` endpoint returns these shared templates plus the current user's custom agents. The current chat path uses Master Brain task assessment and policy context; background multi-agent execution through Cloudflare Queues remains a later stage and is not represented as already running.


## Queue infrastructure

Cloudflare Free queues `mantu-tasks` and `mantu-tasks-dlq` have been created. The Worker source includes a producer endpoint (`POST /tasks`), a queue consumer, retry handling, a dead-letter consumer, and workflow/task persistence in Neon. Wrangler bindings cap the task consumer at two concurrent invocations and process one task per batch. This source configuration is not live until the Worker bundle is deployed; the queue resources currently exist without the new consumer attached.


## Adaptive specialist execution

For medium and high complexity background tasks, the planner selects category-specific specialists from the enabled registry:

- Engineering: Researcher, Builder, Connector
- Research: Researcher, Memory Curator, Builder
- Creation: Builder, Researcher, Connector
- Planning: Researcher, Connector, Memory Curator

The planner caps the selected specialists using the task profile's adaptive parallel capacity. Specialist queue messages run independently, and each result is stored with provider/model usage and an audit event. The last completed specialist dispatches Master Brain synthesis; the Master Brain consumes bounded specialist findings, then Reviewer validation runs when required.

The Master Brain task is dependency-gated. Atomic task claims and duplicate-delivery recovery prevent a queue retry from running the same specialist twice. Dead-letter handling marks every unfinished task in the workflow failed rather than leaving orphaned queued work.
