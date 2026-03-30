import os
from urllib.parse import urlparse

# Shared configuration for the API service
REDIS_URL = os.getenv("REDIS_URL", "redis://redis:6379/0")
SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_ANON_KEY")
SUPABASE_JWT_SECRET = os.getenv("SUPABASE_JWT_SECRET")

def _split_csv_env(name: str) -> list[str]:
    raw = os.getenv(name, "")
    return [item.strip() for item in raw.split(",") if item.strip()]


def _origin_from_url(value: str | None) -> str | None:
    raw = str(value or "").strip()
    if not raw:
        return None
    if raw.startswith("http://") or raw.startswith("https://"):
        parsed = urlparse(raw)
        if parsed.scheme and parsed.netloc:
            return f"{parsed.scheme}://{parsed.netloc}"
        return None
    host = raw.replace("http://", "").replace("https://", "").strip().strip("/")
    if not host:
        return None
    return f"https://{host}"


def _resolve_allowed_origins() -> list[str]:
    explicit = _split_csv_env("API_ALLOWED_ORIGINS")
    if explicit:
        return explicit

    candidates = [
        _origin_from_url(os.getenv("NEXT_PUBLIC_SITE_URL")),
        _origin_from_url(os.getenv("NEXT_PUBLIC_API_URL")),
        _origin_from_url(os.getenv("APP_HOST")),
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:3001",
        "http://127.0.0.1:3001",
        "http://localhost:8000",
        "http://127.0.0.1:8000",
    ]

    seen: set[str] = set()
    resolved: list[str] = []
    for origin in candidates:
        if not origin or origin in seen:
            continue
        seen.add(origin)
        resolved.append(origin)
    return resolved

# Point to the shared static directory inside the container
# This must be the same volume mounted at /static in docker-compose
STATIC_DIR = os.getenv("STATIC_ROOT", "/static")
UPLOAD_DIR = os.path.join(STATIC_DIR, "uploads")
TEMP_DIR = os.path.join(STATIC_DIR, "temp")

# Admin
ADMIN_API_SECRET = os.getenv("ADMIN_API_SECRET")
API_ALLOWED_ORIGINS = _resolve_allowed_origins()
ALLOW_TEMPLATE_MUTATIONS = os.getenv("ALLOW_TEMPLATE_MUTATIONS", "false").strip().lower() in {"1", "true", "yes", "on"}

# Free plan settings (for anonymous/free users)
FREE_PLAN_CREDITS = int(os.getenv("FREE_PLAN_CREDITS", "50"))
FREE_PLAN_UPLOAD_LIMIT = int(os.getenv("FREE_PLAN_UPLOAD_LIMIT", "15"))

# Rate Limiting
RATE_LIMIT_GLOBAL = os.getenv("RATE_LIMIT_GLOBAL", "100/minute")

# Guest and storage variables removed; guest users and Supabase Storage uploads are no longer supported by the API.
