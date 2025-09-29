from typing import Dict, Any, Optional
from fastapi import APIRouter, Header, HTTPException, Request

from ..celery_client import celery_app, record_task
from ..schemas import (
    CutoutRequest,
    CutoutsWithMasksRequest,
    CutoutsBatchRequest,
    VisionManualSegmentRequest,
    AutoMaskAndSelectRequest,
)
from ..auth import get_bearer_token
from .auth import verify_any_token
from ..redis_client import ensure_defaults, get_credits, consume_credits

router = APIRouter(prefix="/v1/vision", tags=["vision"])


@router.post("/apply-cutout")
def vision_apply_cutout(payload: CutoutRequest, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    kwargs = payload.model_dump()
    kwargs["owner_id"] = owner_id
    task = celery_app.send_task(
        "tasks.apply_cutout",
        kwargs=kwargs,
    )
    record_task(task.id, "vision.apply_cutout", payload.model_dump(), owner_id=owner_id, workflow_id=payload.workflow_id, step_id=payload.step_id)
    return {"task_id": task.id, "status": "queued"}


@router.post("/apply-cutouts-with-masks")
def vision_apply_cutouts_with_masks(payload: CutoutsWithMasksRequest, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    kwargs = payload.model_dump()
    kwargs["owner_id"] = owner_id
    task = celery_app.send_task(
        "tasks.apply_cutouts_with_masks",
        kwargs=kwargs,
    )
    record_task(task.id, "vision.apply_cutouts_with_masks", payload.model_dump(), owner_id=owner_id, workflow_id=payload.workflow_id, step_id=payload.step_id)
    return {"task_id": task.id, "status": "queued"}


@router.post("/apply-cutouts-with-masks-batch")
def vision_apply_cutouts_with_masks_batch(payload: CutoutsBatchRequest, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    kwargs = payload.model_dump()
    kwargs["owner_id"] = owner_id
    task = celery_app.send_task(
        "tasks.apply_cutouts_with_masks_batch",
        kwargs=kwargs,
    )
    record_task(task.id, "vision.apply_cutouts_with_masks_batch", payload.model_dump(), owner_id=owner_id, workflow_id=payload.workflow_id, step_id=payload.step_id)
    return {"task_id": task.id, "status": "queued"}


@router.post("/auto-mask-and-select")
def vision_auto_mask_and_select(payload: AutoMaskAndSelectRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    # Determine plan from claims and enforce 1 credit for free/anonymous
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
        
        # Calculate credits needed: 1 per target image + 1 for vision_llm call
        num_targets = len(payload.targets) if payload.targets else 0
        credits_needed = num_targets + 1  # 1 per image + 1 for vision LLM
        
        cur = get_credits(owner_id)
        if cur < credits_needed:
            raise HTTPException(status_code=403, detail=f"Insufficient credits. Need {credits_needed}, have {cur}. Upgrade to continue.")
        
        # Consume credits upfront
        consume_credits(owner_id, credits_needed)
        
    kwargs = payload.model_dump()
    kwargs["owner_id"] = owner_id
    task = celery_app.send_task(
        "tasks.auto_mask_and_select",
        kwargs=kwargs,
    )
    record_task(task.id, "vision.auto_mask_and_select", payload.model_dump(), owner_id=owner_id, workflow_id=payload.workflow_id, step_id=payload.step_id)
    return {"task_id": task.id, "status": "queued"}


@router.post("/manual-segment")
def vision_manual_segment(payload: VisionManualSegmentRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    # Determine plan from claims and enforce 1 credit for free/anonymous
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
        cur = get_credits(owner_id)
        if cur <= 0:
            raise HTTPException(status_code=403, detail="Insufficient credits. Upgrade to continue.")
        consume_credits(owner_id, 1)
    kwargs = payload.model_dump()
    kwargs["owner_id"] = owner_id
    # Ensure workflow/step IDs are passed
    if payload.workflow_id:
        kwargs["workflow_id"] = payload.workflow_id
    if payload.step_id:
        kwargs["step_id"] = payload.step_id

    task = celery_app.send_task(
        "tasks.manual_segment",
        kwargs=kwargs,
    )
    record_task(task.id, "vision.manual_segment", payload.model_dump(), owner_id=owner_id, workflow_id=payload.workflow_id, step_id=payload.step_id)
    return {"task_id": task.id, "status": "queued"}
