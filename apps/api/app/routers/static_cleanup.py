from __future__ import annotations

from typing import Dict, Any, List, Optional

import os

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel

from app.config import STATIC_DIR, RATE_LIMIT_GLOBAL, ADMIN_API_SECRET
from ..limiter import limiter


router = APIRouter(prefix="/v1/static", tags=["static"])


class CleanupRequest(BaseModel):
    paths: List[str]


def _require_admin(secret_header: Optional[str]) -> None:
    if not ADMIN_API_SECRET:
        raise HTTPException(status_code=403, detail="Static cleanup not configured")
    if not secret_header or secret_header != ADMIN_API_SECRET:
        raise HTTPException(status_code=403, detail="Forbidden")


def _cleanup_empty_parents(path: str, base: str) -> None:
    base_abs = os.path.abspath(base or "/static")
    uploads_root = os.path.join(base_abs, "uploads")
    temp_root = os.path.join(base_abs, "temp")
    processed_root = os.path.join(base_abs, "processed")
    exports_root = os.path.join(base_abs, "exports")
    roots = {base_abs, uploads_root, temp_root, processed_root, exports_root}

    cur = os.path.dirname(os.path.abspath(path))
    while cur.startswith(base_abs.rstrip(os.sep) + os.sep) and cur not in roots:
        try:
            os.rmdir(cur)
        except OSError:
            break
        cur = os.path.dirname(cur)


@router.post("/cleanup_local")
@limiter.limit(RATE_LIMIT_GLOBAL)
def cleanup_local_static(request: Request, payload: CleanupRequest, x_admin_secret: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    _require_admin(x_admin_secret)
    """Delete specific local static files under STATIC_DIR.

    The frontend passes web-style or static-style paths, e.g.:
    - "static://uploads/foo.png"
    - "/static/uploads/foo.png"
    - "static/uploads/foo.png"

    For each path we normalize it into an absolute path under STATIC_DIR and
    attempt to remove the file. Any errors are swallowed per-file so the
    overall operation is best-effort.
    """

    deleted = 0
    failed = 0

    base = os.path.abspath(STATIC_DIR or "/static")

    for raw in payload.paths or []:
        if not raw:
            failed += 1
            continue

        p = str(raw)
        rel: Optional[str] = None

        # Normalize supported prefixes into a relative path under STATIC_DIR
        if p.startswith("static://"):
            rel = p[len("static://") :].lstrip("/")
        elif p.startswith("/static/"):
            rel = p[len("/static/") :]
        elif p.startswith("static/"):
            rel = p[len("static/") :]
        else:
            # If it already looks like a bare relative path, keep as-is; for
            # absolute paths or URLs we skip deletion for safety.
            if os.path.isabs(p) or p.startswith("http://") or p.startswith("https://"):
                failed += 1
                continue
            rel = p.lstrip("/")

        abs_path = os.path.abspath(os.path.join(base, rel)) if rel else None
        if not abs_path:
            failed += 1
            continue

        # Safety: never delete outside STATIC_DIR
        if not abs_path.startswith(base.rstrip(os.sep) + os.sep) and abs_path != base:
            failed += 1
            continue

        try:
            if os.path.exists(abs_path) and os.path.isfile(abs_path):
                os.remove(abs_path)
                deleted += 1
                _cleanup_empty_parents(abs_path, base)
            else:
                failed += 1
        except Exception:
            failed += 1

    return {"success": True, "deleted": deleted, "failed": failed}
