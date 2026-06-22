from typing import Dict, Any, List, Optional
from fastapi import APIRouter, Header, Cookie, HTTPException, Request
import uuid
import os

from ..config import RATE_LIMIT_GLOBAL
from ..limiter import limiter
from ..db import db_enabled, db_insert, now_iso, db_select_where
from ..celery_client import get_task_status_payload, _get_task_record
from ..auth import get_bearer_token
from ..marketplace import get_or_create_run_marketplace_attribution
from .auth import verify_any_token

router = APIRouter(tags=["core"])  # health, workflows, runs, tasks


@router.get("/health")
@limiter.limit(RATE_LIMIT_GLOBAL)
def health(request: Request) -> Dict[str, Any]:
    return {"status": "ok", "time": now_iso(), "db_enabled": db_enabled()}


@router.get("/v1/core/config")
@limiter.limit(RATE_LIMIT_GLOBAL)
def get_config(request: Request) -> Dict[str, Any]:
    """Expose minimal feature flags for frontend.

    legacyApiEnabled: whether legacy workflow APIs are enabled
    mcpTransport: current MCP transport (stdio or sse)
    """
    legacy = (os.getenv("ENABLE_LEGACY_API", "").strip().lower() in {"1", "true", "yes"})
    mcp_transport = (os.getenv("MCP_TRANSPORT", "stdio") or "stdio").lower()
    return {
        "legacyApiEnabled": legacy,
        "mcpTransport": mcp_transport,
    }


# Removed workflow endpoints - moved to workflows.py to avoid duplicate routes


@router.post("/v1/runs")
@limiter.limit(RATE_LIMIT_GLOBAL)
def start_run(request: Request, payload: Dict[str, Any], authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)) -> Dict[str, Any]:
    run_id = str(uuid.uuid4())
    token = get_bearer_token(authorization)
    if not token and api_token:
        token = api_token
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    run = {
        "id": run_id,
        "workflow_id": payload.get("workflow_id"),
        "status": "queued",
        "created_at": now_iso(),
    }
    run["owner_id"] = owner_id
    if db_enabled():
        inserted = db_insert("runs", run)
        try:
            get_or_create_run_marketplace_attribution(run_id=run_id, owner_id=owner_id, workflow_id=payload.get("workflow_id"))
        except Exception:
            pass
        return inserted
    return run


@router.get("/v1/runs")
@limiter.limit(RATE_LIMIT_GLOBAL)
def list_runs(request: Request, authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)) -> List[Dict[str, Any]]:
    if not db_enabled():
        return []
    token = get_bearer_token(authorization)
    if not token and api_token:
        token = api_token
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    return db_select_where("runs", {"owner_id": sub}, order_by="created_at", desc=True)


@router.get("/v1/analytics/credits-by-workflow")
@limiter.limit(RATE_LIMIT_GLOBAL)
def analytics_credits_by_workflow(request: Request, authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)) -> List[Dict[str, Any]]:
    """Aggregate credits usage per workflow for the authenticated user.

    Returns a list of {workflow_id, total_credits, run_count, last_run_at}.
    When the database is disabled, returns an empty list.
    """
    if not db_enabled():
        return []
    token = get_bearer_token(authorization)
    if not token and api_token:
        token = api_token
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    runs = db_select_where("runs", {"owner_id": sub}, order_by="created_at", desc=True)
    agg: Dict[str, Dict[str, Any]] = {}
    for r in runs:
        wf = r.get("workflow_id")
        if not wf:
            continue
        wf_id = str(wf)
        rec = agg.get(wf_id)
        credits_raw = r.get("credits_used")
        try:
            credits_val = int(credits_raw or 0)
        except Exception:
            credits_val = 0
        created = r.get("created_at")
        if rec is None:
            agg[wf_id] = {
                "workflow_id": wf_id,
                "total_credits": credits_val,
                "run_count": 1,
                "last_run_at": created,
            }
        else:
            rec["total_credits"] = int(rec.get("total_credits") or 0) + credits_val
            rec["run_count"] = int(rec.get("run_count") or 0) + 1
            try:
                if created and (not rec.get("last_run_at") or str(created) > str(rec["last_run_at"])):
                    rec["last_run_at"] = created
            except Exception:
                pass

    return list(agg.values())


@router.get("/v1/tasks/{task_id}")
@limiter.limit(RATE_LIMIT_GLOBAL)
def get_task_status(request: Request, task_id: str, authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token and api_token:
        token = api_token

    task_record = _get_task_record(task_id)
    if not task_record:
        raise HTTPException(status_code=404, detail="Task not found")
    task_owner = task_record.get("owner_id")

    # Public-tool sessions have no owner_id; allow anonymous polling for them.
    if not task_owner:
        return get_task_status_payload(task_id)

    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    if task_owner != owner_id:
        raise HTTPException(status_code=403, detail="Forbidden")
    return get_task_status_payload(task_id)
