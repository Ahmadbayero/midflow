import uuid
import json
import hashlib
import logging
import os
import base64
import hmac
import time
from urllib.parse import urlparse, unquote
import tempfile
import requests
from fastapi import APIRouter, HTTPException, Header, Cookie, Query, Request
from ..auth import get_bearer_token
from ..marketplace import normalize_workflow_request
from .auth import verify_any_token
from .static_cleanup import _cleanup_empty_parents
from ..storage import upload_to_bucket, delete_from_bucket, delete_prefix_from_bucket, read_json_from_bucket
from ..config import RATE_LIMIT_GLOBAL
from ..limiter import limiter
from .. import db as db_module
from ..db import (
    db_enabled,
    db_select_where,
    db_insert,
    db_update,
    db_delete_where,
    now_iso,
)
from ai.utils.image_loader import (
    _extract_bucket_and_path,
    _get_supabase_client,
    is_supabase_storage_path,
    resolve_supabase_url,
)

from typing import Any, Dict, List, Optional, Set, Tuple

router = APIRouter(prefix="/v1/workflows", tags=["workflows"])

# Optional bucket for storing heavy mask_data payloads (RLE encodings) so that
# workflow rows in Supabase remain small. When unset, mask_data is kept inline.
MASKS_BUCKET = os.getenv("SUPABASE_STORAGE_MASKS_BUCKET") or None
MEDIA_BUCKET = os.getenv("SUPABASE_STORAGE_BUCKET") or None
UPLOADS_BUCKET = (os.getenv("SUPABASE_STORAGE_BUCKET") or "uploads").strip() or None

# Module logger
logger = logging.getLogger("app.routers.workflows")

LOCAL_STATIC_CLEANUP_ROOTS: Set[str] = {"uploads", "temp", "processed", "exports"}


def _normalize_local_static_cleanup_path(raw: Any) -> Optional[str]:
    if not isinstance(raw, str):
        return None
    p = raw.strip()
    if not p:
        return None
    if p.startswith("http://") or p.startswith("https://"):
        idx = p.find("/static/")
        if idx < 0:
            return None
        p = p[idx:]
    rel: Optional[str] = None
    if p.startswith("static://"):
        rel = p[len("static://") :].lstrip("/")
    elif p.startswith("/static/"):
        rel = p[len("/static/") :]
    elif p.startswith("static/"):
        rel = p[len("static/") :]
    else:
        if os.path.isabs(p):
            return None
        rel = p.lstrip("/")
    rel = str(rel or "").strip().lstrip("/")
    if not rel or "/" not in rel:
        return None
    top = rel.split("/", 1)[0]
    if top not in LOCAL_STATIC_CLEANUP_ROOTS:
        return None
    return f"/static/{rel}"


def _collect_local_static_paths_from_value(value: Any) -> List[str]:
    paths: List[str] = []
    seen: set[str] = set()

    def add_path(raw: Any) -> None:
        path = _normalize_local_static_cleanup_path(raw)
        if not path or path in seen:
            return
        seen.add(path)
        paths.append(path)

    def walk(obj: Any) -> None:
        if isinstance(obj, dict):
            for v in obj.values():
                if isinstance(v, str):
                    add_path(v)
                else:
                    walk(v)
        elif isinstance(obj, list):
            for v in obj:
                if isinstance(v, str):
                    add_path(v)
                else:
                    walk(v)

    walk(value)
    return paths


def _delete_local_static_paths(paths: List[str], static_root: Optional[str] = None) -> int:
    base = os.path.abspath(static_root or os.getenv("STATIC_ROOT", "/static"))
    deleted = 0
    for raw in paths or []:
        path = _normalize_local_static_cleanup_path(raw)
        if not path:
            continue
        abs_path = os.path.abspath(os.path.join(base, path[len("/static/") :]))
        if not abs_path.startswith(base.rstrip(os.sep) + os.sep):
            continue
        try:
            if os.path.exists(abs_path) and os.path.isfile(abs_path):
                os.remove(abs_path)
                deleted += 1
                _cleanup_empty_parents(abs_path, base)
        except Exception:
            continue
    return deleted


def _workflow_storage_prefix(owner_id: Optional[str], workflow_id: Optional[str]) -> Optional[str]:
    owner = str(owner_id or "").strip()
    workflow = str(workflow_id or "").strip()
    if not owner or not workflow:
        return None
    return f"users/{owner.replace('/', '-')}/workflows/{workflow.replace('/', '-')}"


def _workflow_cleanup_buckets(refs: List[Dict[str, str]]) -> List[str]:
    buckets: List[str] = []
    seen: set[str] = set()
    for bucket in [MEDIA_BUCKET, UPLOADS_BUCKET, MASKS_BUCKET, *[r.get("bucket") for r in refs if isinstance(r, dict)]]:
        name = str(bucket or "").strip()
        if not name or name in seen:
            continue
        seen.add(name)
        buckets.append(name)
    return buckets


def _cleanup_workflow_storage_artifacts(owner_id: Optional[str], workflow_id: str, workflow_obj: Dict[str, Any]) -> None:
    steps = workflow_obj.get("steps") or []
    refs = _collect_storage_refs_from_steps(steps)
    logger.info("[_cleanup_workflow_storage_artifacts] wf_id=%s, found %d storage refs", workflow_id, len(refs))

    deleted_refs = 0
    try:
        for ref in refs:
            try:
                if delete_from_bucket(ref.get("bucket"), ref.get("key")):
                    deleted_refs += 1
            except Exception:
                continue
    except Exception:
        logger.exception("[_cleanup_workflow_storage_artifacts] failed ref cleanup for wf_id=%s", workflow_id)
    logger.info("[_cleanup_workflow_storage_artifacts] wf_id=%s, deleted %d/%d storage refs", workflow_id, deleted_refs, len(refs))

    prefix = _workflow_storage_prefix(owner_id, workflow_id)
    if not prefix:
        logger.warning("[_cleanup_workflow_storage_artifacts] wf_id=%s, no prefix (owner=%s)", workflow_id, owner_id)
        return

    buckets = _workflow_cleanup_buckets(refs)
    logger.info("[_cleanup_workflow_storage_artifacts] wf_id=%s, cleaning prefix=%s from buckets=%s", workflow_id, prefix, buckets)
    try:
        for bucket in buckets:
            try:
                deleted = delete_prefix_from_bucket(bucket, prefix)
                if deleted:
                    logger.info("[_cleanup_workflow_storage_artifacts] wf_id=%s, deleted %d objects from bucket=%s prefix=%s", 
                                workflow_id, len(deleted), bucket, prefix)
            except Exception:
                continue
    except Exception:
        logger.exception("[_cleanup_workflow_storage_artifacts] failed prefix cleanup for wf_id=%s", workflow_id)


def _normalize_preview_raw(raw: Any) -> Optional[str]:
    if not isinstance(raw, str):
        return None
    s = raw.strip()
    if not s:
        return None
    if s.startswith("static://"):
        rel = s[len("static://") :].lstrip("/")
        return f"/static/{rel}" if rel else None
    if s.startswith("http://") or s.startswith("https://"):
        idx = s.find("/storage/v1/")
        if idx >= 0:
            s = s[idx:]
        else:
            return s
    q_idx = s.find("?")
    if q_idx >= 0:
        s = s[:q_idx]
    return s or None


def _resolve_preview_src(storage_ref: Any, raw: Any) -> str:
    try:
        if isinstance(storage_ref, dict):
            bucket = str(storage_ref.get("bucket") or "").strip()
            key = str(storage_ref.get("key") or "").strip()
            if bucket and key:
                signed_path = f"/storage/v1/object/sign/{bucket}/{key}"
                signed = resolve_supabase_url(signed_path)
                if signed:
                    return signed
                pub_path = f"/storage/v1/object/public/{bucket}/{key}"
                pub = resolve_supabase_url(pub_path)
                if pub:
                    return pub
                return pub_path
    except Exception:
        pass

    norm = _normalize_preview_raw(raw)
    if not norm:
        return ""

    try:
        if is_supabase_storage_path(norm):
            resolved = resolve_supabase_url(norm)
            return resolved or ""
    except Exception:
        pass

    return norm


