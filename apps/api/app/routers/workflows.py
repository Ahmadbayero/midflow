import uuid
from typing import Optional, List, Dict, Any
import json
import hashlib
import logging
from fastapi import APIRouter, HTTPException, Header, Cookie
from ..auth import get_bearer_token
from .auth import verify_any_token
from ..db import (
    db_enabled,
    db_select_where,
    db_insert,
    db_update,
    now_iso,
)

router = APIRouter(
    prefix="/v1/workflows",
    tags=["workflows"],
)

# Module logger
logger = logging.getLogger("app.routers.workflows")

@router.get("/{workflow_id}")
def get_workflow(workflow_id: str, authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)):
    """Fetch a workflow by ID for the authenticated owner."""
    token = get_bearer_token(authorization)
    if not token and api_token:
        token = api_token
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Fetch by ID first, then enforce authorization to support claiming and unowned rows
    workflows = db_select_where("workflows", {"id": workflow_id})
    if not workflows:
        raise HTTPException(status_code=404, detail="Workflow not found")
    
    workflow = workflows[0]
    # Permission check:
    # - If the workflow has an owner, it must match the caller's owner_id.
    wf_owner = workflow.get("owner_id")
    if wf_owner:
        if wf_owner != owner_id:
            raise HTTPException(status_code=403, detail="Forbidden")
    else:
        # Unowned workflow: allow read for any authenticated user
        pass
    # Steps are stored inline on the workflow record; no storage enrichment
    steps = workflow.get("steps") or []
    workflow["steps"] = steps

    return workflow

@router.get("")
def list_workflows(authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)) -> List[Dict[str, Any]]:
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
    return db_select_where("workflows", {"owner_id": sub}, order_by="created_at", desc=True)

@router.post("")
def create_workflow(payload: Dict[str, Any], authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)) -> Dict[str, Any]:
    def _normalize_obj_no_upload(obj: Any) -> Any:
        """Prune heavy mask payloads but do NOT upload or rewrite /static/ paths."""
        if isinstance(obj, dict):
            new_obj: Dict[str, Any] = {}
            for k, v in obj.items():
                if k in {"mask_data", "maskData"}:
                    # Keep only compact URL/path reference if available, drop heavy blobs
                    if isinstance(v, dict):
                        path_or_url = v.get("url") or v.get("path")
                        if isinstance(path_or_url, str):
                            new_obj[k] = {"url": path_or_url}
                    elif isinstance(v, str):
                        new_obj[k] = {"url": v}
                    # else: drop
                    continue
                if isinstance(v, (dict, list)):
                    new_obj[k] = _normalize_obj_no_upload(v)
                else:
                    new_obj[k] = v
            return new_obj
        if isinstance(obj, list):
            return [_normalize_obj_no_upload(x) for x in obj]
        return obj
        
    wf_id = str(uuid.uuid4())
    owner_id: Optional[str] = None
    try:
        token = get_bearer_token(authorization)
        if not token and api_token:
            token = api_token
        if token:
            claims = verify_any_token(token)
            owner_id = claims.get("sub") or None
    except Exception:
        owner_id = None
    # Require authenticated owner to persist workflows
    if not owner_id:
        raise HTTPException(status_code=401, detail="Authentication required to create workflows")

    # Compute an idempotency fingerprint based on owner and content
    try:
        content_name = payload.get("name", "")
        content_request = payload.get("request", "")
        # Canonicalize the request for fingerprinting (supports dict/list or string)
        if isinstance(content_request, (dict, list)):
            content_request_fp = json.dumps(content_request, sort_keys=True, separators=(",", ":"))
        else:
            content_request_fp = str(content_request)
        raw_steps_fp = payload.get("steps", []) or []
        steps_json_fp = json.dumps(raw_steps_fp, sort_keys=True, separators=(",", ":"))
        fingerprint_src = f"{owner_id}|{content_name}|{content_request_fp}|{steps_json_fp}"
        fingerprint = hashlib.sha256(fingerprint_src.encode("utf-8")).hexdigest()
    except Exception:
        fingerprint = None
 
    # If we have an owner and DB enabled, try to deduplicate by fingerprint
    if fingerprint and db_enabled() and owner_id:
        try:
            # Fetch recent workflows for this owner; we'll compare fingerprints in-app
            candidates = db_select_where("workflows", {"owner_id": owner_id}, order_by="created_at", desc=True)
            for c in candidates:
                try:
                    c_steps = c.get("steps") or []
                    c_steps_json = json.dumps(c_steps, sort_keys=True, separators=(",", ":"))
                    c_name = c.get("name", "")
                    c_request = c.get("request", "")
                    if isinstance(c_request, (dict, list)):
                        c_request_fp = json.dumps(c_request, sort_keys=True, separators=(",", ":"))
                    else:
                        c_request_fp = str(c_request)
                    c_src = f"{owner_id}|{c_name}|{c_request_fp}|{c_steps_json}"
                    c_fp = hashlib.sha256(c_src.encode("utf-8")).hexdigest()
                    if c_fp == fingerprint:
                        # Return existing workflow to enforce idempotency
                        return c
                except Exception:
                    continue
        except Exception:
            # If fingerprint check fails, proceed to create a new one as fallback
            pass
    # Normalize steps; do NOT upload or rewrite storage paths
    raw_steps = payload.get("steps", []) or []
    if not raw_steps:
        raise HTTPException(status_code=400, detail="Workflow steps are required")
    rewritten_steps = [_normalize_obj_no_upload(step) for step in raw_steps]
    logger.info(
        "[create_workflow] owner=%s steps=%d (no storage uploads)",
        owner_id,
        len(raw_steps),
    )

    wf = {
        "id": wf_id,
        "name": payload.get("name", "Untitled"),
        "graph_spec": payload.get("graph_spec", {}) or {},
        "request": payload.get("request", ""),
        "steps": rewritten_steps,
        "created_at": now_iso(),
    }
    # Attach owner to satisfy FK to auth.users
    if owner_id:
        wf["owner_id"] = owner_id
    if db_enabled():
        return db_insert("workflows", wf)
    return wf

