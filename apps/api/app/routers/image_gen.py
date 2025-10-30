from __future__ import annotations

from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Header, HTTPException, Request

from ..celery_client import celery_app, record_task
from ..auth import get_bearer_token
from .auth import verify_any_token
from ..redis_client import ensure_defaults, get_credits, consume_credits
from ..schemas import ImageGenerateRequest, ImageUpscaleRequest
from shared.models.image_providers import list_providers, default_model_for_mode

router = APIRouter(prefix="/v1/image", tags=["image-gen"])


@router.get("/providers")
def image_providers(authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    return {"providers": list_providers(), "defaults": {"inpaint": default_model_for_mode("inpaint")}}


@router.post("/generate")
def image_generate(payload: ImageGenerateRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Determine plan from claims (align with vision endpoints)
    plan = None
    try:
        plan = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan = None
    normalized_plan = (plan or "free").lower()

    # Enforce credits for free/anonymous: 2 credits per image for image models
    if normalized_plan in {"free", "anon", "anonymous"}:
        guest_ref = request.cookies.get("guest_ref")
        ensure_defaults(owner_id, plan=normalized_plan, guest_ref=guest_ref)
        num_items = len(payload.items or [])
        credits_needed = 2 * num_items
        cur = get_credits(owner_id)
        if cur < credits_needed:
            raise HTTPException(status_code=403, detail=f"Insufficient credits. Need {credits_needed}, have {cur}. Upgrade to continue.")
        # Consume credits upfront
        if credits_needed > 0:
            consume_credits(owner_id, credits_needed)

    kwargs = payload.model_dump()
    kwargs["owner_id"] = owner_id
    # Remove fields not accepted by the celery task signature
    kwargs.pop("mode", None)
    if not kwargs.get("prompt"):
        kwargs["prompt"] = "Fill or replace background"

    # Route by mode; currently only 'inpaint' is supported
    mode = (payload.mode or "").strip().lower()
    if mode not in {"inpaint"}:
        raise HTTPException(status_code=400, detail=f"Unsupported mode: {payload.mode}")

    task = celery_app.send_task(
        "tasks.image_gen_inpaint_batch",
        kwargs=kwargs,
    )
    record_task(task.id, "image.generate", payload.model_dump(), owner_id=owner_id, workflow_id=payload.workflow_id, step_id=payload.step_id)
    return {"task_id": task.id, "status": "queued"}


@router.post("/upscale")
def image_upscale(payload: ImageUpscaleRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Determine plan and enforce credits similar to inpaint (2 per image)
    plan = None
    try:
        plan = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan = None
    normalized_plan = (plan or "free").lower()

    if normalized_plan in {"free", "anon", "anonymous"}:
        guest_ref = request.cookies.get("guest_ref")
        ensure_defaults(owner_id, plan=normalized_plan, guest_ref=guest_ref)
        num_items = len(payload.items or [])
        credits_needed = 2 * num_items
        cur = get_credits(owner_id)
        if cur < credits_needed:
            raise HTTPException(status_code=403, detail=f"Insufficient credits. Need {credits_needed}, have {cur}. Upgrade to continue.")
        if credits_needed > 0:
            consume_credits(owner_id, credits_needed)

    kwargs = payload.model_dump()
    kwargs["owner_id"] = owner_id

    task = celery_app.send_task(
        "tasks.image_gen_upscale_batch",
        kwargs=kwargs,
    )
    record_task(task.id, "image.upscale", payload.model_dump(), owner_id=owner_id, workflow_id=payload.workflow_id, step_id=payload.step_id)
    return {"task_id": task.id, "status": "queued"}
