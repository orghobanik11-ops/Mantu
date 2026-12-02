# Master Brain / Orchestration Core

The orchestration package currently provides deterministic plan validation, dependency-cycle detection, ready-task scheduling, priority ordering, bounded retry backoff, and risk gating.

Production workflow execution will persist workflow/task checkpoints in Neon and dispatch bounded batches through Cloudflare Queues. Master and Reviewer validation remain separate stages. Agent handoff must preserve task IDs, dependencies, priority, inputs/outputs, retry count, and audit trail.

Concurrency is a policy input, not an unbounded agent count. Enforce account/provider quotas and prevent concurrent writes to the same workspace files unless isolated branches/worktrees are used. Cancellation and user-directed replanning must be supported.


## Seeded specialist registry

The Neon database contains six enabled system templates: Master Brain, Research Agent, Builder Agent, Reviewer Agent, Connector Agent, and Memory Curator. The authenticated `GET /agents` endpoint returns these shared templates plus the current user's custom agents. The current chat path uses Master Brain task assessment and policy context; background multi-agent execution through Cloudflare Queues remains a later stage and is not represented as already running.
