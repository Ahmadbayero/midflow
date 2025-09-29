# Infra (dev)

Local dev with Docker Compose:

- Start stack:
  docker compose -f infra/docker-compose.dev.yml up --build

- Services:
  - api: FastAPI on http://localhost:8000
  - worker: Celery worker
  - redis: message broker

Notes:
- API and worker mount source code for hot reload.
- Provide envs via app-level `.env` or compose `environment`.
- Supabase, Stripe, etc. will be configured in next steps.
