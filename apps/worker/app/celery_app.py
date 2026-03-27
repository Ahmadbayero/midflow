import os
from celery import Celery, Task

from .config import REDIS_URL

# Env shim for OpenRouter -> OpenAI-compatible providers
if not os.getenv("OPENAI_API_KEY"):
    _openrouter_key = os.getenv("OPENROUTER_API_KEY")
    if _openrouter_key:
        os.environ["OPENAI_API_KEY"] = _openrouter_key
        os.environ.setdefault("OPENAI_BASE_URL", "https://openrouter.ai/api/v1")

class VerboseTask(Task):
    """Custom Task class with larger repr sizes to avoid '...' truncation in logs/events.

    Values can be overridden via environment variables if needed.
    """
    argsrepr_maxsize = int(os.getenv("CELERY_ARGSREPR_MAXSIZE", "200000"))
    kwargsrepr_maxsize = int(os.getenv("CELERY_KWARGSREPR_MAXSIZE", "200000"))
    resultrepr_maxsize = int(os.getenv("CELERY_RESULTREPR_MAXSIZE", "200000"))


celery_app = Celery(
    "selectiontool",
    broker=REDIS_URL,
    backend=REDIS_URL,
    include=[
        "app.tasks.core",
        "app.tasks.ai",
        "app.tasks.vision",
        "app.tasks.image_gen",
        "app.tasks.video_gen",
        "app.tasks.voice_gen",
    ],
    task_cls=VerboseTask,
)
