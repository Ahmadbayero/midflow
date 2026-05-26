from __future__ import annotations

import logging
import os
import re
import uuid
from typing import Any, Dict, List, Optional

from ai.utils.image_loader import is_supabase_storage_path, resolve_supabase_url

from .db import db_delete_where, db_enabled, db_insert, db_select_where, db_update, now_iso

logger = logging.getLogger(__name__)

MARKETPLACE_TEMPLATES_TABLE = "marketplace_templates"
RUN_MARKETPLACE_ATTRIBUTION_TABLE = "run_marketplace_attribution"
CREATOR_PROFIT_SHARE_LEDGER_TABLE = "creator_profit_share_ledger"

REQUEST_ATTRIBUTION_KEYS = {
    "source_template_id",
    "source_template_variation_id",
    "shared_from_workflow_id",
    "shared_from_owner_id",
    "marketplace_template_id",
    "marketplace_creator_owner_id",
    "marketplace_source_workflow_id",
    "marketplace_origin",
    "marketplace_template_title",
}

VALID_MARKETPLACE_STATUSES = {"draft", "published", "unlisted", "archived"}
VALID_MARKETPLACE_ORIGINS = {"published_template", "shared_workflow", "curated_template"}
DEFAULT_CREATOR_PROFIT_SHARE_PCT = 0.7
CREDITS_PER_PACK = 250.0
DEFAULT_CREDITS_PACK_PRICE_NGN = 15000.0
MAX_MARKETPLACE_PREVIEWS = 5


def _clone(value: Any) -> Any:
    try:
        import json

        return json.loads(json.dumps(value))
    except Exception:
        return value


