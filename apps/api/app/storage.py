from __future__ import annotations

from typing import Optional, Dict, Any, List
import os
import uuid
import mimetypes
import logging
from datetime import datetime

import requests

logger = logging.getLogger(__name__)

# Supabase Storage configuration. Uploads are opt-in via environment and will
# safely no-op when storage variables are not configured.
try:
    from .config import SUPABASE_URL, SUPABASE_KEY  # retained for compatibility
except Exception:
    SUPABASE_URL = None
    SUPABASE_KEY = None


def _supabase_headers(*, content_type: Optional[str] = None) -> Dict[str, str]:
    key = str(SUPABASE_KEY or "").strip()
    headers: Dict[str, str] = {}
    if not key:
        return headers
    headers["apikey"] = key
    if not key.startswith("sb_"):
        headers["Authorization"] = f"Bearer {key}"
    if content_type:
        headers["Content-Type"] = content_type
    return headers

SUPABASE_STORAGE_PUBLIC = (
    os.getenv("SUPABASE_STORAGE_PUBLIC", "false").lower() in {"1", "true", "yes"}
)
SUPABASE_STORAGE_INCLUDE_URLS = (
    os.getenv("SUPABASE_STORAGE_INCLUDE_URLS", "1").lower() in {"1", "true", "yes"}
)

# Optional Python client for signed URL generation when bucket is private
try:
    from supabase import create_client  # type: ignore

    _CLIENT = create_client(SUPABASE_URL, SUPABASE_KEY) if SUPABASE_URL and SUPABASE_KEY else None
except Exception:
    _CLIENT = None


def upload_to_bucket(
    file_path: str,
    bucket: Optional[str],
    *,
    key_prefix: Optional[str] = None,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
    kind: Optional[str] = None,
) -> Optional[Dict[str, str]]:
    """Upload a local file to Supabase Storage.

    Returns a dict with at least ``{"bucket", "key"}`` when successful, or
    ``None`` when storage is not configured or the upload fails.
    """
    if not bucket or not SUPABASE_URL or not SUPABASE_KEY:
        logger.warning("[upload_to_bucket] Missing config: bucket=%s, SUPABASE_URL=%s, SUPABASE_KEY=%s",
                       bucket, bool(SUPABASE_URL), bool(SUPABASE_KEY))
        return None
    try:
        fname = os.path.basename(file_path)
        if key_prefix:
            base_prefix = key_prefix.strip("/")
            key = f"{base_prefix}/{uuid.uuid4().hex}_{fname}"
        else:
            # Enforce context for a structured path
            if not owner_id or not workflow_id or not step_id:
                # Fallback to a simple path if context is missing
                day = datetime.utcnow().strftime("%Y/%m/%d")
                key = f"uploads/{day}/{uuid.uuid4().hex}_{fname}"
            else:
                uid = owner_id.replace("/", "-")
                wid = workflow_id.replace("/", "-")
                sid = step_id.replace("/", "-")
                # Simplified, more predictable path structure
                key = f"users/{uid}/workflows/{wid}/steps/{sid}/{uuid.uuid4().hex}_{fname}"
        url = f"{SUPABASE_URL.rstrip('/')}/storage/v1/object/{bucket}/{key}"
        ctype = mimetypes.guess_type(file_path)[0] or "application/octet-stream"
        headers = _supabase_headers(content_type=ctype)
        headers["x-upsert"] = "true"
        with open(file_path, "rb") as f:
            resp = requests.put(url, data=f, headers=headers, timeout=60)
        if resp.status_code not in (200, 201):
            logger.warning("[upload_to_bucket] Upload failed: status=%s, response=%s, file=%s, bucket=%s",
                           resp.status_code, resp.text[:500] if resp.text else "", file_path, bucket)
        if resp.status_code in (200, 201):
            base_meta: Dict[str, str] = {
                "bucket": bucket,
                "key": key,
            }
            if not SUPABASE_STORAGE_INCLUDE_URLS:
                return base_meta
            meta: Dict[str, str] = {
                **base_meta,
                "url": f"{SUPABASE_URL.rstrip('/')}/storage/v1/object/{bucket}/{key}",
            }
            if SUPABASE_STORAGE_PUBLIC:
                meta["public_url"] = f"{SUPABASE_URL.rstrip('/')}/storage/v1/object/public/{bucket}/{key}"
            else:
                try:
                    if _CLIENT:
                        resp2 = _CLIENT.storage.from_(bucket).create_signed_url(key, 60 * 60 * 24)
                        signed = resp2.get("signed_url") or resp2.get("signedURL") or resp2.get("url")
                        if signed:
                            meta["signed_url"] = signed
                except Exception:
                    pass
            return meta
    except Exception as e:
        logger.exception("[upload_to_bucket] Exception during upload: file=%s, bucket=%s, error=%s", file_path, bucket, e)
        return None
    return None


