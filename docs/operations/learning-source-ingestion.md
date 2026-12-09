# Learning source ingestion operations

## Scope and trust
- Discovery results are candidate references, not verified facts. Every adapter result is normalized to `unreviewed`, even if the adapter claims a higher trust label.
- Retrieved excerpts are stored as untrusted data with an explicit instruction boundary. They must never be concatenated into system instructions or treated as executable commands.
- Automatic ingestion creates unverified evidence and a pending-review marker. It does not publish verified knowledge.
- Keep original submitted URL, canonical URL, retrieval time and SHA-256 content hash as separate provenance fields.

## Retrieval safeguards
- Fetch only HTTPS URLs on the exact configured hostname allowlist.
- Redirects are rejected; the destination is not followed automatically.
- Reject IP literals, credentials in URLs, non-default ports and local/private host syntax.
- Enforce response content-type allowlists, an 8-second fetch timeout and a 256 KiB streamed response limit.
- The Worker fetch runtime resolves DNS internally. Application-level URL checks do not pin DNS answers or independently prevent DNS rebinding. Production deployments must additionally enforce outbound egress controls that block loopback, private, link-local and cloud metadata ranges after DNS resolution. Do not claim DNS rebinding protection until that infrastructure control is verified.

## Quotas and evidence
- Discovery jobs are owner-scoped and limited to 10 per rolling 24-hour window. Duplicate idempotency keys return the existing job without consuming a new slot.
- A single ingestion job accepts at most five URLs; each fetched source stores at most an 8,000-character evidence excerpt.
- A knowledge item accepts at most 10 linked evidence sources.
- Corroboration excludes teacher-model outputs and requires distinct publishers, canonical source URLs and content hashes. Human review remains required.
- Stale evidence is labelled; it is not silently deleted or upgraded.

## Failure handling
- Timeouts and network failures may be retried with bounded hints.
- Redirect, allowlist, unsupported media, oversized response and insufficient-text failures are non-retryable until the input or policy changes.
- Never expose raw provider response bodies, credentials or full fetched pages in operational logs.
- If the source allowlist or required egress policy is missing, fail closed.

## Deployment checklist
- Verify exact allowlist hostnames and outbound egress restrictions in the deployed environment.
- Run SSRF, redirect, DNS/IP-literal, oversized-body, malformed-content and quota concurrency tests.
- Verify database evidence metadata and audit records before enabling automated discovery.
- Deployment, migrations and new external discovery-provider credentials require explicit owner approval.
