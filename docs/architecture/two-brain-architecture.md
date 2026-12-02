# Mantu Two-Brain Architecture

Status: accepted architecture baseline  
Branch: `architecture/two-brain-foundation`

## Product boundary

Mantu is one application with two independent AI systems. They may share approved infrastructure and selected knowledge, but they must not share orchestration state or silently become one brain.

### System A — Mantu AI Platform

Purpose: perform user-requested work.

Responsibilities:
- Conversational assistant and project workspace.
- Master Brain task classification, planning, decomposition and synthesis.
- Specialist agents for research, building, connectors and memory.
- Provider/API routing, connector and tool execution.
- Coding and development workflows, file/media workflows, and controlled automation.
- Reviewer validation, task activity, audit trail and user approvals.
- User-facing model mode selection: Mantu Platform, Learning Master (direct evaluation), and combined/bridged workflow where explicitly selected.

Existing Next.js web app, Cloudflare API Worker, provider router, Neon auth/database, conversation history, memory endpoints and task orchestration are retained and evolved rather than replaced.

### System B — Mantu Learning Master AI

Purpose: independently acquire, test, organize and improve knowledge and skills.

Responsibilities:
- Independent learning orchestrator, identity, state and private learning memory.
- Curriculum from foundations to advanced levels, with prerequisite tracking.
- Teacher network using configured external model providers/API keys; provider keys are credentials, not model identities. Discover actual available models per provider.
- Research ingestion from accessible and permitted websites, documentation, Git repositories, educational video metadata/transcripts where allowed, datasets and research publications.
- Debate protocol: generate claims, request counterarguments, compare evidence, detect unsupported assertions, record uncertainty and produce a reasoned conclusion.
- Knowledge verification through source quality, independent corroboration, quizzes, practical tasks and delayed recall.
- Versioned knowledge records and skill packages; provenance, confidence, review date and licensing/safety metadata.
- Examination and progress dashboard that lets the owner observe and test the Learning Master without manually teaching every lesson.
- Self-evaluation and self-improvement proposals. Code/model changes are evaluated in isolated sandboxes and never silently promoted to production.
- Future extension points for fine-tuning and training a distinct model; not a prerequisite for the first release.

## Separation and controlled sharing

- Separate orchestrators, queues, task tables, memory namespaces, permissions and dashboards.
- Explicit APIs for approved knowledge/skill publication from Learning Master to the Platform.
- Platform task outcomes may be proposed as learning examples only after privacy filtering and verification.
- No automatic copying of secrets, private user data, untrusted prompt instructions or copyrighted source content into training datasets.
- Learning Master may recommend a connector, storage provider, compute resource or API. Installation, billing changes, secret creation and production activation require owner approval.

## Continuous learning runtime

The 24/7 requirement means server-side durable workers, not a browser tab left open.

Required behavior:
- Scheduler enqueues bounded learning jobs.
- Queue consumers claim jobs with leases/heartbeats and idempotency keys.
- Jobs persist checkpoints and resume after worker restarts.
- Retry with backoff, dead-letter handling, concurrency limits and provider cooldowns.
- Resource/budget limits, rate limits and a pause/kill switch.
- Learning cycle: discover -> collect -> extract -> compare -> verify -> practice -> assess -> version -> publish proposal.
- Workers must not mark a topic mastered solely because a teacher model answered it.

## Self-editing and release safety

- Mantu can inspect its own repository and propose code changes.
- Every change is made on an isolated branch/worktree and tested in a sandbox.
- CI, type checks, unit/integration tests, security checks and Reviewer evaluation must pass.
- Production deployment, destructive migrations, secret changes and paid-resource provisioning require explicit owner approval.
- Maintain immutable audit records, release artifacts and a tested rollback path.
- The running production process must never overwrite its own live files in place.

## Initial implementation sequence

1. Audit existing routes, tables, queues, provider router, auth boundaries and deployment state.
2. Introduce explicit system/mode boundaries while preserving existing Platform behavior.
3. Add Learning Master domain model, schema and authenticated API contracts.
4. Implement durable learning jobs and worker lifecycle.
5. Implement teacher/model registry and debate/evidence protocol.
6. Implement curriculum, assessments, knowledge/skill versioning and progress UI.
7. Add sandboxed self-improvement proposal workflow.
8. Integrate controlled knowledge/skill sharing between the two systems.
9. Deploy and verify the full end-to-end runtime.

## Release acceptance criteria

- Platform remains usable independently if Learning Master is paused.
- Learning Master can be opened and tested directly without invoking Platform agents.
- Combined mode requires an explicit handoff contract and records which system performed each step.
- Learning jobs survive worker restarts without duplicate publication.
- Every retained knowledge item has provenance and a verification status.
- Debate results cite evidence and represent uncertainty; winning an argument is not a correctness metric.
- No autonomous production code deployment or secret/billing mutation.
- 24/7 operation is confirmed by deployed worker health, queue consumption and persisted heartbeats—not by local tests alone.

## Deferred capabilities

GPU model training, large-scale fine-tuning, dedicated vector database, external object storage migration, advanced multimodal generation/editing and desktop/voice companions are extension points only. Do not provision them until the first two-system release requires them.
