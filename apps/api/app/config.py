import os

# Shared configuration for the API service
REDIS_URL = os.getenv("REDIS_URL", "redis://redis:6379/0")
SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_ANON_KEY")
SUPABASE_JWT_SECRET = os.getenv("SUPABASE_JWT_SECRET")

# Point to the shared static directory inside the container
# This must be the same volume mounted at /static in docker-compose
STATIC_DIR = os.getenv("STATIC_ROOT", "/static")
UPLOAD_DIR = os.path.join(STATIC_DIR, "uploads")
TEMP_DIR = os.path.join(STATIC_DIR, "temp")


# Admin
ADMIN_API_SECRET = os.getenv("ADMIN_API_SECRET")

# Free plan settings (for anonymous/free users)
FREE_PLAN_CREDITS = int(os.getenv("FREE_PLAN_CREDITS", "50"))
FREE_PLAN_UPLOAD_LIMIT = int(os.getenv("FREE_PLAN_UPLOAD_LIMIT", "15"))

# Rate Limiting
RATE_LIMIT_GLOBAL = os.getenv("RATE_LIMIT_GLOBAL", "100/minute")

# Guest and storage variables removed; guest users and Supabase Storage uploads are no longer supported by the API.
