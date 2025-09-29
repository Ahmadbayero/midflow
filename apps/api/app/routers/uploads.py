from __future__ import annotations

from typing import Dict, Any, Optional
from fastapi import APIRouter, UploadFile, File, Form, HTTPException, Header
import os
import uuid
from PIL import Image

from ..auth import get_bearer_token
from ..routers.auth import verify_any_token  # reuse verifier
from ..config import UPLOAD_DIR, FREE_PLAN_UPLOAD_LIMIT
from ..redis_client import ensure_defaults, incr_uploads

router = APIRouter(prefix="/api/uploads", tags=["uploads"])

ALLOWED_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}

os.makedirs(UPLOAD_DIR, exist_ok=True)


def _ext(name: str) -> str:
    dot = name.rfind(".")
    return name[dot:].lower() if dot != -1 else ""


@router.post("/")
async def upload_media(
    file: UploadFile = File(...),
    workflow_id: str | None = Form(default=None),
    step_id: str | None = Form(default=None),
    authorization: str | None = Header(default=None),
) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        # Require Supabase authentication token
        raise HTTPException(status_code=401, detail="Missing bearer token")

    claims = verify_any_token(token)
    sub: Optional[str] = claims.get("sub") or None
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

    ext = _ext(file.filename or "")
    if ext not in ALLOWED_IMAGE_EXTENSIONS:
        raise HTTPException(status_code=400, detail=f"Invalid file format. Supported: {', '.join(sorted(ALLOWED_IMAGE_EXTENSIONS))}")

    # Enforce upload limit for free/anonymous plans
    if normalized_plan in {"free", "anon", "anonymous"}:
        credits, uploads_used = ensure_defaults(sub, plan=normalized_plan)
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

    # Basic metadata
    metadata: Dict[str, Any] = {}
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

    # Increment uploads counter after successful save (for all plans; free plan enforced above)
    try:
        incr_uploads(sub, 1)
    except Exception:
        # Non-fatal
        pass

    response: Dict[str, Any] = {
        "filename": unique_filename,
        "original_filename": file.filename,
        "file_type": "image",
        "file_path": f"/static/uploads/{unique_filename}",
        "metadata": metadata,
    }
    return response
