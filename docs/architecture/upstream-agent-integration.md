# Upstream agent projects — Mantu integration design

Status: imported as pinned submodules; integration registry and fail-closed activation checks added. No external runtime is enabled by this document.

## Existing Mantu capabilities to preserve

Mantu already owns the Master Brain, deterministic task planner, agent manifest/registry, capability and tool authorization, bounded handoff envelopes, task queues, engineering branch/patch policy, independent review gate, provider routing, and Learning Master skill publication/evidence gates.

The five upstream projects must extend these boundaries rather than replace them. Mantu remains the source of truth for identity, authorization, task ownership, budgets, approval, audit, and final acceptance.

## Project-by-project integration

### Orca — external coding runtime reference

- Upstream project is a desktop agent IDE and coordinator/worker environment.
- Reuse orchestration and remote-runtime design patterns; do not embed its desktop application or run its local process model inside a Cloudflare Worker.
- Future adapter boundary: a separately deployed, authenticated coding-runtime bridge that accepts only Mantu-owned task IDs, bounded inputs, explicit capability grants, deadlines, and budget limits.
- Activation requires verified runtime identity, isolated workspace/sandbox, scoped repository credentials, trusted test evidence, independent review of the exact patch digest, and owner approval.

### T3 Code — external coding-agent control plane reference

- Upstream project is a standalone control plane for coding agents, including desktop/web/mobile clients and remote execution.
- Reuse the control-plane concepts and supported agent interoperability patterns; do not add its desktop app or server dependencies to the Mantu Worker bundle.
- Future adapter boundary: a separately authenticated ACP/HTTP bridge. Protocol support must be proven against the exact pinned version before implementation.
- Mantu's task and permission model remains authoritative; T3 Code cannot grant itself repository, shell, or deployment permissions.

### Superpowers — curated coding workflow skills

- Root repository license was verified as MIT.
- Candidate skills include brainstorming, writing-plans, test-driven-development, systematic-debugging, verification-before-completion, requesting-code-review, and subagent-driven-development.
- Do not blindly activate every skill. Copy only selected skill files after reviewing their exact content and dependencies, retain attribution/license notices, and version them with source commit provenance.
- Skill text is untrusted reference material. It cannot override Mantu system policy, grant tools, bypass approval, or claim that tests ran.

### Anthropic Skills — curated Agent Skills catalogue

- The repository README states that many skills are Apache-2.0, but each selected skill's own license file and third-party notices must be checked before copying.
- Use the Agent Skills folder/metadata conventions where compatible with Mantu.
- Select skills by a concrete task need; do not ingest the entire catalogue into every prompt.
- Imported skill instructions remain untrusted and must be wrapped with Mantu policy, provenance, size limits, and no implicit tool grants.

### Plannotator — external plan and code-review surface

- Upstream project provides a local/browser-based annotation and review surface, not a Cloudflare Worker library.
- Repository offers MIT and Apache-2.0 license files; preserve the selected license and notices for any copied source.
- Future integration should export a bounded plan/diff with owner, task ID, base SHA, and patch digest, then import annotations as review evidence.
- Imported comments are suggestions, not approvals. Mantu's own Reviewer gate and explicit owner approval remain mandatory.

## Runtime contract

1. Master Brain creates the task and its acceptance criteria.
2. Mantu authorizes a specific adapter and a minimal capability/tool set.
3. External runtime or skill source receives only the bounded, non-secret task context it needs.
4. Returned plans, code, logs, skill instructions, and review comments are treated as untrusted data.
5. Mantu validates provenance, size, task identity, expected base SHA, patch paths, and patch digest.
6. A trusted isolated runner supplies test evidence; independent reviewers inspect the exact same patch digest.
7. High-impact changes wait for explicit owner approval.
8. Mantu records provider cost, audit events, retries, and final status.

## Activation gates

The orchestrator upstream-integrations module records the five pinned sources and exposes project-specific fail-closed activation checks. A project is not active merely because it is present as a submodule.

Do not enable any adapter until owner approval, exact-license review, security review, adapter implementation, tests, and project-specific identity/sandbox/review evidence are all present.

## Current scope

Implemented in this stage:
- Pinned upstream submodule references and provenance inventory.
- Typed integration catalogue for all five projects.
- Fail-closed activation evidence requirements.
- Untrusted skill envelope with source provenance, a 32 KB bound, and an empty tool grant.

Not implemented or verified yet:
- Live Orca/T3 Code runtime bridge.
- Curated skill file copies and runtime skill loader.
- Plannotator export/import transport.
- End-to-end integration tests or deployment.

No new external dependencies, secrets, database migrations, queue consumers, or deployment flags are added by this stage.
