from __future__ import annotations

from typing import Any, Callable, Dict, List, Optional
import os
import base64
import json
import logging
import uuid
import time
import mimetypes
from urllib.parse import urlparse

import requests

logger = logging.getLogger(__name__)

_ATLASCLOUD_MODEL_ALIASES: Dict[str, str] = {
    "atlascloud/qwen-image/edit-plus": "alibaba/qwen-image/edit-plus",
    "alibaba/qwen-image/edit-plus-20251215": "alibaba/qwen-image/edit-plus",
}


_ATLASCLOUD_BASE_URL = (os.getenv("ATLASCLOUD_BASE_URL") or "https://api.atlascloud.ai").rstrip("/")
_ATLASCLOUD_CONSOLE_BASE_URL = (os.getenv("ATLASCLOUD_CONSOLE_BASE_URL") or "https://console.atlascloud.ai").rstrip("/")

# Default HTTP timeout for AtlasCloud requests (seconds). This can be
# overridden via HTTP_TIMEOUT_SEC to accommodate longer-running
# generations on some deployments.
_HTTP_TIMEOUT_ENV = (os.getenv("HTTP_TIMEOUT_SEC", "") or "").strip()
try:
    DEFAULT_HTTP_TIMEOUT_SEC = int(_HTTP_TIMEOUT_ENV) if _HTTP_TIMEOUT_ENV else 180
except ValueError:
    DEFAULT_HTTP_TIMEOUT_SEC = 180

# Some AtlasCloud models (e.g., nano-banana-pro edit) can take significantly
# longer when run in synchronous mode. Allow a higher minimum timeout for such
# heavy models via a dedicated env var while keeping the general timeout
# configurable via HTTP_TIMEOUT_SEC.
_HEAVY_TIMEOUT_ENV = (os.getenv("ATLASCLOUD_HEAVY_TIMEOUT_SEC", "") or "").strip()
try:
    HEAVY_MODEL_MIN_TIMEOUT_SEC = int(_HEAVY_TIMEOUT_ENV) if _HEAVY_TIMEOUT_ENV else max(420, DEFAULT_HTTP_TIMEOUT_SEC)
except ValueError:
    HEAVY_MODEL_MIN_TIMEOUT_SEC = max(420, DEFAULT_HTTP_TIMEOUT_SEC)


_HEAVY_IMAGE_MODELS: set[str] = {
    "google/nano-banana-pro/edit",
    "google/nano-banana-pro/edit-ultra",
    "google/nano-banana-2/edit",
    "openai/gpt-image-2/edit",
    "bytedance/seedream-v4.5/edit",
    "alibaba/qwen-image/edit-plus",
}

# AtlasCloud edit-family models that use `images` input instead of `image`.
_EDIT_MODELS_USING_IMAGES_ARRAY: set[str] = {
    "google/nano-banana-pro/edit",
    "google/nano-banana-pro/edit-ultra",
    "google/nano-banana-2/edit",
    "openai/gpt-image-2/edit",
    "bytedance/seedream-v4.5/edit",
    "alibaba/qwen-image/edit-plus",
}

# Increase AtlasCloud video poll wait window to better accommodate long-running
# models (e.g., Sora variants) before surfacing a timeout to the app.
VIDEO_POLL_TIMEOUT_MULTIPLIER = 3

_IMAGE_POLL_TIMEOUT_ENV = (os.getenv("ATLASCLOUD_IMAGE_POLL_TIMEOUT_SEC", "") or "").strip()
try:
    IMAGE_POLL_TIMEOUT_SEC = int(_IMAGE_POLL_TIMEOUT_ENV) if _IMAGE_POLL_TIMEOUT_ENV else max(420, DEFAULT_HTTP_TIMEOUT_SEC)
except ValueError:
    IMAGE_POLL_TIMEOUT_SEC = max(420, DEFAULT_HTTP_TIMEOUT_SEC)


_SEEDANCE_ASSET_CACHE: Dict[str, str] = {}

def _require_token() -> str:
    token = (os.getenv("ATLASCLOUD_API_KEY", "") or "").strip()
    if not token:
        raise RuntimeError("ATLASCLOUD_API_KEY not set in environment")
    return token


def _build_headers() -> Dict[str, str]:
    token = _require_token()
    # Normalize the Authorization header. If the configured token already
    # includes an auth scheme (e.g. "Bearer "), forward it as-is. Otherwise,
    # default to the common "Bearer <token>" form so users can paste raw
    # AtlasCloud API keys (e.g. "apikey-...") directly into ATLASCLOUD_API_KEY.
    auth = token
    try:
        lt = token.lower()
        if not lt.startswith("bearer ") and not lt.startswith("token "):
            auth = f"Bearer {token}"
    except Exception:
        auth = token

    return {
        "Authorization": auth,
        "Content-Type": "application/json",
        "Accept": "application/json",
    }


def _infer_image_mime(path_or_url: str) -> str:
    try:
        p = str(path_or_url or "")
        if p.startswith("http://") or p.startswith("https://"):
            p = urlparse(p).path or ""
        ext = os.path.splitext(p)[1].lower()
        guessed = mimetypes.guess_type(f"x{ext}")[0] if ext else None
        if isinstance(guessed, str) and guessed.startswith("image/"):
            return guessed
    except Exception:
        pass
    return "image/png"


def _model_uses_images_array(base_model: str) -> bool:
    bm = str(base_model or "").split(":", 1)[0].strip()
    if not bm:
        return False

    if bm in _EDIT_MODELS_USING_IMAGES_ARRAY:
        return True

    # Prefer schema-driven detection when available.
    try:
        schema = _get_model_schema(bm)
        props = _get_input_props_from_schema(schema) if isinstance(schema, dict) else None
        if isinstance(props, dict):
            has_images = "images" in props
            has_image = "image" in props
            if has_images and not has_image:
                return True
            if has_image and not has_images:
                return False
            if has_images:
                return True
    except Exception:
        pass

    # Conservative fallback for edit-family model ids when schema lookup fails.
    return bm.endswith("/edit") or bm.endswith("/edit-ultra")


def normalize_model_id(model_id: str) -> str:
    raw = str(model_id or "").strip()
    if not raw:
        return ""
    base_model, sep, suffix = raw.partition(":")
    normalized = _ATLASCLOUD_MODEL_ALIASES.get(base_model, base_model)
    if normalized != base_model:
        logger.info("[atlascloud] normalized model alias %s -> %s", base_model, normalized)
    return f"{normalized}{sep}{suffix}" if sep else normalized


def _extract_error_text(resp: requests.Response) -> str:
    try:
        data = resp.json() or {}
        if isinstance(data, dict):
            for key in ("msg", "message", "detail", "error"):
                val = data.get(key)
                if isinstance(val, str) and val.strip():
                    return val.strip()
    except Exception:
        pass
    try:
        text = resp.text[:500] if isinstance(resp.text, str) else str(resp.text)
        lowered = text.lower()
        if "<title>" in lowered and "</title>" in lowered:
            try:
                start = lowered.index("<title>") + len("<title>")
                end = lowered.index("</title>", start)
                title = text[start:end].strip()
                if title:
                    return title
            except Exception:
                pass
        if "<html" in lowered or "<!doctype html" in lowered:
            if "504" in lowered:
                return "AtlasCloud gateway timed out while processing the image"
            if "502" in lowered:
                return "AtlasCloud returned a bad gateway response while processing the image"
        return text
    except Exception:
        return str(resp.status_code)


def _raise_prediction_error(resp: requests.Response, payload: Dict[str, Any]) -> None:
    base_model = normalize_model_id(str(payload.get("model") or "")).split(":", 1)[0].strip()
    text = _extract_error_text(resp)
    lowered = text.lower()
    logger.warning(
        "[atlascloud] prediction request failed: model=%s status=%s response=%s",
        base_model,
        resp.status_code,
        text,
    )
    if resp.status_code in {400, 404} and "not found" in lowered:
        raise RuntimeError(
            f"AtlasCloud could not find the selected model '{base_model}'. "
            "Please choose another model or switch providers and try again."
        )
    if resp.status_code == 400 and (
        "invalid argument" in lowered
        or "invalid input" in lowered
        or "validation" in lowered
    ):
        raise RuntimeError(
            f"AtlasCloud rejected the request for model '{base_model}'. "
            "Please review the selected model and inputs and try again."
        )
    if resp.status_code == 504:
        raise RuntimeError(
            f"AtlasCloud timed out while processing model '{base_model}'. "
            "Please try again or switch providers."
        )
    raise RuntimeError(f"AtlasCloud error {resp.status_code}: {text}")


def _is_timeoutish_error_message(message: Any) -> bool:
    lm = str(message or "").strip().lower()
    if not lm:
        return False
    return any(
        token in lm
        for token in (
            "timed out while processing",
            "gateway timed out",
            "timeout occurred",
            "error 504",
            "error 524",
            "atlascloud error 524",
            " 524:",
        )
    )


