"""
Centralized image loading utilities with Supabase storage path support.

This module provides functions to load images from various sources:
- Local filesystem paths (/static/..., static://..., absolute paths)
- HTTP/HTTPS URLs
- Supabase storage paths (/storage/v1/object/...)

All processing steps that load images should use these utilities to ensure
consistent handling of Supabase-stored images from saved workflows.
"""

from __future__ import annotations

import os
import uuid
import tempfile
from io import BytesIO
from typing import Any, Optional, TYPE_CHECKING
from urllib.parse import urlparse

import requests

# Lazy imports for optional dependencies
if TYPE_CHECKING:
    from PIL import Image
    import numpy as np

# Default HTTP timeout for remote image/mask fetches (seconds)
_HTTP_TIMEOUT_ENV = (os.getenv("HTTP_TIMEOUT_SEC", "") or "").strip()
try:
    DEFAULT_HTTP_TIMEOUT_SEC = int(_HTTP_TIMEOUT_ENV) if _HTTP_TIMEOUT_ENV else 30
except ValueError:
    DEFAULT_HTTP_TIMEOUT_SEC = 30

# Cache environment variables
_SUPABASE_URL: Optional[str] = None
_SUPABASE_KEY: Optional[str] = None
_STATIC_ROOT: Optional[str] = None


def _get_supabase_url() -> str:
    """Get SUPABASE_URL from environment, cached for performance."""
    global _SUPABASE_URL
    if _SUPABASE_URL is None:
        _SUPABASE_URL = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    return _SUPABASE_URL


def _get_supabase_key() -> str:
    """Get SUPABASE_KEY (service role or anon key) from environment."""
    global _SUPABASE_KEY
    if _SUPABASE_KEY is None:
        # Prefer service role key for backend operations, fall back to anon key
        _SUPABASE_KEY = (
            os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip() or
            os.getenv("SUPABASE_KEY", "").strip()
        )
    return _SUPABASE_KEY


# Optional Supabase client for signed URL generation. The new `sb_secret_...`
# API keys don't work reliably with raw requests to the Storage sign endpoint,
# so we use the official client when available and fall back to raw requests.
_SUPABASE_CLIENT: Optional[Any] = None


def _get_supabase_client() -> Optional[Any]:
    """Get or create a Supabase client for storage operations."""
    global _SUPABASE_CLIENT
    if _SUPABASE_CLIENT is not None:
        return _SUPABASE_CLIENT
    supabase_url = _get_supabase_url()
    supabase_key = _get_supabase_key()
    if not supabase_url or not supabase_key:
        return None
    try:
        from supabase import create_client  # type: ignore
        _SUPABASE_CLIENT = create_client(supabase_url, supabase_key)
    except Exception:
        _SUPABASE_CLIENT = None
    return _SUPABASE_CLIENT


def _get_static_root() -> str:
    """Get STATIC_ROOT from environment, cached for performance."""
    global _STATIC_ROOT
    if _STATIC_ROOT is None:
        _STATIC_ROOT = os.getenv("STATIC_ROOT", "/static")
    return _STATIC_ROOT


def is_supabase_storage_path(path: str) -> bool:
    """Check if the path is a Supabase storage path (relative URL).
    
    Supabase storage paths look like:
    - /storage/v1/object/sign/uploads/... (signed URLs)
    - /storage/v1/object/uploads/... (direct access)
    - /storage/v1/object/public/uploads/... (public URLs)
    """
    if not path:
        return False
    return path.startswith("/storage/v1/") or path.startswith("storage/v1/")


def _is_signed_url_path(path: str) -> bool:
    """Check if this is a signed URL path that needs token generation."""
    return "/storage/v1/object/sign/" in path or path.startswith("storage/v1/object/sign/")


