# Batch 3–4 — Provider intelligence and Learning source foundations (Tasks 101–175)

Status: execution scope for the next 75 tasks. The 600-task total remains provisional; these 75 IDs may be reordered only when an evidence-backed dependency requires it. A task is accepted only with an independently useful deliverable and recorded validation.

## Execution rules
- Tasks 101–150 form Batch 3 (provider/model registry, routing policy, budgets, evaluation and fallback).
- Tasks 151–175 begin Batch 4 (Learning Master source discovery and ingestion).
- Keep provider secrets server-side; never infer pricing or free API access.
- xAI remains opt-in; do not enable paid providers or deployment as part of this batch.
- Source discovery is not source verification. All fetched material is untrusted, provenance-bound and subject to review.
- Do not crawl arbitrary hosts, bypass access controls, or promote model output directly into verified knowledge.
- Tests are acceptance evidence; authoring a test is not a completed task until it runs successfully.

## Batch 3 — Provider/model registry and intelligent routing (101–150)

### A. Provider and model catalog
101. Define a typed provider descriptor contract.
102. Define a typed model descriptor contract with context/output limits.
103. Add capability flags for chat, structured output, tools, vision and embeddings.
104. Validate model identifiers and bounded metadata.
105. Validate provider identifiers and endpoint schemes.
106. Separate provider availability from credential presence.
107. Separate model availability from provider health.
108. Add explicit opt-in metadata for potentially billable providers.
109. Add a safe, secret-free provider/model catalog snapshot.
110. Add catalog regression tests for malformed and duplicate descriptors.

### B. Request normalization and policy
111. Define a normalized model request contract.
112. Validate message count, role ordering and bounded content size.
113. Validate temperature, output-token and timeout bounds.
114. Add capability compatibility checks before routing.
115. Add task-class routing preferences without hard-coding user secrets.
116. Add provider allow/deny constraints per request.
117. Add explicit manual-provider strictness and no silent provider substitution.
118. Add deterministic model selection for equivalent policy inputs.
119. Add policy version identifiers to routing decisions.
120. Add request validation and policy regression tests.

### C. Budgeting and admission control
121. Define a per-request token/cost budget contract.
122. Preserve unknown cost as unknown; never fabricate prices.
123. Add maximum provider-attempt and total-wall-time budgets.
124. Add preflight rejection when declared limits are exceeded.
125. Add per-provider concurrency/admission interfaces.
126. Add bounded in-memory admission fallback with clear non-durable semantics.
127. Add idempotent usage-event identity.
128. Add safe budget-exhaustion failure codes.
129. Add cost-budget and token-budget audit metadata without secrets.
130. Add budget/admission regression tests.

### D. Health, evaluation and fallback
131. Normalize provider health states and recovery windows.
132. Distinguish invalid credentials, quota, rate limit, timeout and server failure.
133. Add model-level circuit-breaker identity separate from key identity.
134. Add cooldown jitter policy with deterministic test injection.
135. Prevent repeated fallback to the same failed provider/model pair.
136. Add structured fallback decision records.
137. Add evaluation fixture contracts for representative tasks.
138. Add quality/safety scoring schema with uncertainty fields.
139. Add shadow evaluation that cannot change production routing.
140. Add routing evaluation regression tests.

### E. Observability and operations
141. Add secret-redacted routing telemetry contract.
142. Add bounded diagnostic detail and stable error codes.
143. Add provider/model inventory diagnostics.
144. Add model deprecation/retirement metadata.
145. Add provider configuration drift checks.
146. Add routing policy changelog/versioning.
147. Add operational runbook for quota and outage recovery.
148. Add provider outage simulation tests.
149. Add end-to-end route → fallback → usage metadata tests.
150. Record Batch 3 acceptance evidence and unresolved integration gaps.

## Batch 4 — Learning Master source discovery and ingestion foundations (151–175)

