from __future__ import annotations

from typing import Any, Dict, Optional
import logging, math

from fastapi import APIRouter, Header, HTTPException, Request

from ..celery_client import celery_app, record_task
from ..auth import get_bearer_token
from .auth import verify_any_token
from ..redis_client import ensure_defaults, get_credits, consume_credits
from ..schemas import VideoGenerateRequest, VideoExportRequest, TtsGenerateRequest
from shared.models.video_providers import list_providers, default_model_for_mode
from shared.models.video_model_advanced_params import get_video_model_advanced_params
from shared.models.provider_pricing import get_credits_per_unit

from ..config import RATE_LIMIT_GLOBAL
from ..limiter import limiter

router = APIRouter(prefix="/v1/video", tags=["video"])
logger = logging.getLogger(__name__)


def _is_public_tool_session(workflow_id: Optional[str]) -> bool:
    return str(workflow_id or "").startswith("public-tool-session:")


@router.get("/providers")
@limiter.limit(RATE_LIMIT_GLOBAL)
def video_providers(request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    """List video generation/editing providers and models.

    Mirrors the /v1/image/providers endpoint but for text-to-video
    and image-to-video models.
    """
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    providers = list_providers()

    # Enrich provider models with *static* advanced-parameter metadata from
    # a local registry. This mirrors /v1/image/providers but for video
    # models, and avoids any per-request network calls to Replicate or
    # AtlasCloud.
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
                        credits_per_generation = get_credits_per_unit(str(pid or ""), mid)
                        if credits_per_generation <= 2:
                            credits_per_generation = 8
                        m["credits_per_generation"] = credits_per_generation
                        adv = get_video_model_advanced_params(str(pid or ""), mid)
                        if adv:
                            m["advanced_params"] = adv
                    except Exception:
                        logger.exception("[video_providers] Failed to attach static advanced_params for model %s", m)
                        continue
            except Exception:
                logger.exception("[video_providers] Failed to enrich provider with static advanced params")
                continue
    except Exception:
        logger.exception("[video_providers] Unexpected error while enriching providers with static advanced params")

    return {
        "providers": providers,
        "defaults": {
            "text_to_video": default_model_for_mode("text_to_video"),
            "image_to_video": default_model_for_mode("image_to_video"),
        },
    }


@router.post("/generate")
@limiter.limit(RATE_LIMIT_GLOBAL)
def video_generate(payload: VideoGenerateRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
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

    # Compute credits based on requested video duration: 8 credits per second.
    total_seconds = 0.0
    global_opts = payload.options or {}

    def _coerce_seconds(val: Any) -> Optional[float]:
        if isinstance(val, (int, float)):
            v = float(val)
            return v if v > 0 else None
        if isinstance(val, str):
            s = val.strip().lower()
            if s.endswith("s"):
                s = s[:-1]
            try:
                v = float(s)
                return v if v > 0 else None
            except Exception:
                return None
        return None

    for it in payload.items or []:
        item_opts = getattr(it, "options", None) or {}
        sec_val: Any = None
        for key in ("duration_seconds", "duration", "video_length", "seconds"):
            if key in item_opts:
                sec_val = item_opts.get(key)
                break
        if sec_val is None:
            for key in ("duration_seconds", "duration", "video_length", "seconds"):
                if key in global_opts:
                    sec_val = global_opts.get(key)
                    break
        secs = _coerce_seconds(sec_val) or 5.0
        total_seconds += max(secs, 1.0)

    if _is_public_tool_session(payload.workflow_id):
        credits_needed = 0
    else:
        credits_per_second = get_credits_per_unit(payload.provider_id, payload.model_id)
        if credits_per_second <= 2:
            credits_per_second = 8
        credits_needed = int(math.ceil(total_seconds * float(credits_per_second))) if total_seconds > 0 else 0
        cur = get_credits(owner_id)
        if cur < credits_needed:
            raise HTTPException(status_code=403, detail=f"Insufficient credits. Need {credits_needed}, have {cur}. Upgrade to continue.")
        if credits_needed > 0:
            consume_credits(owner_id, credits_needed)

    kwargs = payload.model_dump()
    kwargs["owner_id"] = owner_id
    kwargs.pop("mode", None)
    mode = (payload.mode or "").strip().lower()

    if mode in {"text_to_video", "txt2vid", "txt2video"}:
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
            raise HTTPException(status_code=400, detail="Missing prompt for text-to-video generation")

        task = celery_app.send_task(
            "tasks.video_gen_text_to_video_batch",
            kwargs=kwargs,
        )
    elif mode in {"image_to_video", "img2vid", "i2v"}:
        # Require that each item has an init image path for image-conditioned video
        missing_init = False
        try:
            for it in kwargs.get("items") or []:
                if not (it.get("init_image_path") or it.get("init_image_uri") or it.get("image_path")):
                    missing_init = True
                    break
        except Exception:
            missing_init = True
        if missing_init:
            raise HTTPException(status_code=400, detail="Missing init image for one or more image-to-video items")

        task = celery_app.send_task(
            "tasks.video_gen_image_to_video_batch",
            kwargs=kwargs,
        )
    elif mode in {"image_to_video_sequential", "img2vid_sequential", "i2v_sequential"}:
        task = celery_app.send_task(
            "tasks.video_gen_image_to_video_sequential",
            kwargs=kwargs,
        )
    elif mode in {"video_to_video", "v2v", "kling_motion"}:
        task = celery_app.send_task(
            "tasks.video_gen_video_to_video_batch",
            kwargs=kwargs,
        )
    elif mode in {"video_lipsync", "lipsync", "lip_sync"}:
        task = celery_app.send_task(
            "tasks.video_gen_video_lipsync_batch",
            kwargs=kwargs,
        )
    elif mode in {"auto_caption", "caption", "auto_caption_batch"}:
        kwargs.pop("prompt", None)
        task = celery_app.send_task(
            "tasks.video_gen_auto_caption_batch",
            kwargs=kwargs,
        )
    else:
        raise HTTPException(status_code=400, detail=f"Unsupported mode: {payload.mode}")

    record_task(
        task.id,
        "video.generate",
        payload.model_dump(),
        owner_id=owner_id,
        workflow_id=payload.workflow_id,
        step_id=payload.step_id,
    )
    return {"task_id": task.id, "status": "queued"}


@router.post("/export")
@limiter.limit(RATE_LIMIT_GLOBAL)
def video_export(payload: VideoExportRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    """Export a timeline to a video file using ffmpeg.
    
    Takes the timeline tracks with clips, processes them through ffmpeg
    to trim and concatenate, and returns the URL of the exported video.
    """
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Validate we have at least one visual track (video or images) with clips.
    video_track = None
    has_visual = False
    for t in payload.tracks:
        tid = (t.id or "").lower()
        if tid == "video" and t.clips:
            video_track = t
        if tid in {"video", "image", "images"} and t.clips:
            has_visual = True

    if not has_visual:
        raise HTTPException(status_code=400, detail="No visual clips (video or images) found")

    # Calculate total duration for credits (1 credit per second of output)
    # from the effective timeline end so overlaps/transitions do not overcount.
    max_end = 0.0
    for t in payload.tracks:
        for clip in t.clips:
            try:
                end_val = float(clip.endTime or 0.0)
            except Exception:
                end_val = 0.0
            if end_val <= 0:
                try:
                    start = float(clip.startTime or 0.0)
                except Exception:
                    start = 0.0
                try:
                    dur = float(clip.duration or 0.0)
                except Exception:
                    dur = 0.0
                end_val = start + max(0.0, dur)
            if end_val > max_end:
                max_end = end_val
    total_duration = max_end

    credits_needed = int(math.ceil(total_duration)) if total_duration > 0 else 1
    
    # Check credits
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

    cur = get_credits(owner_id)
    if cur < credits_needed:
        raise HTTPException(status_code=403, detail=f"Insufficient credits. Need {credits_needed}, have {cur}. Upgrade to continue.")
    if credits_needed > 0:
        consume_credits(owner_id, credits_needed)

    # Convert tracks to dict format for celery
    tracks_data = []
    for t in payload.tracks:
        track_dict = {
            "id": t.id,
            "clips": [
                {
                    "id": c.id,
                    "url": c.url,
                    "startTime": c.startTime,
                    "endTime": c.endTime,
                    "duration": c.duration,
                    "mediaOffset": c.mediaOffset or 0.0,
                    "volume": c.volume if c.volume is not None else 1.0,
                    "speed": c.speed if c.speed is not None else 1.0,
                    "transition": (
                        {
                            "type": c.transition.type,
                            "duration": c.transition.duration,
                            "previousClipId": c.transition.previousClipId,
                        }
                        if c.transition is not None
                        else None
                    ),
                }
                for c in t.clips
            ],
        }
        tracks_data.append(track_dict)

    task = celery_app.send_task(
        "tasks.video_export_timeline",
        kwargs={
            "tracks": tracks_data,
            "width": payload.width,
            "height": payload.height,
            "fps": payload.fps,
            "format": payload.format or "mp4",
            "owner_id": owner_id,
            "workflow_id": payload.workflow_id,
        },
    )

    record_task(
        task.id,
        "video.export",
        {"tracks_count": len(tracks_data), "total_duration": total_duration},
        owner_id=owner_id,
        workflow_id=payload.workflow_id,
        step_id=None,
    )
    return {"task_id": task.id, "status": "queued"}