def _generate_signed_url(bucket: str, object_path: str, expires_in: int = 3600) -> Optional[str]:
    """Generate a fresh signed URL for a Supabase storage object.
    
    Args:
        bucket: Storage bucket name (e.g., 'uploads')
        object_path: Path to object within bucket
        expires_in: URL expiration time in seconds (default 1 hour)
        
    Returns:
        Full signed URL with token, or None if generation fails
    """
    supabase_url = _get_supabase_url()
    supabase_key = _get_supabase_key()
    
    if not supabase_url or not supabase_key:
        return None

    try:
        def _normalize(signed_url: Optional[str]) -> Optional[str]:
            if not signed_url:
                return None
            try:
                if isinstance(signed_url, str) and (
                    signed_url.startswith("http://") or signed_url.startswith("https://")
                ):
                    return signed_url

                s = signed_url if isinstance(signed_url, str) else str(signed_url)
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

        # Prefer the Supabase client: it correctly handles new `sb_secret_...`
        # keys and signs objects through the gateway without manual JWT wiring.
        client = _get_supabase_client()
        if client is not None:
            try:
                resp = client.storage.from_(bucket).create_signed_url(object_path, expires_in)
                if isinstance(resp, dict):
                    signed = resp.get("signedURL") or resp.get("signed_url") or resp.get("url")
                    if signed:
                        normalized = _normalize(signed)
                        if normalized:
                            return normalized
            except Exception as e:
                import logging
                logging.getLogger(__name__).debug(
                    "Supabase client signed URL failed for %s/%s: %s", bucket, object_path, e
                )

        headers = {
            "apikey": supabase_key,
            "Content-Type": "application/json",
        }
        if not supabase_key.startswith("sb_"):
            headers["Authorization"] = f"Bearer {supabase_key}"

        last_error: Optional[Exception] = None

        # Preferred: current Supabase Storage API shape that accepts a list of paths.
        try:
            api_url_new = f"{supabase_url}/storage/v1/object/sign/{bucket}"
            payload_new = {"expiresIn": expires_in, "paths": [object_path]}
            response = requests.post(api_url_new, json=payload_new, headers=headers, timeout=15)
            response.raise_for_status()
            data = response.json()
            signed = None
            if isinstance(data, dict):
                urls = data.get("signedURLs") or data.get("signed_urls") or data.get("urls")
                if isinstance(urls, list) and urls:
                    first = urls[0]
                    if isinstance(first, dict):
                        signed = first.get("signedURL") or first.get("signed_url") or first.get("url")
                if not signed:
                    signed = data.get("signedURL") or data.get("signed_url") or data.get("url")
            normalized = _normalize(signed)
            if normalized:
                return normalized
        except Exception as e:  # noqa: BLE001
            last_error = e

        # Fallback: legacy single-object endpoint shape.
        try:
            api_url_legacy = f"{supabase_url}/storage/v1/object/sign/{bucket}/{object_path}"
            payload_legacy = {"expiresIn": expires_in}
            response = requests.post(api_url_legacy, json=payload_legacy, headers=headers, timeout=15)
            response.raise_for_status()
            data = response.json()
            signed = None
            if isinstance(data, dict):
                signed = data.get("signedURL") or data.get("signed_url") or data.get("url")
            normalized = _normalize(signed)
            if normalized:
                return normalized
        except Exception as e:  # noqa: BLE001
            last_error = e

        if last_error is not None:
            import logging
            body = ""
            if hasattr(last_error, "response") and last_error.response is not None:  # type: ignore
                try:
                    body = last_error.response.text[:500]  # type: ignore
                except Exception:
                    body = ""
            logging.getLogger(__name__).warning(
                "Failed to generate signed URL for %s/%s: %s %s",
                bucket,
                object_path,
                last_error,
                f"body={body}" if body else "",
            )
        return None
    except Exception as e:  # noqa: BLE001
        import logging
        logging.getLogger(__name__).warning(
            "Failed to generate signed URL for %s/%s: %s", bucket, object_path, e
        )
        return None