### A. Discovery contract and provenance
151. Define a typed source-discovery request/response contract.
152. Add source-kind and publisher metadata normalization.
153. Add stable source identity and canonical URL rules.
154. Add duplicate-source detection across equivalent URLs.
155. Add source trust labels that do not imply factual verification.

### B. Safe retrieval and extraction
156. Add discovery-provider adapter interface with explicit timeouts.
157. Add per-owner discovery limits and bounded result counts.
158. Add strict HTTPS and hostname allowlist policy for fetched pages.
159. Add redirect rejection and DNS/IP-literal safeguards.
160. Add bounded streaming response reads and content-type validation.
161. Add deterministic HTML text extraction and control-character cleanup.
162. Add content fingerprinting and duplicate excerpt detection.
163. Add publisher/title separation and retrieval timestamps.
164. Add fetch failure taxonomy and safe retry hints.
165. Add SSRF, oversized-body and malformed-content regression fixtures.

### C. Evidence linking and review preparation
166. Bind discovered sources to owner-scoped learning jobs.
167. Preserve original URL, canonical URL and retrieval timestamp.
168. Store content hash separately from display excerpts.
169. Mark all newly discovered content as unverified.
170. Add prompt-injection/untrusted-content boundaries for fetched text.
171. Add excerpt-size and evidence-count limits.
172. Add independent-publisher corroboration rules.
173. Add source freshness and stale-evidence metadata.
174. Add source review queue contract and audit metadata.
175. Record Batch 4 partial acceptance evidence and remaining gaps.

## Initial execution evidence
- Existing provider router already supports Gemini, xAI and OpenRouter, per-key cooldowns, fallback, and reported usage metadata. The first implementation work should extend rather than replace it.
- Existing Learning source ingestion already enforces exact host allowlisting, HTTPS-only URLs, redirect rejection, bounded streaming, timeouts, extraction, hashing and safe errors. Tasks 151–175 should build on that implementation rather than create a second fetcher.
- No production secrets, migrations, paid-provider opt-ins, merges or deployments are authorized by this roadmap.

## Current implementation snapshot — 2026-12-06

### Provider/model policy foundations added
- `packages/ai-router/src/provider-policy.ts` adds typed provider/model descriptors, a secret-free default catalog for Gemini, xAI and OpenRouter, explicit xAI opt-in metadata, closed capability vocabulary, catalog validation, bounded request normalization, provider allow/deny policy, policy version propagation, and strict catalog model resolution.
- `packages/ai-router/src/index.ts` now applies request normalization before any provider call. Malformed roles, missing user messages, control characters, oversized messages, invalid numeric settings and disallowed manual provider choices fail before network activity.
- `packages/ai-router/src/provider-policy.test.ts` adds catalog, endpoint, capability, request-boundary and strict model-resolution tests. `packages/ai-router/src/index.test.ts` adds runtime admission regressions.

### Learning source-discovery foundations added
- `packages/learning-core/src/source-discovery.ts` adds bounded discovery request validation, source-kind/trust vocabularies, canonical HTTPS URL identity, metadata normalization, retrieval timestamp validation and duplicate URL/content-hash suppression.
- New sources default to `unreviewed`; canonicalization does not fetch content, assert factual correctness or promote trust.
- `packages/learning-core/src/source-discovery.test.ts` covers malformed requests, URL safety, canonical identity, trust defaults and duplicate suppression.

### Honest progress accounting
- Implementation foundations now exist for **21 task scopes** across Tasks 101–120 and 151–155. This is not 21 accepted tasks: validation has not yet run on this branch head, and some scopes are only partially covered.
- Tasks 121–150 (budgeting, admission control, circuit breakers, evaluation and operational telemetry) remain open.
- Tasks 156–175 (discovery adapters, owner limits, fetch-to-job binding, evidence persistence and review queue) remain open; the existing allowlist fetcher is reused rather than duplicated.
- No production migration, paid-provider opt-in, secret configuration, merge or deployment was performed.
- Current branch head after these changes: `f2efb1ace005b75c761d61610bfc6f8e25fb788d`. Pull-request workflow lookup returned no run for this head. The new and existing tests are authored but **not run / not verified**.

