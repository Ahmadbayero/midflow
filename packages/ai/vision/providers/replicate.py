from __future__ import annotations

from typing import Any, Dict, List, Optional
import os
import io
import base64
import requests
import logging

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
        out = replicate.run(model_id, input=inputs)  # type: ignore
        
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