@router.put("/{workflow_id}")
def update_workflow(workflow_id: str, payload: Dict[str, Any], authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)) -> Dict[str, Any]:
    """Update an existing workflow by ID for the authenticated owner."""
    token = get_bearer_token(authorization)
    if not token and api_token:
        token = api_token
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Fetch by ID first, then enforce authorization/ownership rules to allow claiming unowned workflows
    workflows = db_select_where("workflows", {"id": workflow_id})
    if not workflows:
        raise HTTPException(status_code=404, detail="Workflow not found")
    
    existing = workflows[0]
    # Permission rules:
    # - If the workflow has an owner, it must match the caller.
    # - If unowned and caller is authenticated, allow claiming by setting owner_id.
    wf_owner = existing.get("owner_id")
    if wf_owner:
        if wf_owner != owner_id:
            raise HTTPException(status_code=403, detail="Forbidden")
    else:
        # Claim the workflow for this authenticated user
        payload = dict(payload or {})

    # Build update patch
    patch: Dict[str, Any] = {}
    if not wf_owner and owner_id:
        patch["owner_id"] = owner_id
    if "name" in payload:
        patch["name"] = payload["name"]
    if "request" in payload:
        patch["request"] = payload["request"]
    if "graph_spec" in payload:
        patch["graph_spec"] = payload.get("graph_spec", {}) or {}
    if "steps" in payload:
        logger.info(
            "[update_workflow] wf_id=%s owner=%s (no storage uploads)",
            workflow_id,
            owner_id,
        )

        def _normalize_obj_no_upload_u(obj: Any) -> Any:
            if isinstance(obj, dict):
                new_obj: Dict[str, Any] = {}
                for k, v in obj.items():
                    if k in {"mask_data", "maskData"}:
                        if isinstance(v, dict):
                            path_or_url = v.get("url") or v.get("path")
                            if isinstance(path_or_url, str):
                                new_obj[k] = {"url": path_or_url}
                        elif isinstance(v, str):
                            new_obj[k] = {"url": v}
                        continue
                    if isinstance(v, (dict, list)):
                        new_obj[k] = _normalize_obj_no_upload_u(v)
                    else:
                        new_obj[k] = v
                return new_obj
            if isinstance(obj, list):
                return [_normalize_obj_no_upload_u(x) for x in obj]
            return obj

        raw_steps_u = payload.get("steps", []) or []
        patch["steps"] = [_normalize_obj_no_upload_u(s) for s in raw_steps_u]
        logger.info(
            "[update_workflow] wf_id=%s pruned heavy payloads",
            workflow_id,
        )

    if db_enabled():
        db_update("workflows", workflow_id, patch)
    
    # Return updated workflow
    return {**existing, **patch, "id": workflow_id}
