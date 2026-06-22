from __future__ import annotations

from typing import Any, Callable, Dict, List, Optional
import os
import io
import base64
import requests
import logging
import time
import tempfile

logger = logging.getLogger(__name__)

# Models that require inverted masks (black = inpaint, white = preserve)
# Our masks are: white = selected object, black = background
# These models need the opposite: black = area to inpaint, white = area to preserve
_INVERT_MASK_MODELS = {"ideogram-ai/ideogram-v2", 
                        "ideogram-ai/ideogram-v3", 
                        "ideogram-ai/ideogram-v3-quality", 
                        "ideogram-ai/ideogram-v3-turbo", 
                        "ideogram-ai/ideogram-v3-balanced"}


def _invert_mask_image(mask_path: str) -> str:
    """Invert a mask image (swap black and white) and return path to inverted mask.
    
    Some models like Ideogram expect: black = inpaint area, white = preserve.
    Our masks have: white = selected object, black = background.
    """
    try:
        from PIL import Image, ImageOps
        img = Image.open(mask_path).convert("L")  # Convert to grayscale
        inverted = ImageOps.invert(img)
        # Save to temp file
        fd, temp_path = tempfile.mkstemp(suffix=".png")
        os.close(fd)
        inverted.save(temp_path)
        logger.info(f"[_invert_mask_image] Inverted mask saved to {temp_path}")
        return temp_path
    except Exception as e:
        logger.warning(f"[_invert_mask_image] Failed to invert mask: {e}, using original")
        return mask_path

# Replicate client
try:
    import replicate  # type: ignore
except Exception as e:  # pragma: no cover
    replicate = None


def _require_token() -> str:
    token = (os.getenv("REPLICATE_API_TOKEN", "") or "").strip()
    if not token:
        raise RuntimeError("REPLICATE_API_TOKEN not set in environment")
    return token


_MODEL_ID_ALIASES: Dict[str, str] = {
    # ControlNet Tile variant moved under fermatresearch
    "batouresearch/high-resolution-controlnet-tile": "fermatresearch/high-resolution-controlnet-tile",
}


def _normalize_model_id(mid: str) -> str:
    try:
        ref = (mid or "").strip()
        return _MODEL_ID_ALIASES.get(ref, ref)
    except Exception:
        return mid


_MODEL_VERSION_OVERRIDES: Dict[str, str] = {
    # Some models lack a default (latest) version; specify a stable version explicitly
}


def _fetch_latest_version_id(slug: str) -> Optional[str]:
    try:
        token = _require_token()
        url = f"https://api.replicate.com/v1/models/{slug}/versions"
        headers = {
            "Authorization": f"Token {token}",
            "Accept": "application/json",
        }
        r = requests.get(url, headers=headers, timeout=12)
        if r.ok:
            data = r.json()
            arr = (data or {}).get("results") or []
            if isinstance(arr, list) and len(arr) > 0:
                vid = arr[0].get("id")
                if isinstance(vid, str) and vid:
                    return vid
        else:
            logger.warning(f"[_fetch_latest_version_id] GET {url} -> {r.status_code}: {r.text[:200]}")
    except Exception as e:
        logger.warning(f"[_fetch_latest_version_id] failed for {slug}: {e}")
    return None


_SCHEMA_CACHE: Dict[str, Dict[str, Any]] = {}


def _get_model_schema(model_ref: str) -> Optional[Dict[str, Any]]:
    try:
        if model_ref in _SCHEMA_CACHE:
            return _SCHEMA_CACHE.get(model_ref)
        token = _require_token()
        slug = (model_ref or "").split(":")[0]
        ver = None
        if ":" in (model_ref or ""):
            ver = (model_ref or "").split(":", 1)[1]
        else:
            ver = _fetch_latest_version_id(slug)
        if not ver:
            # Fallback: some models disable versions listing; use latest_version from model meta
            try:
                url_model = f"https://api.replicate.com/v1/models/{slug}"
                headers = {"Authorization": f"Token {token}", "Accept": "application/json"}
                r0 = requests.get(url_model, headers=headers, timeout=12)
                if r0.ok:
                    meta = r0.json() or {}
                    latest = (meta.get("latest_version") or {}) if isinstance(meta, dict) else {}
                    vid = latest.get("id") if isinstance(latest, dict) else None
                    if isinstance(vid, str) and vid:
                        ver = vid
                else:
                    logger.warning(f"[_get_model_schema] GET {url_model} -> {r0.status_code}: {r0.text[:200]}")
            except Exception:
                ver = None
        if not ver:
            return None
        url = f"https://api.replicate.com/v1/models/{slug}/versions/{ver}"
        headers = {"Authorization": f"Token {token}", "Accept": "application/json"}
        r = requests.get(url, headers=headers, timeout=12)
        if not r.ok:
            return None
        data = r.json() or {}
        schema = data.get("openapi_schema") or data.get("schema")
        if isinstance(schema, dict):
            _SCHEMA_CACHE[model_ref] = schema
            return schema
    except Exception:
        return None
    return None


