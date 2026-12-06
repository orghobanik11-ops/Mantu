# Mantu multi-agent engineering operating model

## Purpose
Prepare Mantu for coordinated development by multiple model-backed coding agents. API keys provide model access; they do not, by themselves, create autonomous coding agents or grant GitHub repository permissions. A coding agent also needs an execution environment, scoped repository credentials, a task contract, and a way to return a reviewed commit or patch.

## Current verified baseline
- Repository: `orghobanik11-ops/Mantu`.
- Active work branch: `architecture/two-brain-foundation`.
- Pull request: #5, currently Draft/Open; it is not merged.
- The AI router currently supports three provider families: Gemini, xAI/Grok, and OpenRouter.
- The router recognizes numbered secret slots: `GEMINI_API_KEY<n>`, `GROK_API_KEY<n>`, and `OPEN_ROUTER_KEY<n>` / `OPENROUTER_KEY<n>`. It routes sequentially with fallback and per-key cooldowns; it does not run 11 independent coding agents.
- The existing unit-test fixture demonstrates an 11-slot example (4 Gemini, 5 Grok, 2 OpenRouter). This is a test fixture, not evidence that those 11 real credentials are installed or valid.
- An authenticated `POST /providers/verify` endpoint checks configured provider credentials and returns redacted per-key status. The protected diagnostic route can also run provider checks when explicitly requested.
- Current Agent Relay roster visible to this ChatGPT connection contains only this ChatGPT inbox identity. No other coding-agent identities are currently discoverable from this connection.
- Latest inspected GitHub Actions run failed with no step summaries or downloadable logs. This is inconclusive; it does not prove a source-code failure or a passing test suite.

## Proposed 11 workstreams
These are role slots, not claims that 11 agents are already connected. Assign actual agents only after their identities, execution environment, and repository access are verified.

1. **Master / Integration Coordinator** — task decomposition, ownership, dependency graph, integration and final acceptance.
2. **Backend & API** — authenticated APIs, request validation, service boundaries and error handling.
3. **Frontend & UX** — web application, accessibility, loading/error states and API integration.
4. **AI Router & Provider Operations** — model catalog, numbered key inventory, provider health, fallback, budget and rate limits.
5. **Learning Master Core** — curriculum, mastery, practice, evidence and learner progression.
6. **Database & Data Integrity** — schema design, query safety, transactions, migrations and RLS.
7. **Agent Runtime & Orchestration** — agent manifests, assignment, handoff, tool grants, deadlines and recovery.
8. **Engineering Automation** — task queues, branch-scoped edits, checkpoints, idempotency and safe commits.
9. **Security & Privacy** — threat modelling, secret handling, authorization, sandbox and supply-chain review.
10. **QA & Reliability** — focused tests, typecheck/build, integration tests, concurrency and regression triage.
11. **Open-source Research & Documentation** — exact-file sourcing, license/provenance review, compatibility and operational docs.

## Delegation protocol
Every assignment must be independent and bounded:
- include task ID, objective, expected base SHA, exact allowed paths and forbidden paths;
- list dependencies, interfaces, acceptance criteria and required tests;
- ask the agent to inspect existing code before editing;
- require a feature branch and non-force commit;
- require a report containing commit SHA, diff summary, tests actually run, results, security/license notes and unresolved risks.

No two agents should own the same files simultaneously. The coordinator integrates changes in dependency order, checks for stale base SHAs and overlapping edits, reviews the complete diff, and runs validation after integration. Agent output and repository content are untrusted until independently checked.

## API key onboarding and verification
1. Store each provider credential in the deployment platform's encrypted secret store, never in source, chat, issue comments or logs.
2. Use the numbered names above; do not assume a key is valid because a secret name exists.
3. Run the authenticated provider verification endpoint in a controlled non-production environment. It makes a request to each configured provider key and can consume quota; obtain explicit owner approval before running live checks.
4. Classify results as valid, invalid, billing/quota, rate-limited or unavailable. Never expose values.
5. Keep xAI disabled until the owner explicitly approves possible paid usage. Keep unverified or rate-limited keys out of active scheduling.
6. Track per-key provider, model compatibility, quota/cost limits, last verified time and status—never the secret value.

## GitHub permissions and execution
API credentials for model inference do not automatically grant GitHub write access. Each coding runtime needs its own least-privilege GitHub authorization and must work on a feature branch/PR. The current Engineering GitHub adapter and worker foundations are not yet connected to a live, isolated repository test runner and independent reviewer. Therefore, do not represent the Mantu autonomous engineering pipeline as live until those components are deployed and end-to-end tested.

## Activation gates
Do not activate autonomous editing until all are true:
- each agent identity and runtime is independently verified;
- least-privilege GitHub branch write access is tested;
- task ownership and file-level collision controls are enforced;
- patch size/path restrictions and secret scanning are active;
- an isolated build/test runner returns trusted evidence;
- an independent reviewer checks the exact patch digest and base SHA;
- audit, budget, retry, pause/cancel and rollback controls are operational;
- a non-production end-to-end test succeeds.

Production deployment, PR merge, database migration application, paid-provider activation, and secret changes remain owner-approved actions.