def _encode_image_to_data_url(image_path: str, *, force_data_url: bool = False) -> str:
    raw: bytes
    mime = _infer_image_mime(image_path)
    if isinstance(image_path, str) and (
        image_path.startswith("http://") or image_path.startswith("https://")
    ):
        if not force_data_url:
            return image_path
        r = requests.get(image_path, timeout=DEFAULT_HTTP_TIMEOUT_SEC)
        r.raise_for_status()
        raw = r.content
        try:
            ct = str((r.headers or {}).get("Content-Type") or "").split(";", 1)[0].strip().lower()
            if ct.startswith("image/"):
                mime = ct
        except Exception:
            pass
    else:
        with open(image_path, "rb") as f:
            raw = f.read()
    b64 = base64.b64encode(raw).decode("ascii")
    # AtlasCloud accepts URLs or base64 image strings. For edit/regenerate
    # flows we often force base64 to avoid provider-side URL fetch failures.
    return f"data:{mime};base64,{b64}"


def _run_prediction(payload: Dict[str, Any], should_cancel: Optional[Callable[[], bool]] = None) -> Dict[str, Any]:
    url = f"{_ATLASCLOUD_BASE_URL}/api/v1/model/generateImage"
    headers = _build_headers()
    # Compute an effective timeout, allowing heavy synchronous models extra
    # time to complete, even when the generic HTTP_TIMEOUT_SEC is set lower.
    timeout_sec = DEFAULT_HTTP_TIMEOUT_SEC
    try:
        base_model = str(payload.get("model") or "").split(":", 1)[0].strip().lower()
        if base_model in _HEAVY_IMAGE_MODELS and timeout_sec < HEAVY_MODEL_MIN_TIMEOUT_SEC:
            timeout_sec = HEAVY_MODEL_MIN_TIMEOUT_SEC
    except Exception:
        # Best-effort only; fall back to the generic timeout on any error.
        timeout_sec = DEFAULT_HTTP_TIMEOUT_SEC
    # Best-effort retry for intermittent provider-side 5xx errors, particularly
    # the known "invalid character '<' looking for beginning of value" issue
    # where the upstream service returns an HTML error page instead of JSON.
    resp = None  # type: ignore[assignment]
    last_text: Optional[str] = None
    for attempt in range(2):
        if should_cancel and should_cancel():
            raise RuntimeError("Execution cancelled")
        try:
            resp = requests.post(url, json=payload, headers=headers, timeout=timeout_sec)
        except Exception as e:  # pragma: no cover - network errors
            if attempt >= 1:
                raise RuntimeError(f"AtlasCloud request failed: {e}")
            # Brief backoff then retry once.
            time.sleep(1.5)
            continue

        if resp.status_code >= 500:
            try:
                text = resp.text[:500] if isinstance(resp.text, str) else str(resp.text)
            except Exception:
                text = ""
            last_text = text
            lowered = text.lower()
            # Only retry once for this specific provider bug pattern.
            if (
                "invalid character" in lowered
                and "looking for beginning of value" in lowered
                and attempt < 1
            ):
                time.sleep(2.0)
                continue
        # Either success, 4xx, or non-retriable 5xx: break.
        break

    if resp is None:  # pragma: no cover - defensive
        raise RuntimeError("AtlasCloud request failed: no response received")

    if resp.status_code >= 400:
        if last_text is not None:
            logger.warning(
                "[atlascloud] prediction request failed before normalization: model=%s status=%s response=%s",
                str(payload.get("model") or ""),
                resp.status_code,
                last_text,
            )
        _raise_prediction_error(resp, payload)

    try:
        raw = resp.json() or {}
    except Exception as e:
        raise RuntimeError(f"AtlasCloud returned non-JSON response: {e}")

    # Some AtlasCloud deployments wrap the prediction object under a nested key
    # such as "data"/"result"/"prediction". Normalize to the inner dict when
    # it looks like a prediction record so the rest of the logic can treat it
    # just like the top-level schema.
    data: Dict[str, Any] = raw if isinstance(raw, dict) else {}
    if isinstance(data, dict):
        for key in ("data", "result", "prediction"):
            inner = data.get(key)
            if isinstance(inner, dict) and any(
                fld in inner for fld in ("status", "output", "outputs", "id", "urls")
            ):
                data = inner
                break

    # Some models operate synchronously (status already succeeded/completed), while others
    # may return queued/processing and require polling.
    status = str(data.get("status") or "").lower()
    if status in {"succeeded", "completed"}:
        return data
    if status in {"failed", "error"}:
        logs = str(data.get("logs") or "")
        raise RuntimeError(f"AtlasCloud prediction failed: {logs or status}")

    # If the response already includes outputs but no clear success/failure
    # status, treat it as a synchronous completion instead of falling through
    # to the polling loop and raising a timeout.
    try:
        out = data.get("output") or data.get("outputs")
        if out:
            return data
    except Exception:
        pass

    # Poll result endpoint when queued/processing/created.
    pred_id = str(data.get("id") or "").strip()
    urls = data.get("urls") or {}
    result_url: Optional[str] = None
    if isinstance(urls, dict):
        ru = urls.get("result") or urls.get("prediction")
        if isinstance(ru, str) and ru.strip():
            result_url = ru.strip()

    delay_s = 2.0
    max_attempts = max(30, int(IMAGE_POLL_TIMEOUT_SEC / delay_s))
    for attempt in range(max_attempts):
        if should_cancel and should_cancel():
            raise RuntimeError("Execution cancelled")
        try:
            if result_url:
                r2 = requests.get(result_url, headers=headers, timeout=DEFAULT_HTTP_TIMEOUT_SEC)
            elif pred_id:
                r2 = requests.get(
                    f"{_ATLASCLOUD_BASE_URL}/api/v1/model/result/{pred_id}",
                    headers=headers,
                    timeout=DEFAULT_HTTP_TIMEOUT_SEC,
                )
            else:
                break
        except Exception as e:  # pragma: no cover - network errors
            if attempt >= max_attempts - 1:
                raise RuntimeError(f"AtlasCloud result polling failed: {e}")
            time.sleep(delay_s)
            continue

        if r2.status_code >= 400:
            txt = r2.text[:500] if isinstance(r2.text, str) else str(r2.text)
            raise RuntimeError(f"AtlasCloud result error {r2.status_code}: {txt}")

        try:
            cur_raw = r2.json() or {}
        except Exception as e:
            raise RuntimeError(f"AtlasCloud result returned non-JSON response: {e}")

        # Normalize nested prediction records in the same way as the initial
        # generateImage response.
        cur: Dict[str, Any] = cur_raw if isinstance(cur_raw, dict) else {}
        if isinstance(cur, dict):
            for key in ("data", "result", "prediction"):
                inner = cur.get(key)
                if isinstance(inner, dict) and any(
                    fld in inner for fld in ("status", "output", "outputs", "id", "urls")
                ):
                    cur = inner
                    break

        st = str(cur.get("status") or "").lower()
        if st in {"succeeded", "completed"}:
            return cur
        if st in {"failed", "error"}:
            logs = str(cur.get("logs") or "")
            raise RuntimeError(f"AtlasCloud prediction failed: {logs or st}")

        try:
            out_cur = cur.get("output") or cur.get("outputs")
            if out_cur:
                return cur
        except Exception:
            pass

        time.sleep(delay_s)

    raise RuntimeError("AtlasCloud prediction did not complete in time")


def _extract_first_output_url(pred: Dict[str, Any]) -> Optional[str]:
    try:
        # Seedream-style schema uses "output"; SeedEdit-style uses "outputs".
        out = pred.get("output")
        if not out:
            out = pred.get("outputs")
        if isinstance(out, list) and out:
            first = out[0]
            if isinstance(first, str) and first.strip():
                return first.strip()
        if isinstance(out, str) and out.strip():
            return out.strip()
    except Exception:
        return None
    return None


def _extract_output_urls(pred: Dict[str, Any]) -> List[str]:
    urls: List[str] = []
    try:
        out = pred.get("output")
        if not out:
            out = pred.get("outputs")
        if isinstance(out, list):
            for item in out:
                if isinstance(item, str) and item.strip():
                    urls.append(item.strip())
        elif isinstance(out, str) and out.strip():
            urls.append(out.strip())
    except Exception:
        return urls
    return urls


def _extract_first_video_output_url(pred: Dict[str, Any]) -> Optional[str]:
    try:
        out = pred.get("output")
        if not out:
            out = pred.get("outputs")
        if isinstance(out, list) and out:
            for item in out:
                if not isinstance(item, str) or not item.strip():
                    continue
                item_clean = item.strip()
                lowered = item_clean.lower().split("?", 1)[0]
                if lowered.endswith((".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v")):
                    return item_clean
            first = out[0]
            if isinstance(first, str) and first.strip():
                return first.strip()
        if isinstance(out, str) and out.strip():
            return out.strip()
    except Exception:
        return None
    return None


def _download_image(url: str) -> bytes:
    last_err: Optional[Exception] = None
    for attempt in range(5):
        try:
            r = requests.get(url, timeout=DEFAULT_HTTP_TIMEOUT_SEC)
            r.raise_for_status()
            return r.content
        except Exception as e:  # pragma: no cover - network errors
            last_err = e
            time.sleep(0.6 * (attempt + 1))
    raise RuntimeError(f"Failed to download image from AtlasCloud output URL: {last_err}")


