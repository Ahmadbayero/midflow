from typing import Dict, Any, Optional
from fastapi import APIRouter, Header, HTTPException, Request, Response
import uuid

from ..auth import get_bearer_token, verify_supabase_token
from ..config import FREE_PLAN_CREDITS, FREE_PLAN_UPLOAD_LIMIT, RATE_LIMIT_GLOBAL
from ..limiter import limiter
from ..redis_client import ensure_defaults

router = APIRouter(prefix="/v1/auth", tags=["auth"])


def verify_any_token(token: str) -> Dict[str, Any]:
    """Verify a Supabase JWT token. Guest tokens are no longer supported."""
    return verify_supabase_token(token)


@router.get("/me")
@limiter.limit(RATE_LIMIT_GLOBAL)
def auth_me(request: Request, response: Response, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    # Derive simple user info for UI display
    user_email: Optional[str] = None
    try:
        user_email = claims.get("email") or (claims.get("user_metadata") or {}).get("email")
    except Exception:
        user_email = None
    plan = None
    try:
        plan = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan = None
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Determine provider/anonymous status from claims
    is_anonymous = False
    try:
        app_meta = claims.get("app_metadata") or {}
        provider = (app_meta.get("provider") or "").lower()
        if provider == "anonymous":
            is_anonymous = True
    except Exception:
        pass
    try:
        if claims.get("is_anonymous") is True:
            is_anonymous = True
    except Exception:
        pass

    # Initialize counters with defaults depending on plan
    normalized_plan = (plan or ("anonymous" if is_anonymous else "free")).lower()
    guest_ref: Optional[str] = None
    try:
        guest_ref = request.cookies.get("guest_ref") if request else None
    except Exception:
        guest_ref = None
    if not guest_ref:
        # Issue a durable cookie if missing
        guest_ref = str(uuid.uuid4())
        if response is not None:
            try:
                response.set_cookie(
                    key="guest_ref",
                    value=guest_ref,
                    max_age=60 * 60 * 24 * 180,  # ~6 months
                    httponly=True,
                    samesite="lax",
                )
            except Exception:
                pass
    credits, uploads_used = ensure_defaults(sub, plan=normalized_plan, guest_ref=guest_ref)
    # Determine upload limit for UI
    upload_limit: Optional[int] = FREE_PLAN_UPLOAD_LIMIT if normalized_plan in {"free", "anon", "anonymous"} else None
    return {
        "claims": claims,
        "user": {"email": user_email, "plan": normalized_plan or "free"},
        "credits": {
            "remaining": credits,
            "uploads": uploads_used,
            "limit": upload_limit,
            "free_plan_credits": FREE_PLAN_CREDITS,
        },
    }

