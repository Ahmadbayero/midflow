# packages/ai

Plan V2 + MCP execution stack.

## Overview
- Planner Agent V2 builds a DAG `PlanV2` (scatter/gather, resolvers, budgets).
- Execution Orchestrator calls an MCP Tool Server that proxies to Celery vision ops.
- Artifact URIs use `static://...` scheme; idempotency and retry are built-in.

## Key Modules
- `ai/agents/plan_v2_llm.py`: LLM planner (OpenRouter-first). Env bootstrap maps `OPENROUTER_API_KEY` → `OPENAI_API_KEY` and sets `OPENAI_BASE_URL=https://openrouter.ai/api/v1` if missing.
- `ai/agents/planner_v2.py`: Deterministic minimal plan builder (scatter → auto_mask → cutout).
- `ai/executor/orchestrator.py`: MCP client (stdio or SSE) and high-level execution helpers.
- `ai/executor/materializer.py`: Minimal Plan V2 materializer implementing the scatter→auto_mask→cutout DAG.
- `ai/executor/mcp_server.py`: MCP Tool Server that exposes vision tools.
- `ai/legacy/agents/*`: Legacy workflow agents (kept for reference, gated by feature flag).

## Feature Flags
- `ENABLE_LEGACY_API`: When set to `1|true|yes` re-enables legacy workflow endpoints and tasks. Default disabled.
- `MCP_TRANSPORT`: `stdio` (default) or `sse` to use SSE-based transport if available.

## Endpoints (frontend)
- `POST /api/uploads` — upload exemplar/targets/masks; returns `/static/uploads/...` paths.
- `POST /v1/ai/planner/build-plan-v2-llm` — build a `PlanV2` using the LLM planner.
- `POST /v1/ai/planner/execute-plan-v2` — execute the plan via MCP orchestrator.
- `GET  /v1/ai/runs/{run_id}/events` — run history; `.../stream` for SSE.
- `GET  /v1/core/config` — surface feature flags for UI (legacyApiEnabled, mcpTransport).

## Quickstart (dev)
1. Set `OPENROUTER_API_KEY` in your environment.
2. `docker compose -f infra/docker-compose.dev.yml up --build`
3. Upload media:
   - `POST /api/uploads` → get `/static/uploads/<uuid>.png`
4. Build plan:
   - `POST /v1/ai/planner/build-plan-v2-llm` with request text, dataset key, allowed tools, model (e.g., `"gpt-4.1"`).
5. Execute plan:
   - `POST /v1/ai/planner/execute-plan-v2` with the plan, `run_ctx`, and `dataset_assets`.
6. Stream progress:
   - `GET /v1/ai/runs/{run_id}/events/stream`.

## Environment
- Planner uses plain model strings (e.g., `gpt-4.1`). `_bootstrap_llm_env()` routes to OpenRouter if `OPENROUTER_API_KEY` is set.
- Orchestrator selects MCP transport via `MCP_TRANSPORT`.

## Legacy
Legacy agents were moved to `ai/legacy/agents/*` and all legacy API/task entrypoints are gated behind `ENABLE_LEGACY_API`.
