"""Compatibility shim for legacy imports and Celery entrypoint.

Exposes `celery_app` and imports task modules from the new modular structure.
Prefer running: `celery -A app.celery_app worker -l INFO`.
"""

# Keep OpenRouter -> OpenAI env shim in case some flows still import this module first
import os as _os
if not _os.getenv("OPENAI_API_KEY"):
    _or = _os.getenv("OPENROUTER_API_KEY")
    if _or:
        _os.environ["OPENAI_API_KEY"] = _or
        _os.environ.setdefault("OPENAI_BASE_URL", "https://openrouter.ai/api/v1")

from app.celery_app import celery_app  # noqa: F401
# Import tasks to ensure registration even if Celery include is changed
from app.tasks import core as _core  # noqa: F401
from app.tasks import ai as _ai  # noqa: F401
from app.tasks import vision as _vision  # noqa: F401