def _clean_text(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    return cleaned or None


def _clean_tags(value: Any) -> List[str]:
    tags: List[str] = []
    seen: set[str] = set()
    raw_items = value if isinstance(value, list) else []
    for item in raw_items:
        text = _clean_text(item)
        if not text:
            continue
        lowered = text[:48].lower()
        if lowered in seen:
            continue
        seen.add(lowered)
        tags.append(lowered)
    return tags


def _coerce_share_pct(value: Any, default: Optional[float] = None) -> Optional[float]:
    try:
        if value is None or value == "":
            return default
        pct = float(value)
    except Exception:
        return default
    if pct < 0:
        pct = 0.0
    if pct > 1:
        pct = 1.0
    return pct


def get_default_creator_profit_share_pct() -> float:
    return float(
        _coerce_share_pct(
            os.getenv("MARKETPLACE_DEFAULT_CREATOR_PROFIT_SHARE_PCT"),
            DEFAULT_CREATOR_PROFIT_SHARE_PCT,
        )
        or DEFAULT_CREATOR_PROFIT_SHARE_PCT
    )


def get_price_per_credit_ngn() -> float:
    try:
        raw = str(os.getenv("CREDITS_PACK_NGN") or "").strip()
        pack_price = float(raw) if raw else DEFAULT_CREDITS_PACK_PRICE_NGN
        if pack_price <= 0:
            pack_price = DEFAULT_CREDITS_PACK_PRICE_NGN
    except Exception:
        pack_price = DEFAULT_CREDITS_PACK_PRICE_NGN
    return float(pack_price / CREDITS_PER_PACK)


def _slugify(value: Any) -> Optional[str]:
    text = _clean_text(value)
    if not text:
        return None
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug[:80] or None


def _display_name_from_claims(claims: Dict[str, Any]) -> Optional[str]:
    if not isinstance(claims, dict):
        return None
    user_meta = claims.get("user_metadata") if isinstance(claims.get("user_metadata"), dict) else {}
    app_meta = claims.get("app_metadata") if isinstance(claims.get("app_metadata"), dict) else {}
    for key in ["full_name", "name", "display_name", "user_name", "preferred_username"]:
        for src in (user_meta, app_meta, claims):
            value = _clean_text(src.get(key) if isinstance(src, dict) else None)
            if value:
                return value
    email = _clean_text(user_meta.get("email") if isinstance(user_meta, dict) else None) or _clean_text(claims.get("email"))
    if email:
        return email.split("@", 1)[0]
    return None


def _avatar_url_from_claims(claims: Dict[str, Any]) -> Optional[str]:
    if not isinstance(claims, dict):
        return None
    user_meta = claims.get("user_metadata") if isinstance(claims.get("user_metadata"), dict) else {}
    for key in ["avatar_url", "picture"]:
        value = _clean_text(user_meta.get(key)) or _clean_text(claims.get(key))
        if value:
            return value
    return None


def normalize_workflow_request(request_payload: Any, *, existing_request: Any = None) -> Any:
    incoming_obj = _clone(request_payload) if isinstance(request_payload, dict) else None
    existing_obj = _clone(existing_request) if isinstance(existing_request, dict) else None
    if incoming_obj is None:
        if isinstance(request_payload, str) and existing_obj is not None:
            merged = dict(existing_obj)
            merged["user_request"] = request_payload
            return merged
        return request_payload
    merged = dict(existing_obj or {})
    merged.update(incoming_obj)
    for key in REQUEST_ATTRIBUTION_KEYS:
        if key not in merged and existing_obj and key in existing_obj:
            merged[key] = existing_obj.get(key)
    if "refinement_requests" not in merged and existing_obj and isinstance(existing_obj.get("refinement_requests"), list):
        merged["refinement_requests"] = existing_obj.get("refinement_requests")
    if "marketplace_origin" in merged:
        origin = _clean_text(merged.get("marketplace_origin"))
        merged["marketplace_origin"] = origin if origin in VALID_MARKETPLACE_ORIGINS else None
        if merged.get("marketplace_origin") is None:
            merged.pop("marketplace_origin", None)
    return merged


def extract_marketplace_attribution_from_request(request_payload: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(request_payload, dict):
        return None
    template_id = _clean_text(request_payload.get("marketplace_template_id"))
    creator_owner_id = _clean_text(request_payload.get("marketplace_creator_owner_id"))
    source_workflow_id = _clean_text(request_payload.get("marketplace_source_workflow_id"))
    origin = _clean_text(request_payload.get("marketplace_origin"))
    template_title = _clean_text(request_payload.get("marketplace_template_title"))
    if template_id and creator_owner_id:
        return {
            "marketplace_template_id": template_id,
            "marketplace_creator_owner_id": creator_owner_id,
            "marketplace_source_workflow_id": source_workflow_id,
            "marketplace_origin": origin or "published_template",
            "marketplace_template_title": template_title,
        }
    shared_owner_id = _clean_text(request_payload.get("shared_from_owner_id"))
    shared_workflow_id = _clean_text(request_payload.get("shared_from_workflow_id"))
    if shared_owner_id and shared_workflow_id:
        return {
            "marketplace_template_id": template_id,
            "marketplace_creator_owner_id": shared_owner_id,
            "marketplace_source_workflow_id": shared_workflow_id,
            "marketplace_origin": origin or "shared_workflow",
            "marketplace_template_title": template_title,
        }
    return None


def extract_marketplace_attribution_from_workflow(workflow: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not isinstance(workflow, dict):
        return None
    request_payload = workflow.get("request")
    if isinstance(request_payload, str):
        return None
    return extract_marketplace_attribution_from_request(request_payload)


def _normalize_preview_obj(value: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(value, dict):
        return None
    kind = str(value.get("kind") or "image").lower()
    if kind not in {"image", "video"}:
        kind = "image"
    raw = _clean_text(value.get("raw") or value.get("src"))
    src = _clean_text(value.get("src"))
    storage_ref = value.get("storage_ref") if isinstance(value.get("storage_ref"), dict) else None
    if not raw and not src and not storage_ref:
        return None
    normalized: Dict[str, Any] = {
        "kind": kind,
        "raw": raw,
        "src": src,
        "updated_at": value.get("updated_at") or value.get("created_at") or now_iso(),
    }
    if storage_ref:
        bucket = _clean_text(storage_ref.get("bucket"))
        key = _clean_text(storage_ref.get("key"))
        if bucket and key:
            normalized["storage_ref"] = {"bucket": bucket, "key": key}
    return normalized


def _preview_identity(value: Any) -> str:
    preview = _normalize_preview_obj(value)
    if not preview:
        return ""
    storage_ref = preview.get("storage_ref") if isinstance(preview.get("storage_ref"), dict) else None
    bucket = _clean_text(storage_ref.get("bucket")) if storage_ref else None
    key = _clean_text(storage_ref.get("key")) if storage_ref else None
    if bucket and key:
        return f"{bucket}/{key}"
    return _clean_text(preview.get("raw") or preview.get("src")) or ""


def _normalize_preview_list(value: Any, *, primary_preview: Any = None) -> List[Dict[str, Any]]:
    output: List[Dict[str, Any]] = []
    seen: set[str] = set()

    def push(item: Any) -> None:
        preview = _normalize_preview_obj(item)
        if not preview:
            return
        identity = _preview_identity(preview)
        if identity and identity in seen:
            return
        if identity:
            seen.add(identity)
        output.append(preview)

    if primary_preview is not None:
        push(primary_preview)
    for item in value if isinstance(value, list) else []:
        if len(output) >= MAX_MARKETPLACE_PREVIEWS:
            break
        push(item)
    return output[:MAX_MARKETPLACE_PREVIEWS]


def _resolve_preview_src(storage_ref: Any, raw: Any) -> str:
    try:
        if isinstance(storage_ref, dict):
            bucket = str(storage_ref.get("bucket") or "").strip()
            key = str(storage_ref.get("key") or "").strip().lstrip("/")
            if bucket and key:
                signed_path = f"/storage/v1/object/sign/{bucket}/{key}"
                signed = resolve_supabase_url(signed_path)
                if signed:
                    return signed
                public_path = f"/storage/v1/object/public/{bucket}/{key}"
                public = resolve_supabase_url(public_path)
                if public:
                    return public
                return public_path
    except Exception:
        pass

    norm = _clean_text(raw)
    if not norm:
        return ""

    try:
        if is_supabase_storage_path(norm):
            resolved = resolve_supabase_url(norm)
            return resolved or ""
    except Exception:
        pass

    return norm


def _serialize_preview_obj(value: Any) -> Optional[Dict[str, Any]]:
    preview = _normalize_preview_obj(value)
    if not preview:
        return None
    resolved_preview_src = _resolve_preview_src(preview.get("storage_ref"), preview.get("src") or preview.get("raw"))
    if resolved_preview_src:
        preview = {
            **preview,
            "src": resolved_preview_src,
        }
    return preview


def get_marketplace_template_row(template_id: str) -> Optional[Dict[str, Any]]:
    template_id = str(template_id or "").strip()
    if not template_id or not db_enabled():
        return None
    try:
        rows = db_select_where(MARKETPLACE_TEMPLATES_TABLE, {"id": template_id})
        for row in rows:
            if isinstance(row, dict):
                return row
    except Exception:
        logger.exception("[get_marketplace_template_row] failed for template_id=%s", template_id)
    return None


def serialize_marketplace_template_row(row: Dict[str, Any], *, include_snapshot: bool = False) -> Dict[str, Any]:
    raw_preview = row.get("preview") if isinstance(row.get("preview"), dict) else None
    raw_previews = raw_preview.get("previews") if isinstance(raw_preview, dict) else None
    previews = [_serialize_preview_obj(item) for item in _normalize_preview_list(raw_previews, primary_preview=raw_preview)]
    previews = [item for item in previews if item]
    preview = previews[0] if previews else _serialize_preview_obj(raw_preview)
    image_url = _clean_text(row.get("image_url")) or _clean_text((preview or {}).get("src")) or _clean_text((preview or {}).get("raw")) or ""
    result: Dict[str, Any] = {
        "id": str(row.get("id") or ""),
        "template_kind": "marketplace",
        "marketplace_template_id": str(row.get("id") or ""),
        "title": str(row.get("title") or row.get("name") or "Untitled Marketplace Template"),
        "description": str(row.get("description") or ""),
        "icon": "sparkles",
        "badge": row.get("badge") or "Creator",
        "image_url": image_url,
        "preview": preview,
        "previews": previews,
        "creator_owner_id": row.get("creator_owner_id"),
        "creator_display_name": row.get("creator_display_name") or "Creator",
        "creator_avatar_url": row.get("creator_avatar_url"),
        "source_workflow_id": row.get("source_workflow_id"),
        "status": row.get("status") or "published",
        "category": row.get("category"),
        "tags": row.get("tags") if isinstance(row.get("tags"), list) else [],
        "creator_profit_share_pct": row.get("creator_profit_share_pct"),
        "published_at": row.get("published_at") or row.get("created_at"),
        "updated_at": row.get("updated_at") or row.get("created_at"),
        "slug": row.get("slug"),
    }
    if include_snapshot:
        snapshot = row.get("template_snapshot") if isinstance(row.get("template_snapshot"), dict) else {}
        result["workflow"] = {
            "name": snapshot.get("name") or result["title"],
            "request": snapshot.get("request") if isinstance(snapshot.get("request"), dict) else snapshot.get("request") or "",
            "steps": snapshot.get("steps") if isinstance(snapshot.get("steps"), list) else [],
            "graph_spec": snapshot.get("graph_spec") if isinstance(snapshot.get("graph_spec"), dict) else {},
            "timeline": snapshot.get("timeline"),
            "preview": preview,
            "previews": previews,
        }
    return result


def list_marketplace_templates(*, creator_owner_id: Optional[str] = None, include_unpublished: bool = False) -> List[Dict[str, Any]]:
    if not db_enabled():
        return []
    where: Dict[str, Any] = {}
    creator = _clean_text(creator_owner_id)
    if creator:
        where["creator_owner_id"] = creator
    rows = db_select_where(MARKETPLACE_TEMPLATES_TABLE, where, order_by="published_at", desc=True) if where else db_select_where(MARKETPLACE_TEMPLATES_TABLE, {}, order_by="published_at", desc=True)
    result: List[Dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        status = str(row.get("status") or "draft").lower()
        if not include_unpublished and status != "published":
            continue
        result.append(serialize_marketplace_template_row(row))
    result.sort(key=lambda item: str(item.get("published_at") or item.get("updated_at") or ""), reverse=True)
    return result


def upsert_marketplace_template(*, owner_id: str, workflow: Dict[str, Any], payload: Dict[str, Any], claims: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    owner = _clean_text(owner_id)
    workflow_id = _clean_text(workflow.get("id"))
    if not owner or not workflow_id:
        raise ValueError("owner_id and workflow id are required")
    title = _clean_text(payload.get("title")) or _clean_text(workflow.get("name")) or "Untitled Marketplace Template"
    request_payload = normalize_workflow_request(workflow.get("request"), existing_request=workflow.get("request"))
    user_request = request_payload.get("user_request") if isinstance(request_payload, dict) else None
    description = _clean_text(payload.get("description")) or _clean_text(user_request) or title
    status = str(payload.get("status") or "published").lower().strip()
    if status not in VALID_MARKETPLACE_STATUSES:
        status = "published"
    existing = None
    template_id = _clean_text(payload.get("template_id"))
    if template_id:
        existing = get_marketplace_template_row(template_id)
    if existing is None and db_enabled():
        try:
            rows = db_select_where(MARKETPLACE_TEMPLATES_TABLE, {"creator_owner_id": owner, "source_workflow_id": workflow_id}, order_by="updated_at", desc=True)
            for row in rows:
                if isinstance(row, dict):
                    existing = row
                    break
        except Exception:
            existing = None
    template_id = _clean_text((existing or {}).get("id")) or template_id or str(uuid.uuid4())
    existing_preview = _normalize_preview_obj((existing or {}).get("preview"))
    existing_previews = _normalize_preview_list(((existing or {}).get("preview") or {}).get("previews") if isinstance((existing or {}).get("preview"), dict) else None, primary_preview=existing_preview)
    workflow_preview = _normalize_preview_obj(workflow.get("preview"))
    requested_preview = _normalize_preview_obj(payload.get("preview")) or workflow_preview
    requested_previews = _normalize_preview_list(payload.get("previews"), primary_preview=requested_preview)
    previews = requested_previews or existing_previews or _normalize_preview_list([], primary_preview=requested_preview or existing_preview or workflow_preview)
    preview = previews[0] if previews else None
    if status == "published" and not preview:
        raise ValueError("Choose a preview image or video before publishing this workflow")
    creator_display_name = _clean_text(payload.get("creator_display_name")) or _display_name_from_claims(claims or {}) or _clean_text((existing or {}).get("creator_display_name")) or "Creator"
    creator_avatar_url = _clean_text(payload.get("creator_avatar_url")) or _avatar_url_from_claims(claims or {}) or _clean_text((existing or {}).get("creator_avatar_url"))
    creator_profit_share_pct = _coerce_share_pct(payload.get("creator_profit_share_pct"), _coerce_share_pct((existing or {}).get("creator_profit_share_pct"), get_default_creator_profit_share_pct()))
    snapshot = {
        "name": _clean_text(workflow.get("name")) or title,
        "request": request_payload,
        "steps": _clone(workflow.get("steps") or []),
        "graph_spec": _clone(workflow.get("graph_spec") or {}),
        "timeline": _clone(workflow.get("timeline") or ((workflow.get("graph_spec") or {}).get("timeline") if isinstance(workflow.get("graph_spec"), dict) else None)),
    }
    published_at = (existing or {}).get("published_at") or now_iso()
    if status != "published":
        published_at = (existing or {}).get("published_at")
    row: Dict[str, Any] = {
        "id": template_id,
        "creator_owner_id": owner,
        "source_workflow_id": workflow_id,
        "title": title,
        "description": description,
        "status": status,
        "category": _clean_text(payload.get("category")) or _clean_text((existing or {}).get("category")),
        "tags": _clean_tags(payload.get("tags") if "tags" in payload else (existing or {}).get("tags")),
        "slug": _slugify(payload.get("slug") or title) or template_id,
        "creator_display_name": creator_display_name,
        "creator_avatar_url": creator_avatar_url,
        "creator_profit_share_pct": float(creator_profit_share_pct or get_default_creator_profit_share_pct()),
        "preview": ({**preview, "previews": _clone(previews)} if preview else None),
        "image_url": _clean_text(payload.get("image_url")) or _clean_text((existing or {}).get("image_url")) or _clean_text((preview or {}).get("src")) or _clean_text((preview or {}).get("raw")),
        "badge": _clean_text(payload.get("badge")) or _clean_text((existing or {}).get("badge")),
        "template_snapshot": snapshot,
        "published_at": published_at,
        "updated_at": now_iso(),
        "created_at": (existing or {}).get("created_at") or now_iso(),
    }
    if db_enabled():
        if existing is not None:
            db_update(MARKETPLACE_TEMPLATES_TABLE, template_id, row)
        else:
            inserted = db_insert(MARKETPLACE_TEMPLATES_TABLE, row)
            if isinstance(inserted, dict):
                row = inserted
    return serialize_marketplace_template_row(row, include_snapshot=True)


def _apply_marketplace_request_metadata(base_request: Any, template_row: Dict[str, Any]) -> Any:
    if isinstance(base_request, dict):
        request_payload = dict(base_request)
    else:
        request_payload = {
            "user_request": str(base_request or template_row.get("title") or "Created from marketplace template"),
            "refinement_requests": [],
        }
    request_payload["marketplace_template_id"] = str(template_row.get("id") or "")
    request_payload["marketplace_creator_owner_id"] = str(template_row.get("creator_owner_id") or "")
    request_payload["marketplace_source_workflow_id"] = str(template_row.get("source_workflow_id") or "")
    request_payload["marketplace_origin"] = "published_template"
    request_payload["marketplace_template_title"] = str(template_row.get("title") or "")
    return request_payload


def recreate_marketplace_template_for_owner(*, template_row: Dict[str, Any], recipient_owner_id: str) -> Dict[str, Any]:
    template_id = _clean_text(template_row.get("id"))
    owner_id = _clean_text(recipient_owner_id)
    if not template_id or not owner_id:
        raise ValueError("template id and recipient owner are required")
    creator_owner_id = _clean_text(template_row.get("creator_owner_id"))
    if creator_owner_id and creator_owner_id == owner_id:
        raise ValueError("You cannot recreate your own published workflow")
    snapshot = template_row.get("template_snapshot") if isinstance(template_row.get("template_snapshot"), dict) else {}
    workflow_id = str(uuid.uuid4())
    graph_spec = _clone(snapshot.get("graph_spec") or {})
    timeline = _clone(snapshot.get("timeline"))
    if timeline is not None and isinstance(graph_spec, dict):
        graph_spec = dict(graph_spec)
        graph_spec["timeline"] = timeline
    duplicated = {
        "id": workflow_id,
        "owner_id": owner_id,
        "name": f"{str(snapshot.get('name') or template_row.get('title') or 'Untitled').strip() or 'Untitled'} (Copy)",
        "request": _apply_marketplace_request_metadata(snapshot.get("request"), template_row),
        "steps": _clone(snapshot.get("steps") or []),
        "graph_spec": graph_spec,
        "created_at": now_iso(),
    }
    inserted = db_insert("workflows", duplicated) if db_enabled() else duplicated
    preview = _normalize_preview_obj(template_row.get("preview"))
    if preview and db_enabled():
        preview_row = {
            "workflow_id": workflow_id,
            "owner_id": owner_id,
            "kind": preview.get("kind") or "image",
            "storage_ref": preview.get("storage_ref"),
            "raw": preview.get("raw") or preview.get("src"),
            "updated_at": now_iso(),
            "created_at": now_iso(),
        }
        try:
            db_delete_where("workflow_previews", {"workflow_id": workflow_id, "owner_id": owner_id})
        except Exception:
            pass
        try:
            db_insert("workflow_previews", preview_row)
        except Exception:
            pass
    return inserted if isinstance(inserted, dict) else duplicated


def get_or_create_run_marketplace_attribution(
    *,
    run_id: str,
    owner_id: str,
    workflow_id: Optional[str] = None,
    workflow: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    if not db_enabled():
        return None
    run = _clean_text(run_id)
    owner = _clean_text(owner_id)
    wf_id = _clean_text(workflow_id) or _clean_text((workflow or {}).get("id"))
    if not run or not owner:
        return None
    try:
        existing = db_select_where(RUN_MARKETPLACE_ATTRIBUTION_TABLE, {"run_id": run})
        for row in existing:
            if isinstance(row, dict):
                return row
    except Exception:
        logger.exception("[get_or_create_run_marketplace_attribution] lookup failed for run_id=%s", run)
    workflow_obj = workflow
    if workflow_obj is None and wf_id:
        try:
            workflows = db_select_where("workflows", {"id": wf_id})
            if workflows:
                workflow_obj = workflows[0]
        except Exception:
            workflow_obj = None
    attribution = extract_marketplace_attribution_from_workflow(workflow_obj)
    if not attribution:
        return None
    template_row = get_marketplace_template_row(str(attribution.get("marketplace_template_id") or "")) if attribution.get("marketplace_template_id") else None
    creator_owner_id = _clean_text(attribution.get("marketplace_creator_owner_id")) or _clean_text((template_row or {}).get("creator_owner_id"))
    source_workflow_id = _clean_text(attribution.get("marketplace_source_workflow_id")) or _clean_text((template_row or {}).get("source_workflow_id"))
    origin = _clean_text(attribution.get("marketplace_origin")) or ("published_template" if attribution.get("marketplace_template_id") else None)
    title = _clean_text(attribution.get("marketplace_template_title")) or _clean_text((template_row or {}).get("title"))
    share_pct = _coerce_share_pct((template_row or {}).get("creator_profit_share_pct"), get_default_creator_profit_share_pct())
    row = {
        "id": str(uuid.uuid4()),
        "run_id": run,
        "owner_id": owner,
        "workflow_id": wf_id,
        "marketplace_template_id": _clean_text(attribution.get("marketplace_template_id")),
        "marketplace_creator_owner_id": creator_owner_id,
        "marketplace_source_workflow_id": source_workflow_id,
        "marketplace_origin": origin,
        "marketplace_template_title": title,
        "creator_display_name": _clean_text((template_row or {}).get("creator_display_name")),
        "creator_profit_share_pct": float(share_pct or get_default_creator_profit_share_pct()),
        "created_at": now_iso(),
    }
    try:
        inserted = db_insert(RUN_MARKETPLACE_ATTRIBUTION_TABLE, row)
        if isinstance(inserted, dict):
            return inserted
    except Exception:
        logger.exception("[get_or_create_run_marketplace_attribution] insert failed for run_id=%s", run)
    return row


def build_creator_profit_share_entry(
    *,
    platform_ledger_entry: Dict[str, Any],
    run_attribution: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    run_id = _clean_text(platform_ledger_entry.get("run_id"))
    payer_owner_id = _clean_text(platform_ledger_entry.get("owner_id"))
    creator_owner_id = _clean_text(run_attribution.get("marketplace_creator_owner_id"))
    marketplace_template_id = _clean_text(run_attribution.get("marketplace_template_id"))
    if not run_id or not payer_owner_id or not creator_owner_id or not marketplace_template_id:
        return None
    if creator_owner_id == payer_owner_id:
        return None
    try:
        profit_ngn = float(platform_ledger_entry.get("profit_ngn") or 0.0)
        revenue_ngn = float(platform_ledger_entry.get("revenue_ngn") or 0.0)
        provider_cost_ngn = float(platform_ledger_entry.get("provider_cost_ngn") or 0.0)
        credits_used = int(platform_ledger_entry.get("credits_used") or 0)
    except Exception:
        return None
    if credits_used <= 0 or profit_ngn <= 0:
        return None
    share_pct = float(_coerce_share_pct(run_attribution.get("creator_profit_share_pct"), get_default_creator_profit_share_pct()) or get_default_creator_profit_share_pct())
    creator_earnings_ngn = float(max(profit_ngn * share_pct, 0.0))
    if creator_earnings_ngn <= 0:
        return None
    platform_retained_ngn = float(profit_ngn - creator_earnings_ngn)
    return {
        "id": str(uuid.uuid4()),
        "creator_owner_id": creator_owner_id,
        "payer_owner_id": payer_owner_id,
        "run_id": run_id,
        "workflow_id": _clean_text(platform_ledger_entry.get("workflow_id")),
        "marketplace_template_id": marketplace_template_id,
        "marketplace_source_workflow_id": _clean_text(run_attribution.get("marketplace_source_workflow_id")),
        "marketplace_origin": _clean_text(run_attribution.get("marketplace_origin")),
        "marketplace_template_title": _clean_text(run_attribution.get("marketplace_template_title")),
        "creator_display_name": _clean_text(run_attribution.get("creator_display_name")),
        "creator_profit_share_pct": share_pct,
        "credits_used": credits_used,
        "revenue_ngn": revenue_ngn,
        "provider_cost_ngn": provider_cost_ngn,
        "platform_profit_ngn": profit_ngn,
        "creator_earnings_ngn": creator_earnings_ngn,
        "platform_retained_ngn": platform_retained_ngn,
        "settled_at": platform_ledger_entry.get("settled_at") or now_iso(),
        "created_at": now_iso(),
    }


def settle_creator_profit_share(platform_ledger_entry: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not db_enabled() or not isinstance(platform_ledger_entry, dict):
        return None
    run_id = _clean_text(platform_ledger_entry.get("run_id"))
    if not run_id:
        return None
    try:
        existing = db_select_where(CREATOR_PROFIT_SHARE_LEDGER_TABLE, {"run_id": run_id})
        for row in existing:
            if isinstance(row, dict):
                return row
    except Exception:
        logger.exception("[settle_creator_profit_share] lookup failed for run_id=%s", run_id)
    try:
        attribution_rows = db_select_where(RUN_MARKETPLACE_ATTRIBUTION_TABLE, {"run_id": run_id})
        run_attribution = next((row for row in attribution_rows if isinstance(row, dict)), None)
    except Exception:
        run_attribution = None
    if not isinstance(run_attribution, dict):
        return None
    entry = build_creator_profit_share_entry(platform_ledger_entry=platform_ledger_entry, run_attribution=run_attribution)
    if not entry:
        return None
    try:
        inserted = db_insert(CREATOR_PROFIT_SHARE_LEDGER_TABLE, entry)
        if isinstance(inserted, dict):
            return inserted
    except Exception:
        logger.exception("[settle_creator_profit_share] insert failed for run_id=%s", run_id)
    return entry


def get_creator_profit_share_rows(creator_owner_id: str) -> List[Dict[str, Any]]:
    if not db_enabled():
        return []
    creator = _clean_text(creator_owner_id)
    if not creator:
        return []
    try:
        rows = db_select_where(CREATOR_PROFIT_SHARE_LEDGER_TABLE, {"creator_owner_id": creator}, order_by="settled_at", desc=True)
        return [row for row in rows if isinstance(row, dict)]
    except Exception:
        logger.exception("[get_creator_profit_share_rows] failed for creator_owner_id=%s", creator)
        return []


def build_creator_profit_share_summary(creator_owner_id: str) -> Dict[str, Any]:
    rows = get_creator_profit_share_rows(creator_owner_id)
    price_per_credit_ngn = float(get_price_per_credit_ngn())
    summary = {
        "qualifying_runs": 0,
        "credits_used": 0,
        "revenue_ngn": 0.0,
        "provider_cost_ngn": 0.0,
        "platform_profit_ngn": 0.0,
        "creator_earnings_ngn": 0.0,
        "platform_retained_ngn": 0.0,
        "price_per_credit_ngn": price_per_credit_ngn,
        "platform_profit_credits": 0.0,
        "creator_earnings_credits": 0.0,
        "platform_retained_credits": 0.0,
    }
    by_template: Dict[str, Dict[str, Any]] = {}
    for row in rows:
        summary["qualifying_runs"] += 1
        summary["credits_used"] += int(row.get("credits_used") or 0)
        summary["revenue_ngn"] += float(row.get("revenue_ngn") or 0.0)
        summary["provider_cost_ngn"] += float(row.get("provider_cost_ngn") or 0.0)
        summary["platform_profit_ngn"] += float(row.get("platform_profit_ngn") or 0.0)
        summary["creator_earnings_ngn"] += float(row.get("creator_earnings_ngn") or 0.0)
        summary["platform_retained_ngn"] += float(row.get("platform_retained_ngn") or 0.0)
        if price_per_credit_ngn > 0:
            summary["platform_profit_credits"] += float(row.get("platform_profit_ngn") or 0.0) / price_per_credit_ngn
            summary["creator_earnings_credits"] += float(row.get("creator_earnings_ngn") or 0.0) / price_per_credit_ngn
            summary["platform_retained_credits"] += float(row.get("platform_retained_ngn") or 0.0) / price_per_credit_ngn
        template_id = str(row.get("marketplace_template_id") or "")
        if not template_id:
            continue
        rec = by_template.get(template_id)
        if rec is None:
            rec = {
                "marketplace_template_id": template_id,
                "title": row.get("marketplace_template_title") or "Untitled Marketplace Template",
                "qualifying_runs": 0,
                "credits_used": 0,
                "creator_earnings_ngn": 0.0,
                "platform_profit_ngn": 0.0,
                "creator_earnings_credits": 0.0,
                "platform_profit_credits": 0.0,
                "creator_share_pct": float(_coerce_share_pct(row.get("creator_profit_share_pct"), get_default_creator_profit_share_pct()) or get_default_creator_profit_share_pct()),
                "last_settled_at": row.get("settled_at"),
            }
            by_template[template_id] = rec
        rec["qualifying_runs"] += 1
        rec["credits_used"] += int(row.get("credits_used") or 0)
        rec["creator_earnings_ngn"] += float(row.get("creator_earnings_ngn") or 0.0)
        rec["platform_profit_ngn"] += float(row.get("platform_profit_ngn") or 0.0)
        if price_per_credit_ngn > 0:
            rec["creator_earnings_credits"] += float(row.get("creator_earnings_ngn") or 0.0) / price_per_credit_ngn
            rec["platform_profit_credits"] += float(row.get("platform_profit_ngn") or 0.0) / price_per_credit_ngn
        settled_at = row.get("settled_at")
        if settled_at and (not rec.get("last_settled_at") or str(settled_at) > str(rec.get("last_settled_at"))):
            rec["last_settled_at"] = settled_at
    templates = sorted(by_template.values(), key=lambda item: float(item.get("creator_earnings_ngn") or 0.0), reverse=True)
    return {
        "summary": summary,
        "rows": rows,
        "templates": templates,
    }