def _check_nsfw(pred: Dict[str, Any]) -> None:
    try:
        nsfw = pred.get("has_nsfw_contents")
        if isinstance(nsfw, list) and any(bool(x) for x in nsfw):
            raise RuntimeError(
                "The image provider flagged this request as sensitive and could not generate an image. "
                "Please try different images or adjust your prompt."
            )
    except RuntimeError:
        raise
    except Exception:
        # Best-effort only; ignore parsing issues
        pass


_SCHEMA_CACHE: Dict[str, Dict[str, Any]] = {}


def _get_model_schema(model_id: str) -> Optional[Dict[str, Any]]:
    """Fetch AtlasCloud OpenAPI schema for a given model id.

    AtlasCloud exposes per-model schemas at
    https://static.atlascloud.ai/model/schema/{model}.json
    """
    try:
        base = (model_id or "").split(":", 1)[0].strip()
        if not base:
            return None
        if base in _SCHEMA_CACHE:
            return _SCHEMA_CACHE.get(base)
        url = f"https://static.atlascloud.ai/model/schema/{base}.json"
        r = requests.get(url, timeout=10)
        if not r.ok:
            return None
        data = r.json() or {}
        if isinstance(data, dict):
            _SCHEMA_CACHE[base] = data
            return data
    except Exception:
        return None
    return None


