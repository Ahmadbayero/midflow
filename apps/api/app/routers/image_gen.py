from __future__ import annotations

from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Header, HTTPException, Request
import logging

from ..celery_client import celery_app, record_task
from ..auth import get_bearer_token
from .auth import verify_any_token
from ..redis_client import ensure_defaults, get_credits, consume_credits
from ..schemas import ImageGenerateRequest, ImageUpscaleRequest
from shared.models.image_providers import list_providers, default_model_for_mode
from shared.models.image_model_advanced_params import get_image_model_advanced_params
from shared.models.provider_pricing import get_credits_per_unit

from ..config import RATE_LIMIT_GLOBAL
from ..limiter import limiter

router = APIRouter(prefix="/v1/image", tags=["image-gen"])
logger = logging.getLogger(__name__)


def _is_public_tool_session(workflow_id: Optional[str]) -> bool:
    return str(workflow_id or "").startswith("public-tool-session:")


@router.get("/providers")
@limiter.limit(RATE_LIMIT_GLOBAL)
def image_providers(request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    """List image generation/editing providers and models.

    This endpoint is intentionally callable without authentication so that the
    editor UI can populate provider/model pickers even before a user signs in
    or while using anonymous/guest flows. When an Authorization header is
    present we still attempt to verify it, but auth failures are treated as
    anonymous for this metadata-only endpoint.
    """

    owner_id: Optional[str] = None
    token = get_bearer_token(authorization)
    if token:
        try:
            claims = verify_any_token(token)
            owner_id = claims.get("sub") or None
        except Exception:
            owner_id = None

    providers = list_providers()

    # Enrich provider models with *static* advanced-parameter metadata from
    # a local registry. This avoids any per-request network calls to
    # Replicate or AtlasCloud while still giving the frontend enough
    # information to render an "Advanced" panel for curated models.
    try:
        for prov in providers:
            try:
                if not isinstance(prov, dict):
                    continue
                pid = prov.get("id")
                models = prov.get("models") or []
                if not isinstance(models, list):
                    continue

                for m in models:
                    try:
                        if not isinstance(m, dict):
                            continue
                        mid = m.get("id")
                        if not isinstance(mid, str) or not mid:
                            continue
                        m["credits_per_generation"] = get_credits_per_unit(str(pid or ""), mid)
                        adv = get_image_model_advanced_params(str(pid or ""), mid)
                        if adv:
                            m["advanced_params"] = adv
                    except Exception:
                        logger.exception("[image_providers] Failed to attach static advanced_params for model %s", m)
                        continue
            except Exception:
                logger.exception("[image_providers] Failed to enrich provider with static advanced params")
                continue
    except Exception:
        logger.exception("[image_providers] Unexpected error while enriching providers with static advanced params")

    return {
        "providers": providers,
        "defaults": {
            "inpaint": default_model_for_mode("inpaint"),
            "text_to_image": default_model_for_mode("text_to_image"),
        },
    }


@router.post("/generate")
@limiter.limit(RATE_LIMIT_GLOBAL)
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

    # Enforce credits for all plans using shared per-model pricing metadata.
    guest_ref = None
    try:
        guest_ref = request.cookies.get("guest_ref") if normalized_plan in {"free", "anon", "anonymous"} else None
    except Exception:
        guest_ref = None
    ensure_defaults(owner_id, plan=normalized_plan, guest_ref=guest_ref)
    if _is_public_tool_session(payload.workflow_id):
        credits_needed = 0
    else:
        num_items = len(payload.items or [])
        credits_per_item = get_credits_per_unit(payload.provider_id, payload.model_id)
        credits_needed = credits_per_item * num_items
        cur = get_credits(owner_id)
        if cur < credits_needed:
            raise HTTPException(status_code=403, detail=f"Insufficient credits. Need {credits_needed}, have {cur}. Upgrade to continue.")
        if credits_needed > 0:
            consume_credits(owner_id, credits_needed)

    kwargs = payload.model_dump()
    kwargs["owner_id"] = owner_id
    # Remove fields not accepted by the celery task signature
    kwargs.pop("mode", None)
    mode = (payload.mode or "").strip().lower()
    # For inpaint, provide a sensible default prompt when omitted
    if mode == "inpaint" and not kwargs.get("prompt"):
        kwargs["prompt"] = "Fill or replace background"
    # For text-to-image, require at least one prompt (global or per-item)
    if mode in {"text_to_image", "txt2img", "text2image", "text_to_image_sequential", "txt2img_sequential"}:
        has_global = bool((kwargs.get("prompt") or "").strip())
        has_any_item = False
        try:
            for it in kwargs.get("items") or []:
                p = (it or {}).get("prompt")
                if isinstance(p, str) and p.strip():
                    has_any_item = True
                    break
        except Exception:
            has_any_item = False
        if not (has_global or has_any_item):
            raise HTTPException(status_code=400, detail="Missing prompt for text-to-image generation")

    # Route by mode
    if mode == "inpaint":
        task = celery_app.send_task(
            "tasks.image_gen_inpaint_batch",
            kwargs=kwargs,
        )
    elif mode in {"text_to_image", "txt2img", "text2image"}:
        task = celery_app.send_task(
            "tasks.image_gen_text_to_image_batch",
            kwargs=kwargs,
        )
    elif mode in {"text_to_image_sequential", "txt2img_sequential"}:
        task = celery_app.send_task(
            "tasks.image_gen_text_to_image_sequential",
            kwargs=kwargs,
        )
    else:
        raise HTTPException(status_code=400, detail=f"Unsupported mode: {payload.mode}")
    record_task(task.id, "image.generate", payload.model_dump(), owner_id=owner_id, workflow_id=payload.workflow_id, step_id=payload.step_id)
    return {"task_id": task.id, "status": "queued"}


@router.post("/upscale")
@limiter.limit(RATE_LIMIT_GLOBAL)
def image_upscale(payload: ImageUpscaleRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Determine plan and enforce credits using shared per-model pricing metadata.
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
        num_items = len(payload.items or [])
        credits_per_item = get_credits_per_unit(payload.provider_id, payload.model_id)
        credits_needed = credits_per_item * num_items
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
