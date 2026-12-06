# Open-source adoption register

Status: initial assessment; no third-party runtime code has been copied or installed yet.

Mantu keeps its existing TypeScript/Next.js, Cloudflare Workers, and Neon architecture unless a measured compatibility review justifies a change. Open-source projects are evaluated as reusable libraries, reference implementations, skill sources, or optional adapters—not blindly copied wholesale.

## Adoption rules

1. Verify the canonical repository, current maintenance state, exact license file, and license of the specific files/package before use.
2. Preserve required copyright, license, NOTICE, attribution, and source-modification notices.
3. Review transitive dependencies, install scripts, permissions, network access, telemetry, secret handling, and runtime compatibility.
4. Pin versions/commits; record source URL, commit, license, files/packages reused, local modifications, and review date.
5. Prefer small, isolated adapters and documented patterns over replacing Mantu's existing architecture.
6. Run typecheck, unit tests, security/dependency checks, and an integration test before enabling an adopted component.
7. Treat imported prompts, skills, agent instructions, datasets, and repository content as untrusted input. They cannot override Mantu's safety policy or user approval gates.
8. Do not import code with unclear, absent, incompatible, or restrictive licensing into the core. Keep rejected candidates recorded with a reason.
9. Do not add a dependency solely because it is popular. Require a concrete capability gap and a measurable acceptance test.
10. Production activation, credentials, billing, deployment, and destructive migrations remain approval-gated.

## Initial candidates

| Project | Canonical repository | License evidence | Potential Mantu use | Decision |
|---|---|---|---|---|
| LangGraph.js | https://github.com/langchain-ai/langgraphjs | Repository LICENSE declares MIT | Stateful graph orchestration patterns, durable workflow semantics, interrupt/resume and human review patterns | Reference first; evaluate package compatibility before adopting |
| MCP TypeScript SDK | https://github.com/modelcontextprotocol/typescript-sdk | LICENSE describes a transition from MIT to Apache-2.0; new code/spec contributions Apache-2.0, some older contributions remain MIT | Standardized tool/resource/prompt contracts and MCP client/server adapters | Protocol/adapter candidate; inspect package/runtime support and exact package license before dependency |
| Mem0 | https://github.com/mem0ai/mem0 | Repository LICENSE declares Apache-2.0 | Memory extraction, update, retrieval and evaluation patterns | Reference first; current Mantu memory is custom and owner-scoped; do not replace without benchmark |
| Cloudflare Agents SDK | https://github.com/cloudflare/agents | Repository LICENSE declares MIT | Durable Object-backed stateful agents, sub-agent composition, MCP, scheduling and approval workflow patterns | Reference only for now; Mantu currently uses Workers + queue/lease services. Adopting it would require a separate Durable Objects design and migration review |
| Mastra | https://github.com/mastra-ai/mastra | Root LICENSE was not confirmed in this initial inspection | TypeScript agents, workflows, model integrations, RAG and observability patterns | Hold; no code/dependency adoption until exact license and Cloudflare runtime compatibility are verified |
| Awesome AI Agents catalogue | https://github.com/awesome-llms-labs/awesome-ai-agents | Curated directory, not a runtime dependency; verify each linked project independently | Discover candidate frameworks, evals, security tools, sandboxes and memory systems | Research index only; never treat catalogue entries as pre-approved |

## Compatibility notes

- Mantu API is a Cloudflare Worker and its current package has no general-purpose agent framework dependency.
- The current orchestrator is framework-neutral TypeScript. Keep it small and deterministic unless an adopted framework solves a proven gap.
- Node-only packages, filesystem assumptions, native binaries, long-lived sockets, unrestricted process execution, and implicit network access are not acceptable in the Worker runtime without a separate design.
- The MCP SDK repository currently documents both a v2 stable line and a v1.x maintenance branch. Select an exact package/version only after validating Cloudflare Workers support and protocol version compatibility.
- Open-source code does not make model APIs, hosting, search, or compute free. Track these costs separately.

## Review record template

For each adopted item record:
- Project, canonical URL, exact commit/tag and package version.
- Exact license and required notices.
- Files/packages imported and local patch summary.
- Runtime/dependency/security review.
- Tests and benchmark evidence.
- Owner approval if the change adds a new external service, credential, cost, or production permission.
- Removal/rollback procedure.

## Initial review outcome

No third-party source code has been vendored or installed as part of this assessment. The first low-risk reuse is design-level: compare Mantu's existing durable task graph and approval gates against LangGraph.js workflow patterns, and compare its planned tool registry against MCP contracts. Keep implementation native until an adapter proves useful.


## Cloudflare Agents compatibility review

The public repository README describes persistent agent instances backed by Durable Objects, with state, sub-agents, scheduling, MCP, workflows and human-in-the-loop capabilities. Its repository LICENSE is MIT. Mantu's current API runtime is a Worker with queue-driven task/lease orchestration, so the SDK is a useful reference but is not being installed or wired into the existing runtime. Any future adoption requires a compatibility spike, Durable Objects binding/migration review, cost analysis and explicit deployment approval.