def _find_input_props(schema: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    try:
        queue: List[Any] = [schema]
        while queue:
            cur = queue.pop(0)
            if isinstance(cur, dict):
                props = cur.get("properties")
                if isinstance(props, dict) and any(
                    k in props
                    for k in (
                        "prompt",
                        "image",
                        "input_image",
                        "images",
                        "mask",
                        "first_frame_image",
                        "start_image",
                        # Also recognize pure video-input models (e.g., TikTok short
                        # captions) whose input schema may only expose a video
                        # field plus styling parameters. Treat those as the
                        # primary input properties so advanced params can be
                        # derived from the same dict.
                        "video",
                        "input_video",
                        "video_file_input",
                        "video_file",
                        "video_input",
                        "clip",
                        "input_clip",
                    )
                ):
                    return props
                for v in cur.values():
                    if isinstance(v, (dict, list)):
                        queue.append(v)
            elif isinstance(cur, list):
                for v in cur:
                    if isinstance(v, (dict, list)):
                        queue.append(v)
    except Exception:
        return None
    return None


def get_model_advanced_input_params(model_id: str) -> List[Dict[str, Any]]:
    """Return non-image, non-prompt input fields for a Replicate model.

    This inspects the model's OpenAPI schema and returns a lightweight
    description of input fields that are *not* prompt or image/mask
    inputs, so the UI can expose them as "advanced" controls.

    The returned list items look like:
        {"key": "guidance_scale", "type": "number", "default": 3.5, ...}
    """
    try:
        model_ref = _normalize_model_id(model_id)
    except Exception:
        model_ref = (model_id or "").strip()

    try:
        schema = _get_model_schema(model_ref)
        if not isinstance(schema, dict):
            return []
        props = _find_input_props(schema) or {}
        if not isinstance(props, dict):
            return []

        reserved: set[str] = {
            # Prompt / text-like inputs
            "prompt",
            "instruction",
            "text",
            "caption",
            "description",
            # Primary image / reference image inputs
            "image",
            "input_image",
            "prompt_image",
            "image_prompt",
            "init_image",
            "source_image",
            "images",
            "init_images",
            "image_input",
            "first_frame_image",
            "input_reference",
            # Mask inputs for inpaint
            "mask",
            "mask_image",
            "inpainting_mask",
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

            # Basic human-readable description
            desc = prop.get("description") or prop.get("title")
            if isinstance(desc, str) and desc.strip():
                meta["description"] = desc.strip()

            # Best-effort type inference
            p_type = prop.get("type")
            p_type_str: Optional[str] = None
            if isinstance(p_type, str):
                p_type_str = p_type
            elif isinstance(p_type, list):
                for cand in ("integer", "number", "boolean", "string", "array", "object"):
                    if cand in p_type:
                        p_type_str = cand
                        break
            # Fallback: infer from enums or defaults when type missing
            if not p_type_str and isinstance(prop.get("enum"), list):
                # Prefer string enum when all values are strings, otherwise leave undefined
                vals = prop.get("enum") or []
                if all(isinstance(v, str) for v in vals):
                    p_type_str = "string"
            if p_type_str:
                meta["type"] = p_type_str

            # Enumerated values when present
            enum_vals = prop.get("enum")
            if isinstance(enum_vals, list) and enum_vals:
                meta["enum"] = enum_vals

            # Common numeric hints
            for fld in ("default", "minimum", "maximum"):
                if fld in prop:
                    meta[fld] = prop[fld]

            advanced.append(meta)

        # Deterministic order for stable UI
        advanced.sort(key=lambda x: str(x.get("key") or ""))
        return advanced
    except Exception:
        logger.exception("[replicate] get_model_advanced_input_params failed for %s", model_id)
        return []


def _coerce_option_value_for_prop(prop: Dict[str, Any], value: Any) -> Any:
    """Best-effort coercion of an option value based on the property's schema.

    This is primarily used for advanced parameters coming from the UI, which are
    often strings, so we convert them into booleans/numbers when the schema
    indicates those types. When coercion fails, the original value is returned.
    """
    try:
        if not isinstance(prop, dict):
            return value
        # Only coerce strings; leave already-typed values as-is.
        if not isinstance(value, str):
            return value

        v = value.strip()
        if v == "":
            return value

        p_type = prop.get("type")
        p_type_str: Optional[str] = None
        if isinstance(p_type, str):
            p_type_str = p_type
        elif isinstance(p_type, list):
            for cand in ("integer", "number", "boolean", "string", "array", "object"):
                if cand in p_type:
                    p_type_str = cand
                    break

        enum_vals = prop.get("enum") if isinstance(prop.get("enum"), list) else None
        enum_sample = enum_vals[0] if enum_vals else None

        # Booleans
        if p_type_str == "boolean" or isinstance(enum_sample, bool):
            lower = v.lower()
            if lower in {"true", "1", "yes", "y", "on"}:
                return True
            if lower in {"false", "0", "no", "n", "off"}:
                return False
            return value

        # Integers
        if p_type_str == "integer" or isinstance(enum_sample, int):
            try:
                return int(float(v))
            except Exception:
                return value

        # Numbers (floats)
        if p_type_str == "number" or isinstance(enum_sample, float):
            try:
                return float(v)
            except Exception:
                return value

        # Simple array support: comma-separated values when schema says array
        if p_type_str == "array":
            items = [s.strip() for s in v.split(",") if s.strip()]
            return items or value

        # Default: leave as string
        return value
    except Exception:
        return value


def _is_array_type(prop: Any) -> bool:
    try:
        if not isinstance(prop, dict):
            return False
        t = prop.get("type")
        if t == "array":
            return True
        if isinstance(t, list) and "array" in t:
            return True
        for alt in ("oneOf", "anyOf", "allOf"):
            arr = prop.get(alt)
            if isinstance(arr, list):
                for it in arr:
                    if isinstance(it, dict) and it.get("type") == "array":
                        return True
    except Exception:
        return False
    return False


def _select_image_field(props: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    candidates = [
        "image",
        "input_image",
        "prompt_image",
        "image_prompt",
        "init_image",
        "source_image",
        "input_images",
        "images",
        "init_images",
        "image_input",
        "first_frame_image",
        "input_reference",
        "start_image",
    ]
    for k in candidates:
        if k in props:
            return {"name": k, "is_array": _is_array_type(props.get(k))}
    return None


def _select_audio_field(props: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    candidates = [
        "audio",
        "input_audio",
        "audio_file",
        "audio_input",
        "voice",
        "voice_audio",
        "audio_track",
    ]
    for name in candidates:
        spec = props.get(name)
        if isinstance(spec, dict):
            return {"name": name, **spec}
    for name, spec in props.items():
        if not isinstance(spec, dict):
            continue
        t = str(spec.get("type") or "").lower()
        fmt = str(spec.get("format") or "").lower()
        if t in {"string", "file"} and ("audio" in fmt or "wav" in fmt or "mp3" in fmt):
            return {"name": name, **spec}
    return None


def _normalize_structured_output(value: Any) -> Any:
    try:
        if value is None or isinstance(value, (str, int, float, bool)):
            return value
        if isinstance(value, dict):
            return {k: _normalize_structured_output(v) for k, v in value.items()}
        if isinstance(value, (list, tuple)):
            return [_normalize_structured_output(v) for v in value]
        model_dump = getattr(value, "model_dump", None)
        if callable(model_dump):
            return _normalize_structured_output(model_dump())
        dict_fn = getattr(value, "dict", None)
        if callable(dict_fn):
            return _normalize_structured_output(dict_fn())
        raw_dict = getattr(value, "__dict__", None)
        if isinstance(raw_dict, dict) and raw_dict:
            return {
                k: _normalize_structured_output(v)
                for k, v in raw_dict.items()
                if not str(k).startswith("_")
            }
        if hasattr(value, "__iter__") and not isinstance(value, (bytes, bytearray)):
            try:
                return [_normalize_structured_output(v) for v in list(value)]
            except Exception:
                pass
    except Exception:
        return value
    return value


def _select_video_field(props: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    candidates = [
        # Common video field names across Replicate video models
        "video_file_input",
        "video",
        "input_video",
        "video_file",
        "video_input",
        "clip",
        "input_clip",
        # Extra fallbacks sometimes seen in community models
        "input",
        "input_file",
        "movie",
    ]
    for name in candidates:
        spec = props.get(name)
        if isinstance(spec, dict):
            return {"name": name, **spec}
    # Fallback: pick the first file or video-like field from the schema
    for name, spec in props.items():
        if not isinstance(spec, dict):
            continue
        t = str(spec.get("type") or "").lower()
        fmt = str(spec.get("format") or "").lower()
        if t in {"string", "file"} and ("video" in fmt or "mp4" in fmt or "mov" in fmt):
            return {"name": name, **spec}
    return None


def _select_mask_field(props: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    candidates = [
        "mask",
        "mask_image",
        "inpainting_mask",
        "masks",
        "mask_images",
    ]
    for k in candidates:
        if k in props:
            return {"name": k, "is_array": _is_array_type(props.get(k))}
    return None

def _download_first_image(output: Any) -> Optional[bytes]:
    """Best-effort extraction of an image bytes payload from Replicate outputs.

    Most image models return either:
      - a single URL string
      - a list of URL strings
      - a list of binary-like objects
    """
    try:
        logger.info(f"[_download_first_image] Received output type: {type(output)}, repr: {repr(output)[:300]}")
        def _try_fetch(url: str) -> Optional[bytes]:
            if not isinstance(url, str):
                return None
            if not (url.startswith("http://") or url.startswith("https://")):
                return None
            # Retry a few times to handle transient DNS/transport hiccups
            last_err: Optional[Exception] = None
            proxy_keys = [
                "HTTP_PROXY",
                "HTTPS_PROXY",
                "ALL_PROXY",
                "NO_PROXY",
                "http_proxy",
                "https_proxy",
                "all_proxy",
                "no_proxy",
            ]
            saved_env = {k: os.environ.get(k) for k in proxy_keys}
            for attempt in range(5):
                try:
                    logger.info(f"[_try_fetch] Downloading image from: {url} (attempt {attempt+1}/5)")
                    # Temporarily clear proxy env vars to avoid resolution issues
                    try:
                        for k in proxy_keys:
                            if os.environ.get(k) is not None:
                                os.environ.pop(k, None)
                    except Exception:
                        pass
                    r = requests.get(url, timeout=60)
                    r.raise_for_status()
                    logger.info(f"[_try_fetch] Successfully downloaded {len(r.content)} bytes")
                    return r.content
                except Exception as e:
                    last_err = e
                    logger.error(f"[_try_fetch] Failed to download from {url} on attempt {attempt+1}: {e}")
                    if attempt < 4:
                        try:
                            time.sleep(0.6 * (attempt + 1))
                        except Exception:
                            pass
                        continue
                finally:
                    # Restore proxy env
                    try:
                        for k, v in saved_env.items():
                            if v is None:
                                if k in os.environ:
                                    os.environ.pop(k, None)
                            else:
                                os.environ[k] = v
                    except Exception:
                        pass
            logger.error(f"[_try_fetch] Exhausted retries for {url}: {last_err}")
            return None

        def _try_b64(s: str) -> Optional[bytes]:
            if not isinstance(s, str):
                return None
            try:
                # data URL: data:image/png;base64,XXXX
                if s.startswith("data:image/") and "," in s:
                    b64p = s.split(",", 1)[1]
                    return base64.b64decode(b64p)
                # heuristic: long base64-like string
                if len(s) > 200 and all(c.isalnum() or c in "+/=_-" for c in s):
                    return base64.b64decode(s)
            except Exception:
                return None
            return None

        if isinstance(output, (bytes, bytearray)):
            return bytes(output)
        if isinstance(output, str):
            got = _try_fetch(output)
            if got:
                return got
            got = _try_b64(output)
            if got:
                return got
        
        # Handle objects with a url attribute (FileOutput, etc.)
        try:
            url_attr = getattr(output, "url", None)
            if isinstance(url_attr, str):
                got = _try_fetch(url_attr)
                if got:
                    return got
        except Exception as ex:
            logger.warning(f"[_download_first_image] Failed to get url attribute: {ex}")
        
        # Try string representation if object isn't a primitive type
        try:
            if not isinstance(output, (str, bytes, bytearray, list, tuple, dict)):
                str_repr = str(output)
                if str_repr.startswith("http://") or str_repr.startswith("https://"):
                    got = _try_fetch(str_repr)
                    if got:
                        return got
        except Exception as ex:
            logger.warning(f"[_download_first_image] Failed to use string representation: {ex}")
        
        # Handle iterators by consuming them
        try:
            if hasattr(output, '__iter__') and not isinstance(output, (str, bytes, bytearray, dict)):
                output = list(output)
        except Exception:
            pass

        if isinstance(output, (list, tuple)):
            for el in output:
                if isinstance(el, (bytes, bytearray)):
                    return bytes(el)
                if isinstance(el, str):
                    got = _try_fetch(el)
                    if got:
                        return got
                    got = _try_b64(el)
                    if got:
                        return got
                if isinstance(el, dict):
                    for key in ("image", "url", "uri"):
                        v = el.get(key)
                        if isinstance(v, str):
                            got = _try_fetch(v)
                            if got:
                                return got
                            got = _try_b64(v)
                            if got:
                                return got
                        if isinstance(v, (list, tuple)):
                            for sv in v:
                                if isinstance(sv, str):
                                    got = _try_fetch(sv)
                                    if got:
                                        return got
                                    got = _try_b64(sv)
                                    if got:
                                        return got
                else:
                    # handle objects with a `url` attribute
                    try:
                        url_attr = getattr(el, "url", None)
                        if isinstance(url_attr, str):
                            got = _try_fetch(url_attr)
                            if got:
                                return got
                    except Exception:
                        pass

        if isinstance(output, dict):
            for key in ("image", "images", "output", "outputs", "result", "data", "url", "uri"):
                v = output.get(key)
                if isinstance(v, (bytes, bytearray)):
                    return bytes(v)
                if isinstance(v, str):
                    got = _try_fetch(v)
                    if got:
                        return got
                    got = _try_b64(v)
                    if got:
                        return got
                if isinstance(v, (list, tuple)):
                    for sv in v:
                        if isinstance(sv, (bytes, bytearray)):
                            return bytes(sv)
                        if isinstance(sv, str):
                            got = _try_fetch(sv)
                            if got:
                                return got
                            got = _try_b64(sv)
                            if got:
                                return got
                        if isinstance(sv, dict):
                            for sk in ("image", "url", "uri"):
                                svv = sv.get(sk)
                                if isinstance(svv, str):
                                    got = _try_fetch(svv)
                                    if got:
                                        return got
                                    got = _try_b64(svv)
                                    if got:
                                        return got
    except Exception:
        pass
    return None


def _replicate_run_with_retries(
    model_ref: str,
    inputs: Dict[str, Any],
    should_cancel: Optional[Callable[[], bool]] = None,
):
    try:
        proxy_keys = [
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
            "NO_PROXY",
            "http_proxy",
            "https_proxy",
            "all_proxy",
            "no_proxy",
        ]
        saved_env = {k: os.environ.get(k) for k in proxy_keys}
        for k in proxy_keys:
            if os.environ.get(k) is not None:
                try:
                    os.environ.pop(k, None)
                except Exception:
                    pass
        last_exc: Optional[Exception] = None
        # Debug logging of inputs (excluding large binary content)
        try:
            preview: Dict[str, Any] = {}
            for k, v in inputs.items():
                if isinstance(v, (str, int, float, bool, type(None))):
                    preview[k] = v
                elif isinstance(v, (list, tuple)):
                    preview[k] = [type(x).__name__ for x in v]
                else:
                    preview[k] = type(v).__name__
            print("[replicate] run model= ", model_ref, "inputs_preview= ", preview)
        except Exception:
            pass
        # Allow a few more attempts to handle provider-side interruptions (e.g., code: PA)
        for attempt in range(5):
            try:
                if should_cancel is not None:
                    client_cls = getattr(replicate, "Client", None)
                    if client_cls is not None:
                        client = client_cls(api_token=_require_token())
                        if ":" in model_ref:
                            version = model_ref.split(":", 1)[1]
                            prediction = client.predictions.create(version=version, input=inputs)
                        else:
                            prediction = client.predictions.create(model=model_ref, input=inputs)
                        poll_interval = float(getattr(client, "poll_interval", 0.8) or 0.8)
                        while prediction.status not in ["succeeded", "failed", "canceled"]:
                            if should_cancel():
                                try:
                                    prediction.cancel()
                                except Exception:
                                    pass
                                raise RuntimeError("Execution cancelled")
                            time.sleep(poll_interval)
                            prediction.reload()
                        if prediction.status == "canceled":
                            raise RuntimeError("Execution cancelled")
                        if prediction.status == "failed":
                            raise RuntimeError(
                                str(prediction.error or prediction.logs or "Replicate prediction failed")
                            )
                        return prediction.output
                return replicate.run(model_ref, input=inputs)  # type: ignore
            except Exception as e:
                last_exc = e
                msg = str(e).lower()
                if "execution cancelled" in msg:
                    raise
                # Transient buckets: network/transient transport issues
                transient = (
                    ("no address associated" in msg)
                    or ("temporary failure" in msg)
                    or ("name resolution" in msg)
                    or ("connecterror" in msg)
                    or ("connecttimeout" in msg)
                    or ("failed to establish" in msg)
                    or ("connection reset" in msg)
                    or ("read timed out" in msg)
                    or ("handshake" in msg)
                    or ("timed out" in msg)
                    or ("ssl" in msg)
                    or ("internal server error" in msg)
                    or ("server error" in msg)
                )
                # Provider-side transient interruption (Replicate sometimes returns code: PA)
                provider_interrupted = (
                    ("prediction interrupted" in msg)
                    or ("please retry" in msg)
                    or ("code: pa" in msg)
                    or ("director:" in msg)
                    or ("unexpected error handling prediction" in msg)
                    or ("e9243" in msg)
                )
                if (transient or provider_interrupted) and attempt < 4:
                    # Exponential-ish backoff
                    time.sleep(0.6 * (attempt + 1))
                    continue
                raise
        if last_exc is not None:
            raise last_exc
    finally:
        try:
            for k, v in saved_env.items():
                if v is None:
                    if k in os.environ:
                        os.environ.pop(k, None)
                else:
                    os.environ[k] = v
        except Exception:
            pass


def _download_image_outputs(output: Any, limit: Optional[int] = None) -> List[bytes]:
    out: List[bytes] = []
    try:
        queue: List[Any] = []
        if isinstance(output, dict):
            for key in ("images", "outputs", "output", "result", "data"):
                value = output.get(key)
                if isinstance(value, (list, tuple)):
                    queue.extend(list(value))
                    break
            if not queue:
                queue.append(output)
        elif isinstance(output, (list, tuple)):
            queue.extend(list(output))
        elif hasattr(output, "__iter__") and not isinstance(output, (str, bytes, bytearray, dict)):
            try:
                queue.extend(list(output))
            except Exception:
                queue.append(output)
        else:
            queue.append(output)

        for item in queue:
            data = _download_first_image(item)
            if data:
                out.append(data)
                if isinstance(limit, int) and limit > 0 and len(out) >= limit:
                    return out

        if out:
            return out

        data = _download_first_image(output)
        if data:
            out.append(data)
    except Exception:
        return out
    return out


def _extract_first_image_url(output: Any) -> Optional[str]:
    try:
        # Common cases: single URL string or list of URL strings
        if isinstance(output, str) and (output.startswith("http://") or output.startswith("https://")):
            return output
        # Objects with .url attribute
        try:
            url_attr = getattr(output, "url", None)
            if isinstance(url_attr, str) and (url_attr.startswith("http://") or url_attr.startswith("https://")):
                return url_attr
        except Exception:
            pass
        # Iterables
        if hasattr(output, "__iter__") and not isinstance(output, (str, bytes, bytearray, dict)):
            try:
                arr = list(output)
            except Exception:
                arr = []
            for el in arr:
                if isinstance(el, str) and (el.startswith("http://") or el.startswith("https://")):
                    return el
                if isinstance(el, dict):
                    for k in ("url", "uri", "image"):
                        v = el.get(k)
                        if isinstance(v, str) and (v.startswith("http://") or v.startswith("https://")):
                            return v
        if isinstance(output, list):
            for el in output:
                if isinstance(el, str) and (el.startswith("http://") or el.startswith("https://")):
                    return el
                if isinstance(el, dict):
                    for k in ("url", "uri", "image"):
                        v = el.get(k)
                        if isinstance(v, str) and (v.startswith("http://") or v.startswith("https://")):
                            return v
        if isinstance(output, dict):
            for k in ("image", "images", "output", "outputs", "result", "data", "url", "uri"):
                v = output.get(k)
                if isinstance(v, str) and (v.startswith("http://") or v.startswith("https://")):
                    return v
                if isinstance(v, list):
                    for sv in v:
                        if isinstance(sv, str) and (sv.startswith("http://") or sv.startswith("https://")):
                            return sv
                        if isinstance(sv, dict):
                            for sk in ("url", "uri", "image"):
                                svv = sv.get(sk)
                                if isinstance(svv, str) and (svv.startswith("http://") or svv.startswith("https://")):
                                    return svv
    except Exception:
        pass
    return None


def generate_inpaint_result(
    *,
    model_id: str,
    image_path: str,
    mask_paths: Optional[List[str]] = None,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Run Replicate inpaint and return {'bytes': Optional[bytes], 'url': Optional[str]}.

    Prefers downloading bytes. If download fails (e.g., DNS), returns a URL fallback.
    """
    if replicate is None:
        raise RuntimeError("replicate package not installed in worker")
    _require_token()

    inputs: Dict[str, Any] = {}
    img_f = open(image_path, "rb")
    mask_f = None
    extra_files: List[Any] = []
    try:
        reserved = {"image", "input_image", "prompt_image", "mask", "mask_image", "inpainting_mask", "prompt", "instruction", "init_image", "source_image", "images", "init_images", "image_input"}
        model_ref = _normalize_model_id(model_id)
        schema = _get_model_schema(model_ref)
        props = _find_input_props(schema) if schema else None

        # Prompt/instruction mapping
        if prompt:
            if props:
                if "prompt" in props:
                    inputs["prompt"] = prompt
                elif "instruction" in props:
                    inputs["instruction"] = prompt
                else:
                    inputs["prompt"] = prompt
            else:
                inputs["prompt"] = prompt
                inputs["instruction"] = prompt

        # Options: filter to schema when available to avoid 422 from unknown keys
        if isinstance(options, dict):
            if props:
                for k, v in options.items():
                    if k in props and k not in reserved:
                        coerced = _coerce_option_value_for_prop(props.get(k) or {}, v)
                        inputs[k] = coerced
            else:
                for k, v in options.items():
                    if k not in reserved:
                        inputs[k] = v

        # Image mapping (schema-driven when possible)
        if props:
            img_spec = _select_image_field(props)
            if img_spec and isinstance(img_spec, dict):
                name = img_spec.get("name")
                is_array = bool(img_spec.get("is_array"))
                if name:
                    if is_array:
                        inputs[name] = [img_f]
                    else:
                        inputs[name] = img_f
            else:
                # fallback: provide multiple common aliases
                inputs["image"] = img_f
                inputs["input_image"] = img_f
                inputs["prompt_image"] = img_f
                try:
                    f1 = open(image_path, "rb")
                    inputs["init_image"] = f1
                    extra_files.append(f1)
                except Exception:
                    pass
                try:
                    f2 = open(image_path, "rb")
                    inputs["source_image"] = f2
                    extra_files.append(f2)
                except Exception:
                    pass
        else:
            # No schema -> best-effort aliases
            inputs["image"] = img_f
            inputs["input_image"] = img_f
            inputs["prompt_image"] = img_f
            try:
                f1 = open(image_path, "rb")
                inputs["init_image"] = f1
                extra_files.append(f1)
            except Exception:
                pass
            try:
                f2 = open(image_path, "rb")
                inputs["source_image"] = f2
                extra_files.append(f2)
            except Exception:
                pass
            # Heuristic for models like nano-banana/seedream which support multi-image arrays
            try:
                f3 = open(image_path, "rb")
                inputs["images"] = [f3]
                extra_files.append(f3)
            except Exception:
                pass

        # Mask mapping (schema-driven when possible)
        if mask_paths:
            # Check if this model needs inverted masks (black=inpaint, white=preserve)
            # Our masks are: white=selected, black=background
            # Ideogram needs: black=inpaint area, white=preserve area
            base_model = model_ref.split(":")[0].strip()
            needs_invert = base_model in _INVERT_MASK_MODELS
            if needs_invert:
                logger.info(f"[generate_inpaint] Inverting masks for {model_ref}")
                mask_paths = [_invert_mask_image(m) for m in mask_paths]
            
            if props:
                mask_spec = _select_mask_field(props)
                if mask_spec and isinstance(mask_spec, dict):
                    mname = mask_spec.get("name")
                    mis_array = bool(mask_spec.get("is_array"))
                    if mname:
                        if mis_array:
                            mfiles: List[Any] = []
                            for m in (mask_paths or [])[:8]:
                                try:
                                    mf = open(m, "rb")
                                    mfiles.append(mf)
                                    extra_files.append(mf)
                                except Exception:
                                    pass
                            if mfiles:
                                inputs[mname] = mfiles
                        else:
                            try:
                                m0 = mask_paths[0]
                                mask_f = open(m0, "rb")
                                inputs[mname] = mask_f
                            except Exception:
                                mask_f = None
                else:
                    try:
                        m0 = mask_paths[0]
                        mask_f = open(m0, "rb")
                        inputs["mask"] = mask_f
                        inputs["mask_image"] = mask_f
                        inputs["inpainting_mask"] = mask_f
                    except Exception:
                        mask_f = None
            else:
                try:
                    m0 = mask_paths[0]
                    mask_f = open(m0, "rb")
                    inputs["mask"] = mask_f
                    inputs["mask_image"] = mask_f
                    inputs["inpainting_mask"] = mask_f
                except Exception:
                    mask_f = None

        # Qwen Image Edit Plus expects array for image
        if "qwen-image-edit-plus" in model_ref:
            try:
                if isinstance(inputs.get("image"), io.IOBase):
                    inputs["image"] = [inputs["image"]]
            except Exception:
                pass
        try:
            out = _replicate_run_with_retries(model_ref, inputs)
        except Exception as e:
            msg = str(e).lower()
            needs_version = (":" not in model_ref) and ("404" in msg or "not be found" in msg or ("resource" in msg and "found" in msg))
            if needs_version:
                ver = _MODEL_VERSION_OVERRIDES.get(model_ref) or _fetch_latest_version_id(model_ref)
                if ver:
                    logger.info(f"[generate_inpaint] Retrying with explicit version {ver}")
                    out = _replicate_run_with_retries(f"{model_ref}:{ver}", inputs)
                else:
                    raise
            elif ("expected: array" in msg and "input.image" in msg) or ("expected array" in msg and "image" in msg):
                try:
                    if isinstance(inputs.get("image"), io.IOBase):
                        inputs["image"] = [inputs["image"]]
                    else:
                        f3 = open(image_path, "rb")
                        extra_files.append(f3)
                        inputs["image"] = [f3]
                    out = _replicate_run_with_retries(model_ref, inputs)
                except Exception:
                    raise
            else:
                raise
        logger.info(f"[generate_inpaint] Replicate output type: {type(out)}, value preview: {str(out)[:200]}")
    finally:
        try:
            img_f.close()
        except Exception:
            pass
        if mask_f is not None:
            try:
                mask_f.close()
            except Exception:
                pass
        for fh in extra_files:
            try:
                fh.close()
            except Exception:
                pass

    data = _download_first_image(out)
    if data:
        return {"bytes": data, "url": None}
    # Fallback to exposing remote URL if present
    url = _extract_first_image_url(out)
    return {"bytes": None, "url": url}


def generate_inpaint(
    *,
    model_id: str,
    image_path: str,
    mask_paths: Optional[List[str]] = None,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
) -> bytes:
    res = generate_inpaint_result(
        model_id=model_id,
        image_path=image_path,
        mask_paths=mask_paths,
        prompt=prompt,
        options=options,
    )
    if res.get("bytes") is not None:
        return res["bytes"]  # type: ignore[index]
    raise RuntimeError("Replicate output did not contain an image URL or bytes")


def generate_text_to_image(
    *,
    model_id: str,
    prompt: str,
    init_image_path: Optional[str] = None,
    init_image_paths: Optional[List[str]] = None,
    options: Optional[Dict[str, Any]] = None,
    strict_init: bool = False,
    should_cancel: Optional[Callable[[], bool]] = None,
    return_all: bool = False,
) -> Any:
    """Call a Replicate text-to-image model and return PNG/JPEG bytes.

    If init_image_path is provided, attempt image-to-image conditioning by supplying the
    image under common keys. If the model rejects image inputs, retry without them.
    """
    if replicate is None:
        raise RuntimeError("replicate package not installed in worker")
    _require_token()

    model_ref = _normalize_model_id(model_id)
    schema = _get_model_schema(model_ref)
    props = _find_input_props(schema) if schema else None

    # Normalize base model id (strip explicit version suffix, if any) for
    # model-specific behavior.
    base_model = model_ref.split(":", 1)[0]
    is_veo_31_family = base_model in {"google/veo-3.1", "google/veo-3.1-fast"}
    image_paths: List[str] = []
    if isinstance(init_image_paths, list):
        image_paths = [p for p in init_image_paths if isinstance(p, str) and p]
    if not image_paths and isinstance(init_image_path, str) and init_image_path:
        image_paths = [init_image_path]

    def _build_inputs(with_image: bool) -> Dict[str, Any]:
        ins: Dict[str, Any] = {}
        reserved = {"image", "input_image", "prompt_image", "init_image", "source_image", "prompt", "text", "caption", "description"}
        if props:
            if "prompt" in props:
                ins["prompt"] = prompt
            elif "instruction" in props:
                ins["instruction"] = prompt
            else:
                ins["prompt"] = prompt
        else:
            ins["prompt"] = prompt
            ins["text"] = prompt
            ins["caption"] = prompt
            ins["description"] = prompt

        img_f = None
        extra_files_local: List[Any] = []
        if with_image and image_paths:
            try:
                if props:
                    spec = _select_image_field(props)
                    if spec and isinstance(spec, dict):
                        name = spec.get("name")
                        is_arr = bool(spec.get("is_array"))
                        if name:
                            if is_arr:
                                files = [open(p, "rb") for p in image_paths]
                                extra_files_local.extend(files)
                                ins[name] = files
                            else:
                                img_f = open(image_paths[0], "rb")
                                ins[name] = img_f
                                if len(image_paths) > 1:
                                    multi_name = None
                                    for cand in ("input_images", "images", "init_images"):
                                        if cand in props and _is_array_type(props.get(cand)):
                                            multi_name = cand
                                            break
                                    if multi_name:
                                        files = [open(p, "rb") for p in image_paths]
                                        extra_files_local.extend(files)
                                        ins[multi_name] = files
                        else:
                            img_f = open(image_paths[0], "rb")
                            ins["image"] = img_f
                    else:
                        img_f = open(image_paths[0], "rb")
                        ins["image"] = img_f
                else:
                    img_f = open(image_paths[0], "rb")
                    ins["image"] = img_f
                    ins["input_image"] = img_f
                    ins["prompt_image"] = img_f
                    try:
                        f1 = open(image_paths[0], "rb")
                        ins["init_image"] = f1
                        extra_files_local.append(f1)
                    except Exception:
                        pass
                    try:
                        f2 = open(image_paths[0], "rb")
                        ins["source_image"] = f2
                        extra_files_local.append(f2)
                    except Exception:
                        pass
                    if len(image_paths) > 1:
                        try:
                            files = [open(p, "rb") for p in image_paths]
                            ins["input_images"] = files
                            ins["images"] = files
                            extra_files_local.extend(files)
                        except Exception:
                            pass
            except Exception:
                img_f = None

        if isinstance(options, dict):
            if props:
                for k, v in options.items():
                    if k in props and k not in reserved:
                        coerced = _coerce_option_value_for_prop(props.get(k) or {}, v)
                        ins[k] = coerced
            else:
                for k, v in options.items():
                    if k not in reserved:
                        ins[k] = v
        # Store extra files for cleanup later (not sent to API)
        ins["_extra_files_local"] = extra_files_local
        return ins

    # If strict_init is requested and schema clearly lacks an image-capable field, fail fast
    if strict_init and image_paths:
        if not props or (_select_image_field(props) is None):
            raise RuntimeError("Selected model does not support init image inputs")

    # Try with image first when provided; on failure either retry without (non-strict) or raise (strict)
    try:
        inputs = _build_inputs(with_image=bool(image_paths))
        # Strip internal tracking fields before sending to API
        api_inputs = {k: v for k, v in inputs.items() if not k.startswith("_")}
        extra_files_for_cleanup = inputs.get("_extra_files_local", [])
        try:
            out = _replicate_run_with_retries(model_ref, api_inputs, should_cancel=should_cancel)
        finally:
            try:
                f = inputs.get("image") or inputs.get("input_image") or inputs.get("prompt_image")
                if hasattr(f, "close"):
                    f.close()
            except Exception:
                pass
            try:
                for fh in extra_files_for_cleanup or []:
                    if hasattr(fh, "close"):
                        fh.close()
            except Exception:
                pass
    except Exception as e:
        msg = str(e).lower()
        # Check for 404 errors and retry with explicit version
        needs_version = (":" not in model_ref) and ("404" in msg or "not be found" in msg or ("resource" in msg and "found" in msg))
        if needs_version:
            ver = _MODEL_VERSION_OVERRIDES.get(model_id) or _fetch_latest_version_id(model_id)
            if ver:
                logger.info(f"[generate_text_to_image] Retrying with explicit version {ver}")
                inputs = _build_inputs(with_image=bool(image_paths))
                api_inputs = {k: v for k, v in inputs.items() if not k.startswith("_")}
                extra_files_for_cleanup = inputs.get("_extra_files_local", [])
                out = _replicate_run_with_retries(f"{model_id}:{ver}", api_inputs, should_cancel=should_cancel)
            else:
                raise
        # Retry without image conditioning if error likely due to unsupported image arg
        elif image_paths and any(tok in msg for tok in ["image", "input_image", "prompt_image", "unexpected", "invalid", "unsupported"]):
            if strict_init:
                raise
            inputs = _build_inputs(with_image=False)
            api_inputs = {k: v for k, v in inputs.items() if not k.startswith("_")}
            extra_files_for_cleanup = inputs.get("_extra_files_local", [])
            out = _replicate_run_with_retries(model_ref, api_inputs, should_cancel=should_cancel)
        else:
            raise

    if return_all:
        data_all = _download_image_outputs(out)
        if not data_all:
            raise RuntimeError("Replicate output did not contain image URLs or bytes")
        return data_all

    data = _download_first_image(out)
    if not data:
        raise RuntimeError("Replicate output did not contain an image URL or bytes")
    return data


def generate_text_to_video_result(
    *,
    model_id: str,
    prompt: str,
    options: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Call a Replicate text-to-video model and return {'bytes', 'url'}.

    Prefer downloading the video bytes via _download_first_image. If downloading
    fails (for example, due to DNS issues reaching replicate.delivery), fall
    back to returning the first URL found in the provider output so callers can
    still surface a playable video.
    """
    if replicate is None:
        raise RuntimeError("replicate package not installed in worker")
    _require_token()

    model_ref = _normalize_model_id(model_id)
    schema = _get_model_schema(model_ref)
    props = _find_input_props(schema) if schema else None

    # Normalize base model id (strip explicit version suffix, if any) for
    # model-specific behavior (e.g., Veo 3.1 family handling).
    base_model = model_ref.split(":", 1)[0]
    is_veo_31_family = base_model in {"google/veo-3.1", "google/veo-3.1-fast"}

    inputs: Dict[str, Any] = {}

    # Prompt / instruction mapping
    if prompt:
        if props:
            if "prompt" in props:
                inputs["prompt"] = prompt
            elif "instruction" in props:
                inputs["instruction"] = prompt
            else:
                inputs["prompt"] = prompt
        else:
            inputs["prompt"] = prompt
            inputs["text"] = prompt
            inputs["caption"] = prompt
            inputs["description"] = prompt

    reserved = {
        "prompt",
        "instruction",
        "text",
        "caption",
        "description",
    }

    # Options: filter to schema when available to avoid 422 from unknown keys
    if isinstance(options, dict):
        if props:
            for k, v in options.items():
                if k in props and k not in reserved:
                    coerced = _coerce_option_value_for_prop(props.get(k) or {}, v)
                    inputs[k] = coerced
        else:
            for k, v in options.items():
                if k not in reserved:
                    inputs[k] = v

    try:
        out = _replicate_run_with_retries(model_ref, inputs)
    except Exception as e:
        msg = str(e).lower()
        needs_version = (":" not in model_ref) and (
            "404" in msg or "not be found" in msg or ("resource" in msg and "found" in msg)
        )
        if needs_version:
            ver = _MODEL_VERSION_OVERRIDES.get(model_id) or _fetch_latest_version_id(model_id)
            if ver:
                logger.info(f"[generate_text_to_video] Retrying with explicit version {ver}")
                out = _replicate_run_with_retries(f"{model_id}:{ver}", inputs)
            else:
                raise
        else:
            raise

    data = _download_first_image(out)
    if data:
        return {"bytes": data, "url": None}

    # Fallback: expose remote URL if we couldn't download bytes (e.g. DNS).
    url = _extract_first_image_url(out)
    return {"bytes": None, "url": url}


def generate_text_to_video(
    *,
    model_id: str,
    prompt: str,
    options: Optional[Dict[str, Any]] = None,
) -> bytes:
    """Compatibility wrapper that preserves the old bytes-only API.

    Call generate_text_to_video_result and return raw bytes when available,
    otherwise raise to match the previous behaviour.
    """
    res = generate_text_to_video_result(
        model_id=model_id,
        prompt=prompt,
        options=options,
    )
    data = res.get("bytes") if isinstance(res, dict) else None
    if data is not None:
        return data
    raise RuntimeError("Replicate output did not contain a video URL or bytes")


def generate_video_lipsync(
    *,
    model_id: str,
    audio_path: str,
    image_path: Optional[str] = None,
    video_path: Optional[str] = None,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
) -> bytes:
    if replicate is None:
        raise RuntimeError("replicate package not installed in worker")
    _require_token()

    if not image_path and not video_path:
        raise RuntimeError("Either image_path or video_path is required for lipsync generation")

    model_ref = _normalize_model_id(model_id)
    schema = _get_model_schema(model_ref)
    props = _find_input_props(schema) if schema else None

    inputs: Dict[str, Any] = {}

    if prompt:
        if props:
            if "prompt" in props:
                inputs["prompt"] = prompt
            elif "instruction" in props:
                inputs["instruction"] = prompt
        else:
            inputs["prompt"] = prompt
            inputs["text"] = prompt
            inputs["caption"] = prompt
            inputs["description"] = prompt

    reserved = {
        "prompt",
        "instruction",
        "text",
        "caption",
        "description",
        "image",
        "input_image",
        "prompt_image",
        "image_prompt",
        "init_image",
        "source_image",
        "images",
        "init_images",
        "image_input",
        "first_frame_image",
        "video_file_input",
        "video",
        "input_video",
        "video_file",
        "video_input",
        "clip",
        "input_clip",
        "audio",
        "input_audio",
        "audio_file",
        "audio_input",
    }

    if isinstance(options, dict):
        if props:
            for k, v in options.items():
                if k in props and k not in reserved:
                    coerced = _coerce_option_value_for_prop(props.get(k) or {}, v)
                    inputs[k] = coerced
        else:
            for k, v in options.items():
                if k not in reserved:
                    inputs[k] = v

    img_f = None
    vid_f = None
    aud_f = None
    extra_files: List[Any] = []
    try:
        if image_path:
            img_f = open(image_path, "rb")
        if video_path:
            vid_f = open(video_path, "rb")
        aud_f = open(audio_path, "rb")

        if props:
            if img_f is not None:
                img_spec = _select_image_field(props)
                if img_spec and isinstance(img_spec, dict):
                    iname = img_spec.get("name")
                    is_i_array = bool(img_spec.get("is_array"))
                    if iname:
                        if is_i_array:
                            inputs[iname] = [img_f]
                        else:
                            inputs[iname] = img_f
                else:
                    inputs.setdefault("image", img_f)
                    inputs.setdefault("input_image", img_f)

            if vid_f is not None:
                v_spec = _select_video_field(props)
                if v_spec and isinstance(v_spec, dict):
                    vname = v_spec.get("name")
                    is_v_array = bool(v_spec.get("is_array"))
                    if vname:
                        if is_v_array:
                            inputs[vname] = [vid_f]
                        else:
                            inputs[vname] = vid_f
                else:
                    inputs.setdefault("video", vid_f)
                    inputs.setdefault("input_video", vid_f)
                    inputs.setdefault("video_file_input", vid_f)

            a_spec = _select_audio_field(props)
            if a_spec and isinstance(a_spec, dict):
                aname = a_spec.get("name")
                is_a_array = bool(a_spec.get("is_array"))
                if aname:
                    if is_a_array:
                        inputs[aname] = [aud_f]
                    else:
                        inputs[aname] = aud_f
            else:
                inputs.setdefault("audio", aud_f)
                inputs.setdefault("input_audio", aud_f)
        else:
            if img_f is not None:
                inputs["image"] = img_f
                inputs["input_image"] = img_f
            if vid_f is not None:
                inputs["video"] = vid_f
                inputs["input_video"] = vid_f
                inputs["video_file_input"] = vid_f
            inputs["audio"] = aud_f
            inputs["input_audio"] = aud_f

        out = _replicate_run_with_retries(model_ref, inputs)
    finally:
        try:
            if img_f is not None:
                img_f.close()
        except Exception:
            pass
        try:
            if vid_f is not None:
                vid_f.close()
        except Exception:
            pass
        try:
            if aud_f is not None:
                aud_f.close()
        except Exception:
            pass
        try:
            for fh in extra_files:
                try:
                    fh.close()
                except Exception:
                    pass
        except Exception:
            pass

    data = _download_first_image(out)
    if not data:
        raise RuntimeError("Replicate output did not contain a video URL or bytes")
    return data


def generate_video_to_video_control(
    *,
    model_id: str,
    image_path: str,
    video_path: str,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
) -> bytes:
    """Call a Replicate video-to-video control model and return video bytes.

    This is intended for models like `kwaivgi/kling-v2.6-motion-control` that
    take a driving image, an input video, and a text prompt.
    """
    if replicate is None:
        raise RuntimeError("replicate package not installed in worker")
    _require_token()

    model_ref = _normalize_model_id(model_id)
    schema = _get_model_schema(model_ref)
    props = _find_input_props(schema) if schema else None

    inputs: Dict[str, Any] = {}

    # Prompt / instruction mapping
    if prompt:
        if props:
            if "prompt" in props:
                inputs["prompt"] = prompt
            elif "instruction" in props:
                inputs["instruction"] = prompt
            else:
                inputs["prompt"] = prompt
        else:
            inputs["prompt"] = prompt
            inputs["text"] = prompt
            inputs["caption"] = prompt
            inputs["description"] = prompt

    reserved = {
        # Text-like inputs
        "prompt",
        "instruction",
        "text",
        "caption",
        "description",
        # Image inputs
        "image",
        "input_image",
        "prompt_image",
        "image_prompt",
        "init_image",
        "source_image",
        "images",
        "init_images",
        "image_input",
        "input_reference",
        # Video inputs
        "video_file_input",
        "video",
        "input_video",
        "video_file",
        "video_input",
        "clip",
        "input_clip",
    }

    # Options: filter to schema when available to avoid 422 from unknown keys
    if isinstance(options, dict):
        if props:
            for k, v in options.items():
                if k in props and k not in reserved:
                    coerced = _coerce_option_value_for_prop(props.get(k) or {}, v)
                    inputs[k] = coerced
        else:
            for k, v in options.items():
                if k not in reserved:
                    inputs[k] = v

    img_f = None
    vid_f = None
    extra_files: List[Any] = []
    try:
        # Open image and video files
        img_f = open(image_path, "rb")
        vid_f = open(video_path, "rb")

        if props:
            # Schema-driven image mapping
            img_spec = _select_image_field(props)
            if img_spec and isinstance(img_spec, dict):
                name = img_spec.get("name")
                is_array = bool(img_spec.get("is_array"))
                if name:
                    if is_array:
                        inputs[name] = [img_f]
                    else:
                        inputs[name] = img_f
            else:
                # Fallback: common image aliases
                inputs["image"] = img_f
                inputs["input_image"] = img_f
                inputs["prompt_image"] = img_f

            # Schema-driven video mapping
            v_spec = _select_video_field(props)
            if v_spec and isinstance(v_spec, dict):
                vname = v_spec.get("name")
                is_v_array = bool(v_spec.get("is_array"))
                if vname:
                    if is_v_array:
                        inputs[vname] = [vid_f]
                    else:
                        inputs[vname] = vid_f
            else:
                # Fallback: common video aliases
                inputs.setdefault("video", vid_f)
                inputs.setdefault("input_video", vid_f)
                inputs.setdefault("video_file_input", vid_f)
        else:
            # No schema: best-effort aliases for both image and video
            inputs["image"] = img_f
            inputs["input_image"] = img_f
            inputs["prompt_image"] = img_f

            inputs["video"] = vid_f
            inputs["input_video"] = vid_f
            inputs["video_file_input"] = vid_f

        out = _replicate_run_with_retries(model_ref, inputs)
    finally:
        try:
            if img_f is not None:
                img_f.close()
        except Exception:
            pass
        try:
            if vid_f is not None:
                vid_f.close()
        except Exception:
            pass
        try:
            for fh in extra_files:
                try:
                    fh.close()
                except Exception:
                    pass
        except Exception:
            pass

    data = _download_first_image(out)
    if not data:
        raise RuntimeError("Replicate output did not contain a video URL or bytes")
    return data


def generate_image_to_video_result(
    *,
    model_id: str,
    init_image_path: Optional[str],
    end_image_path: Optional[str] = None,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
    extra_image_paths: Optional[List[str]] = None,
    reference_video_path: Optional[str] = None,
) -> Dict[str, Any]:
    """Call an image-conditioned video model and return {'bytes', 'url'}.

    Prefer downloading the video bytes via _download_first_image. If downloading
    fails (for example, due to DNS issues reaching replicate.delivery), fall
    back to returning the first URL found in the provider output so callers can
    still surface a playable video.
    """
    if replicate is None:
        raise RuntimeError("replicate package not installed in worker")
    _require_token()

    model_ref = _normalize_model_id(model_id)
    schema = _get_model_schema(model_ref)
    props = _find_input_props(schema) if schema else None

    # Normalize base model id (strip explicit version suffix, if any) for
    # model-specific behavior (e.g., Veo 3.1 first/last frame vs reference
    # images support).
    base_model = model_ref.split(":", 1)[0]
    is_veo_31 = base_model == "google/veo-3.1"
    is_veo_31_fast = base_model == "google/veo-3.1-fast"
    is_kling_v26 = base_model == "kwaivgi/kling-v2.6"
    is_kling_v3_video = base_model == "kwaivgi/kling-v3-video"
    is_kling_v3_omni = base_model == "kwaivgi/kling-v3-omni-video"
    is_hailuo02_family = base_model in {"minimax/hailuo-02", "minimax/hailuo-02-fast"}
    is_seedance15_pro = base_model == "bytedance/seedance-1.5-pro"
    is_seedance20_family = base_model in {"bytedance/seedance-2.0", "bytedance/seedance-2.0-fast"}
    is_wan_26_i2v = base_model == "wan-video/wan-2.6-i2v"
    inputs: Dict[str, Any] = {}

    # Prompt mapping
    if prompt:
        if props:
            if "prompt" in props:
                inputs["prompt"] = prompt
            elif "instruction" in props:
                inputs["instruction"] = prompt
            else:
                inputs["prompt"] = prompt
        else:
            inputs["prompt"] = prompt
            inputs["text"] = prompt
            inputs["caption"] = prompt
            inputs["description"] = prompt

    reserved = {
        "image",
        "input_image",
        "prompt_image",
        "images",
        "init_image",
        "source_image",
        "start_image",
        "init_images",
        "image_input",
        "input_reference",
        "prompt",
        "instruction",
        "text",
        "caption",
        "description",
    }

    # Options: schema-aware when possible
    if isinstance(options, dict):
        if props:
            for k, v in options.items():
                if k in props and k not in reserved:
                    coerced = _coerce_option_value_for_prop(props.get(k) or {}, v)
                    inputs[k] = coerced
        else:
            for k, v in options.items():
                if k not in reserved:
                    inputs[k] = v

    img_files: List[Any] = []
    ref_vid_f = None
    try:
        def _coerce_image_input(path: str) -> Any:
            if is_wan_26_i2v and isinstance(path, str) and (
                path.startswith("http://") or path.startswith("https://")
            ):
                return path
            return open(path, "rb")

        # Open start/end frames
        if init_image_path:
            start_f = _coerce_image_input(init_image_path)
            img_files.append(start_f)
        if end_image_path:
            try:
                end_f = _coerce_image_input(end_image_path)
                img_files.append(end_f)
            except Exception:
                # If we fail to open the end frame, we still proceed with the
                # available frames; downstream logic will treat this as a
                # single-frame image-to-video call.
                pass

        # Open any additional reference images when provided.
        if extra_image_paths:
            for p in extra_image_paths:
                try:
                    if not isinstance(p, str) or not p:
                        continue
                    ref_f = _coerce_image_input(p)
                    img_files.append(ref_f)
                except Exception:
                    # Best-effort only; ignore failures for individual reference images.
                    continue

        if not img_files:
            raise RuntimeError("No valid image paths provided for image-to-video call")

        # Derive primary/end/reference frames so we can special-case models
        # like Veo 3.1 and Hailuo 2 that support explicit last-frame control.
        if end_image_path and len(img_files) > 1:
            primary = img_files[0]
            second = img_files[1]
            extra_files = img_files[2:]
        else:
            primary = img_files[0]
            second = None
            extra_files = img_files[1:]

        def _assign_primary_image_input() -> None:
            img_spec = _select_image_field(props) if props else None
            if img_spec and isinstance(img_spec, dict):
                name = img_spec.get("name")
                if name:
                    inputs[name] = primary
                else:
                    inputs["image"] = primary
            else:
                inputs["image"] = primary
                inputs["input_image"] = primary
                inputs["prompt_image"] = primary
                inputs["input_reference"] = primary

        # Schema-driven image mapping when possible
        if props:
            # Veo 3.1 base model: special handling for reference_images.
            #
            #  - 1 image  -> use it as the primary image input only
            #  - 2 images -> primary image + explicit last_frame
            #  - 3+ images -> ignore primary/last_frame fields and send up to
            #                3 images as reference_images only
            if is_veo_31:
                num_imgs = len(img_files)

                # Single image: treat as primary image input.
                if num_imgs <= 1:
                    img_spec = _select_image_field(props)
                    if img_spec and isinstance(img_spec, dict):
                        name = img_spec.get("name")
                        if name:
                            inputs[name] = primary
                        else:
                            inputs["image"] = primary
                    else:
                        inputs["image"] = primary
                        inputs["input_image"] = primary
                        inputs["prompt_image"] = primary
                        inputs["input_reference"] = primary

                # Two images: first image + explicit last_frame.
                elif num_imgs == 2 and second is not None:
                    img_spec = _select_image_field(props)
                    if img_spec and isinstance(img_spec, dict):
                        name = img_spec.get("name")
                        if name:
                            inputs[name] = primary
                        else:
                            inputs["image"] = primary
                    else:
                        inputs["image"] = primary
                        inputs["input_image"] = primary
                        inputs["prompt_image"] = primary
                        inputs["input_reference"] = primary

                    inputs["last_frame"] = second

                # Three or more images: ignore image/last_frame inputs and use
                # up to three images as reference_images only.
                else:
                    if "reference_images" in props:
                        try:
                            # Veo 3.1 currently supports up to 3 reference
                            # images; slice to avoid sending more.
                            max_refs = 3
                            ref_list = img_files[:max_refs]
                            inputs["reference_images"] = ref_list
                        except Exception:
                            pass
                    else:
                        # Fallback when schema does not expose
                        # `reference_images`: degrade gracefully to the
                        # two-image behaviour.
                        img_spec = _select_image_field(props)
                        if img_spec and isinstance(img_spec, dict):
                            name = img_spec.get("name")
                            if name:
                                inputs[name] = primary
                            else:
                                inputs["image"] = primary
                        else:
                            inputs["image"] = primary
                            inputs["input_image"] = primary
                            inputs["prompt_image"] = primary
                            inputs["input_reference"] = primary
                        if second is not None:
                            inputs["last_frame"] = second

            # Hailuo 2 family: explicitly send first/last frame images using
            # `first_frame_image` and `last_frame_image` fields, rather than
            # relying on the second element of a generic `images` list.
            elif is_hailuo02_family:
                inputs["first_frame_image"] = primary
                if second is not None:
                    inputs["last_frame_image"] = second

                # Preserve any additional reference frames (beyond first/last)
                # as an optional images array when present.
                if extra_files:
                    try:
                        inputs["images"] = extra_files
                    except Exception:
                        pass

            elif is_seedance20_family:
                num_imgs = len(img_files)
                if num_imgs <= 1:
                    _assign_primary_image_input()
                elif num_imgs == 2 and second is not None:
                    _assign_primary_image_input()
                    inputs["last_frame_image"] = second
                else:
                    if "reference_images" in props:
                        try:
                            inputs["reference_images"] = img_files[:9]
                        except Exception:
                            pass
                    else:
                        _assign_primary_image_input()
                        if second is not None:
                            inputs["last_frame_image"] = second

            elif is_seedance15_pro and second is not None:
                img_spec = _select_image_field(props)
                if img_spec and isinstance(img_spec, dict):
                    name = img_spec.get("name")
                    if name:
                        inputs[name] = primary
                    else:
                        inputs["image"] = primary
                else:
                    inputs["image"] = primary
                    inputs["input_image"] = primary
                    inputs["prompt_image"] = primary
                    inputs["input_reference"] = primary

                inputs["last_frame_image"] = second

                if extra_files:
                    try:
                        inputs["images"] = extra_files
                    except Exception:
                        pass

            elif is_kling_v3_omni:
                if init_image_path:
                    inputs["start_image"] = primary
                if end_image_path and second is not None:
                    inputs["end_image"] = second
                if "reference_images" in props:
                    try:
                        ref_inputs = extra_files
                        if not init_image_path:
                            ref_inputs = img_files
                        inputs["reference_images"] = ref_inputs
                    except Exception:
                        pass

            elif is_kling_v3_video:
                inputs["start_image"] = primary
                if second is not None:
                    inputs["end_image"] = second

            else:
                img_spec = _select_image_field(props)
                if img_spec and isinstance(img_spec, dict):
                    name = img_spec.get("name")
                    is_array = bool(img_spec.get("is_array"))
                    if name:
                        if is_array:
                            inputs[name] = img_files
                        else:
                            inputs[name] = primary
                            if len(img_files) > 1:
                                inputs.setdefault("images", img_files)
                else:
                    inputs["image"] = primary
                    inputs["input_image"] = primary
                    inputs["prompt_image"] = primary
                    inputs["first_frame_image"] = primary
                    inputs["input_reference"] = primary
                    if len(img_files) > 1:
                        try:
                            inputs["images"] = img_files
                        except Exception:
                            pass
        else:
            if (is_veo_31 or is_veo_31_fast) and second is not None:
                inputs["image"] = primary
                inputs["last_frame"] = second

            elif is_hailuo02_family:
                inputs["first_frame_image"] = primary
                if second is not None:
                    inputs["last_frame_image"] = second

                if extra_files:
                    try:
                        inputs["images"] = extra_files
                    except Exception:
                        pass

            elif is_seedance20_family:
                inputs["image"] = primary
                if second is not None:
                    inputs["last_frame_image"] = second
                elif extra_files:
                    try:
                        inputs.pop("image", None)
                        inputs["reference_images"] = img_files[:9]
                    except Exception:
                        inputs["image"] = primary

            elif is_seedance15_pro:
                inputs["image"] = primary
                if second is not None:
                    inputs["last_frame_image"] = second

                if extra_files:
                    try:
                        inputs["images"] = extra_files
                    except Exception:
                        pass

            elif is_kling_v3_omni:
                if init_image_path:
                    inputs["start_image"] = primary
                if end_image_path and second is not None:
                    inputs["end_image"] = second
                if extra_files or not init_image_path:
                    try:
                        ref_inputs = extra_files
                        if not init_image_path:
                            ref_inputs = img_files
                        inputs["reference_images"] = ref_inputs
                    except Exception:
                        pass

            elif is_kling_v3_video:
                inputs["start_image"] = primary
                if second is not None:
                    inputs["end_image"] = second

            else:
                inputs["image"] = primary
                inputs["input_image"] = primary
                inputs["prompt_image"] = primary
                inputs["first_frame_image"] = primary
                inputs["input_reference"] = primary
                if len(img_files) > 1:
                    try:
                        inputs["images"] = img_files
                    except Exception:
                        pass

        if is_kling_v26 and img_files:
            primary = img_files[0]
            inputs["start_image"] = primary

        if reference_video_path:
            if isinstance(reference_video_path, str) and (
                reference_video_path.startswith("http://") or reference_video_path.startswith("https://")
            ):
                if is_seedance20_family:
                    inputs["reference_videos"] = [reference_video_path]
                else:
                    inputs["reference_video"] = reference_video_path
            else:
                try:
                    ref_vid_f = open(reference_video_path, "rb")
                    if is_seedance20_family:
                        inputs["reference_videos"] = [ref_vid_f]
                    else:
                        inputs["reference_video"] = ref_vid_f
                except Exception:
                    if is_seedance20_family:
                        inputs["reference_videos"] = [reference_video_path]
                    else:
                        inputs["reference_video"] = reference_video_path

        out = _replicate_run_with_retries(model_ref, inputs)
    finally:
        try:
            for fh in img_files:
                try:
                    fh.close()
                except Exception:
                    pass
        except Exception:
            pass
        try:
            if ref_vid_f is not None:
                ref_vid_f.close()
        except Exception:
            pass

    data = _download_first_image(out)
    if data:
        return {"bytes": data, "url": None}

    # Fallback: expose remote URL if we couldn't download bytes (e.g. DNS).
    url = _extract_first_image_url(out)
    return {"bytes": None, "url": url}


def generate_image_to_video(
    *,
    model_id: str,
    init_image_path: Optional[str],
    end_image_path: Optional[str] = None,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
    extra_image_paths: Optional[List[str]] = None,
    reference_video_path: Optional[str] = None,
) -> bytes:
    """Compatibility wrapper that preserves the old bytes-only API.

    Call generate_image_to_video_result and return raw bytes when available,
    otherwise raise to match the previous behaviour.
    """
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
    raise RuntimeError("Replicate output did not contain a video URL or bytes")


def generate_video_autocaption(
    *,
    model_id: str,
    video_path: str,
    options: Optional[Dict[str, Any]] = None,
) -> bytes:
    """Call a Replicate video auto-captioning model and return video bytes.

    This function uses the model's OpenAPI schema (when available) to map
    video/options to known fields, then downloads the first returned file/URL.
    """

    # Temporary compatibility alias: route the original Fiction AutoCaption
    # model id to the newer TikTok short captions model that behaves better
    # with our pipeline. This ensures existing workflows that reference
    # fictions-ai/autocaption automatically use the updated model.
    if model_id.startswith("fictions-ai/autocaption"):
        model_id = (
            "shreejalmaharjan-27/tiktok-short-captions:"
            "46bf1c12c77ad1782d6f87828d4d8ba4d48646b8e1271b490cb9e95ccdbc4504"
        )

    if replicate is None:
        raise RuntimeError("replicate package not installed in worker")
    _require_token()

    model_ref = _normalize_model_id(model_id)
    schema = _get_model_schema(model_ref)
    props = _find_input_props(schema) if schema else None

    inputs: Dict[str, Any] = {}

    reserved = {
        "video_file_input",
        "video",
        "input_video",
        "video_file",
        "video_input",
        "clip",
        "input_clip",
    }

    # Options: filter to schema when available to avoid 422 from unknown keys
    if isinstance(options, dict):
        if props:
            for k, v in options.items():
                if k in props and k not in reserved:
                    coerced = _coerce_option_value_for_prop(props.get(k) or {}, v)
                    inputs[k] = coerced
        else:
            for k, v in options.items():
                if k not in reserved:
                    inputs[k] = v

    video_files: List[Any] = []
    try:
        vf = open(video_path, "rb")
        video_files.append(vf)

        chosen_field: Optional[str] = None
        primary = video_files[0]

        # Special-case models that we know require a specific video field name.
        # The TikTok short captions model expects the video under the "video"
        # parameter (see Replicate error: "input: video is required").
        is_tiktok_captions = model_ref.startswith(
            "shreejalmaharjan-27/tiktok-short-captions"
        )

        if is_tiktok_captions:
            chosen_field = "video"
            inputs["video"] = primary
        elif props:
            v_spec = _select_video_field(props)
            if v_spec and isinstance(v_spec, dict):
                name = v_spec.get("name")
                is_array = bool(v_spec.get("is_array"))
                if name:
                    chosen_field = name
                    if is_array:
                        inputs[name] = video_files
                    else:
                        inputs[name] = primary
            else:
                # Schema exists but no recognized video field found; use the
                # most common field name for video-to-video models.
                chosen_field = "video_file_input"
                inputs["video_file_input"] = primary
        else:
            # No schema available; default to video_file_input which is the
            # expected input name for legacy models like fictions-ai/autocaption.
            chosen_field = "video_file_input"
            inputs["video_file_input"] = primary

        # Lightweight debug logging to help diagnose integration issues
        try:
            logger.info(
                "[generate_video_autocaption] model=%s field=%s inputs_keys=%s video_path=%s",
                model_ref,
                chosen_field,
                sorted(list(inputs.keys())),
                video_path,
            )
        except Exception:
            pass

        out = _replicate_run_with_retries(model_ref, inputs)
    finally:
        try:
            for fh in video_files:
                try:
                    fh.close()
                except Exception:
                    pass
        except Exception:
            pass

    data = _download_first_image(out)
    if not data:
        raise RuntimeError("Replicate output did not contain a video URL or bytes")
    return data


def generate_audio_transcription(
    *,
    model_id: str,
    audio_path: str,
    options: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if replicate is None:
        raise RuntimeError("replicate package not installed in worker")
    _require_token()

    model_ref = _normalize_model_id(model_id)
    schema = _get_model_schema(model_ref)
    props = _find_input_props(schema) if schema else None

    inputs: Dict[str, Any] = {}
    reserved = {
        "audio",
        "input_audio",
        "audio_file",
        "audio_input",
        "voice",
        "voice_audio",
        "audio_track",
    }

    if isinstance(options, dict):
        if props:
            for k, v in options.items():
                if v is None or k not in props or k in reserved:
                    continue
                if isinstance(v, str) and not v.strip():
                    continue
                inputs[k] = _coerce_option_value_for_prop(props.get(k) or {}, v)
        else:
            for k, v in options.items():
                if k in reserved or v is None:
                    continue
                if isinstance(v, str) and not v.strip():
                    continue
                inputs[k] = v

    audio_files: List[Any] = []
    try:
        af = open(audio_path, "rb")
        audio_files.append(af)
        primary = audio_files[0]

        chosen_field: Optional[str] = None
        if props:
            a_spec = _select_audio_field(props)
            if a_spec and isinstance(a_spec, dict):
                name = a_spec.get("name")
                if name:
                    chosen_field = str(name)
                    inputs[chosen_field] = primary
            else:
                chosen_field = "audio_file"
                inputs[chosen_field] = primary
        else:
            chosen_field = "audio_file"
            inputs[chosen_field] = primary

        try:
            logger.info(
                "[generate_audio_transcription] model=%s field=%s inputs_keys=%s audio_path=%s",
                model_ref,
                chosen_field,
                sorted(list(inputs.keys())),
                audio_path,
            )
        except Exception:
            pass

        out = _replicate_run_with_retries(model_ref, inputs)
    finally:
        try:
            for fh in audio_files:
                try:
                    fh.close()
                except Exception:
                    pass
        except Exception:
            pass

    normalized = _normalize_structured_output(out)
    if isinstance(normalized, dict):
        return normalized
    return {"segments": normalized, "detected_language": ""}


def generate_multi_image_blend(
    *,
    model_id: str,
    image_paths: List[str],
    prompt: str,
    options: Optional[Dict[str, Any]] = None,
    should_cancel: Optional[Callable[[], bool]] = None,
) -> bytes:
    """Call a Replicate model that can condition on multiple images.

    This is intended for models like Seedream-4 or Nano Banana that accept either:
      - an image array input (e.g. `images`), or
      - a primary image field plus additional references.

    The function opens all image_paths, maps them onto the model's inputs based on its schema,
    forwards the prompt/options, and returns PNG/JPEG bytes for the first output image.
    """
    if replicate is None:
        raise RuntimeError("replicate package not installed in worker")
    _require_token()

    if not isinstance(image_paths, list) or not image_paths:
        raise RuntimeError("image_paths must be a non-empty list")

    model_ref = _normalize_model_id(model_id)
    schema = _get_model_schema(model_ref)
    props = _find_input_props(schema) if schema else None

    inputs: Dict[str, Any] = {}

    # Prompt mapping similar to generate_text_to_image / generate_inpaint_result
    if prompt:
        if props:
            if "prompt" in props:
                inputs["prompt"] = prompt
            elif "instruction" in props:
                inputs["instruction"] = prompt
            else:
                inputs["prompt"] = prompt
        else:
            inputs["prompt"] = prompt
            inputs["text"] = prompt
            inputs["caption"] = prompt
            inputs["description"] = prompt

    reserved = {
        "image",
        "input_image",
        "prompt_image",
        "init_image",
        "source_image",
        "images",
        "init_images",
        "image_input",
        "prompt",
        "text",
        "caption",
        "description",
    }

    # Options: filter to schema when available to avoid 422 from unknown keys
    if isinstance(options, dict):
        if props:
            for k, v in options.items():
                if k in props and k not in reserved:
                    coerced = _coerce_option_value_for_prop(props.get(k) or {}, v)
                    inputs[k] = coerced
        else:
            for k, v in options.items():
                if k not in reserved:
                    inputs[k] = v

    img_files: List[Any] = []
    extra_files: List[Any] = []
    try:
        # Open all image files
        for p in image_paths:
            if not isinstance(p, str) or not p:
                continue
            f = open(p, "rb")
            img_files.append(f)

        if not img_files:
            raise RuntimeError("No valid image paths provided for blend")

        # Schema-driven image mapping when possible
        if props:
            img_spec = _select_image_field(props)
            if img_spec and isinstance(img_spec, dict):
                name = img_spec.get("name")
                is_array = bool(img_spec.get("is_array"))
                if name:
                    if is_array:
                        inputs[name] = img_files
                    else:
                        # Use first image as primary; keep others as a best-effort `images` array
                        inputs[name] = img_files[0]
                        if len(img_files) > 1:
                            inputs.setdefault("images", img_files)
            else:
                # Fallback: provide multiple common aliases, using first as primary
                primary = img_files[0]
                inputs["image"] = primary
                inputs["input_image"] = primary
                inputs["prompt_image"] = primary
                try:
                    # Best-effort multi-image support
                    inputs["images"] = img_files
                except Exception:
                    pass
        else:
            # No schema -> best-effort aliases and multi-image array
            primary = img_files[0]
            inputs["image"] = primary
            inputs["input_image"] = primary
            inputs["prompt_image"] = primary
            try:
                inputs["images"] = img_files
            except Exception:
                pass

        out = _replicate_run_with_retries(model_ref, inputs, should_cancel=should_cancel)
    finally:
        # Close all opened files
        try:
            for fh in img_files:
                try:
                    fh.close()
                except Exception:
                    pass
            for fh in extra_files:
                try:
                    fh.close()
                except Exception:
                    pass
        except Exception:
            pass

    data = _download_first_image(out)
    if not data:
        raise RuntimeError("Replicate output did not contain an image URL or bytes")
    return data


def generate_upscale(
    *,
    model_id: str,
    image_path: str,
    options: Optional[Dict[str, Any]] = None,
) -> bytes:
    """Call a Replicate image upscaler model and return PNG/JPEG bytes.

    Notes:
    - Works with generic upscalers like Real-ESRGAN by providing common input keys.
    - `options` is forwarded as-is to allow model-specific params (e.g., scale, face_enhance).
    """
    if replicate is None:
        raise RuntimeError("replicate package not installed in worker")
    _require_token()

    inputs: Dict[str, Any] = {}
    img_f = open(image_path, "rb")
    try:
        inputs["image"] = img_f
        inputs["input_image"] = img_f
        inputs["prompt_image"] = img_f

        # Forward extra options, with schema-aware coercion when available
        schema: Optional[Dict[str, Any]] = None
        props: Optional[Dict[str, Any]] = None
        try:
            model_ref = _normalize_model_id(model_id)
            schema = _get_model_schema(model_ref)
            props = _find_input_props(schema) if schema else None
        except Exception:
            schema = None
            props = None

        if isinstance(options, dict):
            for k, v in options.items():
                if k in {"image", "input_image", "prompt_image"}:
                    continue
                if props and k in props:
                    coerced = _coerce_option_value_for_prop(props.get(k) or {}, v)
                    inputs[k] = coerced
                else:
                    inputs[k] = v

        # Conservative defaults for Clarity Upscaler to preserve faces
        try:
            model_base = (_normalize_model_id(model_id) or "").split(":")[0].strip().lower()
            if model_base == "philz1337x/clarity-upscaler":
                clarity_defaults = {
                    "creativity": 0.25,   # lower creativity -> less drift
                    "resemblance": 1.2,   # stronger adherence to source identity
                    "dynamic": 4,         # moderate HDR/contrast
                    "sharpen": 0,         # avoid over-sharpening faces
                    # Use slightly larger tiles to reduce fractality (less hallucination on faces)
                    "tiling_width": 160,
                    "tiling_height": 192,
                }
                # Use a neutral/empty prompt to avoid stylizing LoRAs from model defaults
                # Only set when caller did not provide any prompt
                if "prompt" not in inputs:
                    inputs["prompt"] = "masterpiece, best quality, highres, <lora:more_details:0.5> <lora:SDXLrender_v2.0:1>"
                for k, v in clarity_defaults.items():
                    if k not in inputs:
                        inputs[k] = v
        except Exception:
            pass

        model_ref = _normalize_model_id(model_id)
        try:
            out = _replicate_run_with_retries(model_ref, inputs)
        except Exception as e:
            msg = str(e).lower()
            needs_version = (":" not in model_ref) and ("404" in msg or "not be found" in msg or ("resource" in msg and "found" in msg))
            if needs_version:
                ver = _MODEL_VERSION_OVERRIDES.get(model_ref) or _fetch_latest_version_id(model_ref)
                if ver:
                    logger.info(f"[generate_upscale] Retrying with explicit version {ver}")
                    out = _replicate_run_with_retries(f"{model_ref}:{ver}", inputs)
                else:
                    raise
            else:
                raise
        logger.info(f"[generate_upscale] Replicate output type: {type(out)}, value preview: {str(out)[:200]}")
    finally:
        try:
            img_f.close()
        except Exception:
            pass

    data = _download_first_image(out)
    if not data:
        raise RuntimeError("Replicate output did not contain an image URL or bytes")
    return data
