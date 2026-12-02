# Mantu — Personal AI OS

Mantu is a personal, web-based AI workspace. This repository starts with the frontend foundation and will grow in staged phases.

## Current phase
- Next.js + TypeScript frontend
- Premium futuristic UI
- Bubble-free chat layout (no message bubbles/cards)
- Responsive sidebar and composer
- Dark/light theme toggle
- Compact Agent Activity panel and task graph placeholder

## Run locally
```bash
npm install
npm run dev
```
Then open http://localhost:3000.

## Important
This initial UI is a prototype. Model selection, chat responses, and agent activity are demo interactions only. No provider API keys or real AI backend are connected yet.

## Planned architecture
- `apps/web`: Next.js frontend
- `apps/api`: Cloudflare Workers API
- `packages/ai-router`: Gemini, Groq, OpenRouter adapters
- `packages/orchestrator`: Master Brain and workflow graph
- Neon PostgreSQL: application data
- Cloudflare Queues / Durable Objects: resumable workflows and live activity

Security baseline: provider keys stay server-side; code execution is sandboxed; destructive or production actions require approval.
