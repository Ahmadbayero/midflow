from __future__ import annotations

from typing import Dict, Any, Optional
from fastapi import APIRouter, UploadFile, File, Form, HTTPException, Header, Request
import os
import uuid
from PIL import Image

from ..auth import get_bearer_token
from ..routers.auth import verify_any_token  # reuse verifier
from ..config import UPLOAD_DIR, FREE_PLAN_UPLOAD_LIMIT, RATE_LIMIT_GLOBAL
from ..limiter import limiter
from ..redis_client import ensure_defaults, incr_uploads
from ..storage import upload_to_bucket

router = APIRouter(prefix="/api/uploads", tags=["uploads"])

# Allowed extensions for generic uploads. Historically this endpoint only
# accepted images; we now support videos as well for workflows like
# auto-captioning while preserving the existing image formats.
ALLOWED_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
ALLOWED_VIDEO_EXTENSIONS = {".mp4", ".mov", ".webm", ".mkv"}
ALLOWED_AUDIO_EXTENSIONS = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"}
ALLOWED_UPLOAD_EXTENSIONS = ALLOWED_IMAGE_EXTENSIONS | ALLOWED_VIDEO_EXTENSIONS | ALLOWED_AUDIO_EXTENSIONS
UPLOADS_BUCKET = (os.getenv("SUPABASE_STORAGE_BUCKET") or "uploads").strip()

os.makedirs(UPLOAD_DIR, exist_ok=True)


def _ext(name: str) -> str:
    dot = name.rfind(".")
    return name[dot:].lower() if dot != -1 else ""


@router.post("/")
@limiter.limit(RATE_LIMIT_GLOBAL)
async def upload_media(
    request: Request,
    file: UploadFile = File(...),
    workflow_id: str | None = Form(default=None),
    step_id: str | None = Form(default=None),
    temporary: str | None = Form(default=None),
    authorization: str | None = Header(default=None),
) -> Dict[str, Any]:
    is_public_tool_session = str(workflow_id or "").startswith("public-tool-session:")
    is_temporary_upload = is_public_tool_session or str(temporary or "").strip().lower() in {"1", "true", "yes", "on"}

    token = get_bearer_token(authorization)
    if not token and not is_public_tool_session:
        # Require Supabase authentication token
        raise HTTPException(status_code=401, detail="Missing bearer token")

    sub: Optional[str] = None
    claims = {}
    if token:
        claims = verify_any_token(token)
        sub = claims.get("sub") or None
        if not sub:
            raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    # Extract plan from claims
    plan: Optional[str] = None
    try:
        plan = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan = None
    normalized_plan = (plan or "free").lower()
    guest_ref: Optional[str] = None
    try:
        guest_ref = request.cookies.get("guest_ref") if normalized_plan in {"free", "anon", "anonymous"} else None
    except Exception:
        guest_ref = None

    ext = _ext(file.filename or "")
    if ext not in ALLOWED_UPLOAD_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid file format. Supported: {', '.join(sorted(ALLOWED_UPLOAD_EXTENSIONS))}",
        )

    if ext in ALLOWED_VIDEO_EXTENSIONS:
        file_type = "video"
    elif ext in ALLOWED_AUDIO_EXTENSIONS:
        file_type = "audio"
    else:
        file_type = "image"

    # Enforce upload limit for free/anonymous plans (skip for public-tool sessions)
    if not is_public_tool_session and normalized_plan in {"free", "anon", "anonymous"}:
        credits, uploads_used = ensure_defaults(sub, plan=normalized_plan, guest_ref=guest_ref)
        if uploads_used >= FREE_PLAN_UPLOAD_LIMIT:
            raise HTTPException(status_code=403, detail=f"Upload limit exceeded ({uploads_used}/{FREE_PLAN_UPLOAD_LIMIT}). Upgrade to continue.")

    unique_filename = f"{uuid.uuid4()}{ext}"
    file_path = os.path.join(UPLOAD_DIR, unique_filename)

    # Save file
    try:
        content = await file.read()
        with open(file_path, "wb") as f:
            f.write(content)
    except Exception as e:
        # cleanup
        if os.path.exists(file_path):
            try:
                os.remove(file_path)
            except Exception:
                pass
        raise HTTPException(status_code=400, detail=f"Failed to save file: {str(e)}")

    # Basic metadata: for images, try to extract dimensions; for videos we
    # currently skip metadata extraction here (the client can still send
    # video-specific metadata separately if needed).
    metadata: Dict[str, Any] = {}
    if file_type == "image":
        try:
            with Image.open(file_path) as img:
                metadata = {
                    "width": img.width,
                    "height": img.height,
                    "format": img.format,
                    "mode": img.mode,
                }
        except Exception:
            # Non-fatal; keep metadata empty
            metadata = {}

    # Best-effort durable offload to Supabase storage using workflow/step
    # context so uploads reopen reliably across sessions and containers.
    storage_ref: Optional[Dict[str, str]] = None
    durable_file_path: Optional[str] = None
    if not is_temporary_upload:
        try:
            meta = upload_to_bucket(
                file_path,
                UPLOADS_BUCKET,
                owner_id=sub,
                workflow_id=(workflow_id or None),
                step_id=(step_id or None),
                kind="upload",
            )
            if isinstance(meta, dict) and meta.get("bucket") and meta.get("key"):
                storage_ref = {"bucket": str(meta.get("bucket")), "key": str(meta.get("key"))}
                durable_file_path = (
                    meta.get("public_url")
                    or meta.get("signed_url")
                    or meta.get("url")
                )
                # Also mirror into metadata so existing frontend mapping keeps it.
                metadata["storage_ref"] = storage_ref
        except Exception:
            storage_ref = None
            durable_file_path = None

    # If the file was offloaded successfully, remove the local copy.
    if durable_file_path:
        try:
            if os.path.exists(file_path):
                os.remove(file_path)
        except Exception:
            pass

    # Increment uploads counter after successful save (skip for public-tool sessions)
    if not is_public_tool_session:
        try:
            incr_uploads(sub, 1)
        except Exception:
            # Non-fatal
            pass

    response: Dict[str, Any] = {
        "filename": unique_filename,
        "original_filename": file.filename,
        "file_type": file_type,
        "file_path": durable_file_path or f"/static/uploads/{unique_filename}",
        "metadata": metadata,
    }
    if storage_ref:
        response["storage_ref"] = storage_ref
    if workflow_id:
        response["workflow_id"] = workflow_id
    if step_id:
        response["step_id"] = step_id
    return response
