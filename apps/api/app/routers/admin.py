from __future__ import annotations

from typing import Dict, Any, Optional, List
from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel

from ..config import ADMIN_API_SECRET, FREE_PLAN_CREDITS, RATE_LIMIT_GLOBAL
from ..limiter import limiter
from ..redis_client import reset_counters, get_counters, add_credits
from ..db import db_enabled, db_select_where
from ..auth import get_bearer_token
from ..routers.auth import verify_any_token
from ..db import now_iso
from shared.models.provider_pricing import get_provider_cost_factor, get_credits_pack_usd

router = APIRouter(prefix="/v1/admin", tags=["admin"])


class ResetCountersRequest(BaseModel):
    sub: str
    credits: Optional[int] = None
    uploads: Optional[int] = None
    reset_to_free_defaults: bool = False


class AddCreditsRequest(BaseModel):
    sub: str
    credits: int


class ProfitBlocksRequest(BaseModel):
    """Request body for computing profit analytics per 250-credit block.

    If sub is omitted but an Authorization bearer token is provided, the user id
    (sub) will be taken from that token. This is mostly useful for console/debug
    scenarios; for production use, sub should be provided explicitly.
    """

    sub: Optional[str] = None
    # Placeholder for future time range filters
    # from_ts: Optional[str] = None
    # to_ts: Optional[str] = None


class ProfitBlock(BaseModel):
    block_index: int
    user_id: str
    credits_in_block: int
    revenue_ngn: float
    provider_cost_ngn: float
    profit_ngn: float
    margin_pct: float
    first_run_id: Optional[str] = None
    last_run_id: Optional[str] = None
    first_run_at: Optional[str] = None
    last_run_at: Optional[str] = None


def _require_admin(secret_header: Optional[str]) -> None:
    if not ADMIN_API_SECRET:
        # If not configured, disallow for safety
        raise HTTPException(status_code=403, detail="Admin API not configured")
    if not secret_header or secret_header != ADMIN_API_SECRET:
        raise HTTPException(status_code=403, detail="Forbidden: invalid admin secret")


