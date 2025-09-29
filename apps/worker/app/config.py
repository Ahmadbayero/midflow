import os

REDIS_URL = os.getenv("REDIS_URL", "redis://redis:6379/0")

# Worker no longer uses Supabase Storage; related envs have been removed.
