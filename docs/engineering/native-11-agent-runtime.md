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
- A deterministic engineering-plan builder that produces eleven scoped work items, acceptance criteria, and a dedicated work branch.
- Per-agent repository path ownership enforcement in the patch policy and final GitHub commit executor; the executor now requires an explicit native `agentId` and rejects out-of-scope patches before runner evidence is consumed or repository reads/writes begin.
- Hardened recursive ownership-glob matching, including zero-or-more directory segments, with regression coverage for root-level test files, nested paths, sibling-prefix escapes, and traversal.
- Authenticated `POST /engineering/plan` preview endpoint; it explicitly returns `plan_only` and does not dispatch work while the isolated runner gate is closed.
- Deterministic capability-based work assignment with per-agent concurrency limits.
- Validation for duplicate task IDs, malformed work requests, unknown dependencies, duplicate dependencies, and dependency cycles.
- Authenticated `GET /agents/team` endpoint with binding-derived readiness (not credential validation).
- High-complexity engineering requests now plan one task for each of the eleven native specialist roles.
- Each role has a dedicated specialist system prompt in the existing queue worker.
- Existing task queue dispatch and durable task records are reused; the Worker queue consumer is configured for bounded concurrency (currently four messages concurrently in `apps/api/wrangler.toml`).
- Unit tests for role inventory, assignment, invalid input, dependencies, parallelism, and high-complexity specialist selection.

## Important runtime status

The eleven roles are now connected to the branch's existing task-queue workflow in code. This means a high-complexity engineering request submitted to the branch's authenticated `POST /tasks` route creates eleven specialist task records, then the queue consumer can execute them through the existing AI Router. Up to four queue messages are processed concurrently; the remaining tasks wait in the queue. The Master Brain still synthesizes specialist findings and the Reviewer path remains in place.

This is **branch code, not a live deployment**. The currently deployed Cloudflare Worker was previously found to be an older diagnostic-only build, so the new native team is not yet available on the live service. Queue resource existence, provider credential validity, task completion, and reviewer behavior still require staging verification. The API team endpoint deliberately distinguishes specialist queue configuration from autonomous code execution; it does not report agents as online.

The specialist queue workers currently execute model calls and save their findings; they do **not** independently edit repository files or create commits. Autonomous coding requires the separate isolated Engineering Runner and GitHub execution path. That path remains gated: the engineering consumer is not wired/enabled, and a sandboxed repository test runner still needs to be provisioned and verified. Keep specialist planning and repository-changing execution as separate trust boundaries.

## Validation status

- GitHub Actions created a CI job for this branch, but the latest observed job failed before any step started: runner ID/name were empty and the job had no steps. This is runner/CI infrastructure evidence, not a passing test run or a source-code diagnosis.
- The new planner and ownership tests are committed but have not been verified by a functioning CI runner yet.

## Durable engineering runs

- Authenticated `POST /engineering/runs` now creates one `learning.engineering_runs` row, exactly eleven specialist task rows, and eleven idempotent outbox rows in one SQL statement.
- Each task persists its specialist ID, immutable allowed-path patterns, repository, base ref, work branch, and acceptance criteria in its initial checkpoint/instructions.
- Authenticated `GET /engineering/runs/:id` returns run/task progress only to the owning user.
- The task claim query now returns the persisted specialist metadata to the worker executor. Lease checkpoint updates merge rather than replace the original metadata, and attempts to overwrite reserved scope fields are rejected.
- Creating a run returns `queued_not_dispatched`. It does not send queue messages or execute repository code while the dispatch gate and isolated runner consumer remain disabled.

## Next implementation sequence

1. Complete and independently validate the isolated runner bridge: authenticated task intake, isolated repository checkout, patch generation, patch validation, test execution, signed attestations, and artifact upload.
2. Add a trusted task executor that consumes the persisted specialist metadata, obtains model-generated patches, and routes each patch through path ownership validation. The durable run/task/outbox persistence and owner-scoped progress API are now implemented.
3. Wire the queue consumer only after the runner bridge is independently tested and its trust key is configured.
4. Run the branch CI and resolve any code or infrastructure failures.
5. Create an isolated staging Worker with the branch code, isolated database credentials, and task queue bindings.
6. Run a staging end-to-end test proving all eleven tasks are persisted, dispatched, executed, independently reviewed, and accounted for.
7. Add task progress, failure, cancellation, and approval visibility to the UI.
8. Increase concurrency only after provider rate limits and per-run cost budgets are validated.
9. Enable production execution only after the owner explicitly approves deployment and any paid provider usage.

## Safety and delivery rules

- Never depend on Agent Relay for the native team.
- Never expose provider keys or secret values.
- Never enable xAI/Grok paid usage implicitly.
- Never apply migrations or change production secrets without owner approval.
- Never merge or deploy this branch without owner approval.
- A 15-day target may be used as an aggressive planning constraint, not a guarantee. Completion depends on provider limits, CI evidence, infrastructure readiness, and integration testing.