@router.get("/counters/{sub}")
@limiter.limit(RATE_LIMIT_GLOBAL)
def admin_get_counters(request: Request, sub: str, x_admin_secret: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    _require_admin(x_admin_secret)
    credits, uploads = get_counters(sub)
    return {"sub": sub, "credits": credits, "uploads": uploads}


@router.post("/reset-counters")
@limiter.limit(RATE_LIMIT_GLOBAL)
def admin_reset_counters(request: Request, payload: ResetCountersRequest, x_admin_secret: Optional[str] = Header(default=None)) -> Dict[str, Any]:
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
@limiter.limit(RATE_LIMIT_GLOBAL)
def admin_add_credits(request: Request, payload: AddCreditsRequest, x_admin_secret: Optional[str] = Header(default=None)) -> Dict[str, Any]:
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


@router.post("/profit/blocks")
@limiter.limit(RATE_LIMIT_GLOBAL)
def admin_profit_blocks(
    request: Request,
    payload: ProfitBlocksRequest,
    x_admin_secret: Optional[str] = Header(default=None),
    authorization: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    """Compute profit analytics per 250-credit block for a given user.

    This endpoint is admin-only and returns a list of ProfitBlock records,
    each representing up to 250 credits of usage for the target user.
    """
    _require_admin(x_admin_secret)

    if not db_enabled():
        return {"blocks": [], "summary": {"user_id": payload.sub, "blocks": 0, "revenue_ngn": 0.0, "provider_cost_ngn": 0.0, "profit_ngn": 0.0}}

    sub = payload.sub
    if not sub:
        # Best-effort: allow using bearer token to infer sub when not explicitly provided
        token = get_bearer_token(authorization)
        if not token:
            raise HTTPException(status_code=400, detail="Missing sub in payload and no Authorization header provided")
        claims = verify_any_token(token)
        sub = claims.get("sub") or None
        if not sub:
            raise HTTPException(status_code=400, detail="Invalid token: missing sub claim")

    # Fetch all runs for this user in chronological order
    runs: List[Dict[str, Any]] = db_select_where("runs", {"owner_id": sub}, order_by="created_at", desc=False)

    if not runs:
        return {"blocks": [], "summary": {"user_id": sub, "blocks": 0, "revenue_ngn": 0.0, "provider_cost_ngn": 0.0, "profit_ngn": 0.0}}

    credits_per_pack = 250
    price_per_credit_ngn = 15000.0 / float(credits_per_pack)
    credits_pack_usd = get_credits_pack_usd()

    blocks: List[ProfitBlock] = []
    block_index = 1
    remaining = credits_per_pack
    block_revenue = 0.0
    block_cost = 0.0
    block_credits = 0
    first_run_id: Optional[str] = None
    first_run_at: Optional[str] = None
    last_run_id: Optional[str] = None
    last_run_at: Optional[str] = None

    def _flush_block() -> None:
        nonlocal block_index, remaining, block_revenue, block_cost, block_credits
        nonlocal first_run_id, first_run_at, last_run_id, last_run_at
        if block_credits <= 0:
            return
        revenue = block_revenue
        cost = block_cost
        profit = revenue - cost
        margin = 0.0
        try:
            if revenue > 0:
                margin = profit / revenue
        except Exception:
            margin = 0.0
        blocks.append(
            ProfitBlock(
                block_index=block_index,
                user_id=sub or "",
                credits_in_block=block_credits,
                revenue_ngn=revenue,
                provider_cost_ngn=cost,
                profit_ngn=profit,
                margin_pct=margin,
                first_run_id=first_run_id,
                last_run_id=last_run_id,
                first_run_at=first_run_at,
                last_run_at=last_run_at,
            )
        )
        block_index += 1
        remaining = credits_per_pack
        block_revenue = 0.0
        block_cost = 0.0
        block_credits = 0
        first_run_id = None
        first_run_at = None
        last_run_id = None
        last_run_at = None

    for r in runs:
        credits_raw = r.get("credits_used")
        try:
            run_credits_total = int(credits_raw or 0)
        except Exception:
            run_credits_total = 0
        if run_credits_total <= 0:
            continue

        # Derive provider+model and cost factor for this run
        provider_id = None
        model_id = None
        try:
            # Some runs may store provider/model in the run row; fall back to kind if absent
            provider_id = (r.get("provider") or "").strip() or None
            model_id = (r.get("provider_model_id") or "").strip() or None
        except Exception:
            provider_id = None
            model_id = None

        factor = get_provider_cost_factor(provider_id, model_id, credits_pack_usd=credits_pack_usd)

        run_revenue_ngn = float(run_credits_total) * price_per_credit_ngn
        run_provider_cost_ngn = run_revenue_ngn * factor

        # Allocate this run's credits and cost into 250-credit blocks
        remaining_run_credits = run_credits_total
        while remaining_run_credits > 0:
            take = min(remaining_run_credits, remaining)
            if take <= 0:
                break

            # Initialize first-run metadata for the current block
            if block_credits == 0:
                first_run_id = str(r.get("id") or "")
                first_run_at = str(r.get("created_at") or now_iso())

            # Update last-run metadata for the current block
            last_run_id = str(r.get("id") or "")
            last_run_at = str(r.get("created_at") or now_iso())

            # Pro-rate revenue and cost into this block slice
            share = take / float(run_credits_total)
            block_revenue += run_revenue_ngn * share
            block_cost += run_provider_cost_ngn * share
            block_credits += int(take)

            remaining -= take
            remaining_run_credits -= take

            if remaining <= 0:
                # Block full; flush and reset
                _flush_block()

    # Flush any partial block at the end
    _flush_block()

    total_revenue = sum(b.revenue_ngn for b in blocks)
    total_cost = sum(b.provider_cost_ngn for b in blocks)
    total_profit = total_revenue - total_cost

    return {
        "blocks": [b.dict() for b in blocks],
        "summary": {
            "user_id": sub,
            "blocks": len(blocks),
            "revenue_ngn": total_revenue,
            "provider_cost_ngn": total_cost,
            "profit_ngn": total_profit,
        },
    }