def _extract_bucket_and_path(storage_path: str) -> Optional[tuple]:
    """Extract bucket and object path from a Supabase storage path.
    
    Handles paths like:
    - /storage/v1/object/sign/uploads/users/xxx/file.png
    - /storage/v1/object/public/uploads/users/xxx/file.png
    
    Returns:
        Tuple of (bucket, object_path) or None if parsing fails
    """
    import re
    # Match: /storage/v1/object/{access_type}/{bucket}/{rest_of_path}
    # access_type can be: sign, public, or direct bucket access
    pattern = r"^/?storage/v1/object/(?:sign|public|authenticated)/([^/]+)/(.+)$"
    match = re.match(pattern, storage_path)
    if match:
        return match.group(1), match.group(2)
    
    # Also handle direct object access: /storage/v1/object/{bucket}/{path}
    pattern2 = r"^/?storage/v1/object/([^/]+)/(.+)$"
    match2 = re.match(pattern2, storage_path)
    if match2:
        bucket = match2.group(1)
        # Skip if bucket is one of the access types
        if bucket not in ("sign", "public", "authenticated"):
            return bucket, match2.group(2)
    
    return None


def resolve_supabase_url(path: str) -> Optional[str]:
    """Convert a Supabase storage path to a full URL using SUPABASE_URL env var.
    
    For signed URL paths (containing /object/sign/), generates a fresh signed URL
    with a valid token. For other paths, simply prepends SUPABASE_URL.
    
    Args:
        path: A Supabase storage path like /storage/v1/object/sign/...
        
    Returns:
        Full URL like https://xxx.supabase.co/storage/v1/object/sign/...?token=...
        or None if SUPABASE_URL is not configured.
    """
    supabase_url = _get_supabase_url()
    if not supabase_url:
        return None
    
    # Normalize path to start with /
    p = path if path.startswith("/") else f"/{path}"
    
    # Check if this is a signed URL path that needs a fresh token
    if _is_signed_url_path(p):
        parsed = _extract_bucket_and_path(p)
        if parsed:
            bucket, object_path = parsed
            signed_url = _generate_signed_url(bucket, object_path)
            if signed_url:
                return signed_url
        # For signed paths, do not return an unsigned /object/sign URL without a token.
        return None

    # For public/direct paths, just prepend base URL
    return f"{supabase_url}{p}"


def get_absolute_path(path: str, static_root: Optional[str] = None) -> str:
    """Resolve a potentially web-style path to a filesystem path or URL.
    
    Handles:
    - HTTP/HTTPS URLs: returned as-is
    - Supabase storage paths: converted to full URLs
    - static:// URIs: converted to filesystem paths
    - /static/... paths: converted to filesystem paths
    - Absolute paths: returned as-is
    - Relative paths: made absolute relative to static_root
    
    Args:
        path: The input path to resolve
        static_root: Optional override for STATIC_ROOT
        
    Returns:
        Either a filesystem path or a full URL
    """
    if not path:
        return path
        
    # Already a URL
    if path.startswith("http://") or path.startswith("https://"):
        return path
    
    # Supabase storage path -> convert to full URL
    if is_supabase_storage_path(path):
        supabase_url = resolve_supabase_url(path)
        if supabase_url:
            return supabase_url
        # Fall through if SUPABASE_URL not configured
    
    base = static_root or _get_static_root()
    
    # static:// URI scheme
    if path.startswith("static://"):
        rel = path[len("static://"):].lstrip("/")
        return os.path.join(base, rel)
    
    # /static/... web path
    if path.startswith("/static/"):
        rel = path[len("/static/"):]
        return os.path.join(base, rel)
    
    # static/... relative path
    if path.startswith("static/"):
        rel = path[len("static/"):]
        return os.path.join(base, rel)
    
    # Already absolute
    if os.path.isabs(path):
        return path
    
    # Relative path -> make absolute
    return os.path.abspath(os.path.join(base, path))


