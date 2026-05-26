from __future__ import annotations

from typing import Any, Dict, List, Optional
import logging
import os
import uuid

from .db import db_enabled, db_insert, db_select_where, now_iso
from .marketplace import get_or_create_run_marketplace_attribution, settle_creator_profit_share
from shared.models.provider_pricing import (
    get_credits_pack_usd,
    get_credits_per_unit,
    get_model_cost_usd,
    get_provider_cost_factor,
)

logger = logging.getLogger(__name__)

LEDGER_TABLE = "profit_ledger"
CREDITS_PER_PACK = 250
DEFAULT_CREDITS_PACK_PRICE_NGN = 15000.0


def get_credits_pack_price_ngn() -> float:
    try:
        raw = os.getenv("CREDITS_PACK_NGN", "").strip()
        if not raw:
            return DEFAULT_CREDITS_PACK_PRICE_NGN
        value = float(raw)
        if value <= 0:
            return DEFAULT_CREDITS_PACK_PRICE_NGN
        return value
    except Exception:
        return DEFAULT_CREDITS_PACK_PRICE_NGN


def _clean_text(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    return cleaned or None


def _int_or_zero(value: Any) -> int:
    try:
        return int(value or 0)
    except Exception:
        return 0


def build_profit_ledger_entry(
    *,
    owner_id: str,
    run_id: str,
    workflow_id: Optional[str] = None,
    kind: Optional[str] = None,
    credits_used: int,
    provider_id: Optional[str] = None,
    model_id: Optional[str] = None,
    settled_at: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    owner = _clean_text(owner_id)
    run = _clean_text(run_id)
    credits = _int_or_zero(credits_used)
    if not owner or not run or credits <= 0:
        return None
    pack_price_ngn = float(get_credits_pack_price_ngn())
    price_per_credit_ngn = pack_price_ngn / float(CREDITS_PER_PACK)
    credits_pack_usd = float(get_credits_pack_usd())
    provider = _clean_text(provider_id)
    model = _clean_text(model_id)
    factor = float(get_provider_cost_factor(provider, model, credits_pack_usd=credits_pack_usd))
    provider_cost_usd_per_unit = float(get_model_cost_usd(provider, model))
    provider_credits_per_unit = int(get_credits_per_unit(provider, model))
    revenue_ngn = float(credits) * price_per_credit_ngn
    provider_cost_ngn = revenue_ngn * factor
    profit_ngn = revenue_ngn - provider_cost_ngn
    margin_pct = (profit_ngn / revenue_ngn) if revenue_ngn > 0 else 0.0
    ts = settled_at or now_iso()
    return {
        "id": str(uuid.uuid4()),
        "owner_id": owner,
        "run_id": run,
        "workflow_id": _clean_text(workflow_id),
        "kind": _clean_text(kind),
        "provider": provider,
        "provider_model_id": model,
        "credits_used": int(credits),
        "credits_pack_size": int(CREDITS_PER_PACK),
        "credits_pack_price_ngn": float(pack_price_ngn),
        "price_per_credit_ngn": float(price_per_credit_ngn),
        "credits_pack_usd": float(credits_pack_usd),
        "provider_cost_factor": float(factor),
        "provider_cost_usd_per_unit": float(provider_cost_usd_per_unit),
        "provider_credits_per_unit": int(provider_credits_per_unit),
        "revenue_ngn": float(revenue_ngn),
        "provider_cost_ngn": float(provider_cost_ngn),
        "profit_ngn": float(profit_ngn),
        "margin_pct": float(margin_pct),
        "settled_at": ts,
        "created_at": now_iso(),
    }


def write_run_profit_ledger(
    *,
    owner_id: str,
    run_id: str,
    workflow_id: Optional[str] = None,
    kind: Optional[str] = None,
    credits_used: int,
    provider_id: Optional[str] = None,
    model_id: Optional[str] = None,
    settled_at: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    if not db_enabled():
        return None
    run = _clean_text(run_id)
    if not run:
        return None
    try:
        existing = db_select_where(LEDGER_TABLE, {"run_id": run})
        for row in existing:
            if isinstance(row, dict):
                return row
    except Exception:
        logger.exception("[write_run_profit_ledger] failed to check existing ledger row for run_id=%s", run)
    entry = build_profit_ledger_entry(
        owner_id=owner_id,
        run_id=run,
        workflow_id=workflow_id,
        kind=kind,
        credits_used=credits_used,
        provider_id=provider_id,
        model_id=model_id,
        settled_at=settled_at,
    )
    if not entry:
        return None
    try:
        try:
            get_or_create_run_marketplace_attribution(
                run_id=run,
                owner_id=owner_id,
                workflow_id=workflow_id,
            )
        except Exception:
            logger.exception("[write_run_profit_ledger] failed to snapshot marketplace attribution for run_id=%s", run)
        inserted = db_insert(LEDGER_TABLE, entry)
        final_entry = inserted if isinstance(inserted, dict) else entry
        try:
            settle_creator_profit_share(final_entry)
        except Exception:
            logger.exception("[write_run_profit_ledger] failed to settle creator profit share for run_id=%s", run)
        return final_entry
    except Exception:
        logger.exception("[write_run_profit_ledger] failed to insert ledger row for run_id=%s", run)
        return None


def get_profit_ledger_rows(owner_id: str) -> List[Dict[str, Any]]:
    if not db_enabled():
        return []
    owner = _clean_text(owner_id)
    if not owner:
        return []
    try:
        rows = db_select_where(LEDGER_TABLE, {"owner_id": owner}, order_by="settled_at", desc=False)
        return [row for row in rows if isinstance(row, dict)]
    except Exception:
        logger.exception("[get_profit_ledger_rows] failed for owner_id=%s", owner)
        return []
