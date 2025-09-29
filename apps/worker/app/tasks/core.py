from typing import Dict
import time

from app.celery_app import celery_app


@celery_app.task(name="tasks.add")
def add(x: int, y: int) -> int:
    return x + y


@celery_app.task(name="tasks.process_image")
def process_image(asset_path: str) -> Dict[str, str]:
    # Placeholder for image processing pipeline
    time.sleep(1)
    return {"status": "ok", "asset_path": asset_path}
