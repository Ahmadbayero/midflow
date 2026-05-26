from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Cookie, Header, HTTPException, Request

from ..auth import get_bearer_token
from ..config import RATE_LIMIT_GLOBAL
from ..db import db_enabled, db_select_where
from ..limiter import limiter
from ..marketplace import (
    build_creator_profit_share_summary,
    get_marketplace_template_row,
    list_marketplace_templates,
    recreate_marketplace_template_for_owner,
    serialize_marketplace_template_row,
    upsert_marketplace_template,
)
from .auth import verify_any_token
from .workflows import _require_workflow_owner

router = APIRouter(prefix="/v1/marketplace", tags=["marketplace"])


@router.get("/templates")
@limiter.limit(RATE_LIMIT_GLOBAL)
def list_public_marketplace_templates(request: Request) -> List[Dict[str, Any]]:
    if not db_enabled():
        return []
    return list_marketplace_templates()


@router.get("/templates/mine")
@limiter.limit(RATE_LIMIT_GLOBAL)
def list_my_marketplace_templates(
    request: Request,
    authorization: Optional[str] = Header(default=None),
    api_token: Optional[str] = Cookie(default=None),
) -> List[Dict[str, Any]]:
    token = get_bearer_token(authorization)
    if not token and api_token:
        token = api_token
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    return list_marketplace_templates(creator_owner_id=str(owner_id), include_unpublished=True)


@router.get("/templates/{template_id}")
@limiter.limit(RATE_LIMIT_GLOBAL)
def get_marketplace_template(request: Request, template_id: str) -> Dict[str, Any]:
    row = get_marketplace_template_row(template_id)
    if not isinstance(row, dict):
        raise HTTPException(status_code=404, detail="Marketplace template not found")
    if str(row.get("status") or "draft").lower() != "published":
        raise HTTPException(status_code=404, detail="Marketplace template not found")
    return serialize_marketplace_template_row(row, include_snapshot=True)


@router.post("/templates")
@limiter.limit(RATE_LIMIT_GLOBAL)
def publish_marketplace_template(
    request: Request,
    payload: Dict[str, Any],
    authorization: Optional[str] = Header(default=None),
    api_token: Optional[str] = Cookie(default=None),
) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token and api_token:
        token = api_token
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    workflow_id = str(payload.get("workflow_id") or "").strip()
    if not workflow_id:
        raise HTTPException(status_code=400, detail="workflow_id is required")
    workflows = db_select_where("workflows", {"id": workflow_id}) if db_enabled() else []
    if not workflows:
        raise HTTPException(status_code=404, detail="Workflow not found")
    workflow = workflows[0]
    _require_workflow_owner(workflow, str(owner_id))
    workflow_request = workflow.get("request") if isinstance(workflow.get("request"), dict) else None
    if isinstance(workflow_request, dict) and workflow_request.get("marketplace_origin") == "published_template":
        raise HTTPException(status_code=403, detail="You cannot publish a workflow that was recreated from another creator's template.")
    try:
        previews = db_select_where("workflow_previews", {"workflow_id": workflow_id, "owner_id": str(owner_id)}) if db_enabled() else []
        if previews:
            workflow = {**workflow, "preview": previews[0]}
    except Exception:
        pass
    try:
        published = upsert_marketplace_template(owner_id=str(owner_id), workflow=workflow, payload=payload, claims=claims)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return published


@router.post("/templates/{template_id}/recreate")
@limiter.limit(RATE_LIMIT_GLOBAL)
def recreate_marketplace_template(
    request: Request,
    template_id: str,
    authorization: Optional[str] = Header(default=None),
    api_token: Optional[str] = Cookie(default=None),
) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token and api_token:
        token = api_token
    if not token:
        raise HTTPException(status_code=401, detail="Authentication required to recreate marketplace template")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    row = get_marketplace_template_row(template_id)
    if not isinstance(row, dict) or str(row.get("status") or "draft").lower() != "published":
        raise HTTPException(status_code=404, detail="Marketplace template not found")
    try:
        recreated = recreate_marketplace_template_for_owner(template_row=row, recipient_owner_id=str(owner_id))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return recreated


@router.get("/creator/analytics")
@limiter.limit(RATE_LIMIT_GLOBAL)
def get_creator_analytics(
    request: Request,
    authorization: Optional[str] = Header(default=None),
    api_token: Optional[str] = Cookie(default=None),
) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token and api_token:
        token = api_token
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    analytics = build_creator_profit_share_summary(str(owner_id))
    my_templates = list_marketplace_templates(creator_owner_id=str(owner_id), include_unpublished=True)
    return {
        **analytics,
        "template_earnings": analytics.get("templates") or [],
        "published_workflows": my_templates,
        "templates": my_templates,
    }
