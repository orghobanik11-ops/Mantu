# Model routing policy changelog

## Version 1 — 2026-12-06
- Introduced typed provider/model catalog contracts for Gemini, xAI and OpenRouter.
- xAI catalog entry remains explicitly opt-in.
- Added bounded request normalization and policy version tagging.
- Added request admission budgets, unknown-cost semantics and per-isolate admission fallback.
- Added provider failure classification, model-level circuit identity and injectable cooldown jitter.
- Added fallback selection, shadow evaluation, telemetry redaction, inventory and configuration-drift contracts.
- Added evaluation fixture/score schemas and provider health summary.
- These are implementation contracts, not evidence of a fully wired distributed scheduler, persistent telemetry store, or automated quality-based routing.
