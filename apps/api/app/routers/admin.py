from __future__ import annotations

from typing import Dict, Any, Optional
from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

from ..config import ADMIN_API_SECRET, FREE_PLAN_CREDITS
from ..redis_client import reset_counters, get_counters, add_credits

router = APIRouter(prefix="/v1/admin", tags=["admin"])


class ResetCountersRequest(BaseModel):
    sub: str
    credits: Optional[int] = None
    uploads: Optional[int] = None
    reset_to_free_defaults: bool = False


class AddCreditsRequest(BaseModel):
    sub: str
    credits: int


def _require_admin(secret_header: Optional[str]) -> None:
    if not ADMIN_API_SECRET:
        # If not configured, disallow for safety
        raise HTTPException(status_code=403, detail="Admin API not configured")
    if not secret_header or secret_header != ADMIN_API_SECRET:
        raise HTTPException(status_code=403, detail="Forbidden: invalid admin secret")


@router.get("/counters/{sub}")
def admin_get_counters(sub: str, x_admin_secret: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    _require_admin(x_admin_secret)
    credits, uploads = get_counters(sub)
    return {"sub": sub, "credits": credits, "uploads": uploads}


@router.post("/reset-counters")
def admin_reset_counters(payload: ResetCountersRequest, x_admin_secret: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    _require_admin(x_admin_secret)

    # Determine target values
    tgt_credits: Optional[int] = payload.credits
    tgt_uploads: Optional[int] = payload.uploads

    if payload.reset_to_free_defaults:
        tgt_credits = FREE_PLAN_CREDITS
        tgt_uploads = 0

    # Clamp if provided
    if tgt_credits is not None:
        tgt_credits = max(int(tgt_credits), 0)
    if tgt_uploads is not None:
        tgt_uploads = max(int(tgt_uploads), 0)

    credits, uploads = reset_counters(payload.sub, credits=tgt_credits, uploads=tgt_uploads)
    return {
        "sub": payload.sub,
        "credits": credits,
        "uploads": uploads,
        "reset_to_free_defaults": payload.reset_to_free_defaults,
    }


@router.post("/add-credits")
def admin_add_credits(payload: AddCreditsRequest, x_admin_secret: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    """Add credits to a user's account (incremental). For paying customers after purchase."""
    _require_admin(x_admin_secret)
    
    if payload.credits <= 0:
        raise HTTPException(status_code=400, detail="Credits must be positive")
    
    credits, uploads = add_credits(payload.sub, payload.credits)
    return {
        "sub": payload.sub,
        "credits": credits,
        "uploads": uploads,
        "added": payload.credits,
    }
