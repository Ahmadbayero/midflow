from typing import Dict, Any, List, Optional
from fastapi import APIRouter, Header, Cookie, HTTPException
import uuid
import os

from ..db import db_enabled, db_insert, now_iso, db_select_where
from ..celery_client import get_task_status_payload
from ..auth import get_bearer_token
from .auth import verify_any_token

router = APIRouter(tags=["core"])  # health, workflows, runs, tasks


@router.get("/health")
def health() -> Dict[str, Any]:
    return {"status": "ok", "time": now_iso(), "db_enabled": db_enabled()}


@router.get("/v1/core/config")
def get_config() -> Dict[str, Any]:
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
def start_run(payload: Dict[str, Any], authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)) -> Dict[str, Any]:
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
        return db_insert("runs", run)
    return run


@router.get("/v1/runs")
def list_runs(authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)) -> List[Dict[str, Any]]:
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


@router.get("/v1/tasks/{task_id}")
def get_task_status(task_id: str) -> Dict[str, Any]:
    return get_task_status_payload(task_id)
