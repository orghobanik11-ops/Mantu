# Mantu practical execution sandbox

## Initial execution tier

The first runtime tier executes **synchronous JavaScript snippets only** in a fresh Cloudflare Dynamic Worker isolate. Submitted code is a function-body snippet: imports, exports, TypeScript syntax, package dependencies, and asynchronous work are not supported. It is intentionally not a general-purpose shell, package installer, browser, or Linux container.

- A fresh isolate is created for each artifact execution; no warm/shared user context is reused.
- The guest receives no application environment bindings, database handles, provider credentials, queue bindings, or storage bindings.
- `globalOutbound: null` disables guest `fetch()` and `connect()`.
- Dynamic Worker CPU is capped at 50 ms per invocation and the host waits at most 2 seconds.
- Submitted source is capped at 8 KB per artifact.
- Logs are capped at 20 entries, 1 KB each; serialized results are capped at 12 KB.
- At most three JavaScript artifacts are executed per practical assessment request; an owner is rate-limited to five audited execution attempts per minute.
- Guest source is loaded as a separate module and receives only a bounded console object, so it cannot directly reference the runner module’s local variables.
- Execution is authenticated and scoped to the owner of the assessment.
- The API atomically changes the assessment to an executing state before the run, preventing concurrent review or resubmission; stale claims may be retried after ten minutes and the prior workflow state is restored after completion.
- Only artifacts explicitly typed as `code` are executed. Text and URL artifacts are never fetched or interpreted.

## Trust and mastery boundary

Dynamic Worker isolation is a runtime boundary, not proof that an artifact is correct. Execution output is stored as runtime evidence and remains untrusted. A successful run does **not** mark a skill as `tested`, `approved`, or mastered, does not promote knowledge, and does not publish anything to Mantu Platform. The existing static-review approval remains explicitly labelled static-only.

The first tier does not install dependencies, run arbitrary shell commands, access files, await asynchronous work, or support Python/TypeScript. A later Linux/container tier must use a fresh sandbox per assessment, deny outbound networking by default, inject no live secrets, cap CPU/memory/disk/processes/wall time, and destroy the sandbox after the run. Do not share one container between users or trust a separate Linux user as an isolation boundary.

## Required rollout gates

1. Keep execution unavailable until the Worker Loader binding is present in the deployed Worker.
2. Deploy only to a non-production test Worker first.
3. Verify that `fetch` and `connect` fail inside guest code, CPU exhaustion terminates, wall timeout returns safely, and output limits hold.
4. Verify owner A cannot execute or read owner B's assessment.
5. Verify execution failures and retries cannot change skill status or verified-knowledge status.
6. Add independent test harnesses and reviewer evidence before introducing any runtime-tested skill status.
7. Review Cloudflare Dynamic Workers pricing and account limits before enabling production traffic.

## References

- [Cloudflare Dynamic Workers: getting started](https://developers.cloudflare.com/dynamic-workers/getting-started/)
- [Cloudflare Dynamic Workers: API reference](https://developers.cloudflare.com/dynamic-workers/api-reference/)
- [Cloudflare Dynamic Workers: code execution](https://developers.cloudflare.com/sandbox/get-started/dynamic-workers/)
- [Cloudflare Sandbox security model](https://developers.cloudflare.com/sandbox/concepts/security/)
