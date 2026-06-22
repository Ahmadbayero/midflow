from __future__ import annotations

from typing import Any, Dict, Optional
from fastapi import APIRouter, Header, HTTPException, Request
import logging

from ..celery_client import celery_app, record_task
from ..auth import get_bearer_token
from .auth import verify_any_token
from ..redis_client import ensure_defaults, get_credits, consume_credits
from ..schemas import AudioTranscriptionRequest, TtsGenerateRequest
from shared.models.provider_pricing import get_credits_per_unit

from ..config import RATE_LIMIT_GLOBAL
from ..limiter import limiter

router = APIRouter(prefix="/v1/audio", tags=["audio"])
logger = logging.getLogger(__name__)


def _is_public_tool_session(workflow_id: Optional[str]) -> bool:
    return str(workflow_id or "").startswith("public-tool-session:")


@router.post("/transcribe")
@limiter.limit(RATE_LIMIT_GLOBAL)
def audio_transcribe(payload: AudioTranscriptionRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    plan = None
    try:
        plan = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan = None
    normalized_plan = (plan or "free").lower()

    guest_ref = None
    try:
        guest_ref = request.cookies.get("guest_ref") if normalized_plan in {"free", "anon", "anonymous"} else None
    except Exception:
        guest_ref = None
    ensure_defaults(owner_id, plan=normalized_plan, guest_ref=guest_ref)

    if _is_public_tool_session(payload.workflow_id):
        credits_needed = 0
    else:
        credits_needed = get_credits_per_unit(payload.provider_id, payload.model_id)
        cur = get_credits(owner_id)
        if cur < credits_needed:
            raise HTTPException(status_code=403, detail=f"Insufficient credits. Need {credits_needed}, have {cur}. Upgrade to continue.")
        if credits_needed > 0:
            consume_credits(owner_id, credits_needed)

    kwargs = payload.model_dump()
    kwargs["owner_id"] = owner_id

    task = celery_app.send_task(
        "tasks.audio_transcribe",
        kwargs=kwargs,
    )
    record_task(task.id, "audio.transcribe", payload.model_dump(), owner_id=owner_id, workflow_id=payload.workflow_id, step_id=payload.step_id)
    return {"task_id": task.id, "status": "queued"}


@router.post("/tts")
@limiter.limit(RATE_LIMIT_GLOBAL)
def audio_tts(payload: TtsGenerateRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    plan = None
    try:
        plan = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan = None
    normalized_plan = (plan or "free").lower()

    guest_ref = None
    try:
        guest_ref = request.cookies.get("guest_ref") if normalized_plan in {"free", "anon", "anonymous"} else None
    except Exception:
        guest_ref = None
    ensure_defaults(owner_id, plan=normalized_plan, guest_ref=guest_ref)

    if _is_public_tool_session(payload.workflow_id):
        credits_needed = 0
    else:
        total_chars = 0
        for it in payload.items or []:
            text = (it.text or payload.text or "").strip()
            total_chars += max(len(text), 0)
        credits_needed = max(1, (total_chars + 999) // 1000)

        cur = get_credits(owner_id)
        if cur < credits_needed:
            raise HTTPException(status_code=403, detail=f"Insufficient credits. Need {credits_needed}, have {cur}. Upgrade to continue.")
        if credits_needed > 0:
            consume_credits(owner_id, credits_needed)

    kwargs = payload.model_dump()
    kwargs["owner_id"] = owner_id

    task = celery_app.send_task(
        "tasks.voice_gen_text_to_speech",
        kwargs=kwargs,
    )
    record_task(task.id, "audio.tts", payload.model_dump(), owner_id=owner_id, workflow_id=payload.workflow_id, step_id=payload.step_id)
    return {"task_id": task.id, "status": "queued"}