def _get_internal_api_base_url() -> str:
    for raw in (
        os.getenv("INTERNAL_API_URL", ""),
        os.getenv("NEXT_PUBLIC_API_URL", ""),
    ):
        value = str(raw or "").strip().rstrip("/")
        if value:
            return value

    host = str(os.getenv("APP_HOST", "") or "").strip().strip("/")
    if host:
        if host.startswith("http://") or host.startswith("https://"):
            return host.rstrip("/")
        return f"https://{host}"

    return "http://api:8000"


def _static_path_to_fetchable_url(path: str) -> Optional[str]:
    raw = str(path or "").strip()
    if not raw:
        return None

    if raw.startswith("http://") or raw.startswith("https://"):
        try:
            parsed = urlparse(raw)
            raw = parsed.path or ""
        except Exception:
            return None

    if raw.startswith("static://"):
        raw = "/static/" + raw[len("static://") :].lstrip("/")
    elif raw.startswith("static/"):
        raw = "/" + raw
    elif os.path.isabs(raw) and not raw.startswith("/static/"):
        try:
            static_root = os.path.abspath(_get_static_root())
            candidate = os.path.abspath(raw)
            prefix = static_root.rstrip(os.sep) + os.sep
            if candidate != static_root and not candidate.startswith(prefix):
                return None
            rel = os.path.relpath(candidate, static_root).replace(os.sep, "/")
            raw = f"/static/{rel.lstrip('/')}"
        except Exception:
            return None

    if not raw.startswith("/static/"):
        return None

    return f"{_get_internal_api_base_url()}{raw}"


def _resolve_local_static_from_url(url: str) -> Optional[str]:
    """If a URL points to /static/*, try to find the local file.
    
    This optimization avoids downloading files that exist locally.
    """
    try:
        parsed = urlparse(url)
        path = parsed.path or ""
    except Exception:
        return None
    
    base = _get_static_root()
    
    if path.startswith("/static/"):
        rel = path[len("/static/"):]
        candidate = os.path.join(base, rel)
        if os.path.exists(candidate):
            return candidate
    elif path.startswith("static/"):
        rel = path[len("static/"):]
        candidate = os.path.join(base, rel)
        if os.path.exists(candidate):
            return candidate
    
    return None


def download_to_temp(url: str, suffix: str = ".png") -> str:
    """Download a remote URL to a temporary file.
    
    Args:
        url: The URL to download
        suffix: File extension for the temp file
        
    Returns:
        Path to the downloaded temporary file
        
    Raises:
        requests.HTTPError: If the download fails
    """
    response = requests.get(url, timeout=DEFAULT_HTTP_TIMEOUT_SEC)
    response.raise_for_status()
    
    # Create temp file in STATIC_ROOT/temp for consistency
    temp_dir = os.path.join(_get_static_root(), "temp")
    os.makedirs(temp_dir, exist_ok=True)
    
    temp_path = os.path.join(temp_dir, f"downloaded_{uuid.uuid4().hex}{suffix}")
    with open(temp_path, "wb") as f:
        f.write(response.content)
    
    return temp_path


def load_image_pil(
    image_path: str,
    mode: str = "RGBA",
) -> "Image.Image":
    """Load an image using PIL, handling local files, URLs, and Supabase paths.
    
    Args:
        image_path: Path to the image (local, URL, or Supabase storage path)
        mode: PIL image mode to convert to (e.g., "RGBA", "RGB", "L")
        
    Returns:
        PIL Image object
        
    Raises:
        FileNotFoundError: If local file doesn't exist
        requests.HTTPError: If remote download fails
    """
    from PIL import Image
    
    resolved_path = get_absolute_path(image_path)
    remote_url: Optional[str] = None
    
    # Check if resolved path is a URL
    if resolved_path.startswith("http://") or resolved_path.startswith("https://"):
        remote_url = resolved_path
    else:
        if os.path.exists(resolved_path):
            return Image.open(resolved_path).convert(mode)
        remote_url = _static_path_to_fetchable_url(image_path) or _static_path_to_fetchable_url(resolved_path)
        if not remote_url:
            return Image.open(resolved_path).convert(mode)

    if remote_url:
        # Try local static file first (optimization)
        local_candidate = _resolve_local_static_from_url(remote_url)
        if local_candidate and os.path.exists(local_candidate):
            return Image.open(local_candidate).convert(mode)
        
        # Download from remote
        response = requests.get(remote_url, timeout=DEFAULT_HTTP_TIMEOUT_SEC)
        response.raise_for_status()
        image_data = BytesIO(response.content)
        return Image.open(image_data).convert(mode)
    return Image.open(resolved_path).convert(mode)


