from __future__ import annotations

from typing import Optional, Dict
import os
import uuid
import mimetypes
from datetime import datetime

import requests

# Deprecated module: API no longer performs Supabase Storage uploads.
try:
    from .config import SUPABASE_URL, SUPABASE_KEY  # retained for compatibility
except Exception:
    SUPABASE_URL = None
    SUPABASE_KEY = None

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
    """Deprecated: storage uploads are disabled in API."""
    return None
    if not bucket:
        return None
    if not SUPABASE_URL or not SUPABASE_KEY:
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
        headers = {
            "Authorization": f"Bearer {SUPABASE_KEY}",
            "Content-Type": ctype,
            "x-upsert": "true",
        }
        with open(file_path, "rb") as f:
            resp = requests.put(url, data=f, headers=headers, timeout=60)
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
    except Exception:
        pass
    return None


def delete_from_bucket(bucket: Optional[str], key: Optional[str]) -> bool:
    """Deprecated: storage deletions are disabled in API."""
    return False
    if not bucket or not key:
        return False
    if not SUPABASE_URL or not SUPABASE_KEY:
        return False
    try:
        url = f"{SUPABASE_URL.rstrip('/')}/storage/v1/object/{bucket}/{key}"
        headers = {
            "Authorization": f"Bearer {SUPABASE_KEY}",
        }
        resp = requests.delete(url, headers=headers, timeout=30)
        return resp.status_code in (200, 204)
    except Exception:
        return False