### Additional routing budget and health foundations
- `packages/ai-router/src/routing-budget.ts` adds bounded attempt/wall-time/token/cost budget contracts, preflight admission decisions, explicit unknown-cost handling, idempotent usage identity, provider failure classification, model-level circuit identity, and injectable cooldown jitter.
- `packages/ai-router/src/routing-budget.test.ts` covers budget boundaries, missing-cost semantics, failure classification, model circuit identity and deterministic jitter.
- These additions provide foundations for Tasks 121–124, 127–128 and 131–134. Durable admission/concurrency control, persistent audit telemetry, automatic circuit-state integration and shadow evaluation remain unimplemented.
- Updated aggregate: **31 task scopes have implementation foundations** (not accepted/completed) across the 75-task scope. Tasks 125–126, 129, 135–150 and 156–175 remain open, in addition to validation/integration gaps on implemented foundations.
- Added a typed provider admission interface and a bounded in-memory implementation in `routing-budget.ts`; its scope is explicitly one Worker isolate and it is not presented as a distributed limit. Tests cover saturation, release idempotency and malformed limits.
- Request normalization now also rejects system messages placed after conversation messages.
- Updated aggregate: **33 task scopes have implementation foundations**. Tasks 129 and 135–150 plus 156–175 remain open; implemented scopes still require CI and integration before acceptance.
### Source freshness and review boundary foundations
- Learning source contracts now calculate bounded freshness metadata and create owner/job-scoped review envelopes with canonical URI, required content hash, bounded excerpt, stable idempotency identity, audit action and explicit `contentTrust: "untrusted"`.
- These are workflow contracts only; no discovery provider, database persistence, queue consumer or automatic knowledge promotion was added.
- Aggregate implementation foundations: **40 task scopes** across Tasks 101–134 and 151–155/166/168–171/173–174. These are not accepted tasks until full validation and service integration.
### Latest validation check
- Latest branch head: `98db690de5c9b92efa0fcd28f55aa5420307fc54`.
- No GitHub Actions run is currently associated with this exact head.
- The preceding CI attempt on `2e33686` failed with an empty job step list, including after a rerun; no test step executed and job logs were unavailable. This is not evidence of a source-code test failure, and it is not a passing validation result.

## Focused 25-task execution — Tasks 126–150

### Deliverables added
- `packages/ai-router/src/routing-observability.ts`: prevents reselecting failed provider/model pairs, validates structured routing decisions, defines representative evaluation fixture and uncertainty-aware score contracts, creates non-authoritative shadow results, redacts telemetry, bounds diagnostics, exposes secret-free inventory, detects credential-slot configuration drift, exposes model retirement metadata, and summarizes provider health.
- `packages/ai-router/src/routing-observability.test.ts`: covers fallback exclusion, fixture/score validation, shadow isolation, telemetry redaction, bounded diagnostics, inventory, configuration drift, retirement metadata and health aggregation.
- `packages/ai-router/src/routing-budget.ts`: adds secret-free budget audit metadata while preserving unknown cost as null; corresponding regression test added.
- `packages/ai-router/src/index.test.ts`: adds an integration regression for provider outage → fallback → request ID and usage metadata.
- `docs/operations/provider-routing-runbook.md`: documents safe quota, credential, outage and recovery handling.
- `docs/architecture/model-routing-policy-changelog.md`: records routing policy version 1 and its limitations.
- Router barrel exports the new contracts.

### Scope accounting
- Tasks 126–150 now each have a code, test or operational-documentation foundation recorded in the repository: **25/25 task scopes touched in this focused batch**.
- This does not mean all 25 tasks are accepted. The distributed admission limit, persistent telemetry/audit storage, actual production shadow execution, quality-based routing, and operational automation are intentionally not claimed as implemented.
- Tests have been authored but have not been run locally. Acceptance remains pending successful CI and review of any failures.
- No provider opt-in, production secret change, migration, merge or deployment was performed.
