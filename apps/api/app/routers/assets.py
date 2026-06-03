from __future__ import annotations

from typing import Any, Dict, List, Optional

import json
import os
import uuid

from fastapi import APIRouter, File, Form, Header, HTTPException, UploadFile, Request

from ..auth import get_bearer_token
from ..routers.auth import verify_any_token
from ..config import UPLOAD_DIR, RATE_LIMIT_GLOBAL
from ..limiter import limiter
from ..db import db_enabled, db_insert, db_select_where, now_iso
from ..redis_client import ensure_defaults, get_credits, consume_credits
from ai.executor.orchestrator import call_tool
from ai.utils.elevenlabs import list_voices as eleven_list_voices
from ai.utils.tts_provider import get_active_tts_provider_name, list_tts_voices, tts_supports_voice_clone


router = APIRouter(prefix="/v1/assets", tags=["assets"])


ALLOWED_AUDIO_EXTENSIONS = {".mp3", ".wav", ".m4a", ".ogg"}


def _ext(name: str) -> str:
    dot = name.rfind(".")
    return name[dot:].lower() if dot != -1 else ""


@router.get("/voices")
@limiter.limit(RATE_LIMIT_GLOBAL)
def list_voice_assets(request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    """List saved voice assets for the current user.

    Results are stored in an optional Supabase table `voice_assets`. If the
    table does not exist or DB is disabled, this returns an empty list.
    """
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")

    claims = verify_any_token(token)
    sub: Optional[str] = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    rows: List[Dict[str, Any]] = []
    if db_enabled():
        try:
            rows = db_select_where("voice_assets", {"owner_id": sub}, order_by="created_at", desc=True)  # type: ignore[arg-type]
        except Exception:
            rows = []
    return {"voices": rows or []}


@router.get("/tts/voices")
@limiter.limit(RATE_LIMIT_GLOBAL)
def list_provider_tts_voices(request: Request, model_id: Optional[str] = None, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")

    claims = verify_any_token(token)
    sub: Optional[str] = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    provider = get_active_tts_provider_name(model_id)
    if provider == "replicate":
        return {"provider": provider, "voices": list_tts_voices(model_id)}

    try:
        payload = eleven_list_voices()
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Failed to list ElevenLabs voices: {e}")

    voices: List[Dict[str, Any]] = []
    if isinstance(payload, dict):
        raw_voices = payload.get("voices") or []
        if isinstance(raw_voices, list):
            for v in raw_voices:
                if not isinstance(v, dict):
                    continue
                voice_id = v.get("voice_id") or v.get("id")
                name = v.get("name")
                if not isinstance(voice_id, str) or not voice_id:
                    continue
                if not isinstance(name, str) or not name.strip():
                    continue
                voices.append(
                    {
                        "id": voice_id,
                        "voice_id": voice_id,
                        "name": name,
                        "category": v.get("category"),
                        "description": v.get("description"),
                        "labels": v.get("labels"),
                        "preview_url": v.get("preview_url"),
                    }
                )

    return {"provider": provider, "voices": voices}


@router.get("/elevenlabs/voices")
@limiter.limit(RATE_LIMIT_GLOBAL)
def list_elevenlabs_voices(request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    """List ElevenLabs voices available to the account.

    This proxies GET /v1/voices from ElevenLabs using the server-side API key.
    It is separate from `/v1/assets/voices`, which only returns cloned voices
    stored as voice assets.
    """
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")

    claims = verify_any_token(token)
    sub: Optional[str] = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    try:
        payload = eleven_list_voices()
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Failed to list ElevenLabs voices: {e}")

    voices: List[Dict[str, Any]] = []
    if isinstance(payload, dict):
        raw_voices = payload.get("voices") or []
        if isinstance(raw_voices, list):
            for v in raw_voices:
                if not isinstance(v, dict):
                    continue
                voice_id = v.get("voice_id") or v.get("id")
                name = v.get("name")
                if not isinstance(voice_id, str) or not voice_id:
                    continue
                if not isinstance(name, str) or not name.strip():
                    continue
                voices.append(
                    {
                        "id": voice_id,
                        "voice_id": voice_id,
                        "name": name,
                        "category": v.get("category"),
                        "description": v.get("description"),
                        "labels": v.get("labels"),
                        "preview_url": v.get("preview_url"),
                    }
                )

    return {"voices": voices}


@router.post("/voices/clone")
@limiter.limit(RATE_LIMIT_GLOBAL)
async def clone_voice_asset(
    request: Request,
    file: UploadFile = File(...),
    name: str = Form(...),
    description: Optional[str] = Form(default=None),
    labels: Optional[str] = Form(default=None),
    workflow_id: Optional[str] = Form(default=None),
    step_id: Optional[str] = Form(default=None),
    authorization: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    """Clone a new voice asset using ElevenLabs voice cloning.

    This endpoint:
      1. Authenticates the user via Supabase JWT.
      2. Enforces a small credit cost per clone (currently 5 credits).
      3. Saves the uploaded audio sample under /static/uploads/voices.
      4. Calls the registry-backed tool `voice.gen.voice_clone` via the MCP
         orchestrator, which delegates to the worker.
      5. Persists the resulting voice metadata to an optional `voice_assets`
         table (if present) and returns the asset payload.
    """
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")

    claims = verify_any_token(token)
    sub: Optional[str] = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    if not tts_supports_voice_clone():
        raise HTTPException(status_code=400, detail="Voice cloning is unavailable for the active TTS provider")

    # Credits: charge a fixed amount per clone (5 credits)
    try:
        plan = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan = None
    normalized_plan = (plan or "free").lower()
    # Ensure defaults for credit bookkeeping
    ensure_defaults(sub, plan=normalized_plan)
    cur = get_credits(sub)
    cost_per_clone = 5
    if cur < cost_per_clone:
        raise HTTPException(status_code=403, detail="Insufficient credits to clone a new voice. Upgrade to continue.")

    # Basic validation for audio file
    ext = _ext(file.filename or "")
    if ext not in ALLOWED_AUDIO_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid file format. Supported audio types: {', '.join(sorted(ALLOWED_AUDIO_EXTENSIONS))}",
        )

    # Save audio file under /static/uploads/voices
    voice_upload_dir = os.path.join(UPLOAD_DIR, "voices")
    os.makedirs(voice_upload_dir, exist_ok=True)
    unique_filename = f"{uuid.uuid4()}{ext}"
    file_path = os.path.join(voice_upload_dir, unique_filename)

    try:
        content = await file.read()
        with open(file_path, "wb") as f:
            f.write(content)
    except Exception as e:
        try:
            if os.path.exists(file_path):
                os.remove(file_path)
        except Exception:
            pass
        raise HTTPException(status_code=400, detail=f"Failed to save audio file: {e}")

    # static:// URI used by the worker/MCP to resolve to /static/uploads/voices/...
    audio_uri = f"static://uploads/voices/{unique_filename}"

    # Parse labels JSON if provided
    labels_obj: Optional[Dict[str, Any]] = None
    if labels:
        try:
            labels_obj = json.loads(labels)
            if not isinstance(labels_obj, dict):
                labels_obj = None
        except Exception:
            labels_obj = None

    # Call the registry-backed voice.gen.voice_clone tool via orchestrator
    try:
        tool_args: Dict[str, Any] = {
            "audio_uri": audio_uri,
            "name": name,
            "description": description,
            "labels": labels_obj,
            "owner_id": sub,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
        payload = call_tool("voice.gen.voice_clone", tool_args)
    except Exception as e:
        # Do not delete the uploaded sample; it may still be useful for debugging.
        raise HTTPException(status_code=500, detail=f"Voice cloning failed: {e}")

    # Extract ElevenLabs voice metadata from application/json artifact
    voice_meta: Dict[str, Any] = {}
    try:
        arts = payload.get("artifacts", []) if isinstance(payload, dict) else []
        for art in arts or []:
            if isinstance(art, dict) and art.get("type") == "application/json":
                meta = art.get("metadata") or {}
                res = meta.get("result")
                if isinstance(res, dict):
                    # Our Celery task returns {success, result: <elevenlabs-payload>, ...}
                    inner = res.get("result") if isinstance(res.get("result"), dict) else res
                    if isinstance(inner, dict):
                        voice_meta = inner
                        break
        if not voice_meta and isinstance(payload, dict):
            # Fallback: sometimes the result may be returned directly
            res = payload.get("result") if isinstance(payload.get("result"), dict) else payload
            if isinstance(res, dict):
                voice_meta = res
    except Exception:
        voice_meta = {}

    voice_id = None
    if isinstance(voice_meta, dict):
        voice_id = voice_meta.get("voice_id") or voice_meta.get("id")
    if not isinstance(voice_id, str) or not voice_id:
        raise HTTPException(status_code=500, detail="Voice cloning succeeded but no voice_id was returned by provider")

    # Consume credits only after a successful clone
    try:
        consume_credits(sub, cost_per_clone)
    except Exception:
        # Non-fatal; cloning already succeeded
        pass

    # Build asset row
    asset: Dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "owner_id": sub,
        "name": name,
        "provider": "elevenlabs",
        "voice_id": voice_id,
        "description": description,
        "labels": labels_obj or voice_meta.get("labels"),
        "sample_uri": audio_uri,
        "created_at": now_iso(),
    }

    # Best-effort persistence to Supabase (optional voice_assets table)
    if db_enabled():
        try:
            asset = db_insert("voice_assets", asset)
        except Exception:
            # Soft-fail; asset dict is still returned to caller
            pass

    return {"success": True, "voice": asset}