def _serialize_preview_row(row: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(row, dict):
        return None
    kind = str(row.get("kind") or "image").lower()
    if kind not in {"image", "video"}:
        kind = "image"
    storage_ref = row.get("storage_ref")
    raw = row.get("raw")
    src = _resolve_preview_src(storage_ref, raw)
    if not src:
        return None
    return {
        "kind": kind,
        "raw": raw,
        "storage_ref": storage_ref,
        "src": src,
        "updated_at": row.get("updated_at") or row.get("created_at"),
    }


def _json_clone(value: Any) -> Any:
    try:
        return json.loads(json.dumps(value))
    except Exception:
        return value


def _workflow_share_secret() -> str:
    for candidate in [
        os.getenv("WORKFLOW_SHARE_SECRET"),
        os.getenv("ADMIN_API_SECRET"),
        os.getenv("SUPABASE_SERVICE_ROLE_KEY"),
    ]:
        secret = str(candidate or "").strip()
        if secret:
            return secret
    raise HTTPException(status_code=500, detail="Workflow sharing is not configured")


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("utf-8").rstrip("=")


def _b64url_decode(value: str) -> bytes:
    raw = str(value or "").strip()
    if not raw:
        raise ValueError("Missing token segment")
    padding = "=" * (-len(raw) % 4)
    return base64.urlsafe_b64decode(raw + padding)


def _create_workflow_share_token(workflow_id: str, owner_id: str) -> str:
    payload = {
        "v": 1,
        "kind": "workflow_share",
        "workflow_id": str(workflow_id or "").strip(),
        "owner_id": str(owner_id or "").strip(),
        "iat": int(time.time()),
    }
    payload_part = _b64url_encode(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8"))
    signature = hmac.new(_workflow_share_secret().encode("utf-8"), payload_part.encode("utf-8"), hashlib.sha256).digest()
    return f"{payload_part}.{_b64url_encode(signature)}"


def _parse_workflow_share_token(share_token: str) -> Dict[str, Any]:
    raw = str(share_token or "").strip()
    try:
        payload_part, signature_part = raw.split(".", 1)
    except ValueError:
        raise HTTPException(status_code=404, detail="Shared workflow not found")
    expected = hmac.new(_workflow_share_secret().encode("utf-8"), payload_part.encode("utf-8"), hashlib.sha256).digest()
    try:
        provided = _b64url_decode(signature_part)
    except Exception:
        raise HTTPException(status_code=404, detail="Shared workflow not found")
    if not hmac.compare_digest(expected, provided):
        raise HTTPException(status_code=404, detail="Shared workflow not found")
    try:
        payload = json.loads(_b64url_decode(payload_part).decode("utf-8"))
    except Exception:
        raise HTTPException(status_code=404, detail="Shared workflow not found")
    if not isinstance(payload, dict):
        raise HTTPException(status_code=404, detail="Shared workflow not found")
    if payload.get("kind") != "workflow_share" or int(payload.get("v") or 0) != 1:
        raise HTTPException(status_code=404, detail="Shared workflow not found")
    workflow_id = str(payload.get("workflow_id") or "").strip()
    owner_id = str(payload.get("owner_id") or "").strip()
    if not workflow_id or not owner_id:
        raise HTTPException(status_code=404, detail="Shared workflow not found")
    return payload


def _get_workflow_or_404(workflow_id: str) -> Dict[str, Any]:
    workflows = db_select_where("workflows", {"id": workflow_id})
    if not workflows:
        raise HTTPException(status_code=404, detail="Workflow not found")
    workflow = workflows[0]
    if not isinstance(workflow, dict):
        raise HTTPException(status_code=404, detail="Workflow not found")
    return workflow


def _get_workflow_preview_row(workflow_id: str, owner_id: str) -> Optional[Dict[str, Any]]:
    try:
        previews = db_select_where("workflow_previews", {"workflow_id": workflow_id, "owner_id": owner_id})
    except Exception:
        previews = []
    if not previews:
        return None
    row = previews[0]
    return row if isinstance(row, dict) else None


def _sanitize_shared_workflow_steps(steps: Any) -> List[Any]:
    if not isinstance(steps, list):
        return []
    out: List[Any] = []
    for step in steps:
        if not isinstance(step, dict):
            out.append(step)
            continue
        s = _json_clone(step) or {}
        if not isinstance(s, dict):
            out.append(step)
            continue
        s["media"] = []
        if "selections" in s:
            s["selections"] = []
        if "preloaded_editor_selections" in s:
            s["preloaded_editor_selections"] = []
        for key in ["status", "task_id", "result_path", "output_data", "execution_results", "error"]:
            s.pop(key, None)
        out.append(s)
    return out


def _sanitize_shared_workflow_graph_spec(graph_spec: Any) -> Any:
    spec = _json_clone(graph_spec or {})
    if isinstance(spec, dict):
        spec.pop("timeline", None)
    return spec


def _build_shared_workflow_payload(workflow: Dict[str, Any], owner_id: str) -> Dict[str, Any]:
    preview = None
    preview_row = _get_workflow_preview_row(str(workflow.get("id") or ""), owner_id)
    if preview_row:
        try:
            preview = _serialize_preview_row(preview_row)
        except Exception:
            preview = None
    request_payload = _json_clone(workflow.get("request"))
    return {
        "name": workflow.get("name") or "Untitled",
        "request": request_payload,
        "steps": _sanitize_shared_workflow_steps(workflow.get("steps") or []),
        "graph_spec": _sanitize_shared_workflow_graph_spec(workflow.get("graph_spec") or {}),
        "created_at": workflow.get("created_at"),
        "preview": preview,
    }


def _duplicate_shared_workflow_for_owner(source_workflow: Dict[str, Any], source_owner_id: str, recipient_owner_id: str) -> Dict[str, Any]:
    new_workflow_id = str(uuid.uuid4())
    request_payload = _json_clone(source_workflow.get("request"))
    if isinstance(request_payload, dict):
        request_payload["shared_from_workflow_id"] = source_workflow.get("id")
        request_payload["shared_from_owner_id"] = source_owner_id
        request_payload = normalize_workflow_request(request_payload, existing_request=source_workflow.get("request"))
    duplicated = {
        "id": new_workflow_id,
        "owner_id": recipient_owner_id,
        "name": f"{str(source_workflow.get('name') or 'Untitled').strip() or 'Untitled'} (Copy)",
        "request": request_payload if request_payload is not None else "",
        "steps": _sanitize_shared_workflow_steps(source_workflow.get("steps") or []),
        "graph_spec": _sanitize_shared_workflow_graph_spec(source_workflow.get("graph_spec") or {}),
        "created_at": now_iso(),
    }
    if db_enabled():
        inserted = db_insert("workflows", duplicated)
    else:
        inserted = duplicated

    preview_row = _get_workflow_preview_row(str(source_workflow.get("id") or ""), source_owner_id)
    if preview_row:
        preview_record = {
            "workflow_id": new_workflow_id,
            "owner_id": recipient_owner_id,
            "kind": str(preview_row.get("kind") or "image").lower(),
            "storage_ref": _normalize_storage_ref_obj(preview_row.get("storage_ref")),
            "raw": _normalize_preview_raw(preview_row.get("raw")),
            "updated_at": now_iso(),
            "created_at": now_iso(),
        }
        if preview_record.get("storage_ref") or preview_record.get("raw"):
            try:
                db_delete_where("workflow_previews", {"workflow_id": new_workflow_id, "owner_id": recipient_owner_id})
            except Exception:
                pass
            try:
                db_insert("workflow_previews", preview_record)
            except Exception:
                pass
    return inserted if isinstance(inserted, dict) else duplicated


def _get_supabase_key_for_signing() -> str:
    return (
        (os.getenv("SUPABASE_SERVICE_ROLE_KEY") or "").strip()
        or (os.getenv("SUPABASE_KEY") or "").strip()
        or (os.getenv("SUPABASE_ANON_KEY") or "").strip()
    )


def _supabase_storage_public() -> bool:
    return (os.getenv("SUPABASE_STORAGE_PUBLIC", "false").lower() in {"1", "true", "yes"})


def _extract_bucket_key_from_storage_path(path: Any) -> Optional[Tuple[str, str]]:
    try:
        if not isinstance(path, str):
            return None
        s = path.strip()
        if not s:
            return None
        if s.startswith("http://") or s.startswith("https://"):
            idx = s.find("/storage/v1/")
            if idx >= 0:
                s = s[idx:]
            else:
                return None
        q_idx = s.find("?")
        if q_idx >= 0:
            s = s[:q_idx]
        if not s.startswith("/"):
            s = "/" + s

        prefix = "/storage/v1/object/"
        if not s.startswith(prefix):
            return None
        parts = [p for p in s.split("/") if p]
        if len(parts) < 6:
            return None
        mode = parts[3]
        if mode not in {"sign", "public", "authenticated"}:
            bucket = parts[3]
            key = "/".join(parts[4:])
        else:
            bucket = parts[4]
            key = "/".join(parts[5:])
        bucket = unquote(bucket or "").strip()
        key = unquote(key or "").strip().lstrip("/")
        if not bucket or not key:
            return None
        return bucket, key
    except Exception:
        return None


def _generate_signed_urls(bucket: str, object_paths: List[str], expires_in: int = 3600) -> Dict[str, str]:
    supabase_url = (os.getenv("SUPABASE_URL") or "").strip().rstrip("/")
    supabase_key = _get_supabase_key_for_signing()
    if not supabase_url or not supabase_key:
        return {}
    paths = [p.lstrip("/") for p in object_paths if isinstance(p, str) and p.strip()]
    if not paths:
        return {}

    # Prefer the Supabase client: it correctly handles new `sb_secret_...` keys
    # for signing operations where raw requests otherwise return 400.
    client = _get_supabase_client()
    if client is not None:
        try:
            resp = client.storage.from_(bucket).create_signed_urls(paths, expires_in)
            if isinstance(resp, list):
                out: Dict[str, str] = {}
                for item in resp:
                    if not isinstance(item, dict):
                        continue
                    path = item.get("path") or item.get("key") or ""
                    signed = item.get("signedURL") or item.get("signedUrl") or item.get("signed_url") or item.get("url")
                    if path and signed:
                        out[path.lstrip("/")] = signed
                return out
        except Exception as e:
            logger.debug("Supabase client batch signed URLs failed for %s: %s", bucket, e)

    headers = {
        "apikey": supabase_key,
        "Content-Type": "application/json",
    }
    if not supabase_key.startswith("sb_"):
        headers["Authorization"] = f"Bearer {supabase_key}"

    def _normalize_signed(signed_url: Any) -> Optional[str]:
        try:
            if not signed_url:
                return None
            if isinstance(signed_url, str) and (signed_url.startswith("http://") or signed_url.startswith("https://")):
                return signed_url
            s = signed_url if isinstance(signed_url, str) else str(signed_url)
            s = s.strip()
            if not s:
                return None
            if not s.startswith("/"):
                s = "/" + s
            if s.startswith("/object/sign/"):
                return f"{supabase_url}/storage/v1{s}"
            if s.startswith("/storage/v1/"):
                return f"{supabase_url}{s}"
            if "object/sign" in s and not s.startswith("/storage/v1/"):
                return f"{supabase_url}/storage/v1{s}"
            return f"{supabase_url}{s}"
        except Exception:
            return None

    out: Dict[str, str] = {}
    try:
        api_url = f"{supabase_url}/storage/v1/object/sign/{bucket}"
        resp = requests.post(api_url, json={"expiresIn": expires_in, "paths": paths}, headers=headers, timeout=15)
        resp.raise_for_status()
        data = resp.json()
        urls = None
        if isinstance(data, dict):
            urls = data.get("signedURLs") or data.get("signed_urls") or data.get("urls")
        if isinstance(urls, list):
            for i, item in enumerate(urls):
                signed = None
                if isinstance(item, dict):
                    signed = (
                        item.get("signedURL")
                        or item.get("signedUrl")
                        or item.get("signed_url")
                        or item.get("url")
                    )
                    p = item.get("path") or item.get("key") or item.get("object_path")
                    if isinstance(p, str) and p:
                        normalized = _normalize_signed(signed)
                        if normalized:
                            out[p.lstrip("/")] = normalized
                        continue
                if isinstance(item, str):
                    signed = item
                normalized = _normalize_signed(signed)
                if normalized and i < len(paths):
                    out[paths[i].lstrip("/")] = normalized
            return out
        signed_single = None
        if isinstance(data, dict):
            signed_single = (
                data.get("signedURL")
                or data.get("signedUrl")
                or data.get("signed_url")
                or data.get("url")
            )
        normalized = _normalize_signed(signed_single)
        if normalized and len(paths) == 1:
            out[paths[0].lstrip("/")] = normalized
    except Exception:
        return {}
    return out


def _batch_signed_urls_for_preview_rows(rows: List[Dict[str, Any]]) -> Dict[str, str]:
    if _supabase_storage_public():
        return {}
    by_bucket: Dict[str, List[str]] = {}
    for row in rows:
        try:
            storage_ref = row.get("storage_ref")
            if not isinstance(storage_ref, dict):
                raw = row.get("raw")
                norm = _normalize_preview_raw(raw)
                parsed = _extract_bucket_key_from_storage_path(norm) if norm else None
                if not parsed:
                    continue
                bucket, key = parsed
            else:
                bucket = str(storage_ref.get("bucket") or "").strip()
                key = str(storage_ref.get("key") or "").strip().lstrip("/")
            if not bucket or not key:
                continue
            by_bucket.setdefault(bucket, []).append(key)
        except Exception:
            continue
    signed_by_combo: Dict[str, str] = {}
    for bucket, keys in by_bucket.items():
        uniq = list(dict.fromkeys([k for k in keys if k]))
        if not uniq:
            continue
        signed = _generate_signed_urls(bucket, uniq)
        if not signed:
            continue
        for key, url in signed.items():
            if isinstance(url, str) and url:
                signed_by_combo[f"{bucket}|{key.lstrip('/')}"] = url
    return signed_by_combo


def _serialize_preview_row_for_list(row: Any, signed_by_combo: Optional[Dict[str, str]] = None) -> Optional[Dict[str, Any]]:
    if not isinstance(row, dict):
        return None
    kind = str(row.get("kind") or "image").lower()
    if kind not in {"image", "video"}:
        kind = "image"
    storage_ref = row.get("storage_ref")
    raw = row.get("raw")
    src = ""
    if isinstance(storage_ref, dict):
        bucket = str(storage_ref.get("bucket") or "").strip()
        key = str(storage_ref.get("key") or "").strip().lstrip("/")
        if bucket and key:
            combo = f"{bucket}|{key}"
            if signed_by_combo and combo in signed_by_combo:
                src = signed_by_combo.get(combo) or ""
            if not src:
                pub_path = f"/storage/v1/object/public/{bucket}/{key}"
                src = resolve_supabase_url(pub_path) or ""
    if not src:
        norm = _normalize_preview_raw(raw)
        parsed = _extract_bucket_key_from_storage_path(norm) if norm else None
        if parsed:
            bucket, key = parsed
            combo = f"{bucket}|{key}"
            if signed_by_combo and combo in signed_by_combo:
                src = signed_by_combo.get(combo) or ""
    if not src:
        norm = _normalize_preview_raw(raw)
        if norm:
            if is_supabase_storage_path(norm) and "/storage/v1/object/sign/" not in norm and not norm.startswith("storage/v1/object/sign/"):
                src = resolve_supabase_url(norm) or ""
            else:
                src = norm
    if not src:
        return None
    return {
        "kind": kind,
        "raw": raw,
        "storage_ref": storage_ref,
        "src": src,
        "updated_at": row.get("updated_at") or row.get("created_at"),
    }


def _normalize_storage_ref_obj(storage_ref: Any) -> Optional[Dict[str, str]]:
    if not isinstance(storage_ref, dict):
        return None
    bucket = str(storage_ref.get("bucket") or "").strip()
    key = str(storage_ref.get("key") or "").strip().lstrip("/")
    if not bucket or not key:
        return None
    return {"bucket": bucket, "key": key}


def _infer_preview_kind(raw: Any, media_obj: Any = None) -> str:
    try:
        if isinstance(media_obj, dict):
            mime = str(media_obj.get("mime_type") or media_obj.get("type") or "").lower()
            if mime.startswith("video/"):
                return "video"
        s = str(raw or "").lower()
        base = s.split("?", 1)[0].split("#", 1)[0]
        if base.endswith((".mp4", ".webm", ".mov", ".m4v")):
            return "video"
    except Exception:
        return "image"
    return "image"


def _pick_preview_row_from_steps(steps: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(steps, list):
        return None

    def _candidate_from_media_obj(media_obj: Any) -> Optional[Dict[str, Any]]:
        if not isinstance(media_obj, dict):
            return None
        metadata = media_obj.get("metadata") or {}
        storage_ref = _normalize_storage_ref_obj(media_obj.get("storage_ref")) or _normalize_storage_ref_obj(metadata.get("storage_ref"))
        raws: List[str] = []
        for value in [media_obj.get("url"), media_obj.get("serverFilePath"), media_obj.get("uri"), media_obj.get("before_url")]:
            if not isinstance(value, str):
                continue
            raw_value = value.strip()
            if not raw_value or raw_value.startswith("blob:") or raw_value.startswith("data:") or raw_value.startswith("storage_ref:"):
                continue
            raws.append(raw_value)
        if not storage_ref:
            for raw_value in raws:
                parsed = _extract_storage_ref_from_media_value(raw_value)
                if parsed:
                    bucket, key = parsed
                    storage_ref = {"bucket": bucket, "key": key}
                    break
        raw = raws[0] if raws else ""
        if not raw and storage_ref:
            raw = f"/storage/v1/object/sign/{storage_ref['bucket']}/{storage_ref['key']}"
        raw_norm = _normalize_preview_raw(raw) if raw else None
        if not storage_ref and not raw_norm:
            return None
        kind = _infer_preview_kind(raw or raw_norm or "", media_obj)
        return {
            "kind": kind,
            "raw": raw_norm or raw or None,
            "storage_ref": storage_ref,
        }

    first_video: Optional[Dict[str, Any]] = None
    for field in ("media", "uploaded_media"):
        for step in steps:
            if not isinstance(step, dict):
                continue
            media_items = step.get(field)
            if not isinstance(media_items, list):
                continue
            for media_obj in media_items:
                candidate = _candidate_from_media_obj(media_obj)
                if not candidate:
                    continue
                if candidate.get("kind") == "image":
                    return candidate
                if first_video is None and candidate.get("kind") == "video":
                    first_video = candidate
    return first_video


def _preview_row_needs_repair(row: Any) -> bool:
    if not isinstance(row, dict):
        return True
    storage_ref = _normalize_storage_ref_obj(row.get("storage_ref"))
    if storage_ref:
        return False
    norm = _normalize_preview_raw(row.get("raw"))
    if not norm:
        return True
    lower = norm.lower()
    if lower.startswith("/static/") or lower.startswith("static://"):
        return True
    if "/storage/v1/object/sign/" in lower or lower.startswith("storage/v1/object/sign/"):
        return True
    if "/storage/v1/object/public/" in lower or lower.startswith("storage/v1/object/public/"):
        return True
    return False


def _select_workflow_steps_by_ids(owner_id: str, workflow_ids: List[str]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    unique_ids = list(dict.fromkeys([str(wf_id).strip() for wf_id in workflow_ids if str(wf_id).strip()]))
    if not owner_id or not unique_ids:
        return out

    client = getattr(db_module, "supabase", None)
    if client is not None:
        for start in range(0, len(unique_ids), 50):
            chunk = unique_ids[start : start + 50]
            try:
                resp = client.table("workflows").select("id,steps").eq("owner_id", owner_id).in_("id", chunk).execute()
                rows = resp.data or []
            except Exception:
                rows = []
            for row in rows:
                if not isinstance(row, dict):
                    continue
                wf_id = str(row.get("id") or "").strip()
                if wf_id:
                    out[wf_id] = row.get("steps")

    remaining = [wf_id for wf_id in unique_ids if wf_id not in out]
    if not remaining:
        return out
    try:
        rows = db_select_where("workflows", {"owner_id": owner_id}, order_by="created_at", desc=True, columns="id,steps")
    except Exception:
        rows = []
    wanted = set(remaining)
    for row in rows:
        if not isinstance(row, dict):
            continue
        wf_id = str(row.get("id") or "").strip()
        if wf_id and wf_id in wanted:
            out[wf_id] = row.get("steps")
    return out


def _refresh_supabase_media_urls(obj: Any) -> Any:
    """Recursively refresh Supabase storage URLs in workflow steps.

    This rewrites any "serverFilePath" or "url" fields that point at
    Supabase Storage (either as a full https://.../storage/v1/object/... URL
    or a relative /storage/v1/object/... path) to a freshly generated signed
    URL using resolve_supabase_url. The underlying database row is left
    untouched; only the response payload is updated.
    """

    def _refresh_single(value: Any) -> Any:
        if not isinstance(value, str) or not value:
            return value
        s = value
        # Full URL case: extract the /storage/v1/... suffix when present.
        if s.startswith("http://") or s.startswith("https://"):
            idx = s.find("/storage/v1/")
            if idx < 0:
                return value
            path = s[idx:]
        else:
            path = s

        # Drop any query string (e.g., ?token=...) so that signing uses the
        # bare object path within the bucket.
        q_idx = path.find("?")
        if q_idx >= 0:
            path = path[:q_idx]

        # Only rewrite Supabase storage-style paths.
        if not (path.startswith("/storage/v1/") or path.startswith("storage/v1/")):
            return value

        is_sign_path = "/storage/v1/object/sign/" in path or path.startswith("storage/v1/object/sign/")

        try:
            new_url = resolve_supabase_url(path)
            if new_url:
                return new_url
            # If we couldn't regenerate a signed URL, clear sign paths so they
            # can be pruned from the response instead of rendering broken media.
            if is_sign_path:
                return ""
            return value
        except Exception:
            if is_sign_path:
                return ""
            return value

    if isinstance(obj, dict):
        new_obj: Dict[str, Any] = {}
        for k, v in obj.items():
            if k in {"serverFilePath", "url", "uri", "before_url"}:
                new_obj[k] = _refresh_single(v)
            else:
                new_obj[k] = _refresh_supabase_media_urls(v)
        return new_obj
    if isinstance(obj, list):
        return [_refresh_supabase_media_urls(x) for x in obj]
    return obj


def _hydrate_before_urls_from_source_media(steps: Any) -> Any:
    """Best-effort hydration of before_url fields from source media.

    When workflows are saved, generated media items often include metadata
    like {"source_media_id": "..."} pointing back to the original upload
    or style source. Older workflows may still have before_url values that
    reference stale /static paths. This helper rebuilds before_url using the
    current URL of the source media when possible.
    """

    if not isinstance(steps, list):
        return steps

    media_by_id: Dict[str, Dict[str, Any]] = {}

    for step in steps:
        if not isinstance(step, dict):
            continue
        media = step.get("media")
        if not isinstance(media, list):
            continue
        for m in media:
            if not isinstance(m, dict):
                continue
            mid = str(m.get("id") or m.get("media_id") or "").strip()
            if not mid:
                continue
            if mid in media_by_id:
                continue
            media_by_id[mid] = m

    hydrated: List[Dict[str, Any]] = []
    for step in steps:
        if not isinstance(step, dict):
            hydrated.append(step)
            continue
        s: Dict[str, Any] = dict(step)
        media = s.get("media")
        if isinstance(media, list):
            new_media: List[Dict[str, Any]] = []
            for m in media:
                if not isinstance(m, dict):
                    new_media.append(m)
                    continue
                obj = dict(m)
                meta = obj.get("metadata") or {}
                src_id_raw = meta.get("source_media_id") or meta.get("source_mediaId")
                src_id = str(src_id_raw or "").strip()
                if src_id and src_id in media_by_id:
                    src = media_by_id[src_id]
                    src_url = None
                    if isinstance(src, dict):
                        src_url = src.get("serverFilePath") or src.get("url")
                    if isinstance(src_url, str) and src_url:
                        obj["before_url"] = src_url
                new_media.append(obj)
            s["media"] = new_media
        hydrated.append(s)

    return hydrated


def _prune_unusable_signed_media_in_steps(steps: Any) -> Any:
    """Drop media entries that only contain unusable signed-storage paths.

    When a Supabase object has been deleted but a stale media record remains,
    URL refresh can fail and leave paths like ``/storage/v1/object/sign/...``
    without a token. Those entries produce broken placeholders on the frontend.
    This helper removes only those clearly unusable media objects from response
    payloads (best-effort, non-destructive for DB state).
    """

    def _is_usable_media_obj(obj: Any) -> bool:
        if not isinstance(obj, dict):
            return True
        ref = obj.get("storage_ref")
        has_storage_ref = isinstance(ref, dict) and bool(ref.get("bucket")) and bool(ref.get("key"))
        candidates = [obj.get("url"), obj.get("serverFilePath"), obj.get("uri")]
        values = [str(v).strip() for v in candidates if isinstance(v, str) and str(v).strip()]
        if not values:
            return has_storage_ref

        for v in values:
            lower = v.lower()
            if "/storage/v1/object/sign/" in lower:
                # Signed-storage paths are only usable when they include a token.
                if "token=" in lower:
                    return True
                continue
            # Any non-sign path (public/object/static/http) is considered usable.
            return True

        # All candidates were sign-paths and none had a token.
        return False

    if not isinstance(steps, list):
        return steps

    out: List[Dict[str, Any]] = []
    for step in steps:
        if not isinstance(step, dict):
            out.append(step)
            continue
        s = dict(step)
        media = s.get("media")
        if isinstance(media, list):
            s["media"] = [m for m in media if _is_usable_media_obj(m)]
        out.append(s)
    return out


def _rehydrate_mask_data(obj: Any) -> Any:
    """Recursively replace any mask_data references with full JSON from storage.

    We treat a ``mask_data`` value that looks like ``{"bucket": ..., "key": ...}``
    as a reference and attempt to fetch the actual RLE payload from Supabase
    Storage. If storage is not configured or the fetch fails, the reference is
    left as-is so callers at least retain a pointer.
    """
    if isinstance(obj, dict):
        new_obj: Dict[str, Any] = {}
        for k, v in obj.items():
            if (
                k == "mask_data"
                and isinstance(v, dict)
                and "bucket" in v
                and "key" in v
                and not ("data" in v and "width" in v and "height" in v)
            ):
                # Reference-style mask_data; attempt to load from storage.
                bucket = v.get("bucket") or MASKS_BUCKET
                key = v.get("key")
                loaded = read_json_from_bucket(bucket, key) if bucket and key else None
                new_obj[k] = loaded if isinstance(loaded, dict) else v
            else:
                new_obj[k] = _rehydrate_mask_data(v)
        return new_obj
    if isinstance(obj, list):
        return [_rehydrate_mask_data(x) for x in obj]
    return obj


def _require_workflow_owner(workflow: Dict[str, Any], owner_id: str) -> None:
    wf_owner = workflow.get("owner_id")
    if not wf_owner or wf_owner != owner_id:
        raise HTTPException(status_code=403, detail="Forbidden")


@router.post("/{workflow_id}/share")
@limiter.limit(RATE_LIMIT_GLOBAL)
def create_workflow_share(
    request: Request,
    workflow_id: str,
    authorization: Optional[str] = Header(default=None),
    api_token: Optional[str] = Cookie(default=None),
):
    token = get_bearer_token(authorization)
    if not token and api_token:
        token = api_token
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    workflow = _get_workflow_or_404(workflow_id)
    _require_workflow_owner(workflow, owner_id)

    share_token = _create_workflow_share_token(workflow_id, owner_id)
    return {
        "workflow_id": workflow_id,
        "share_token": share_token,
        "share_path": f"/shared/{share_token}",
    }


@router.get("/shared/{share_token}")
@limiter.limit(RATE_LIMIT_GLOBAL)
def get_shared_workflow(request: Request, share_token: str):
    payload = _parse_workflow_share_token(share_token)
    workflow_id = str(payload.get("workflow_id") or "").strip()
    owner_id = str(payload.get("owner_id") or "").strip()
    workflow = _get_workflow_or_404(workflow_id)
    if str(workflow.get("owner_id") or "").strip() != owner_id:
        raise HTTPException(status_code=404, detail="Shared workflow not found")

    shared_payload = _build_shared_workflow_payload(workflow, owner_id)
    return {
        "share_token": share_token,
        "workflow": shared_payload,
        "requires_auth_to_import": True,
        "requires_auth_to_run": True,
    }


@router.post("/shared/{share_token}/duplicate")
@limiter.limit(RATE_LIMIT_GLOBAL)
def duplicate_shared_workflow(
    request: Request,
    share_token: str,
    authorization: Optional[str] = Header(default=None),
    api_token: Optional[str] = Cookie(default=None),
):
    token = get_bearer_token(authorization)
    if not token and api_token:
        token = api_token
    if not token:
        raise HTTPException(status_code=401, detail="Authentication required to import shared workflow")
    claims = verify_any_token(token)
    recipient_owner_id = claims.get("sub") or None
    if not recipient_owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    payload = _parse_workflow_share_token(share_token)
    workflow_id = str(payload.get("workflow_id") or "").strip()
    source_owner_id = str(payload.get("owner_id") or "").strip()
    source_workflow = _get_workflow_or_404(workflow_id)
    if str(source_workflow.get("owner_id") or "").strip() != source_owner_id:
        raise HTTPException(status_code=404, detail="Shared workflow not found")

    duplicated = _duplicate_shared_workflow_for_owner(source_workflow, source_owner_id, recipient_owner_id)
    return duplicated


@router.get("/{workflow_id}")
@limiter.limit(RATE_LIMIT_GLOBAL)
def get_workflow(request: Request, workflow_id: str, authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)):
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
    _require_workflow_owner(workflow, owner_id)
    # Steps are stored inline on the workflow record. If any mask_data entries
    # were offloaded to Supabase Storage, rehydrate them here so the frontend
    # continues to see full RLE payloads. Then refresh any Supabase media URLs
    # so that expired signed URLs are replaced with fresh ones on each load.
    steps = workflow.get("steps") or []
    try:
        steps = _rehydrate_mask_data(steps)
    except Exception:
        pass
    try:
        steps = _refresh_supabase_media_urls(steps)
    except Exception:
        pass
    try:
        steps = _hydrate_before_urls_from_source_media(steps)
    except Exception:
        pass
    try:
        steps = _prune_unusable_signed_media_in_steps(steps)
    except Exception:
        pass
    workflow["steps"] = steps

    # Best-effort refresh of Supabase media URLs inside any persisted timeline
    # structure as well so preview URLs remain valid after reloads. Timeline
    # may be stored either in a legacy top-level column or embedded inside the
    # graph_spec JSON under the "timeline" key.
    timeline = workflow.get("timeline")
    if not timeline:
        try:
            gs = workflow.get("graph_spec") or {}
            if isinstance(gs, dict):
                timeline = gs.get("timeline")
        except Exception:
            timeline = None
    if timeline:
        try:
            timeline = _refresh_supabase_media_urls(timeline)
        except Exception:
            pass
        workflow["timeline"] = timeline

    try:
        previews = db_select_where("workflow_previews", {"workflow_id": workflow_id, "owner_id": owner_id})
        if previews:
            preview = _serialize_preview_row(previews[0])
            if preview:
                workflow["preview"] = preview
    except Exception:
        pass

    return workflow


@router.get("/{workflow_id}/preview")
@limiter.limit(RATE_LIMIT_GLOBAL)
def get_workflow_preview(
    request: Request,
    workflow_id: str,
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

    workflows = db_select_where("workflows", {"id": workflow_id})
    if not workflows:
        raise HTTPException(status_code=404, detail="Workflow not found")
    wf = workflows[0]
    _require_workflow_owner(wf, owner_id)

    previews = db_select_where("workflow_previews", {"workflow_id": workflow_id, "owner_id": owner_id})
    if not previews:
        return {"workflow_id": workflow_id, "preview": None}
    preview = _serialize_preview_row(previews[0])
    return {"workflow_id": workflow_id, "preview": preview}


@router.put("/{workflow_id}/preview")
@limiter.limit(RATE_LIMIT_GLOBAL)
def upsert_workflow_preview(
    request: Request,
    workflow_id: str,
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

    workflows = db_select_where("workflows", {"id": workflow_id})
    if not workflows:
        raise HTTPException(status_code=404, detail="Workflow not found")
    wf = workflows[0]
    _require_workflow_owner(wf, owner_id)

    kind = str(payload.get("kind") or "image").lower()
    if kind not in {"image", "video"}:
        kind = "image"

    storage_ref = payload.get("storage_ref")
    if not (isinstance(storage_ref, dict) and storage_ref.get("bucket") and storage_ref.get("key")):
        storage_ref = None

    raw = payload.get("raw")
    if raw is None:
        raw = payload.get("src")
    raw_norm = _normalize_preview_raw(raw)

    if not storage_ref and not raw_norm:
        return {"workflow_id": workflow_id, "preview": None}

    record: Dict[str, Any] = {
        "workflow_id": workflow_id,
        "owner_id": owner_id,
        "kind": kind,
        "storage_ref": storage_ref,
        "raw": raw_norm,
        "updated_at": now_iso(),
        "created_at": now_iso(),
    }

    try:
        db_delete_where("workflow_previews", {"workflow_id": workflow_id, "owner_id": owner_id})
    except Exception:
        pass

    if db_enabled():
        try:
            inserted = db_insert("workflow_previews", record)
        except Exception:
            inserted = record
    else:
        inserted = record

    preview = _serialize_preview_row(inserted)
    return {"workflow_id": workflow_id, "preview": preview}


@router.get("")
@limiter.limit(RATE_LIMIT_GLOBAL)
def list_workflows(
    request: Request,
    authorization: Optional[str] = Header(default=None),
    api_token: Optional[str] = Cookie(default=None),
    lightweight: bool = Query(default=False),
) -> List[Dict[str, Any]]:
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

    if lightweight:
        # Avoid returning heavyweight JSON blobs like steps/graph_spec/timeline.
        # The dashboard only needs basic metadata + preview.
        workflows = db_select_where(
            "workflows",
            {"owner_id": sub},
            order_by="created_at",
            desc=True,
            columns="id,owner_id,name,created_at",
        )
    else:
        workflows = db_select_where("workflows", {"owner_id": sub}, order_by="created_at", desc=True)
    if lightweight:
        try:
            previews = db_select_where("workflow_previews", {"owner_id": sub})
            signed_by_combo = _batch_signed_urls_for_preview_rows([r for r in previews if isinstance(r, dict)])
            preview_by_wf: Dict[str, Dict[str, Any]] = {}
            preview_row_by_wf: Dict[str, Dict[str, Any]] = {}
            for row in previews:
                if not isinstance(row, dict):
                    continue
                wf_id = str(row.get("workflow_id") or "").strip()
                if not wf_id:
                    continue
                preview_row_by_wf[wf_id] = row
                preview = _serialize_preview_row_for_list(row, signed_by_combo)
                if preview:
                    preview_by_wf[wf_id] = preview
            repair_preview_ids = [
                str(wf.get("id") or "").strip()
                for wf in workflows
                if isinstance(wf, dict)
                and str(wf.get("id") or "").strip()
                and (
                    str(wf.get("id") or "").strip() not in preview_by_wf
                    or _preview_row_needs_repair(preview_row_by_wf.get(str(wf.get("id") or "").strip()))
                )
            ]
            if repair_preview_ids:
                steps_by_wf = _select_workflow_steps_by_ids(sub, repair_preview_ids)
                derived_rows: List[Dict[str, Any]] = []
                for wf_id in repair_preview_ids:
                    derived = _pick_preview_row_from_steps(steps_by_wf.get(wf_id))
                    if not derived:
                        continue
                    derived_rows.append(
                        {
                            "workflow_id": wf_id,
                            "owner_id": sub,
                            "kind": derived.get("kind") or "image",
                            "storage_ref": derived.get("storage_ref"),
                            "raw": derived.get("raw"),
                            "updated_at": now_iso(),
                            "created_at": now_iso(),
                        }
                    )
                if derived_rows:
                    derived_signed = _batch_signed_urls_for_preview_rows(derived_rows)
                    for row in derived_rows:
                        wf_id = str(row.get("workflow_id") or "").strip()
                        if not wf_id:
                            continue
                        preview = _serialize_preview_row_for_list(row, derived_signed)
                        if preview:
                            preview_by_wf[wf_id] = preview
                            try:
                                db_delete_where("workflow_previews", {"workflow_id": wf_id, "owner_id": sub})
                            except Exception:
                                pass
                            try:
                                db_insert("workflow_previews", row)
                            except Exception:
                                pass
            for wf in workflows:
                if not isinstance(wf, dict):
                    continue
                wf_id = str(wf.get("id") or "").strip()
                if wf_id and wf_id in preview_by_wf:
                    wf["preview"] = preview_by_wf[wf_id]
        except Exception:
            pass
        return workflows
    # Best-effort refresh of Supabase media URLs in steps for dashboard listings,
    # and hydrate before_url fields for generated media where possible.
    for wf in workflows:
        try:
            steps = wf.get("steps") or []
            steps = _refresh_supabase_media_urls(steps)
            steps = _hydrate_before_urls_from_source_media(steps)
            steps = _prune_unusable_signed_media_in_steps(steps)
            wf["steps"] = steps
        except Exception:
            continue
        try:
            timeline = wf.get("timeline")
            if not timeline:
                gs = wf.get("graph_spec") or {}
                if isinstance(gs, dict):
                    timeline = gs.get("timeline")
            if timeline:
                wf["timeline"] = _refresh_supabase_media_urls(timeline)
        except Exception:
            continue
    return workflows


def _offload_mask_data_in_steps(owner_id: Optional[str], wf_id: str, steps: List[Dict[str, Any]], perform_uploads: bool) -> List[Dict[str, Any]]:
    """Upload heavy selection.mask_data payloads to Supabase Storage.

    When ``perform_uploads`` is False (e.g. autosave/template-only saves), this
    helper is a no-op so that masks remain purely ephemeral and are not written
    to Supabase at all. When True and a ``MASKS_BUCKET`` is configured, RLE
    payloads are moved to storage and replaced with lightweight references so
    the ``workflows.steps`` column stays compact.
    """
    if not perform_uploads or not MASKS_BUCKET:
        return steps
    out: List[Dict[str, Any]] = []
    for step in steps:
        s = dict(step or {})
        sid = str(s.get("id") or "")
        selections = s.get("selections")
        if isinstance(selections, list):
            new_sels = []
            for sel in selections:
                sel_obj = dict(sel or {})
                # Prefer explicit mask_data, fall back to selection_data.mask_data.
                sel_data = sel_obj.get("selection_data") or {}
                rle = sel_obj.get("mask_data") or (sel_data.get("mask_data") if isinstance(sel_data, dict) else None)

                # If mask_data already looks like a reference (bucket/key without RLE fields),
                # avoid re-uploading and simply ensure selection_data.mask_data_ref is set.
                if isinstance(rle, dict) and rle:
                    is_reference = (
                        "bucket" in rle
                        and "key" in rle
                        and not ("data" in rle and "width" in rle and "height" in rle)
                    )
                    if is_reference:
                        bucket = rle.get("bucket") or MASKS_BUCKET
                        key = rle.get("key")
                        if bucket and key:
                            ref = {"bucket": bucket, "key": key}
                            sel_obj["mask_data"] = ref
                            if isinstance(sel_data, dict):
                                sel_data = dict(sel_data)
                                sel_data.pop("mask_data", None)
                                if not isinstance(sel_data.get("mask_data_ref"), dict):
                                    sel_data["mask_data_ref"] = ref
                                sel_obj["selection_data"] = sel_data
                        new_sels.append(sel_obj)
                        continue

                    # Heuristic: only offload dict-like RLE payloads that are not already references.
                    tmp_path = None
                    try:
                        fd, tmp_path = tempfile.mkstemp(suffix=".json")
                        with os.fdopen(fd, "w", encoding="utf-8") as f:
                            json.dump(rle, f, separators=(",", ":"))
                        meta = upload_to_bucket(
                            tmp_path,
                            MASKS_BUCKET,
                            owner_id=owner_id,
                            workflow_id=wf_id,
                            step_id=sid or None,
                            kind="mask_data",
                        )
                    except Exception:
                        meta = None
                    finally:
                        if tmp_path and os.path.exists(tmp_path):
                            try:
                                os.remove(tmp_path)
                            except Exception:
                                pass

                    if meta and meta.get("bucket") and meta.get("key"):
                        ref = {"bucket": meta["bucket"], "key": meta["key"]}
                        # Replace top-level mask_data with a small reference.
                        sel_obj["mask_data"] = ref
                        # If selection_data is present, attach a reference there as well
                        # and drop any inlined mask_data to keep the row small.
                        if isinstance(sel_data, dict):
                            sel_data = dict(sel_data)
                            sel_data.pop("mask_data", None)
                            sel_data["mask_data_ref"] = ref
                            sel_obj["selection_data"] = sel_data
                new_sels.append(sel_obj)
            s["selections"] = new_sels
        out.append(s)
    return out


def _collect_storage_refs_from_steps(steps: List[Dict[str, Any]]) -> List[Dict[str, str]]:
    refs: List[Dict[str, str]] = []
    seen: set[str] = set()

    def add_ref(bucket: Optional[str], key: Optional[str]) -> None:
        if not bucket or not key:
            return
        combo = f"{bucket}|{key}"
        if combo in seen:
            return
        seen.add(combo)
        refs.append({"bucket": bucket, "key": key})

    def walk(obj: Any) -> None:
        if isinstance(obj, dict):
            ref = obj.get("storage_ref")
            if isinstance(ref, dict):
                add_ref(ref.get("bucket"), ref.get("key"))
            mdata = obj.get("mask_data")
            if (
                isinstance(mdata, dict)
                and "bucket" in mdata
                and "key" in mdata
                and not ("data" in mdata and "width" in mdata and "height" in mdata)
            ):
                add_ref(mdata.get("bucket"), mdata.get("key"))
            sdata = obj.get("selection_data")
            if isinstance(sdata, dict):
                mref = sdata.get("mask_data_ref")
                if isinstance(mref, dict):
                    add_ref(mref.get("bucket"), mref.get("key"))
            for v in obj.values():
                walk(v)
        elif isinstance(obj, list):
            for v in obj:
                walk(v)

    walk(steps)
    return refs


def _collect_local_static_paths_from_steps(steps: List[Dict[str, Any]]) -> List[str]:
    """Collect local static-style paths from workflow steps for cleanup.

    We look for common fields that may contain local static paths (e.g.,
    binary_mask_path, mask_path, outlined_mask_path, serverFilePath,
    overlay_web_path) and extract any values that appear to reference the
    backend's /static tree. This includes:

    - "static://..." URIs
    - "/static/..." web paths
    - "static/..." relative paths
    - Full URLs that embed a "/static/..." segment (we normalize these down
      to the "/static/..." suffix for later filesystem resolution).
    """

    paths: List[str] = []
    seen: set[str] = set()

    candidate_keys = {
        "binary_mask_path",
        "mask_path",
        "outlined_mask_path",
        "serverFilePath",
        "overlay_web_path",
        "overlay_abs_path",
    }

    def add_path(raw: Optional[str]) -> None:
        if not raw or not isinstance(raw, str):
            return
        p = str(raw)

        # If this is a full URL, extract any embedded /static/ segment so we
        # can normalize it later to a local path under STATIC_ROOT.
        if p.startswith("http://") or p.startswith("https://"):
            idx = p.find("/static/")
            if idx >= 0:
                p = p[idx:]
        # At this point, p may be:
        # - "static://..."
        # - "/static/..."
        # - "static/..."
        # - or a bare relative path (we'll treat those as static-relative).
        if not (
            p.startswith("static://")
            or p.startswith("/static/")
            or p.startswith("static/")
        ):
            # Skip absolute non-static paths for safety.
            if os.path.isabs(p):
                return
        if p in seen:
            return
        seen.add(p)
        paths.append(p)

    def walk(obj: Any) -> None:
        if isinstance(obj, dict):
            for k, v in obj.items():
                if k in candidate_keys and isinstance(v, str):
                    add_path(v)
                else:
                    walk(v)
        elif isinstance(obj, list):
            for v in obj:
                walk(v)

    walk(steps)
    return paths


def _extract_storage_ref_from_media_value(value: Any) -> Optional[Tuple[str, str]]:
    """Best-effort parse of Supabase bucket/key from a media path/URL."""
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw:
        return None

    # For full URLs keep only the path portion.
    if raw.startswith("http://") or raw.startswith("https://"):
        try:
            u = urlparse(raw)
            raw = u.path or ""
        except Exception:
            raw = ""
    if not raw:
        return None

    # Strip query/fragment so parsing uses only storage object path.
    q_idx = raw.find("?")
    if q_idx >= 0:
        raw = raw[:q_idx]
    h_idx = raw.find("#")
    if h_idx >= 0:
        raw = raw[:h_idx]
    if not raw:
        return None

    if not is_supabase_storage_path(raw):
        return None
    return _extract_bucket_and_path(raw)


def _media_object_matches_identifier(obj: Dict[str, Any], media_identifier: str) -> bool:
    """Match media object by id-like fields or normalized URL/path values."""
    target = str(media_identifier or "").strip()
    if not target:
        return False

    candidates: List[str] = []
    for key in ("id", "media_id", "mediaId", "serverFileId", "url", "serverFilePath", "uri"):
        v = obj.get(key)
        if isinstance(v, str) and v.strip():
            candidates.append(v.strip())

    ref = obj.get("storage_ref")
    if isinstance(ref, dict):
        b = ref.get("bucket")
        k = ref.get("key")
        if isinstance(k, str) and k.strip():
            candidates.append(k.strip())
        if isinstance(b, str) and b.strip() and isinstance(k, str) and k.strip():
            candidates.append(f"{b.strip()}/{k.strip()}")

    for field in ("url", "serverFilePath", "uri"):
        parsed = _extract_storage_ref_from_media_value(obj.get(field))
        if parsed:
            b2, k2 = parsed
            if k2:
                candidates.append(k2)
            if b2 and k2:
                candidates.append(f"{b2}/{k2}")

    target_norm = _normalize_path_for_comparison(target)
    for cand in candidates:
        if cand == target:
            return True
        if target_norm and _normalize_path_for_comparison(cand) == target_norm:
            return True
    return False


def _timeline_clip_matches_deleted_media(
    clip: Dict[str, Any],
    media_identifier: str,
    target_storage_keys: Set[str],
    removed_media_ids: Set[str],
) -> bool:
    """Return True when a timeline clip references media that was deleted."""
    if not isinstance(clip, dict):
        return False

    # If clip itself carries id/url/media fields, reuse media matcher.
    if _media_object_matches_identifier(clip, media_identifier):
        return True

    # Match by any known removed media ids.
    for key in ("id", "media_id", "mediaId", "source_media_id", "source_mediaId"):
        v = clip.get(key)
        if isinstance(v, str) and v.strip() and v.strip() in removed_media_ids:
            return True

    # Match by storage ref identity.
    ref = clip.get("storage_ref")
    if isinstance(ref, dict):
        b = ref.get("bucket")
        k = ref.get("key")
        if b and k and f"{b}|{k}" in target_storage_keys:
            return True

    # Fallback parse from common URL-like fields used in clip payloads.
    for field in ("url", "serverFilePath", "uri", "src", "image_uri", "video_uri", "audio_uri", "asset_uri"):
        parsed = _extract_storage_ref_from_media_value(clip.get(field))
        if parsed:
            b2, k2 = parsed
            if f"{b2}|{k2}" in target_storage_keys:
                return True

    return False


def _strip_media_from_timeline_payload(
    timeline: Any,
    media_identifier: str,
    target_storage_keys: Set[str],
    removed_media_ids: Set[str],
) -> Tuple[Any, int]:
    """Remove timeline clips that reference a deleted media item."""
    removed_count = 0

    def _walk(node: Any) -> Any:
        nonlocal removed_count
        if isinstance(node, dict):
            out: Dict[str, Any] = {}
            for k, v in node.items():
                if k == "clips" and isinstance(v, list):
                    new_clips: List[Any] = []
                    for clip in v:
                        if isinstance(clip, dict) and _timeline_clip_matches_deleted_media(
                            clip,
                            media_identifier,
                            target_storage_keys,
                            removed_media_ids,
                        ):
                            removed_count += 1
                            continue
                        new_clips.append(_walk(clip))
                    out[k] = new_clips
                else:
                    out[k] = _walk(v)
            return out
        if isinstance(node, list):
            return [_walk(x) for x in node]
        return node

    return _walk(timeline), removed_count


def _strip_media_and_masks(steps: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    cleaned: List[Dict[str, Any]] = []
    for step in steps:
        s = dict(step or {})
        if "media" in s:
            s["media"] = []
        selections = s.get("selections")
        if isinstance(selections, list) and selections:
            s["selections"] = []
        if "preloaded_editor_selections" in s:
            s["preloaded_editor_selections"] = []
        cleaned.append(s)
    return cleaned


def _strip_media_and_masks_for_media_id(
    steps: List[Dict[str, Any]],
    media_id: str,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, str]], Set[str], Set[str], int]:
    """Remove a single media item (by id) and any associated masks from steps.

    In addition to removing the exact media object whose ``id``/``media_id``
    matches ``media_id``, this also removes *any other* media entries across all
    steps that reference the **same Supabase storage object**. This is
    determined by matching on the ``storage_ref.bucket/key`` pair or, for
    legacy entries, by inferring the bucket/key from Supabase URLs stored in
    ``serverFilePath``/``url``/``uri``.

    This ensures that when a single persisted file is referenced multiple
    times (e.g. copied between steps), clearing it will not leave behind
    dangling media records that still point at a now-deleted storage object.
    """

    target = str(media_id or "").strip()
    out: List[Dict[str, Any]] = []
    refs: List[Dict[str, str]] = []
    seen: set[str] = set()
    # Track the Supabase storage objects (bucket|key) associated with the
    # primary media being cleared. We will use this to strip any duplicate
    # media entries that reference the same underlying file.
    target_storage_keys: Set[str] = set()
    removed_media_ids: Set[str] = set()
    removed_media_count = 0

    def add_ref(bucket: Optional[str], key: Optional[str], *, is_target_media: bool = False) -> None:
        if not bucket or not key:
            return
        combo = f"{bucket}|{key}"
        if combo in seen:
            return
        seen.add(combo)
        refs.append({"bucket": bucket, "key": key})
        if is_target_media:
            target_storage_keys.add(combo)

    for step in steps:
        s = dict(step or {})
        media = s.get("media")
        if isinstance(media, list):
            new_media: List[Dict[str, Any]] = []
            for m in media:
                obj = dict(m or {})
                mid = str(obj.get("id") or obj.get("media_id") or obj.get("mediaId") or "").strip()
                if _media_object_matches_identifier(obj, target):
                    removed_media_count += 1
                    if mid:
                        removed_media_ids.add(mid)
                    sid = str(obj.get("serverFileId") or "").strip()
                    if sid:
                        removed_media_ids.add(sid)
                    # Prefer explicit storage_ref when present (set by offload or attach_artifacts)
                    ref = obj.get("storage_ref")
                    if isinstance(ref, dict):
                        add_ref(ref.get("bucket"), ref.get("key"), is_target_media=True)
                    # Fallback: infer bucket/key from media URL/path fields.
                    for field in ("serverFilePath", "url", "uri"):
                        try:
                            parsed = _extract_storage_ref_from_media_value(obj.get(field))
                            if parsed:
                                bucket, key = parsed
                                add_ref(bucket, key, is_target_media=True)
                        except Exception:
                            # Best-effort; if parsing fails we still remove the DB reference
                            continue
                    continue
                new_media.append(obj)
            s["media"] = new_media
        selections = s.get("selections")
        if isinstance(selections, list):
            new_sels: List[Dict[str, Any]] = []
            for sel in selections:
                sel_obj = dict(sel or {})
                sel_mid = str(sel_obj.get("mediaId") or sel_obj.get("media_id") or "").strip()
                if sel_mid == target or sel_mid in removed_media_ids:
                    mdata = sel_obj.get("mask_data")
                    if (
                        isinstance(mdata, dict)
                        and "bucket" in mdata
                        and "key" in mdata
                        and not ("data" in mdata and "width" in mdata and "height" in mdata)
                    ):
                        # Mask data belongs to the media being cleared, but we do not
                        # treat it as a primary media reference for duplicate stripping.
                        add_ref(mdata.get("bucket"), mdata.get("key"))
                    sdata = sel_obj.get("selection_data")
                    if isinstance(sdata, dict):
                        mref = sdata.get("mask_data_ref")
                        if isinstance(mref, dict):
                            add_ref(mref.get("bucket"), mref.get("key"))
                    continue
                new_sels.append(sel_obj)
            s["selections"] = new_sels
        out.append(s)

    # Second pass: if we discovered any Supabase storage objects associated
    # with the primary media, strip *any* remaining media entries that point
    # at those same bucket/key pairs. This prevents dangling references when
    # the same file was copied/aliased into other steps with a different id.
    if target_storage_keys:
        cleaned: List[Dict[str, Any]] = []
        for step in out:
            s = dict(step or {})
            media = s.get("media")
            if isinstance(media, list) and media:
                new_media: List[Dict[str, Any]] = []
                for m in media:
                    obj = dict(m or {})
                    match = False

                    # 1) Prefer explicit storage_ref.bucket/key when present.
                    ref = obj.get("storage_ref")
                    if isinstance(ref, dict):
                        b = ref.get("bucket")
                        k = ref.get("key")
                        if b and k and f"{b}|{k}" in target_storage_keys:
                            match = True

                    # 2) Fallback: infer bucket/key from Supabase URLs.
                    if not match:
                        try:
                            for field in ("serverFilePath", "url", "uri"):
                                parsed = _extract_storage_ref_from_media_value(obj.get(field))
                                if parsed:
                                    b2, k2 = parsed
                                    if f"{b2}|{k2}" in target_storage_keys:
                                        match = True
                                        break
                        except Exception:
                            # Best-effort; if parsing fails, we simply keep the media.
                            pass

                    # 3) Identifier-level fallback to catch alias records with different shapes.
                    if not match and _media_object_matches_identifier(obj, target):
                        match = True

                    if match:
                        removed_media_count += 1
                        rid = str(obj.get("id") or obj.get("media_id") or obj.get("mediaId") or "").strip()
                        if rid:
                            removed_media_ids.add(rid)
                        continue
                    new_media.append(obj)
                s["media"] = new_media
            cleaned.append(s)
        out = cleaned

    return out, refs, target_storage_keys, removed_media_ids, removed_media_count


def _offload_media_in_steps(owner_id: Optional[str], wf_id: str, steps: List[Dict[str, Any]], perform_uploads: bool) -> List[Dict[str, Any]]:
    target_bucket = (MEDIA_BUCKET or UPLOADS_BUCKET or "").strip() or None
    if not perform_uploads or not target_bucket:
        return steps
    out: List[Dict[str, Any]] = []
    static_root = os.getenv("STATIC_ROOT", "/static")
    for step in steps:
        s = dict(step or {})
        media = s.get("media")
        if isinstance(media, list):
            new_media: List[Dict[str, Any]] = []
            for m in media:
                obj = dict(m or {})
                ref = obj.get("storage_ref")
                if isinstance(ref, dict) and ref.get("bucket") and ref.get("key"):
                    new_media.append(obj)
                    continue
                path = obj.get("serverFilePath") or obj.get("url")
                if not isinstance(path, str) or not path:
                    new_media.append(obj)
                    continue
                normalized_path = path
                if normalized_path.startswith("http://") or normalized_path.startswith("https://"):
                    try:
                        parsed = urlparse(normalized_path)
                        normalized_path = unquote(parsed.path or "")
                    except Exception:
                        normalized_path = path
                if path.startswith("http://") or path.startswith("https://"):
                    if not normalized_path.startswith("/static/"):
                        new_media.append(obj)
                        continue
                abs_path = None
                if normalized_path.startswith("static://"):
                    rel = normalized_path[len("static://") :].lstrip("/")
                    abs_path = os.path.join(static_root, rel)
                elif normalized_path.startswith("/static/"):
                    rel = normalized_path[len("/static/") :]
                    abs_path = os.path.join(static_root, rel)
                elif normalized_path.startswith("static/"):
                    rel = normalized_path[len("static/") :]
                    abs_path = os.path.join(static_root, rel)
                elif os.path.isabs(normalized_path):
                    try:
                        candidate_abs = os.path.abspath(normalized_path)
                        static_abs = os.path.abspath(static_root)
                        if candidate_abs == static_abs or candidate_abs.startswith(static_abs.rstrip(os.sep) + os.sep):
                            abs_path = candidate_abs
                    except Exception:
                        abs_path = None
                if not abs_path:
                    new_media.append(obj)
                    continue
                if not abs_path or not os.path.exists(abs_path):
                    new_media.append(obj)
                    continue
                meta = None
                try:
                    logger.info("[_offload_media_in_steps] Attempting upload: file=%s, bucket=%s", abs_path, target_bucket)
                    meta = upload_to_bucket(
                        abs_path,
                        target_bucket,
                        owner_id=owner_id,
                        workflow_id=wf_id,
                        step_id=str(s.get("id") or ""),
                        kind="media",
                    )
                    logger.info("[_offload_media_in_steps] upload_to_bucket returned: %s", meta)
                except Exception as e:
                    logger.exception("[_offload_media_in_steps] Exception during upload_to_bucket: %s", e)
                    meta = None
                uploaded = False
                if meta and meta.get("bucket") and meta.get("key"):
                    bucket = meta["bucket"]
                    key = meta["key"]
                    obj["storage_ref"] = {"bucket": bucket, "key": key}
                    # Prefer a browser-usable URL:
                    # - public_url for public buckets
                    # - signed_url for private buckets
                    # - fall back to raw url if nothing else is available
                    url = meta.get("public_url") or meta.get("signed_url") or meta.get("url")
                    if isinstance(url, str) and url:
                        obj["url"] = url
                        obj["serverFilePath"] = url
                    uploaded = True
                if not uploaded:
                    try:
                        logger.warning("[_offload_media_in_steps] Upload failed for %s (bucket=%s, owner=%s, wf=%s, step=%s)",
                                       abs_path, target_bucket, owner_id, wf_id, str(s.get("id") or ""))
                    except Exception:
                        pass
                if uploaded:
                    try:
                        if abs_path and os.path.exists(abs_path):
                            os.remove(abs_path)
                    except Exception:
                        pass
                new_media.append(obj)
            s["media"] = new_media
        out.append(s)
    return out


def attach_artifacts_to_workflow(
    owner_id: str,
    workflow_id: str,
    step_id: str,
    artifacts: List[Dict[str, Any]],
    run_id: Optional[str] = None,
) -> bool:
    """Server-side persistence of PlanV2 execution artifacts to a workflow.

    This helper is called by execute-plan-v2 AFTER execution completes, ensuring
    that even if the frontend navigates away, the generated media is:
    1. Attached to the correct workflow step's media array.
    2. Offloaded to Supabase storage (if configured).
    3. The local static file is cleaned up.

    Returns True if persistence succeeded, False otherwise (non-fatal).
    """
    if not db_enabled():
        logger.info("[attach_artifacts_to_workflow] DB disabled, skipping persistence")
        return False

    if not workflow_id or not step_id:
        logger.info("[attach_artifacts_to_workflow] Missing workflow_id or step_id, skipping")
        return False

    try:
        # 1. Load the workflow
        workflows = db_select_where("workflows", {"id": workflow_id})
        if not workflows:
            logger.warning("[attach_artifacts_to_workflow] Workflow %s not found", workflow_id)
            return False

        existing = workflows[0]
        wf_owner = existing.get("owner_id")
        # Verify ownership
        if wf_owner and wf_owner != owner_id:
            logger.warning("[attach_artifacts_to_workflow] Owner mismatch for workflow %s", workflow_id)
            return False

        steps = existing.get("steps") or []
        if not isinstance(steps, list):
            steps = []

        # 2. Extract ui/export artifacts for the target step
        export_artifacts = [
            a for a in artifacts
            if isinstance(a, dict)
            and a.get("type") == "ui/export"
            and a.get("metadata", {}).get("target_step_id") == step_id
        ]

        if not export_artifacts:
            # Also look for direct image/video artifacts with matching step_id in metadata
            direct_artifacts = [
                a for a in artifacts
                if isinstance(a, dict)
                and a.get("type") in ("image/png", "image/jpeg", "video/mp4")
                and (a.get("metadata", {}).get("step_id") == step_id or a.get("metadata", {}).get("ui_step_id") == step_id)
            ]
            if not direct_artifacts:
                logger.info("[attach_artifacts_to_workflow] No export/direct artifacts for step %s", step_id)
                return False
            # Convert direct artifacts to a pseudo export format for uniform processing
            export_artifacts = [{
                "type": "ui/export",
                "metadata": {
                    "target_step_id": step_id,
                    "media": [a.get("uri") for a in direct_artifacts if a.get("uri")],
                },
            }]

        # 3. Find target step and build new media entries
        step_idx = None
        for idx, s in enumerate(steps):
            if isinstance(s, dict) and s.get("id") == step_id:
                step_idx = idx
                break

        if step_idx is None:
            logger.warning("[attach_artifacts_to_workflow] Step %s not found in workflow %s", step_id, workflow_id)
            return False

        target_step = dict(steps[step_idx])
        existing_media = target_step.get("media") or []
        if not isinstance(existing_media, list):
            existing_media = []

        # Collect existing media URIs/paths for deduplication
        existing_uris: set = set()
        for m in existing_media:
            if isinstance(m, dict):
                for key in ("uri", "url", "serverFilePath"):
                    val = m.get(key)
                    if isinstance(val, str) and val:
                        # Normalize for comparison
                        existing_uris.add(_normalize_path_for_comparison(val))

        # Build new media entries from export artifacts
        new_media: List[Dict[str, Any]] = []
        timestamp = int(__import__("time").time() * 1000)

        # Build a mapping from URI -> artifact metadata for all image artifacts.
        # This allows us to extract per-item metadata (t2i_prompt_index, etc.) that
        # was attached by the MCP server during sequential text-to-image execution.
        uri_to_artifact_meta: Dict[str, Dict[str, Any]] = {}
        for a in artifacts:
            if not isinstance(a, dict):
                continue
            a_type = a.get("type") or ""
            # Only consider image/video artifacts, not export artifacts
            if a_type in ("image/png", "image/jpeg", "video/mp4", "audio/mpeg", "audio/wav"):
                a_uri = a.get("uri")
                if isinstance(a_uri, str) and a_uri:
                    a_meta = a.get("metadata")
                    if isinstance(a_meta, dict):
                        uri_to_artifact_meta[_normalize_path_for_comparison(a_uri)] = a_meta

        for art in export_artifacts:
            meta = art.get("metadata") or {}
            media_uris = meta.get("media") or []
            if not isinstance(media_uris, list):
                continue

            model_id = meta.get("model_id")

            for idx, uri in enumerate(media_uris):
                if not isinstance(uri, str) or not uri:
                    continue

                # Skip if already exists
                normalized_uri = _normalize_path_for_comparison(uri)
                if normalized_uri in existing_uris:
                    logger.info("[attach_artifacts_to_workflow] Skipping duplicate uri: %s", uri)
                    continue

                # Determine media type from URI (video, audio, or image).
                # IMPORTANT: strip any query string / fragment first so that
                # Supabase-signed URLs like ".../voiceover.mp3?token=..." are
                # correctly detected as audio rather than falling back to PNG.
                lower_uri = uri.lower()
                clean_uri = lower_uri
                try:
                    q_idx = clean_uri.find("?")
                    h_idx = clean_uri.find("#")
                    if q_idx >= 0 and h_idx >= 0:
                        cut_idx = min(q_idx, h_idx)
                    else:
                        cut_idx = q_idx if q_idx >= 0 else h_idx
                    if cut_idx > 0:
                        clean_uri = clean_uri[:cut_idx]
                except Exception:
                    # Best-effort; fall back to the original lower_uri
                    clean_uri = lower_uri

                if clean_uri.endswith(".mp4") or clean_uri.endswith(".webm") or clean_uri.endswith(".mov"):
                    media_type = "video/mp4"
                    file_ext = "mp4"
                elif clean_uri.endswith(".mp3"):
                    media_type = "audio/mpeg"
                    file_ext = "mp3"
                elif clean_uri.endswith(".wav"):
                    media_type = "audio/wav"
                    file_ext = "wav"
                elif clean_uri.endswith(".m4a"):
                    media_type = "audio/mp4"
                    file_ext = "m4a"
                elif clean_uri.endswith(".ogg"):
                    media_type = "audio/ogg"
                    file_ext = "ogg"
                else:
                    media_type = "image/png"
                    file_ext = "png"

                # Normalize serverFilePath to /static/... format where applicable
                server_file_path = uri
                if uri.startswith("static://"):
                    server_file_path = "/static/" + uri[len("static://"):].lstrip("/")

                # Attempt to infer Supabase storage bucket/key from Supabase URLs
                storage_ref: Dict[str, str] | None = None
                try:
                    if isinstance(server_file_path, str) and (
                        server_file_path.startswith("http://")
                        or server_file_path.startswith("https://")
                    ):
                        u = urlparse(server_file_path)
                        parts = (u.path or "").split("/")
                        # Expect paths like:
                        #   /storage/v1/object/<bucket>/<key>
                        #   /storage/v1/object/sign/<bucket>/<key>
                        #   /storage/v1/object/public/<bucket>/<key>
                        bucket = None
                        key = None
                        try:
                            obj_idx = parts.index("object")
                        except ValueError:
                            obj_idx = -1
                        if obj_idx != -1 and obj_idx + 1 < len(parts):
                            b_idx = obj_idx + 1
                            # Skip optional "sign" / "public" segment
                            if parts[b_idx] in {"sign", "public"} and b_idx + 1 < len(parts):
                                b_idx += 1
                            if b_idx < len(parts):
                                bucket = parts[b_idx] or None
                                if b_idx + 1 < len(parts):
                                    key = "/".join(p for p in parts[b_idx + 1 :] if p)
                        if bucket and key:
                            storage_ref = {"bucket": bucket, "key": key}
                except Exception:
                    storage_ref = None

                media_id = f"{step_id}_{timestamp}_{idx}"
                media_metadata: Dict[str, Any] = {
                    "step_id": step_id,
                    "run_id": run_id,
                    "model_id": model_id,
                    "server_persisted": True,  # Mark as server-side persisted
                }

                # Copy t2i_* metadata from the original artifact if available.
                # This preserves per-item metadata (prompt index, etc.) for
                # sequential text-to-image regeneration support.
                try:
                    artifact_meta = uri_to_artifact_meta.get(normalized_uri)
                    if isinstance(artifact_meta, dict):
                        for key in (
                            "t2i_item_index",
                            "t2i_prompt_index",
                            "t2i_prompt_at_generation",
                            "t2i_init_from_prev",
                            "t2i_init_from_index",
                            "t2i_init_image_uri",
                        ):
                            if key in artifact_meta:
                                media_metadata[key] = artifact_meta[key]
                except Exception:
                    pass

                media_obj: Dict[str, Any] = {
                    "id": media_id,
                    "name": f"{media_id}.{file_ext}",
                    "filename": f"{media_id}.{file_ext}",
                    "serverFilePath": server_file_path,
                    "type": media_type,
                    "uri": uri,
                    "url": server_file_path,  # Will be rewritten by _offload_media_in_steps
                    "gen_group": str(timestamp),
                    "selected": False,
                    "metadata": media_metadata,
                }
                if storage_ref is not None:
                    media_obj["storage_ref"] = storage_ref
                new_media.append(media_obj)
                existing_uris.add(normalized_uri)

        if not new_media:
            logger.info("[attach_artifacts_to_workflow] No new media to attach for step %s", step_id)
            return True  # Nothing to do, but not an error

        # 4. Merge new media with existing
        merged_media = list(existing_media) + new_media
        target_step["media"] = merged_media
        steps[step_idx] = target_step

        # 5. Offload to Supabase storage (if configured)
        try:
            steps = _offload_media_in_steps(owner_id, workflow_id, steps, perform_uploads=True)
        except Exception as e:
            logger.exception("[attach_artifacts_to_workflow] Media offload failed: %s", e)
            # Continue anyway - the media is at least attached, just not offloaded

        # 6. Update workflow in database
        db_update("workflows", workflow_id, {"steps": steps})
        logger.info(
            "[attach_artifacts_to_workflow] Persisted %d new media items to workflow %s step %s",
            len(new_media), workflow_id, step_id
        )
        return True

    except Exception as e:
        logger.exception("[attach_artifacts_to_workflow] Failed to persist artifacts: %s", e)
        return False


def _normalize_path_for_comparison(path: str) -> str:
    """Normalize a path/URI for deduplication comparison."""
    if not path:
        return ""
    p = str(path).strip()
    if not p:
        return ""

    # Strip query/fragment first so that signed URL token churn does not affect matching.
    q_idx = p.find("?")
    if q_idx >= 0:
        p = p[:q_idx]
    h_idx = p.find("#")
    if h_idx >= 0:
        p = p[:h_idx]

    # If absolute URL, compare by path portion only.
    if p.startswith("http://") or p.startswith("https://"):
        try:
            u = urlparse(p)
            p = u.path or ""
        except Exception:
            pass

    p = p.strip()
    if not p:
        return ""

    # Normalize Supabase object paths to bucket/key identity, handling:
    # /storage/v1/object/<bucket>/<key>
    # /storage/v1/object/sign/<bucket>/<key>
    # /storage/v1/object/public/<bucket>/<key>
    parsed = _extract_storage_ref_from_media_value(p)
    if parsed:
        b, k = parsed
        if b and k:
            return f"{b}/{k}".lower()

    # Remove scheme prefixes for static path comparison.
    if p.startswith("static://"):
        p = p[len("static://"):].lstrip("/")
    elif p.startswith("/static/"):
        p = p[len("/static/"):]
    elif p.startswith("static/"):
        p = p[len("static/"):]

    # Support absolute URLs that include /static/... segments.
    idx = p.find("/static/")
    if idx >= 0:
        p = p[idx + len("/static/"):]

    return p.lower()


@router.post("")
@limiter.limit(RATE_LIMIT_GLOBAL)
def create_workflow(request: Request, payload: Dict[str, Any], authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)) -> Dict[str, Any]:
    def _normalize_obj_no_upload(obj: Any) -> Any:
        """Normalize nested objects without rewriting storage paths.

        Previously this helper attempted to prune heavy mask payloads by
        collapsing any ``mask_data`` dict into a small ``{"url": ...}``
        placeholder. That behavior broke high‑fidelity mask overlays after
        reload, because the frontend relies on the full RLE ``mask_data``
        structure for precise rendering.

        We now preserve ``mask_data`` objects as‑is and simply recurse
        through nested dicts/lists. This keeps masks and selections aligned
        while still avoiding any automatic uploads or path rewrites.
        """
        if isinstance(obj, dict):
            new_obj: Dict[str, Any] = {}
            for k, v in obj.items():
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
    # Normalize steps. When perform_uploads is True we first offload any heavy
    # selection.mask_data payloads to Supabase Storage (if configured) so the
    # persisted workflow row remains compact. When a general media bucket is
    # configured, we also offload step.media image files so that saved
    # workflows do not depend on local /static paths.
    raw_steps = payload.get("steps", []) or []
    if not raw_steps:
        raise HTTPException(status_code=400, detail="Workflow steps are required")
    perform_uploads = bool(payload.get("perform_uploads"))
    try:
        steps_for_storage = _offload_mask_data_in_steps(owner_id, wf_id, raw_steps, perform_uploads)
    except Exception:
        steps_for_storage = raw_steps
    try:
        steps_for_storage = _offload_media_in_steps(owner_id, wf_id, steps_for_storage, perform_uploads)
    except Exception:
        # Media offload is best-effort; fall back to whatever mask offload produced.
        pass
    rewritten_steps = [_normalize_obj_no_upload(step) for step in steps_for_storage]
    logger.info(
        "[create_workflow] owner=%s steps=%d",
        owner_id,
        len(raw_steps),
    )

    # Persist graph_spec as a JSON blob and, if present, embed any timeline
    # structure inside it rather than relying on a dedicated DB column. This
    # keeps persistence compatible with deployments where a "timeline" column
    # has not been added to the workflows table.
    base_graph_spec: Any = payload.get("graph_spec", {}) or {}
    if not isinstance(base_graph_spec, dict):
        try:
            base_graph_spec = dict(base_graph_spec)
        except Exception:
            base_graph_spec = {"value": base_graph_spec}
    if "timeline" in payload:
        # Store timeline under graph_spec["timeline"] so it is fully
        # persisted even when the DB schema lacks a dedicated column.
        try:
            base_graph_spec = dict(base_graph_spec)
        except Exception:
            base_graph_spec = {"value": base_graph_spec}
        base_graph_spec["timeline"] = payload.get("timeline")

    normalized_request = normalize_workflow_request(payload.get("request", ""))

    wf = {
        "id": wf_id,
        "name": payload.get("name", "Untitled"),
        "graph_spec": base_graph_spec,
        "request": normalized_request,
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
@limiter.limit(RATE_LIMIT_GLOBAL)
def update_workflow(request: Request, workflow_id: str, payload: Dict[str, Any], authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)) -> Dict[str, Any]:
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
    _require_workflow_owner(existing, owner_id)
    # Build update patch
    patch: Dict[str, Any] = {}
    if "name" in payload:
        patch["name"] = payload["name"]
    if "request" in payload:
        patch["request"] = normalize_workflow_request(payload["request"], existing_request=existing.get("request"))

    # Persist graph_spec and, if present, embed timeline JSON inside it.
    if "graph_spec" in payload:
        base_graph_spec: Any = payload.get("graph_spec", {}) or {}
        if not isinstance(base_graph_spec, dict):
            try:
                base_graph_spec = dict(base_graph_spec)
            except Exception:
                base_graph_spec = {"value": base_graph_spec}
        patch["graph_spec"] = base_graph_spec

    if "timeline" in payload:
        tl = payload.get("timeline")
        # Start from any graph_spec already queued in the patch, otherwise
        # merge into the existing stored graph_spec.
        base_graph_spec = patch.get("graph_spec")
        if base_graph_spec is None:
            base_graph_spec = existing.get("graph_spec") or {}
        if not isinstance(base_graph_spec, dict):
            try:
                base_graph_spec = dict(base_graph_spec)
            except Exception:
                base_graph_spec = {"value": base_graph_spec}
        base_graph_spec["timeline"] = tl
        patch["graph_spec"] = base_graph_spec
    if "steps" in payload:
        logger.info(
            "[update_workflow] wf_id=%s owner=%s (no storage uploads)",
            workflow_id,
            owner_id,
        )

        def _normalize_obj_no_upload_u(obj: Any) -> Any:
            """Update‑time variant of _normalize_obj_no_upload.

            Keep ``mask_data`` intact so that selection RLE masks survive
            round‑trips through the database. Only recursively normalizes
            nested structures and never rewrites storage paths.
            """
            if isinstance(obj, dict):
                new_obj: Dict[str, Any] = {}
                for k, v in obj.items():
                    if isinstance(v, (dict, list)):
                        new_obj[k] = _normalize_obj_no_upload_u(v)
                    else:
                        new_obj[k] = v
                return new_obj
            if isinstance(obj, list):
                return [_normalize_obj_no_upload_u(x) for x in obj]
            return obj

        raw_steps_u = payload.get("steps", []) or []
        perform_uploads_u = bool(payload.get("perform_uploads"))
        try:
            steps_for_storage_u = _offload_mask_data_in_steps(owner_id, workflow_id, raw_steps_u, perform_uploads_u)
        except Exception:
            steps_for_storage_u = raw_steps_u
        try:
            steps_for_storage_u = _offload_media_in_steps(owner_id, workflow_id, steps_for_storage_u, perform_uploads_u)
        except Exception:
            # Media offload during update is also best-effort.
            pass
        patch["steps"] = [_normalize_obj_no_upload_u(s) for s in steps_for_storage_u]
        logger.info(
            "[update_workflow] wf_id=%s pruned heavy payloads",
            workflow_id,
        )

    if db_enabled():
        db_update("workflows", workflow_id, patch)
    
    # Return updated workflow
    return {**existing, **patch, "id": workflow_id}

@router.delete("/{workflow_id}")
@limiter.limit(RATE_LIMIT_GLOBAL)
def delete_workflow(request: Request, workflow_id: str, authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)) -> Dict[str, Any]:
    """Delete a workflow and all associated data by ID for the authenticated owner."""
    token = get_bearer_token(authorization)
    if not token and api_token:
        token = api_token
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Fetch by ID first, then enforce authorization
    workflows = db_select_where("workflows", {"id": workflow_id})
    if not workflows:
        raise HTTPException(status_code=404, detail="Workflow not found")
    
    existing = workflows[0]
    _require_workflow_owner(existing, owner_id)
    # Best-effort cleanup of external storage (Supabase buckets) and local
    # static files associated with this workflow before deleting the DB row.
    steps = existing.get("steps") or []

    # 1) Delete any Supabase storage objects referenced by this workflow's steps
    try:
        _cleanup_workflow_storage_artifacts(owner_id, workflow_id, existing)
    except Exception:
        # Storage cleanup failures should not block workflow deletion.
        logger.exception("[delete_workflow] failed to cleanup storage refs for wf_id=%s", workflow_id)

    # 2) Best-effort cleanup of local static files under STATIC_ROOT that are
    # directly referenced in the workflow steps (e.g. binary masks).
    try:
        static_root = os.path.abspath(os.getenv("STATIC_ROOT", "/static"))
        local_paths = _collect_local_static_paths_from_value(existing)
        deleted = _delete_local_static_paths(local_paths, static_root)
        if deleted:
            logger.info("[delete_workflow] wf_id=%s cleaned %d local static files", workflow_id, deleted)
    except Exception:
        logger.exception("[delete_workflow] local static cleanup failed for wf_id=%s", workflow_id)

    # Finally, delete the workflow row itself.
    if db_enabled():
        db_delete_where("workflow_previews", {"workflow_id": workflow_id, "owner_id": owner_id})
        db_delete_where("marketplace_templates", {"creator_owner_id": owner_id, "source_workflow_id": workflow_id})
        db_delete_where("workflows", {"id": workflow_id})
        logger.info("[delete_workflow] wf_id=%s owner=%s deleted", workflow_id, owner_id)

    return {"success": True, "id": workflow_id, "message": "Workflow deleted"}


@router.post("/{workflow_id}/clear_data")
@limiter.limit(RATE_LIMIT_GLOBAL)
def clear_workflow_data(request: Request, workflow_id: str, authorization: Optional[str] = Header(default=None), api_token: Optional[str] = Cookie(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token and api_token:
        token = api_token
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    workflows = db_select_where("workflows", {"id": workflow_id})
    if not workflows:
        raise HTTPException(status_code=404, detail="Workflow not found")
    existing = workflows[0]
    _require_workflow_owner(existing, owner_id)
    steps = existing.get("steps") or []
    refs = _collect_storage_refs_from_steps(steps)
    for ref in refs:
        try:
            delete_from_bucket(ref.get("bucket"), ref.get("key"))
        except Exception:
            continue

    static_root = os.path.abspath(os.getenv("STATIC_ROOT", "/static"))
    deleted_local_files = _delete_local_static_paths(_collect_local_static_paths_from_value(existing), static_root)

    cleaned_steps = _strip_media_and_masks(steps)
    patch: Dict[str, Any] = {"steps": cleaned_steps}
    if db_enabled():
        db_update("workflows", workflow_id, patch)
    updated = {**existing, **patch, "id": workflow_id}
    return {"success": True, "id": workflow_id, "message": "Workflow data cleared", "steps": updated.get("steps"), "deleted_local_files": deleted_local_files}


def _clear_workflow_media_impl(
    workflow_id: str,
    media_id: str,
    authorization: Optional[str],
    api_token: Optional[str],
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

    workflows = db_select_where("workflows", {"id": workflow_id})
    if not workflows:
        raise HTTPException(status_code=404, detail="Workflow not found")
    existing = workflows[0]
    _require_workflow_owner(existing, owner_id)
    steps = existing.get("steps") or []
    static_root = os.path.abspath(os.getenv("STATIC_ROOT", "/static"))
    local_paths_before = set(_collect_local_static_paths_from_value(existing))
    cleaned_steps, refs, target_storage_keys, removed_media_ids, removed_media_count = _strip_media_and_masks_for_media_id(steps, media_id)
    for ref in refs:
        try:
            delete_from_bucket(ref.get("bucket"), ref.get("key"))
        except Exception:
            continue

    patch: Dict[str, Any] = {"steps": cleaned_steps}

    # Also remove references from any persisted timeline payload.
    # Timeline is usually stored under graph_spec["timeline"], but we handle
    # both graph_spec and legacy top-level timeline fields best-effort.
    total_timeline_removed = 0
    try:
        graph_spec = existing.get("graph_spec")
        if isinstance(graph_spec, dict) and "timeline" in graph_spec:
            new_timeline, removed = _strip_media_from_timeline_payload(
                graph_spec.get("timeline"),
                media_id,
                target_storage_keys,
                removed_media_ids,
            )
            if removed > 0:
                next_graph_spec = dict(graph_spec)
                next_graph_spec["timeline"] = new_timeline
                patch["graph_spec"] = next_graph_spec
                total_timeline_removed += removed
    except Exception:
        pass

    try:
        legacy_timeline = existing.get("timeline")
        if legacy_timeline is not None:
            new_legacy_tl, removed_legacy = _strip_media_from_timeline_payload(
                legacy_timeline,
                media_id,
                target_storage_keys,
                removed_media_ids,
            )
            if removed_legacy > 0:
                patch["timeline"] = new_legacy_tl
                total_timeline_removed += removed_legacy
    except Exception:
        pass

    local_paths_after = set(
        _collect_local_static_paths_from_value(
            {
                "steps": cleaned_steps,
                "graph_spec": patch.get("graph_spec", existing.get("graph_spec")),
                "timeline": patch.get("timeline", existing.get("timeline")),
            }
        )
    )
    deleted_local_files = _delete_local_static_paths(list(local_paths_before - local_paths_after), static_root)

    if db_enabled():
        db_update("workflows", workflow_id, patch)
    updated = {**existing, **patch, "id": workflow_id}

    response_steps = updated.get("steps")
    try:
        response_steps = _hydrate_before_urls_from_source_media(response_steps)
    except Exception:
        pass
    try:
        response_steps = _prune_unusable_signed_media_in_steps(response_steps)
    except Exception:
        pass

    return {
        "success": True,
        "id": workflow_id,
        "message": "Workflow media cleared",
        "steps": response_steps,
        "graph_spec": updated.get("graph_spec"),
        "timeline": updated.get("timeline"),
        "removed_count": removed_media_count,
        "removed_timeline_clips": total_timeline_removed,
        "deleted_local_files": deleted_local_files,
    }


@router.post("/{workflow_id}/media/clear")
@limiter.limit(RATE_LIMIT_GLOBAL)
def clear_workflow_media_body(
    request: Request,
    workflow_id: str,
    payload: Dict[str, Any],
    authorization: Optional[str] = Header(default=None),
    api_token: Optional[str] = Cookie(default=None),
) -> Dict[str, Any]:
    media_id = str(payload.get("media_id") or payload.get("mediaId") or payload.get("id") or "").strip()
    if not media_id:
        raise HTTPException(status_code=400, detail="Missing media_id")
    return _clear_workflow_media_impl(workflow_id, media_id, authorization, api_token)


@router.post("/{workflow_id}/media/{media_id}/clear")
@limiter.limit(RATE_LIMIT_GLOBAL)
def clear_workflow_media(
    request: Request,
    workflow_id: str,
    media_id: str,
    authorization: Optional[str] = Header(default=None),
    api_token: Optional[str] = Cookie(default=None),
) -> Dict[str, Any]:
    return _clear_workflow_media_impl(workflow_id, media_id, authorization, api_token)
