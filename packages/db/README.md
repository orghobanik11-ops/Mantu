# Mantu Database Package

Uses Neon's serverless HTTP driver for Cloudflare/edge request workloads. Use pooled Neon connection strings for application traffic. Keep direct connections for migrations and administrative operations.

`DATABASE_URL` must be provided as a server-side secret. Never expose it to client bundles or logs.

The current Neon database schema is provisioned and verified separately. This package provides the runtime connection factory and a minimal connectivity probe; it does not run schema mutations at startup.

## Schema migrations

Versioned SQL migrations live in `packages/db/migrations/`. Apply them explicitly to a Neon branch using an administrative migration connection; the application runtime never mutates schema at startup.

- `0002_workflow_approvals.sql` creates owner-scoped approval requests bound to an immutable action digest and an idempotency key.
- `0003_agent_registry_owner_unique.sql` prevents duplicate agent-role overrides for the same owner.
- `0004_workflow_events.sql` adds the append-only, owner-scoped workflow progress and evidence timeline.
- `0005_workflow_execution_leases.sql` adds adaptive deadlines, token ceilings, retry limits, and worker lease fields.
- `0006_workflow_handoffs.sql` adds expiring, idempotent, typed agent-to-agent handoff records.
- `0007_workflow_approval_moderate_risk.sql` allows owner approval gates for moderate-risk tools as well as high/critical actions.
- `0008_memory_tool_idempotency.sql` adds owner-scoped idempotency for agent memory writes.
- Apply and verify on the staging branch first. Production migration requires a separate reviewed release and explicit owner approval.


- `0009_workflow_approval_action_payload.sql`: persists the exact immutable JSON action arguments for owner review; existing historical approvals receive an empty-object default. The action digest remains the integrity binding.
- `0009_workflow_approval_action_payload.sql`: stores the exact immutable JSON action payload shown to the owner before approval.
- `0010_workflow_dead_letter_index.sql`: adds a two-attempt owner-requested workflow retry counter and an index for failed-task/dead-letter inspection.
- `0011_agent_capacity_reservations.sql`: maintains per-agent active-task counters with a task-status trigger and supports atomic specialist capacity reservations during handoff creation.
