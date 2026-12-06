# Mantu activation audit — 2026-12-07

## Executive result

The 11 provider secret slots exist in Cloudflare, but the deployed Worker is an older standalone diagnostic script and is not the current Mantu API router. The current GitHub branch contains the newer numbered-key router and an authenticated provider-verification endpoint, but that branch has not been deployed. Therefore, the 11 real credentials have **not** been live-verified.

The multi-agent coding fleet is also not ready: Agent Relay exposes one ChatGPT identity, no launch targets are available, and neither Replicas nor Capy is connected in this workspace.

## Cloudflare secret inventory

Read only secret metadata/names; no secret values were read or changed.

- Provider slots: 11
  - Gemini: `GEMINI_API_KEY1`–`GEMINI_API_KEY4` (4)
  - Grok/xAI: `Grok_API_KEY1`, `GROK_API_KEY2`–`GROK_API_KEY5` (5)
  - OpenRouter: `OPEN_ROUTER_KEY1`, `OPEN_ROUTER_KEY2` (2)
- Other Worker secrets present: `DATABASE_URL`, `MANTU_DIAGNOSTIC_TOKEN`.
- The mixed-case `Grok_API_KEY1` name is accepted by the current branch router's case-insensitive key matcher.
- `XAI_API_ENABLED` is false in the branch configuration. The five Grok slots are configured but excluded from automatic model routing; do not enable paid usage without owner approval.

## Deployed Worker versus GitHub branch

The currently deployed Worker is version `f8c2c0bb-039d-4293-8f85-4420d375727d`, created 2026-12-02, with 100% traffic.

Its deployed source was inspected through Cloudflare's script-content API. It is a small legacy script that exposes only `/`, `/health`, and `/__mantu_diag`. It does not contain `/chat`, `/providers/verify`, `verifyProviderKeys`, or the current router. Its legacy diagnostics look for old names such as `GEMINI_API_KEY`, `GROK_API_KEY`, `GROQ_API_KEY`, and `OPENROUTER_API_KEY`; they do not cover the full current numbered inventory. Of the current 11 names, only the first two Gemini names and first two Grok names match the legacy script's lookups. The two `OPEN_ROUTER_KEY<n>` names are not recognized by that legacy script.

The GitHub branch `architecture/two-brain-foundation` contains the current API router:
- numbered Gemini/Grok/OpenRouter key discovery;
- case-insensitive secret-name matching;
- key counts and active counts without exposing values;
- authenticated `POST /providers/verify`, which returns redacted per-key results;
- xAI remains opt-in.

The latest branch head after this audit report is `0e75ee642f4751e262fa2dbf8a1110e5e0f47014`; PR #5 remains Draft/Open, with 153 changed files, and has not been merged. The deployed Worker predates this branch's current implementation.

## Provider verification result

**Not live-verified.** The deployed Worker does not contain the current verification route. The branch route requires a valid Neon Auth user JWT. No user session token was available in this audit, and the diagnostic secret value was not read. The branch's verification function can report each configured key as valid, invalid, billing/quota, rate-limited, or unavailable without returning credential values, but those real outbound checks have not yet been run.

The deployment workflow is manual and requires repository secrets `CLOUDFLARE_API_TOKEN` and `LEARNING_DATABASE_URL`. It deploys the branch and runs a readiness smoke test; its key-count checks prove configuration counts, not credential validity. No deployment was triggered.

## Agent Relay and coding runtime

- Relay roster: one identity, `chatgpt-mixed-up`, currently active/online at the latest roster check; no additional identities were listed.
- Inbox check: no messages.
- Shared-session transcript search for Mantu: no matches.
- Live spawn targets for the Codex harness: none.
- Replicas: not connected.
- Capy: not connected.

The 11 workstream roles in `docs/engineering/agent-team-operating-model.md` are role definitions only; they are not 11 active agents. No coding agent was launched.

## CI and source verification

- PR #5: Draft/Open, 153 changed files.
- Current head: `0e75ee642f4751e262fa2dbf8a1110e5e0f47014`.
- Latest current-head GitHub Actions run: `47686495109`, conclusion `failure`.
- The job returned no step summaries and no downloadable log (`logs_url: null`; GitHub returned `BlobNotFound` when the log was requested). The earlier implementation-head run `47685829242` was rerun; its latest job response also had no steps/logs and remained failed.
- This is inconclusive runner evidence, not proof that TypeScript checks or unit tests ran and failed. It is also not evidence of a passing current-head test suite.
- The repository has historical successful CI on earlier commits; those results do not validate the current head. The latest roster check found the sole Relay identity online, but the workspace still has zero launch targets for any harness.

## Activation blockers and safe next steps

1. Do not run the existing deployment workflow as a staging deployment: it targets the live `mantu` Worker and its 100%-traffic public endpoint. Obtain explicit approval before that live deployment, or first create a separate staging Worker with isolated credentials and deployment configuration.
2. After deployment, check `/ready` and verify the Worker reports Gemini 4, xAI 5, OpenRouter 2, total 11, active total 6, and xAI disabled.
3. From the authenticated Mantu session, call `POST /providers/verify` and record redacted per-key statuses. Do not publish secret values.
4. Keep xAI disabled unless the owner separately approves paid/free-credit use.
5. Connect or provision a live coding-agent machine/runtime (Codex/Claude/other supported harness) with scoped GitHub branch access. Current Relay has no launch target.
6. Wire the isolated repository runner and independent reviewer end-to-end, then validate a non-production task before enabling autonomous engineering dispatch.
7. Re-run CI when GitHub Actions returns usable step/log evidence. Do not bypass checks or merge while CI is inconclusive.

## Changes made during this audit

- No Cloudflare secrets were read, written, or rotated.
- No Worker was deployed or reconfigured.
- No database migration was applied.
- No PR was merged.
- One audit document was added to the existing feature branch.
