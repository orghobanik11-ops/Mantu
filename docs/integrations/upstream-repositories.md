# Imported upstream repositories

These projects are pinned as Git submodules so Mantu can track upstream source and history
without copying several gigabytes of unrelated assets, release bundles, and platform builds
into the main application repository.

| Component | Upstream | Pinned commit | Intended Mantu role | Integration status |
|---|---|---|---|---|
| Orca | https://github.com/stablyai/orca | d4d336803c30c0da8f88013e9d375f490366d5b0 | Study orchestration patterns and selectively adapt coordinator/worker concepts | Imported reference |
| T3 Code | https://github.com/pingdotgg/t3code | a154aa719262b714f65e043f020516cfb3764ef1 | Study coding-agent control plane and remote-client workflows | Imported reference |
| Superpowers | https://github.com/obra/superpowers | 22f0b463e7a5e579904dd6211a520321035526f7 | Adapt composable coding workflow skills | Imported reference |
| Anthropic Skills | https://github.com/anthropics/skills | c82f95bc9d46711013adb11f692bcd915f559ce0 | Adapt Agent Skills examples/spec patterns | Imported reference |
| Plannotator | https://github.com/backnotprop/plannotator | af36481d617da489f8a6fc898f68dfbc21e54777 | Study plan annotation, approval, and code-review UX | Imported reference |

## Integration rules

- Keep Mantu's existing Master Brain, Learning Master, provider router, auth, and database as the system of record.
- Do not embed the standalone Orca or T3 Code applications wholesale into the Mantu runtime.
- Build narrow adapters around the capabilities Mantu actually needs; preserve upstream code and attribution.
- Copy or adapt individual skills only after checking each skill's own license and dependencies.
- Do not copy upstream secrets, build outputs, local state, or platform-specific binaries.
- Keep imported revisions pinned; update them intentionally after compatibility and security review.
- This import does not mean runtime integration is complete. Adapter implementation, dependency review, tests, and deployment remain separate steps.

## Clone

Use `git clone --recurse-submodules <Mantu-repository-url>` or run
`git submodule update --init --recursive` after cloning an existing checkout.