def _get_input_props_from_schema(schema: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Return the properties dict for the Input schema, when present."""
    try:
        if not isinstance(schema, dict):
            return None
        comps = schema.get("components") or {}
        if not isinstance(comps, dict):
            return None
        sch = comps.get("schemas") or {}
        if not isinstance(sch, dict):
            return None
        inp = sch.get("Input") or sch.get("input")
        if not isinstance(inp, dict):
            return None
        props = inp.get("properties")
        if isinstance(props, dict):
            return props
    except Exception:
        return None
    return None


def get_model_advanced_input_params(model_id: str) -> List[Dict[str, Any]]:
    """Return non-basic input fields for an AtlasCloud model.

    Basic inputs such as prompt / image / images / last_image / model are
    excluded so the UI can surface the remaining fields as "advanced" controls
    (e.g., seed, size, guidance_scale, enable_sync_mode).
    """
    try:
        schema = _get_model_schema(model_id)
        if not isinstance(schema, dict):
            return []
        props = _get_input_props_from_schema(schema)
        if not isinstance(props, dict):
            return []

        reserved: set[str] = {
            "model",
            "prompt",
            "image",
            "images",
            "last_image",
        }

        advanced: List[Dict[str, Any]] = []

        for name, prop in props.items():
            if not isinstance(name, str) or not name:
                continue
            if name in reserved:
                continue
            if not isinstance(prop, dict):
                continue

            meta: Dict[str, Any] = {"key": name}

            desc = prop.get("description") or prop.get("title")
            if isinstance(desc, str) and desc.strip():
                meta["description"] = desc.strip()

            p_type = prop.get("type")
            if isinstance(p_type, str) and p_type:
                meta["type"] = p_type

            enum_vals = prop.get("enum")
            if isinstance(enum_vals, list) and enum_vals:
                meta["enum"] = enum_vals

            for fld in ("default", "minimum", "maximum"):
                if fld in prop:
                    meta[fld] = prop[fld]

            advanced.append(meta)

        advanced.sort(key=lambda x: str(x.get("key") or ""))
        return advanced
    except Exception:
        logger.exception("[atlascloud] get_model_advanced_input_params failed for %s", model_id)
        return []


def generate_text_to_image(
    *,
    model_id: str,
    prompt: str,
    init_image_path: Optional[str] = None,
    init_image_paths: Optional[List[str]] = None,
    options: Optional[Dict[str, Any]] = None,
    strict_init: bool = False,  # kept for API compatibility; AtlasCloud always accepts image when provided
    should_cancel: Optional[Callable[[], bool]] = None,
    return_all: bool = False,
) -> Any:
    """Call an AtlasCloud image generation model and return image bytes.

    This mirrors the Replicate provider interface used by Celery tasks so that
    provider_id can switch between "replicate" and "atlascloud" without
    changing task logic.
    """
    base_model = normalize_model_id(model_id).split(":", 1)[0].strip()
    if not base_model:
        raise RuntimeError("AtlasCloud model_id is required")

    payload: Dict[str, Any] = {"model": base_model, "prompt": prompt}
    payload_fallback: Optional[Dict[str, Any]] = None

    image_paths: List[str] = []
    if isinstance(init_image_paths, list):
        image_paths = [p for p in init_image_paths if isinstance(p, str) and p]
    if not image_paths and init_image_path:
        image_paths = [init_image_path]

    if image_paths:
        try:
            # Force inline data URLs for init images. This avoids provider-side
            # remote download failures on signed storage links during regenerate.
            encoded_images = [
                _encode_image_to_data_url(path, force_data_url=True)
                for path in image_paths
            ]
            if _model_uses_images_array(base_model):
                payload["images"] = encoded_images
                payload_fallback = dict(payload)
                payload_fallback.pop("images", None)
                payload_fallback["image"] = encoded_images[0]
            else:
                payload["image"] = encoded_images[0]
                payload_fallback = dict(payload)
                payload_fallback.pop("image", None)
                payload_fallback["images"] = encoded_images
        except Exception as e:
            if strict_init:
                raise RuntimeError(f"Failed to load init image for AtlasCloud: {e}")

    if isinstance(options, dict):
        for k, v in options.items():
            if k in {"model", "prompt", "image", "images"}:
                continue
            payload[k] = v

    # Default to asynchronous execution with URL outputs to match the
    # behaviour of ``generate_inpaint_result``.
    payload.setdefault("enable_sync_mode", False)
    payload.setdefault("enable_base64_output", False)

    try:
        pred = _run_prediction(payload, should_cancel=should_cancel)
    except Exception as e:
        emsg = str(e).lower()
        can_retry_async = bool(payload.get("enable_sync_mode")) and _is_timeoutish_error_message(emsg)
        if can_retry_async:
            payload_async = dict(payload)
            payload_async["enable_sync_mode"] = False
            logger.warning(
                "[atlascloud] generate_text_to_image retry with async polling after sync timeout for model=%s",
                base_model,
            )
            pred = _run_prediction(payload_async, should_cancel=should_cancel)
            _check_nsfw(pred)
            urls = _extract_output_urls(pred)
            if not urls:
                raise RuntimeError("AtlasCloud output did not contain an image URL")
            if return_all:
                return [_download_image(url) for url in urls]
            return _download_image(urls[0])
        can_retry_shape = payload_fallback is not None and (
            "invalid argument" in emsg
            or "invalid input" in emsg
            or "validation" in emsg
        )
        if not can_retry_shape:
            raise
        logger.warning(
            "[atlascloud] generate_text_to_image retry with alternate image field shape for model=%s",
            base_model,
        )
        pred = _run_prediction(payload_fallback, should_cancel=should_cancel)
    _check_nsfw(pred)
    urls = _extract_output_urls(pred)
    if not urls:
        raise RuntimeError("AtlasCloud output did not contain an image URL")
    if return_all:
        return [_download_image(url) for url in urls]
    return _download_image(urls[0])


def generate_inpaint_result(
    *,
    model_id: str,
    image_path: str,
    mask_paths: Optional[List[str]] = None,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Run AtlasCloud image editing and return {'bytes': Optional[bytes], 'url': Optional[str]}.

    AtlasCloud's image editing models (e.g., bytedance/seededit-v3) accept a
    single image plus an editing instruction. Binary masks are not currently
    forwarded to the provider; callers should encode mask intent into the
    prompt (e.g., via annotated images) when using this provider.
    """
    base_model = normalize_model_id(model_id).split(":", 1)[0].strip()
    if not base_model:
        raise RuntimeError("AtlasCloud model_id is required for inpaint/edit")
    if not image_path:
        raise RuntimeError("image_path is required for AtlasCloud inpaint/edit")

    # Force inline data URLs for edit inputs to avoid provider-side fetch
    # failures on temporary/signed storage links.
    img_encoded = _encode_image_to_data_url(image_path, force_data_url=True)
    payload_fallback: Optional[Dict[str, Any]] = None
    if _model_uses_images_array(base_model):
        payload: Dict[str, Any] = {
            "model": base_model,
            "prompt": prompt or "",
            "images": [img_encoded],
        }
        payload_fallback = {
            "model": base_model,
            "prompt": prompt or "",
            "image": img_encoded,
        }
    else:
        payload = {
            "model": base_model,
            "prompt": prompt or "",
            "image": img_encoded,
        }
        payload_fallback = {
            "model": base_model,
            "prompt": prompt or "",
            "images": [img_encoded],
        }

    if isinstance(options, dict):
        for k, v in options.items():
            if k in {"model", "prompt", "image", "images"}:
                continue
            payload[k] = v

    payload.setdefault("enable_sync_mode", False)
    payload.setdefault("enable_base64_output", False)

    try:
        pred = _run_prediction(payload)
    except Exception as e:
        emsg = str(e).lower()
        can_retry_async = bool(payload.get("enable_sync_mode")) and _is_timeoutish_error_message(emsg)
        if can_retry_async:
            payload_async = dict(payload)
            payload_async["enable_sync_mode"] = False
            pred = _run_prediction(payload_async)
            _check_nsfw(pred)
            url = _extract_first_output_url(pred)
            if not isinstance(url, str) or not url:
                raise RuntimeError("AtlasCloud output did not contain an image URL")
            data = _download_image(url)
            return {"bytes": data, "url": url}
        can_retry_shape = payload_fallback is not None and (
            "invalid argument" in emsg
            or "invalid input" in emsg
            or "validation" in emsg
        )
        if not can_retry_shape:
            raise
        logger.warning(
            "[atlascloud] generate_inpaint_result retry with alternate image field shape for model=%s",
            base_model,
        )
        pred = _run_prediction(payload_fallback)
    _check_nsfw(pred)
    url = _extract_first_output_url(pred)
    if not isinstance(url, str) or not url:
        raise RuntimeError("AtlasCloud output did not contain an image URL")
    data = _download_image(url)
    return {"bytes": data, "url": url}


def generate_multi_image_blend(
    *,
    model_id: str,
    image_paths: List[str],
    prompt: str,
    options: Optional[Dict[str, Any]] = None,
) -> bytes:
    """Run an AtlasCloud multi-image blend/edit and return image bytes.

    This mirrors the Replicate ``generate_multi_image_blend`` helper so that
    the Celery ``image_gen_blend_images_batch_task`` can dispatch based on
    ``provider_id`` without changing its call-site logic.
    """

    base_model = normalize_model_id(model_id).split(":", 1)[0].strip()
    if not base_model:
        raise RuntimeError("AtlasCloud model_id is required for multi-image blend")

    if not isinstance(image_paths, list) or not image_paths:
        raise RuntimeError("image_paths must be a non-empty list")

    # Encode all input images as data URLs so the worker can send them
    # directly to AtlasCloud, regardless of whether they are local files or
    # downloaded from Supabase/remote URLs.
    encoded_images: List[str] = []
    for p in image_paths:
        if not isinstance(p, str) or not p:
            continue
        encoded_images.append(_encode_image_to_data_url(p))

    if not encoded_images:
        raise RuntimeError("No valid image paths provided for AtlasCloud blend")

    payload: Dict[str, Any] = {
        "model": base_model,
        "prompt": prompt or "",
    }

    # Always set the primary image field; when multiple images are provided,
    # also forward the full list via an ``images`` array so models that support
    # multi-image conditioning can take advantage of it.
    payload["image"] = encoded_images[0]
    if len(encoded_images) > 1:
        payload["images"] = encoded_images

    if isinstance(options, dict):
        for k, v in options.items():
            if k in {"model", "prompt", "image", "images"}:
                continue
            payload[k] = v

    # Default to synchronous execution with URL outputs to match the
    # behaviour of ``generate_text_to_image``.
    payload.setdefault("enable_sync_mode", False)
    payload.setdefault("enable_base64_output", False)

    try:
        pred = _run_prediction(payload)
    except Exception as e:
        emsg = str(e).lower()
        can_retry_async = bool(payload.get("enable_sync_mode")) and _is_timeoutish_error_message(emsg)
        if not can_retry_async:
            raise
        payload_async = dict(payload)
        payload_async["enable_sync_mode"] = False
        pred = _run_prediction(payload_async)
    _check_nsfw(pred)
    url = _extract_first_output_url(pred)
    if not isinstance(url, str) or not url:
        raise RuntimeError("AtlasCloud output did not contain an image URL")
    return _download_image(url)


def generate_upscale(
    *,
    model_id: str,
    image_path: str,
    options: Optional[Dict[str, Any]] = None,
) -> bytes:
    """Call an AtlasCloud upscaler model and return image bytes.

    This mirrors the Replicate generate_upscale interface so existing Celery
    tasks can dispatch based on provider_id.
    """
    base_model = normalize_model_id(model_id).split(":", 1)[0].strip()
    if not base_model:
        raise RuntimeError("AtlasCloud model_id is required for upscale")
    if not image_path:
        raise RuntimeError("image_path is required for AtlasCloud upscale")

    prompt: str = ""
    if isinstance(options, dict):
        try:
            p = options.get("prompt")
            if isinstance(p, str):
                prompt = p
        except Exception:
            prompt = ""

    payload: Dict[str, Any] = {
        "model": base_model,
        "prompt": prompt,
        "image": _encode_image_to_data_url(image_path),
    }

    if isinstance(options, dict):
        for k, v in options.items():
            if k in {"model", "prompt", "image"}:
                continue
            payload[k] = v

    pred = _run_prediction(payload)
    _check_nsfw(pred)
    url = _extract_first_output_url(pred)
    if not isinstance(url, str) or not url:
        raise RuntimeError("AtlasCloud output did not contain an image URL")
    return _download_image(url)


def _run_video_prediction(payload: Dict[str, Any]) -> Dict[str, Any]:
    """
    Call the AtlasCloud video endpoint and poll until completion.

    Uses /api/v1/model/generateVideo and /api/v1/model/prediction/{id}.
    """
    url = f"{_ATLASCLOUD_BASE_URL}/api/v1/model/generateVideo"
    headers = _build_headers()
    try:
        resp = requests.post(url, json=payload, headers=headers, timeout=60)
    except Exception as e:  # pragma: no cover - network errors
        raise RuntimeError(f"AtlasCloud video request failed: {e}")

    if resp.status_code >= 400:
        text = resp.text[:500] if isinstance(resp.text, str) else str(resp.text)
        raise RuntimeError(f"AtlasCloud video error {resp.status_code}: {text}")

    try:
        raw = resp.json() or {}
    except Exception as e:
        raise RuntimeError(f"AtlasCloud video returned non-JSON response: {e}")

    data: Dict[str, Any] = raw if isinstance(raw, dict) else {}
    if isinstance(data, dict):
        for key in ("data", "result", "prediction"):
            inner = data.get(key)
            if isinstance(inner, dict) and any(
                fld in inner for fld in ("status", "output", "outputs", "id", "urls")
            ):
                data = inner
                break

    status = str(data.get("status") or "").lower()
    if status in {"succeeded", "completed"}:
        return data
    if status in {"failed", "error"}:
        logs = str(data.get("error") or data.get("logs") or "")
        raise RuntimeError(f"AtlasCloud video prediction failed: {logs or status}")

    # If outputs are already present but status is unclear, treat as success.
    try:
        out = data.get("output") or data.get("outputs")
        if out:
            return data
    except Exception:
        pass

    pred_id = str(data.get("id") or "").strip()
    urls = data.get("urls") or {}
    result_url: Optional[str] = None
    if isinstance(urls, dict):
        ru = urls.get("result") or urls.get("prediction")
        if isinstance(ru, str) and ru.strip():
            result_url = ru.strip()

    model_name = str(payload.get("model") or "").split(":", 1)[0].strip().lower()
    try:
        base_poll_timeout_sec = int(os.getenv("ATLASCLOUD_VIDEO_POLL_TIMEOUT_SEC", "600"))
    except Exception:
        base_poll_timeout_sec = 600
    if base_poll_timeout_sec <= 0:
        base_poll_timeout_sec = 600

    poll_timeout_sec = base_poll_timeout_sec * VIDEO_POLL_TIMEOUT_MULTIPLIER

    if model_name.startswith("kwaivgi/kling-v3.0-pro"):
        poll_timeout_sec = max(poll_timeout_sec, 900 * VIDEO_POLL_TIMEOUT_MULTIPLIER)

    try:
        delay_s = float(os.getenv("ATLASCLOUD_VIDEO_POLL_INTERVAL_SEC", "2.0"))
    except Exception:
        delay_s = 2.0
    if delay_s <= 0:
        delay_s = 2.0

    start_ts = time.time()
    deadline_ts = start_ts + float(poll_timeout_sec)
    attempt = 0
    while time.time() < deadline_ts:
        attempt += 1
        try:
            if result_url:
                r2 = requests.get(result_url, headers=headers, timeout=60)
            elif pred_id:
                r2 = requests.get(
                    f"{_ATLASCLOUD_BASE_URL}/api/v1/model/prediction/{pred_id}",
                    headers=headers,
                    timeout=60,
                )
            else:
                break
        except Exception as e:  # pragma: no cover - network errors
            time.sleep(delay_s)
            continue

        if r2.status_code >= 400:
            txt = r2.text[:500] if isinstance(r2.text, str) else str(r2.text)
            raise RuntimeError(f"AtlasCloud video result error {r2.status_code}: {txt}")

        try:
            cur_raw = r2.json() or {}
        except Exception as e:
            raise RuntimeError(f"AtlasCloud video result returned non-JSON response: {e}")

        cur: Dict[str, Any] = cur_raw if isinstance(cur_raw, dict) else {}
        if isinstance(cur, dict):
            for key in ("data", "result", "prediction"):
                inner = cur.get(key)
                if isinstance(inner, dict) and any(
                    fld in inner for fld in ("status", "output", "outputs", "id", "urls")
                ):
                    cur = inner
                    break

        st = str(cur.get("status") or "").lower()
        if st in {"succeeded", "completed"}:
            return cur
        if st in {"failed", "error"}:
            logs = str(cur.get("error") or cur.get("logs") or "")
            raise RuntimeError(f"AtlasCloud video prediction failed: {logs or st}")

        # If outputs are present but status is not terminal, treat as success.
        try:
            out = cur.get("output") or cur.get("outputs")
            if out:
                return cur
        except Exception:
            pass

        time.sleep(delay_s)

    elapsed = max(0.0, time.time() - start_ts)
    raise RuntimeError(
        f"AtlasCloud video prediction did not complete in time (model={model_name or 'unknown'} elapsed={elapsed:.1f}s timeout={poll_timeout_sec}s attempts={attempt})"
    )


def _resolve_video_model_alias(model_id: str, *, mode: str) -> str:
    """
    Map friendly app-level model ids to concrete AtlasCloud video models.

    mode: "text" or "image".
    """
    base = (model_id or "").split(":", 1)[0].strip()
    if not base:
        return base

    # Normalize legacy Veo 3.1 AtlasCloud IDs to the compact naming.
    direct_aliases: Dict[str, str] = {
        "google/veo-3.1-fast/text-to-video": "google/veo3.1-fast/text-to-video",
        "google/veo-3.1-fast/image-to-video": "google/veo3.1-fast/image-to-video",
        "google/veo-3.1/text-to-video": "google/veo3.1/text-to-video",
        "google/veo-3.1/image-to-video": "google/veo3.1/image-to-video",
    }
    direct = direct_aliases.get(base)
    if isinstance(direct, str):
        return direct

    # Wan 2.6 alias used by the fallback:
    #   - text mode  -> alibaba/wan-2.6/text-to-video
    #   - image mode -> alibaba/wan-2.6/image-to-video-flash
    if base in {"alibaba/wan-2.6", "wan-2.6"}:
        if mode == "text":
            return "alibaba/wan-2.6/text-to-video"
        return "alibaba/wan-2.6/image-to-video-flash"

    if base in {"atlascloud/sedeo-2.0", "atlascloud/sedeo-2.0-fast"}:
        return {
            "atlascloud/sedeo-2.0": "bytedance/seedance-2.0",
            "atlascloud/sedeo-2.0-fast": "bytedance/seedance-2.0-fast",
        }.get(base, base)

    if base in {
        "bytedance/seedance-2.0",
        "bytedance/seedance-2.0/text-to-video",
        "bytedance/seedance-2.0/image-to-video",
        "bytedance/seedance-2.0/reference-to-video",
        "bytedance/seedance-2.0-fast",
        "bytedance/seedance-2.0-fast/text-to-video",
        "bytedance/seedance-2.0-fast/image-to-video",
        "bytedance/seedance-2.0-fast/reference-to-video",
    }:
        return base

    # Legacy/base ids used in older plans or cross-provider equivalents.
    # Normalize these to explicit AtlasCloud mode-specific ids.
    mode_aliases: Dict[str, Dict[str, str]] = {
        "google/veo-3.1-fast": {
            "text": "google/veo3.1-fast/text-to-video",
            "image": "google/veo3.1-fast/image-to-video",
        },
        "google/veo3.1": {
            "text": "google/veo3.1/text-to-video",
            "image": "google/veo3.1/image-to-video",
        },
        "bytedance/seedance-2.0": {
            "text": "bytedance/seedance-2.0",
            "image": "bytedance/seedance-2.0",
        },
        "bytedance/seedance-2.0-fast": {
            "text": "bytedance/seedance-2.0-fast",
            "image": "bytedance/seedance-2.0-fast",
        },
        "kwaivgi/kling-v2.6": {
            "text": "kwaivgi/kling-v2.6/text-to-video",
            "image": "kwaivgi/kling-v2.6/image-to-video",
        },
        "kwaivgi/kling-v2.5-turbo-pro": {
            "text": "kwaivgi/kling-v2.5-turbo-pro/text-to-video",
            "image": "kwaivgi/kling-v2.5-turbo-pro/image-to-video",
        },
        "minimax/hailuo-2.3": {
            "text": "minimax/hailuo-2.3/text-to-video",
            "image": "minimax/hailuo-2.3/image-to-video",
        },
        "openai/sora-2": {
            "text": "openai/sora-2/text-to-video",
            "image": "openai/sora-2/image-to-video",
        },
        "openai/sora-2-pro": {
            "text": "openai/sora-2-pro/text-to-video",
            "image": "openai/sora-2-pro/image-to-video",
        },
    }
    try:
        m = mode_aliases.get(base)
        if isinstance(m, dict):
            if mode == "text" and isinstance(m.get("text"), str):
                return str(m.get("text"))
            if mode == "image" and isinstance(m.get("image"), str):
                return str(m.get("image"))
    except Exception:
        pass

    # Default: pass through base model as-is
    return base


def _is_sedeo_model(model_id: str) -> bool:
    return bool(_seedance_family_base(model_id))


def _seedance_family_base(model_id: str) -> str:
    base = normalize_model_id(model_id).split(":", 1)[0].strip().lower()
    if not base:
        return ""
    if base == "atlascloud/sedeo-2.0-fast" or base.startswith("bytedance/seedance-2.0-fast"):
        return "bytedance/seedance-2.0-fast"
    if base == "atlascloud/sedeo-2.0" or base.startswith("bytedance/seedance-2.0"):
        return "bytedance/seedance-2.0"
    return ""


def _seedance_requested_mode(model_id: str) -> Optional[str]:
    base = normalize_model_id(model_id).split(":", 1)[0].strip().lower()
    if base.endswith("/text-to-video"):
        return "text"
    if base.endswith("/image-to-video"):
        return "image"
    if base.endswith("/reference-to-video"):
        return "reference"
    return None


def _seedance_model_for_mode(model_id: str, mode: str) -> str:
    family_base = _seedance_family_base(model_id)
    if not family_base:
        return normalize_model_id(model_id).split(":", 1)[0].strip()
    if mode == "text":
        return f"{family_base}/text-to-video"
    if mode == "image":
        return f"{family_base}/image-to-video"
    if mode == "reference":
        return f"{family_base}/reference-to-video"
    return family_base


def _infer_media_mime(path_or_url: str, default_mime: str) -> str:
    try:
        p = str(path_or_url or "")
        if p.startswith("http://") or p.startswith("https://"):
            p = urlparse(p).path or ""
        guessed = mimetypes.guess_type(p)[0]
        if isinstance(guessed, str) and guessed:
            return guessed
    except Exception:
        pass
    return default_mime


def _encode_media_reference_for_sedeo(path_or_url: str, *, default_mime: str) -> str:
    if not isinstance(path_or_url, str) or not path_or_url:
        raise RuntimeError("Missing Sedeo media input")
    if path_or_url.startswith("http://") or path_or_url.startswith("https://") or path_or_url.startswith("asset://"):
        return path_or_url
    with open(path_or_url, "rb") as f:
        raw = f.read()
    mime = _infer_media_mime(path_or_url, default_mime)
    b64 = base64.b64encode(raw).decode("ascii")
    return f"data:{mime};base64,{b64}"


def _coerce_sedeo_bool(value: Any, default: bool) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in {"true", "1", "yes", "y", "on"}:
            return True
        if lowered in {"false", "0", "no", "n", "off"}:
            return False
    if isinstance(value, (int, float)):
        return bool(value)
    return default


def _coerce_sedeo_int(value: Any) -> Optional[int]:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        try:
            return int(value)
        except Exception:
            return None
    if isinstance(value, str):
        s = value.strip()
        if not s:
            return None
        try:
            return int(s)
        except Exception:
            return None
    return None


def _seedance_asset_name(image_url: str) -> str:
    parsed_path = urlparse(image_url).path or ""
    candidate = os.path.basename(parsed_path).strip() or "seedance-image"
    encoded = candidate.encode("utf-8", errors="ignore")[:64]
    return encoded.decode("utf-8", errors="ignore") or "seedance-image"


def _apply_sedeo_options_to_payload(
    payload: Dict[str, Any],
    *,
    model_name: str,
    options: Optional[Dict[str, Any]],
    is_text_only: bool,
) -> None:
    opts = options if isinstance(options, dict) else {}

    raw_resolution = opts.get("resolution") or opts.get("quality")
    resolution = "720p"
    if isinstance(raw_resolution, str):
        lowered = raw_resolution.strip().lower()
        if lowered in {"480", "480p"}:
            resolution = "480p"
        elif lowered in {"720", "720p"}:
            resolution = "720p"
    payload["resolution"] = resolution

    raw_ratio = opts.get("ratio") or opts.get("aspect_ratio")
    ratio = "adaptive"
    if isinstance(raw_ratio, str):
        ratio_candidate = raw_ratio.strip()
        if ratio_candidate.lower() == "adaptive":
            ratio = "adaptive"
        elif ratio_candidate in {"16:9", "4:3", "1:1", "3:4", "9:16", "21:9"}:
            ratio = ratio_candidate
    payload["ratio"] = ratio

    duration_default = 5
    duration_allowed = set(range(4, 16))
    duration_value = _coerce_sedeo_int(opts.get("duration"))
    if duration_value == -1 or duration_value in duration_allowed:
        payload["duration"] = duration_value
    else:
        payload["duration"] = duration_default

    payload["generate_audio"] = _coerce_sedeo_bool(opts.get("generate_audio"), True)
    payload["watermark"] = _coerce_sedeo_bool(opts.get("watermark"), False)
    payload["return_last_frame"] = _coerce_sedeo_bool(opts.get("return_last_frame"), False)

    if model_name == "bytedance/seedance-2.0/text-to-video" and is_text_only:
        payload["web_search"] = _coerce_sedeo_bool(opts.get("web_search"), False)

    if model_name.endswith("/reference-to-video"):
        ref_audio = opts.get("reference_audio")
        if isinstance(ref_audio, str) and ref_audio.strip():
            payload["reference_audio"] = _encode_media_reference_for_sedeo(
                ref_audio.strip(),
                default_mime="audio/mpeg",
            )


def _unwrap_atlas_task_data(raw: Any) -> Dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    data = raw.get("data")
    if isinstance(data, dict):
        return data
    result = raw.get("result")
    if isinstance(result, dict):
        return result
    prediction = raw.get("prediction")
    if isinstance(prediction, dict):
        return prediction
    return raw


def _parse_atlas_json_response(resp: requests.Response, *, context: str) -> Dict[str, Any]:
    try:
        raw = resp.json() or {}
        return raw if isinstance(raw, dict) else {}
    except Exception as e:
        try:
            text = resp.text if isinstance(resp.text, str) else str(resp.text)
        except Exception:
            text = ""

        stripped = text.lstrip("\ufeff\r\n\t ")
        for opener, closer in (("{", "}"), ("[", "]")):
            start = stripped.find(opener)
            end = stripped.rfind(closer)
            if start == -1 or end == -1 or end < start:
                continue
            candidate = stripped[start : end + 1]
            try:
                parsed = json.loads(candidate)
            except Exception:
                continue
            if isinstance(parsed, dict):
                logger.warning(
                    "[atlascloud] %s response included non-JSON prefix/suffix; recovered body parse",
                    context,
                )
                return parsed
            break

        snippet = stripped[:500] if isinstance(stripped, str) else str(stripped)
        logger.warning(
            "[atlascloud] %s returned non-JSON response: status=%s body=%s",
            context,
            resp.status_code,
            snippet,
        )
        if resp.status_code >= 400:
            raise RuntimeError(f"{context} error {resp.status_code}: {_extract_error_text(resp)}")
        raise RuntimeError(f"{context} returned non-JSON response: {e}")


def _raise_sedeo_task_error(data: Dict[str, Any], fallback_message: str) -> None:
    error_text = str(
        data.get("error")
        or data.get("message")
        or data.get("error_message")
        or fallback_message
        or "generation failed"
    ).strip()
    raise RuntimeError(f"AtlasCloud Seedance request failed: {error_text}")


def _register_seedance_portrait_asset(image_url: str) -> str:
    if not isinstance(image_url, str) or not image_url:
        raise RuntimeError("Missing AtlasCloud Seedance image input")
    if image_url.startswith("asset://"):
        return image_url
    if not (image_url.startswith("http://") or image_url.startswith("https://")):
        raise RuntimeError(
            "AtlasCloud Seedance image inputs must be public URLs so they can be uploaded to the Portrait Library"
        )
    cached = _SEEDANCE_ASSET_CACHE.get(image_url)
    if isinstance(cached, str) and cached:
        return cached

    headers = _build_headers()
    create_url = f"{_ATLASCLOUD_CONSOLE_BASE_URL}/api/v1/sd/assets"
    try:
        resp = requests.post(
            create_url,
            json={"url": image_url, "name": _seedance_asset_name(image_url)},
            headers=headers,
            timeout=DEFAULT_HTTP_TIMEOUT_SEC,
        )
    except Exception as e:
        raise RuntimeError(f"AtlasCloud portrait asset request failed: {e}")

    try:
        raw = resp.json() or {}
    except Exception as e:
        raise RuntimeError(f"AtlasCloud portrait asset returned non-JSON response: {e}")

    data = _unwrap_atlas_task_data(raw)
    if resp.status_code >= 400:
        text = _extract_error_text(resp)
        raise RuntimeError(f"AtlasCloud portrait asset error {resp.status_code}: {text}")

    asset_id = str(data.get("id") or "").strip()
    ark_asset_id = str(data.get("ark_asset_id") or "").strip()
    status = str(data.get("status") or "").strip().lower()
    if status == "active" and ark_asset_id:
        asset_ref = f"asset://{ark_asset_id}"
        _SEEDANCE_ASSET_CACHE[image_url] = asset_ref
        return asset_ref
    if not asset_id:
        raise RuntimeError("AtlasCloud portrait asset request did not return an asset id")

    poll_url = f"{_ATLASCLOUD_CONSOLE_BASE_URL}/api/v1/sd/assets/{asset_id}"
    start_ts = time.time()
    deadline_ts = start_ts + float(IMAGE_POLL_TIMEOUT_SEC)
    while time.time() < deadline_ts:
        try:
            poll_resp = requests.get(poll_url, headers=headers, timeout=DEFAULT_HTTP_TIMEOUT_SEC)
        except Exception:
            time.sleep(2.0)
            continue

        try:
            poll_raw = poll_resp.json() or {}
        except Exception as e:
            raise RuntimeError(f"AtlasCloud portrait asset poll returned non-JSON response: {e}")

        poll_data = _unwrap_atlas_task_data(poll_raw)
        if poll_resp.status_code >= 400:
            text = _extract_error_text(poll_resp)
            raise RuntimeError(f"AtlasCloud portrait asset poll error {poll_resp.status_code}: {text}")

        poll_status = str(poll_data.get("status") or "").strip().lower()
        poll_ark_asset_id = str(poll_data.get("ark_asset_id") or "").strip()
        if poll_status == "active" and poll_ark_asset_id:
            asset_ref = f"asset://{poll_ark_asset_id}"
            _SEEDANCE_ASSET_CACHE[image_url] = asset_ref
            return asset_ref
        if poll_status == "failed":
            _raise_sedeo_task_error(
                poll_data,
                str(poll_raw.get("message") or poll_data.get("error_message") or "portrait asset preprocessing failed"),
            )
        time.sleep(2.0)

    raise RuntimeError("AtlasCloud portrait asset did not become active in time")


def _run_seedance_prediction(payload: Dict[str, Any]) -> Dict[str, Any]:
    request_id = str(uuid.uuid4())
    url = f"{_ATLASCLOUD_BASE_URL}/api/v1/model/prediction/{request_id}"
    headers = _build_headers()
    try:
        resp = requests.post(url, json=payload, headers=headers, timeout=60)
    except Exception as e:
        raise RuntimeError(f"AtlasCloud Seedance request failed: {e}")

    raw = _parse_atlas_json_response(resp, context="AtlasCloud Seedance request")

    data = _unwrap_atlas_task_data(raw)
    if resp.status_code >= 400:
        text = _extract_error_text(resp)
        raise RuntimeError(f"AtlasCloud Seedance error {resp.status_code}: {text}")

    status = str(data.get("status") or "").strip().lower()
    if status in {"completed", "succeeded"}:
        return data
    if status in {"failed", "timeout", "error"}:
        _raise_sedeo_task_error(data, str(raw.get("message") or ""))

    try:
        out = data.get("output") or data.get("outputs")
        if out:
            return data
    except Exception:
        pass

    pred_id = str(data.get("id") or request_id).strip() or request_id
    urls = data.get("urls") or {}
    result_url: Optional[str] = None
    if isinstance(urls, dict):
        ru = urls.get("result") or urls.get("prediction")
        if isinstance(ru, str) and ru.strip():
            result_url = ru.strip()

    model_name = str(payload.get("model") or "").split(":", 1)[0].strip().lower()
    try:
        base_poll_timeout_sec = int(os.getenv("ATLASCLOUD_VIDEO_POLL_TIMEOUT_SEC", "600"))
    except Exception:
        base_poll_timeout_sec = 600
    if base_poll_timeout_sec <= 0:
        base_poll_timeout_sec = 600
    poll_timeout_sec = base_poll_timeout_sec * VIDEO_POLL_TIMEOUT_MULTIPLIER
    try:
        delay_s = float(os.getenv("ATLASCLOUD_VIDEO_POLL_INTERVAL_SEC", "2.0"))
    except Exception:
        delay_s = 2.0
    if delay_s <= 0:
        delay_s = 2.0

    start_ts = time.time()
    deadline_ts = start_ts + float(poll_timeout_sec)
    attempt = 0
    while time.time() < deadline_ts:
        attempt += 1
        try:
            if result_url:
                poll_resp = requests.get(result_url, headers=headers, timeout=60)
            else:
                poll_resp = requests.get(
                    f"{_ATLASCLOUD_BASE_URL}/api/v1/model/prediction/{pred_id}",
                    headers=headers,
                    timeout=60,
                )
        except Exception:
            time.sleep(delay_s)
            continue

        poll_raw = _parse_atlas_json_response(poll_resp, context="AtlasCloud Seedance poll")

        poll_data = _unwrap_atlas_task_data(poll_raw)
        if poll_resp.status_code >= 400:
            text = _extract_error_text(poll_resp)
            raise RuntimeError(f"AtlasCloud Seedance poll error {poll_resp.status_code}: {text}")

        poll_status = str(poll_data.get("status") or "").strip().lower()
        if poll_status in {"completed", "succeeded"}:
            return poll_data
        if poll_status in {"failed", "timeout", "error"}:
            _raise_sedeo_task_error(poll_data, str(poll_raw.get("message") or ""))

        try:
            out = poll_data.get("output") or poll_data.get("outputs")
            if out:
                return poll_data
        except Exception:
            pass

        time.sleep(delay_s)

    elapsed = max(0.0, time.time() - start_ts)
    raise RuntimeError(
        f"AtlasCloud Seedance prediction did not complete in time (model={model_name or 'unknown'} elapsed={elapsed:.1f}s timeout={poll_timeout_sec}s attempts={attempt})"
    )


def _run_sedeo_task(payload: Dict[str, Any]) -> Dict[str, Any]:
    try:
        return _run_seedance_prediction(payload)
    except Exception as e:
        raise RuntimeError(str(e))


def _build_sedeo_payload(
    *,
    model_id: str,
    prompt: Optional[str] = None,
    init_image_path: Optional[str] = None,
    end_image_path: Optional[str] = None,
    extra_image_paths: Optional[List[str]] = None,
    reference_video_path: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    model_name = normalize_model_id(model_id).split(":", 1)[0].strip()
    requested_mode = _seedance_requested_mode(model_name)
    prompt_text = (prompt or "").strip()
    reference_images: List[str] = []

    if requested_mode == "text" or (
        not init_image_path and not end_image_path and not extra_image_paths and not reference_video_path
    ):
        concrete_model = _seedance_model_for_mode(model_name, "text")
        payload = {"model": concrete_model, "prompt": prompt_text}
        _apply_sedeo_options_to_payload(
            payload,
            model_name=concrete_model.lower(),
            options=options,
            is_text_only=True,
        )
        return payload

    use_reference_mode = requested_mode == "reference" or bool(extra_image_paths or reference_video_path)

    if requested_mode in {None, "image"} and init_image_path and not use_reference_mode:
        concrete_model = _seedance_model_for_mode(model_name, "image")
        payload = {
            "model": concrete_model,
            "image": _register_seedance_portrait_asset(init_image_path),
        }
        if end_image_path:
            payload["last_image"] = _register_seedance_portrait_asset(end_image_path)
        if prompt_text:
            payload["prompt"] = prompt_text
        _apply_sedeo_options_to_payload(
            payload,
            model_name=concrete_model.lower(),
            options=options,
            is_text_only=False,
        )
        return payload

    if init_image_path:
        reference_images.append(_register_seedance_portrait_asset(init_image_path))
    if end_image_path:
        reference_images.append(_register_seedance_portrait_asset(end_image_path))
    for ref_path in extra_image_paths or []:
        if not isinstance(ref_path, str) or not ref_path:
            continue
        reference_images.append(_register_seedance_portrait_asset(ref_path))

    concrete_model = _seedance_model_for_mode(model_name, "reference")
    payload = {"model": concrete_model}
    if reference_images:
        payload["reference_images"] = reference_images[:9]
    if reference_video_path:
        payload["reference_videos"] = [
            _encode_media_reference_for_sedeo(reference_video_path, default_mime="video/mp4")
        ]
    if prompt_text:
        payload["prompt"] = prompt_text
    if not payload.get("reference_images") and not payload.get("reference_videos"):
        raise RuntimeError("AtlasCloud Seedance reference-to-video requires reference images or reference videos")
    _apply_sedeo_options_to_payload(
        payload,
        model_name=concrete_model.lower(),
        options=options,
        is_text_only=False,
    )
    return payload


def _apply_video_options_to_payload(payload: Dict[str, Any], options: Optional[Dict[str, Any]]) -> None:
    """Apply generic video options, normalizing resolution/quality for AtlasCloud.

    AtlasCloud Wan 2.6 video models expect a 'resolution' field with values
    like '720P' or '1080P'. Our higher-level tools typically pass a
    quality-like option (e.g. {'quality': '720p'}). Here we:

    - Derive a canonical resolution from either options['resolution'] or
      options['quality'] when present.
    - Default to '720P' when a resolution hint is missing or unrecognized.
    - Avoid forwarding raw 'quality'/'resolution' keys so the payload
      only contains the normalized 'resolution' field.
    """

    if not isinstance(options, dict):
        return

    resolution_value = None
    try:
        raw = options.get("resolution") or options.get("quality")
        if isinstance(raw, str):
            v = raw.strip().upper()
            if v in {"720P", "720"}:
                resolution_value = "720P"
            elif v in {"1080P", "1080"}:
                resolution_value = "1080P"
    except Exception:
        resolution_value = None

    if not resolution_value:
        resolution_value = "720P"

    payload["resolution"] = resolution_value

    def _coerce_video_option_value(v: Any) -> Any:
        # Frontend step inputs may arrive as strings. Normalize common scalar
        # forms so AtlasCloud receives the expected JSON types.
        if isinstance(v, str):
            s = v.strip()
            low = s.lower()
            if low in {"true", "1", "yes", "y", "on"}:
                return True
            if low in {"false", "0", "no", "n", "off"}:
                return False
            # Keep colon-delimited values (e.g. 16:9) as strings.
            if ":" not in s:
                try:
                    if s and all(ch in "-0123456789" for ch in s):
                        return int(s)
                except Exception:
                    pass
                try:
                    if s and any(ch in s for ch in (".", "e", "E")):
                        return float(s)
                except Exception:
                    pass
            return v
        return v

    for k, v in options.items():
        if k in {
            "model",
            "prompt",
            "image",
            "images",
            "end_image",
            "last_image",
            "resolution",
            "quality",
        }:
            continue
        payload[k] = _coerce_video_option_value(v)

    # Model-specific normalization for required options that some AtlasCloud
    # video models do not default sensibly on their side.
    try:
        model_name = str(payload.get("model") or "").split(":", 1)[0].strip()
    except Exception:
        model_name = ""

    model_l = model_name.lower()

    # Normalize audio toggles across Kling variants. Different AtlasCloud
    # model families expose either `sound` or `generate_audio`.
    try:
        audio_val: Optional[bool] = None
        for ak in ("sound", "generate_audio"):
            if ak in payload:
                av = payload.get(ak)
                if isinstance(av, bool):
                    audio_val = av
                    break
                b = _coerce_video_option_value(av)
                if isinstance(b, bool):
                    audio_val = b
                    break

        is_kling_26_family = model_l in {
            "kwaivgi/kling-v2.6",
            "kwaivgi/kling-v2.6/text-to-video",
            "kwaivgi/kling-v2.6/image-to-video",
            "kwaivgi/kling-v2.6-standard/image-to-video",
            "kwaivgi/kling-v2.6-pro/text-to-video",
            "kwaivgi/kling-v2.6-pro/image-to-video",
        }

        # Some UI flows only submit changed advanced fields; when a Kling 2.6
        # sound toggle remains at its default "on" state, neither sound nor
        # generate_audio may be present in options. Preserve the expected model
        # default explicitly so AtlasCloud requests remain deterministic.
        if audio_val is None and is_kling_26_family:
            audio_val = True

        if isinstance(audio_val, bool):
            is_kling_26_legacy = model_l in {
                "kwaivgi/kling-v2.6",
                "kwaivgi/kling-v2.6/text-to-video",
                "kwaivgi/kling-v2.6/image-to-video",
                "kwaivgi/kling-v2.6-standard/image-to-video",
            }
            is_kling_26_pro = model_l in {
                "kwaivgi/kling-v2.6-pro/text-to-video",
                "kwaivgi/kling-v2.6-pro/image-to-video",
            }
            is_kling_pro = model_l in {
                "kwaivgi/kling-v2.6-pro/text-to-video",
                "kwaivgi/kling-v2.6-pro/image-to-video",
                "kwaivgi/kling-v3.0-pro/text-to-video",
                "kwaivgi/kling-v3.0-pro/image-to-video",
            }

            if is_kling_26_legacy:
                payload["generate_audio"] = audio_val
                # Keep `sound` in sync when present, and also set it so older
                # plans that only send sound remain effective.
                payload["sound"] = audio_val
            elif is_kling_pro:
                payload["sound"] = audio_val
                if is_kling_26_pro:
                    # Keep both aliases in sync for Kling 2.6 Pro variants,
                    # which appear with either key across API revisions.
                    payload["generate_audio"] = audio_val
    except Exception:
        pass

    # Kling v3.0 Pro video models expect a non-empty integer duration; when the
    # UI sends an empty string (e.g. ""), AtlasCloud returns:
    #   "duration value '""' is invalid"
    # Normalize duration for these models, defaulting to 5 seconds when
    # missing/invalid, and enforcing the allowed enum {5, 10}.
    if model_name in {
        "kwaivgi/kling-v3.0-pro/text-to-video",
        "kwaivgi/kling-v3.0-pro/image-to-video",
    }:
        dur_raw: Any = None
        try:
            if isinstance(options, dict):
                dur_raw = options.get("duration")
        except Exception:
            dur_raw = None

        dur_val: Optional[int] = None
        if isinstance(dur_raw, str):
            s = dur_raw.strip()
            if s:
                try:
                    dur_val = int(s)
                except Exception:
                    dur_val = None
        elif isinstance(dur_raw, (int, float)):
            try:
                dur_val = int(dur_raw)
            except Exception:
                dur_val = None

        if dur_val not in (5, 10):
            dur_val = 5

        payload["duration"] = dur_val


def generate_text_to_video_result(
    *,
    model_id: str,
    prompt: str,
    options: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Call an AtlasCloud text-to-video model and return {'bytes', 'url'}.

    Tries to download bytes first; falls back to returning the URL only.
    """
    model = _resolve_video_model_alias(model_id, mode="text")
    if not model:
        raise RuntimeError("AtlasCloud model_id is required for text-to-video")

    if _is_sedeo_model(model):
        pred = _run_sedeo_task(
            _build_sedeo_payload(
                model_id=model,
                prompt=prompt,
                options=options,
            )
        )
        url = _extract_first_video_output_url(pred)
        if not isinstance(url, str) or not url:
            raise RuntimeError("AtlasCloud Sedeo output did not contain a video URL")
        try:
            data = _download_image(url)
        except Exception:
            data = None
        return {"bytes": data, "url": url}

    payload: Dict[str, Any] = {"model": model, "prompt": prompt or ""}

    _apply_video_options_to_payload(payload, options)

    pred = _run_video_prediction(payload)
    url = _extract_first_video_output_url(pred)
    if not isinstance(url, str) or not url:
        raise RuntimeError("AtlasCloud output did not contain a video URL")

    try:
        data = _download_image(url)  # downloads binary; works for video as well
    except Exception:
        data = None

    return {"bytes": data, "url": url}


def generate_text_to_video(
    *,
    model_id: str,
    prompt: str,
    options: Optional[Dict[str, Any]] = None,
) -> bytes:
    """Compatibility wrapper returning raw video bytes or raising."""
    res = generate_text_to_video_result(model_id=model_id, prompt=prompt, options=options)
    data = res.get("bytes") if isinstance(res, dict) else None
    if data is not None:
        return data
    raise RuntimeError("AtlasCloud output did not contain downloadable video bytes")


def generate_image_to_video_result(
    *,
    model_id: str,
    init_image_path: str,
    end_image_path: Optional[str] = None,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
    extra_image_paths: Optional[List[str]] = None,
    reference_video_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Call an AtlasCloud image-conditioned video model and return {'bytes', 'url'}.
    """
    model = _resolve_video_model_alias(model_id, mode="image")
    if not model:
        raise RuntimeError("AtlasCloud model_id is required for image-to-video")

    if _is_sedeo_model(model):
        pred = _run_sedeo_task(
            _build_sedeo_payload(
                model_id=model,
                prompt=prompt,
                init_image_path=init_image_path,
                end_image_path=end_image_path,
                extra_image_paths=extra_image_paths,
                reference_video_path=reference_video_path,
                options=options,
            )
        )
        url = _extract_first_video_output_url(pred)
        if not isinstance(url, str) or not url:
            raise RuntimeError("AtlasCloud Sedeo output did not contain a video URL")
        try:
            data = _download_image(url)
        except Exception:
            data = None
        return {"bytes": data, "url": url}

    if not init_image_path:
        raise RuntimeError("init_image_path is required for AtlasCloud image-to-video")

    base_model = (model or "").split(":", 1)[0].strip().lower()

    end_frame_models_use_last_image = {
        "bytedance/seedance-v1.5-pro/image-to-video",
        "google/veo3.1/image-to-video",
        "google/veo3.1-fast/image-to-video",
    }
    end_frame_key = "last_image" if base_model in end_frame_models_use_last_image else "end_image"

    raw_base64_frame_models = {
        "kwaivgi/kling-v2.6/image-to-video",
        "kwaivgi/kling-v2.6-pro/image-to-video",
        "kwaivgi/kling-v2.6-standard/image-to-video",
        "kwaivgi/kling-v3.0-pro/image-to-video",
    }

    image_val = _encode_image_to_data_url(init_image_path)
    if base_model in raw_base64_frame_models:
        # Some Kling image-to-video variants validate `image` as a base64-encoded file.
        # Strip the prefix to keep only the base64 payload when we are sending
        # an inline data URL. URLs are passed through as-is.
        if isinstance(image_val, str) and image_val.startswith("data:") and "," in image_val:
            image_val = image_val.split(",", 1)[1]

    payload: Dict[str, Any] = {
        "model": model,
        "prompt": prompt or "",
        "image": image_val,
    }

    # Some AtlasCloud models support an explicit last/end frame. When an
    # end_image_path is provided, include it in the payload so the model
    # receives both start and end frames.
    if end_image_path:
        try:
            end_val = _encode_image_to_data_url(end_image_path)

            # Some Kling image-to-video variants validate the end frame as a
            # base64-encoded file. Our helper returns a data URL
            # ("data:image/...;base64,<b64>"), which causes the provider to
            # reject it with "File is not in a valid base64 format". For this
            # specific model, strip the data URL prefix so AtlasCloud receives
            # a plain base64 string, while preserving the data URL behavior for
            # all other models.
            if base_model in raw_base64_frame_models:
                # Normalize to a raw base64 string:
                #   - data:  -> strip prefix
                if isinstance(end_val, str) and end_val.startswith("data:") and "," in end_val:
                    end_val = end_val.split(",", 1)[1]

            payload[end_frame_key] = end_val
        except Exception as e:  # pragma: no cover - defensive
            raise RuntimeError(f"Failed to encode end_image for AtlasCloud: {e}")

    _apply_video_options_to_payload(payload, options)

    base64_retry_models = {
        *raw_base64_frame_models,
        "bytedance/seedance-v1.5-pro/image-to-video",
        "google/veo3.1/image-to-video",
        "google/veo3.1-fast/image-to-video",
    }

    if base_model in base64_retry_models:
        def _fmt(v: Any) -> str:
            if not isinstance(v, str) or not v:
                return "missing"
            if v.startswith("http://") or v.startswith("https://"):
                return "url"
            if v.startswith("data:"):
                return "data_url"
            return "base64"

        logger.info(
            "AtlasCloud i2v frame formats: model=%s image=%s end=%s",
            base_model,
            _fmt(payload.get("image")),
            _fmt(payload.get(end_frame_key)),
        )

    try:
        pred = _run_video_prediction(payload)
    except RuntimeError as e:
        msg = str(e)
        msg_lower = msg.lower()
        if base_model in base64_retry_models and "valid base64" in msg_lower:
            logger.warning(
                "AtlasCloud i2v rejected frame inputs as base64; retrying once with URL frames downloaded and encoded as raw base64"
            )
            retry_payload = dict(payload)
            for fld in ("image", end_frame_key):
                v = retry_payload.get(fld)
                if not isinstance(v, str) or not v:
                    continue
                if v.startswith("data:") and "," in v:
                    retry_payload[fld] = v.split(",", 1)[1]
                elif v.startswith("http://") or v.startswith("https://"):
                    raw = _download_image(v)
                    retry_payload[fld] = base64.b64encode(raw).decode("ascii")
            pred = _run_video_prediction(retry_payload)
        else:
            raise
    url = _extract_first_video_output_url(pred)
    if not isinstance(url, str) or not url:
        raise RuntimeError("AtlasCloud output did not contain a video URL")

    try:
        data = _download_image(url)
    except Exception:
        data = None

    return {"bytes": data, "url": url}


def generate_image_to_video(
    *,
    model_id: str,
    init_image_path: str,
    end_image_path: Optional[str] = None,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
    extra_image_paths: Optional[List[str]] = None,
    reference_video_path: Optional[str] = None,
) -> bytes:
    """Compatibility wrapper returning raw video bytes or raising."""
    res = generate_image_to_video_result(
        model_id=model_id,
        init_image_path=init_image_path,
        end_image_path=end_image_path,
        prompt=prompt,
        options=options,
        extra_image_paths=extra_image_paths,
        reference_video_path=reference_video_path,
    )
    data = res.get("bytes") if isinstance(res, dict) else None
    if data is not None:
        return data
    raise RuntimeError("AtlasCloud output did not contain downloadable video bytes")