def load_image_cv2(
    image_path: str,
    flags: Optional[int] = None,
) -> "np.ndarray":
    """Load an image using OpenCV, handling local files, URLs, and Supabase paths.
    
    For remote images, downloads to a temp file first since cv2.imread doesn't
    support URLs directly.
    
    Args:
        image_path: Path to the image (local, URL, or Supabase storage path)
        flags: OpenCV imread flags (e.g., cv2.IMREAD_COLOR). Default is cv2.IMREAD_COLOR.
        
    Returns:
        NumPy array (BGR format by default)
        
    Raises:
        FileNotFoundError: If local file doesn't exist
        requests.HTTPError: If remote download fails
        ValueError: If image cannot be read
    """
    import cv2
    import numpy as np
    
    if flags is None:
        flags = cv2.IMREAD_COLOR
    
    resolved_path = get_absolute_path(image_path)
    remote_url: Optional[str] = None
    
    # Check if resolved path is a URL
    if resolved_path.startswith("http://") or resolved_path.startswith("https://"):
        remote_url = resolved_path
    else:
        if os.path.exists(resolved_path):
            img = cv2.imread(resolved_path, flags)
            if img is None:
                raise ValueError(f"Could not read image: {resolved_path}")
            return img
        remote_url = _static_path_to_fetchable_url(image_path) or _static_path_to_fetchable_url(resolved_path)
        if not remote_url:
            img = cv2.imread(resolved_path, flags)
            if img is None:
                raise ValueError(f"Could not read image: {resolved_path}")
            return img

    if remote_url:
        # Try local static file first (optimization)
        local_candidate = _resolve_local_static_from_url(remote_url)
        if local_candidate and os.path.exists(local_candidate):
            img = cv2.imread(local_candidate, flags)
            if img is None:
                raise ValueError(f"Could not read image: {local_candidate}")
            return img
        
        # Download to temp file (cv2.imread doesn't support URLs)
        temp_path = download_to_temp(remote_url)
        try:
            img = cv2.imread(temp_path, flags)
            if img is None:
                raise ValueError(f"Could not read downloaded image from: {remote_url}")
            return img
        finally:
            # Clean up temp file
            try:
                os.remove(temp_path)
            except Exception:
                pass
    img = cv2.imread(resolved_path, flags)
    if img is None:
        raise ValueError(f"Could not read image: {resolved_path}")
    return img


def ensure_local_path(image_path: str, suffix: str = ".png") -> str:
    """Ensure an image path is local, downloading if necessary.
    
    This is useful for functions that require a local filesystem path
    (e.g., some SAM2 functions).
    
    Args:
        image_path: Path to the image (local, URL, or Supabase storage path)
        suffix: File extension if downloading
        
    Returns:
        Local filesystem path (either original or downloaded temp file)
    """
    resolved_path = get_absolute_path(image_path)
    
    # Already local
    if not resolved_path.startswith("http://") and not resolved_path.startswith("https://"):
        if os.path.exists(resolved_path):
            return resolved_path
        fallback_url = _static_path_to_fetchable_url(image_path) or _static_path_to_fetchable_url(resolved_path)
        if fallback_url:
            return download_to_temp(fallback_url, suffix)
        return resolved_path
    
    # Try local static file first
    local_candidate = _resolve_local_static_from_url(resolved_path)
    if local_candidate and os.path.exists(local_candidate):
        return local_candidate
    
    # Download to temp
    return download_to_temp(resolved_path, suffix)
