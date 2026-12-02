# Master Brain / Orchestration Core

The orchestration package currently provides deterministic plan validation, dependency-cycle detection, ready-task scheduling, priority ordering, bounded retry backoff, and risk gating.

Production workflow execution will persist workflow/task checkpoints in Neon and dispatch bounded batches through Cloudflare Queues. Master and Reviewer validation remain separate stages. Agent handoff must preserve task IDs, dependencies, priority, inputs/outputs, retry count, and audit trail.

Concurrency is a policy input, not an unbounded agent count. Enforce account/provider quotas and prevent concurrent writes to the same workspace files unless isolated branches/worktrees are used. Cancellation and user-directed replanning must be supported.
