# Native 11-Agent Runtime — implementation status

## Goal

Run Mantu's specialist agents inside Mantu itself. Agent Relay and separate ChatGPT accounts are not dependencies. The Master Brain plans work, dispatches bounded tasks to specialist workers, gathers evidence, and asks an independent reviewer to validate the result.

## Defined team

1. Backend & API
2. Frontend & UX
3. AI Router & Provider Operations
4. Learning Master Core
5. Database & Data Integrity
6. Agent Runtime & Orchestration
7. Automation & Tools
8. Security & Privacy
9. QA & Reliability
10. Open-source Research & Documentation
11. DevOps & Deployment

The source of truth for these definitions is `packages/orchestrator/src/team.ts`. The definitions include file ownership hints, collaboration boundaries, capabilities, concurrency limits, and forbidden high-impact actions.

## Implemented in this branch

- Static definitions for all eleven specialist roles.
- Deterministic capability-based work assignment with per-agent concurrency limits.
- Validation for duplicate task IDs, malformed work requests, unknown dependencies, duplicate dependencies, and dependency cycles.
- Authenticated `GET /agents/team` endpoint.
- Unit tests for role inventory, assignment, invalid input, dependencies, and parallelism.

## Important runtime status

The team catalog is **not** the same as eleven running model workers. The API endpoint intentionally reports:

- `runtime_state: catalog_only`
- `execution_enabled: false`

Do not display these agents as online or claim they have executed work until queue-backed dispatch, durable task state, provider execution, cancellation/timeouts, result persistence, and independent review are wired and verified.

## Next implementation sequence

1. Connect the team planner to durable workflow/task records without changing existing Learning Master isolation.
2. Add a queue-backed native agent dispatcher and bounded worker consumer.
3. Invoke the existing AI Router through a per-agent model policy; keep provider credentials server-side and never return them to clients.
4. Add task leases, idempotency, retries, cancellation, deadlines, usage/cost budgets, and progress events.
5. Persist agent outputs and evidence with user/tenant ownership checks.
6. Add independent reviewer execution and reject unverified outputs.
7. Add integration tests and staging-only end-to-end verification.
8. Add the UI for team status, task assignments, progress, failures, and approvals.
9. Enable production execution only after the owner explicitly approves the deployment and any paid provider usage.

## Safety and delivery rules

- Never depend on Agent Relay for the native team.
- Never expose provider keys or secret values.
- Never enable xAI/Grok paid usage implicitly.
- Never apply migrations or change production secrets without owner approval.
- Never merge or deploy this branch without owner approval.
- A 15-day target may be used as an aggressive planning constraint, not a guarantee. Completion depends on provider limits, CI evidence, infrastructure readiness, and integration testing.