def delete_from_bucket(bucket: Optional[str], key: Optional[str]) -> bool:
    """Delete an object from Supabase Storage. Returns True on success."""
    if not bucket or not key or not SUPABASE_URL or not SUPABASE_KEY:
        logger.warning("[delete_from_bucket] Missing config: bucket=%s, key=%s, URL=%s, KEY=%s",
                       bucket, bool(key), bool(SUPABASE_URL), bool(SUPABASE_KEY))
        return False
    try:
        url = f"{SUPABASE_URL.rstrip('/')}/storage/v1/object/{bucket}/{key}"
        headers = _supabase_headers()
        resp = requests.delete(url, headers=headers, timeout=30)
        if resp.status_code in (200, 204):
            logger.info("[delete_from_bucket] Deleted: bucket=%s, key=%s", bucket, key)
            return True
        else:
            logger.warning("[delete_from_bucket] Failed: bucket=%s, key=%s, status=%s, response=%s",
                           bucket, key, resp.status_code, resp.text[:200] if resp.text else "")
            return False
    except Exception as e:
        logger.exception("[delete_from_bucket] Exception: bucket=%s, key=%s, error=%s", bucket, key, e)
        return False


def list_bucket_keys(bucket: Optional[str], prefix: Optional[str]) -> List[str]:
    if not bucket or not prefix or not SUPABASE_URL or not SUPABASE_KEY:
        return []
    keys: List[str] = []
    seen_keys: set[str] = set()
    seen_prefixes: set[str] = set()
    pending_prefixes: List[str] = [str(prefix).strip().strip("/")]
    headers = _supabase_headers(content_type="application/json")
    base_url = f"{SUPABASE_URL.rstrip('/')}/storage/v1/object/list/{bucket}"
    while pending_prefixes:
        current_prefix = pending_prefixes.pop()
        if not current_prefix or current_prefix in seen_prefixes:
            continue
        seen_prefixes.add(current_prefix)
        offset = 0
        limit = 1000
        while True:
            try:
                resp = requests.post(
                    base_url,
                    headers=headers,
                    json={
                        "prefix": current_prefix,
                        "limit": limit,
                        "offset": offset,
                        "sortBy": {"column": "name", "order": "asc"},
                    },
                    timeout=30,
                )
            except Exception:
                break
            if resp.status_code != 200:
                break
            try:
                items = resp.json()
            except Exception:
                break
            if not isinstance(items, list) or not items:
                break
            for item in items:
                if not isinstance(item, dict):
                    continue
                name = str(item.get("name") or "").strip().strip("/")
                if not name:
                    continue
                item_id = item.get("id")
                metadata = item.get("metadata")
                if name == current_prefix or name.startswith(f"{current_prefix}/"):
                    item_path = name
                else:
                    item_path = f"{current_prefix}/{name}".strip("/")
                if item_id is None and not metadata:
                    if item_path not in seen_prefixes:
                        pending_prefixes.append(item_path)
                    continue
                if item_path and item_path not in seen_keys:
                    seen_keys.add(item_path)
                    keys.append(item_path)
            if len(items) < limit:
                break
            offset += len(items)
    return keys


def delete_prefix_from_bucket(bucket: Optional[str], prefix: Optional[str]) -> List[str]:
    deleted: List[str] = []
    for key in list_bucket_keys(bucket, prefix):
        try:
            if delete_from_bucket(bucket, key):
                deleted.append(key)
        except Exception:
            continue
    return deleted


def read_json_from_bucket(bucket: Optional[str], key: Optional[str]) -> Optional[Dict[str, Any]]:
    """Read a JSON object from Supabase Storage.

    Returns the parsed JSON dict on success, or ``None`` if storage is not
    configured or the object cannot be fetched/parsed.
    """
    if not bucket or not key or not SUPABASE_URL or not SUPABASE_KEY:
        return None
    try:
        url = f"{SUPABASE_URL.rstrip('/')}/storage/v1/object/{bucket}/{key}"
        headers = _supabase_headers()
        resp = requests.get(url, headers=headers, timeout=30)
        if resp.status_code != 200:
            return None
        try:
            return resp.json()
        except Exception:
            return None
    except Exception:
        return None

