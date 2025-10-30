from __future__ import annotations

from typing import Any, Dict, List, Optional
import os
import io
import base64
import requests
import logging
import time

logger = logging.getLogger(__name__)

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
            try:
                logger.info(f"[_try_fetch] Downloading image from: {url}")
                r = requests.get(url, timeout=60)
                r.raise_for_status()
                logger.info(f"[_try_fetch] Successfully downloaded {len(r.content)} bytes")
                return r.content
            except Exception as e:
                logger.error(f"[_try_fetch] Failed to download from {url}: {e}")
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
                                svv = sv.get(sk) if isinstance(sv, dict) else None
                                if isinstance(svv, str):
                                    got = _try_fetch(svv)
                                    if got:
                                        return got
                                    got = _try_b64(svv)
                                    if got:
                                        return got
            stack = [output]
            while stack:
                cur = stack.pop()
                if isinstance(cur, dict):
                    for v in cur.values():
                        if isinstance(v, str):
                            got = _try_fetch(v)
                            if got:
                                return got
                            got = _try_b64(v)
                            if got:
                                return got
                        elif isinstance(v, (dict, list, tuple)):
                            stack.append(v)
                elif isinstance(cur, (list, tuple)):
                    for v in cur:
                        if isinstance(v, str):
                            got = _try_fetch(v)
                            if got:
                                return got
                            got = _try_b64(v)
                            if got:
                                return got
                        elif isinstance(v, (dict, list, tuple)):
                            stack.append(v)
    except Exception as e:
        logger.error(f"[_download_first_image] Exception during processing: {e}", exc_info=True)
        return None
    
    logger.warning(f"[_download_first_image] Failed to extract image from output. Type was: {type(output)}")
    return None


def _replicate_run_with_retries(model_ref: str, inputs: Dict[str, Any]):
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
        # Allow a few more attempts to handle provider-side interruptions (e.g., code: PA)
        for attempt in range(5):
            try:
                return replicate.run(model_ref, input=inputs)  # type: ignore
            except Exception as e:
                last_exc = e
                msg = str(e).lower()
                # Transient buckets: network/transient transport issues
                transient = (
                    ("no address associated" in msg)
                    or ("temporary failure" in msg)
                    or ("name resolution" in msg)
                    or ("connecterror" in msg)
                    or ("failed to establish" in msg)
                    or ("connection reset" in msg)
                    or ("read timed out" in msg)
                )
                # Provider-side transient interruption (Replicate sometimes returns code: PA)
                provider_interrupted = (
                    ("prediction interrupted" in msg)
                    or ("please retry" in msg)
                    or ("code: pa" in msg)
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


def generate_inpaint(
    *,
    model_id: str,
    image_path: str,
    mask_paths: Optional[List[str]] = None,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
) -> bytes:
    """Call a Replicate image editing model in 'inpaint' intent and return PNG/JPEG bytes.

    Notes:
    - Many edit models accept at least `image` and a prompt/instruction (name varies).
    - Some support `mask` (white=edit area). When unavailable, we omit it.
    - `options` is forwarded as-is to allow model-specific params.
    """
    if replicate is None:
        raise RuntimeError("replicate package not installed in worker")
    _require_token()

    # Build input dict with best-effort key mapping
    # Common keys across models: 'image', 'mask', 'prompt' or 'instruction'
    inputs: Dict[str, Any] = {}
    img_f = open(image_path, "rb")
    mask_f = None
    try:
        inputs["image"] = img_f
        inputs["input_image"] = img_f
        inputs["prompt_image"] = img_f

        # Prompt/instruction mapping: include both to maximize compatibility
        if prompt:
            inputs["prompt"] = prompt
            inputs["instruction"] = prompt

        # Optional mask: keep handle open across the API call
        if mask_paths:
            try:
                m0 = mask_paths[0]
                mask_f = open(m0, "rb")
                inputs["mask"] = mask_f
                inputs["mask_image"] = mask_f
                inputs["inpainting_mask"] = mask_f
            except Exception:
                mask_f = None

        # Forward extra options
        if isinstance(options, dict):
            for k, v in options.items():
                if k not in {"image", "input_image", "prompt_image", "mask", "mask_image", "inpainting_mask", "prompt", "instruction"}:
                    inputs[k] = v

        # Run the model; Replicate auto-selects latest version when not specified
        model_ref = _normalize_model_id(model_id)
        try:
            out = _replicate_run_with_retries(model_ref, inputs)
        except Exception as e:
            msg = str(e).lower()
            needs_version = (":" not in model_ref) and ("404" in msg or "not be found" in msg or "resource" in msg and "found" in msg)
            if needs_version:
                ver = _MODEL_VERSION_OVERRIDES.get(model_ref) or _fetch_latest_version_id(model_ref)
                if ver:
                    logger.info(f"[generate_inpaint] Retrying with explicit version {ver}")
                    out = _replicate_run_with_retries(f"{model_ref}:{ver}", inputs)
                else:
                    raise
            else:
                raise
        
        # Log output type for debugging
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

    data = _download_first_image(out)
    if not data:
        raise RuntimeError("Replicate output did not contain an image URL or bytes")
    return data


def generate_text_to_image(
    *,
    model_id: str,
    prompt: str,
    init_image_path: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
) -> bytes:
    """Call a Replicate text-to-image model and return PNG/JPEG bytes.

    If init_image_path is provided, attempt image-to-image conditioning by supplying the
    image under common keys. If the model rejects image inputs, retry without them.
    """
    if replicate is None:
        raise RuntimeError("replicate package not installed in worker")
    _require_token()

    model_ref = _normalize_model_id(model_id)

    def _build_inputs(with_image: bool) -> Dict[str, Any]:
        ins: Dict[str, Any] = {}
        # Primary prompt fields (cover common variants)
        ins["prompt"] = prompt
        ins["text"] = prompt
        ins["caption"] = prompt
        ins["description"] = prompt
        # Optional image conditioning
        img_f = None
        if with_image and init_image_path:
            try:
                img_f = open(init_image_path, "rb")
                ins["image"] = img_f
                ins["input_image"] = img_f
                ins["prompt_image"] = img_f
            except Exception:
                img_f = None
        # Forward options last to allow model-specific overrides
        if isinstance(options, dict):
            for k, v in options.items():
                if k not in {"prompt", "text", "caption", "description", "image", "input_image", "prompt_image"}:
                    ins[k] = v
        return ins

    # Try with image first when provided; on failure retry without image keys
    try:
        inputs = _build_inputs(with_image=bool(init_image_path))
        try:
            out = _replicate_run_with_retries(model_ref, inputs)
        finally:
            # Close any file handles we opened
            try:
                f = inputs.get("image") or inputs.get("input_image") or inputs.get("prompt_image")
                if hasattr(f, "close"):
                    f.close()
            except Exception:
                pass
    except Exception as e:
        # Retry without image conditioning if error likely due to unsupported image arg
        msg = str(e).lower()
        if init_image_path and any(tok in msg for tok in ["image", "input_image", "prompt_image", "unexpected", "invalid", "unsupported"]):
            inputs = _build_inputs(with_image=False)
            out = _replicate_run_with_retries(model_ref, inputs)
        else:
            raise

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

        # Forward extra options
        if isinstance(options, dict):
            for k, v in options.items():
                if k not in {"image", "input_image", "prompt_image"}:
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
