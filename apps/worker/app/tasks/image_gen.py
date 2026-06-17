from __future__ import annotations

from typing import Any, Dict, List, Optional
import os
import logging
import uuid
import mimetypes
from urllib.parse import urlparse

import requests

from app.celery_app import celery_app
from ai.utils.image_loader import ensure_local_path
from ai.utils.image_loader import resolve_supabase_url

logger = logging.getLogger(__name__)


def _normalize_error_text(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    if not text:
        return ""
    lowered = text.lower()
    if "<html" in lowered or "<!doctype html" in lowered:
        if "<title>" in lowered and "</title>" in lowered:
            try:
                start = lowered.index("<title>") + len("<title>")
                end = lowered.index("</title>", start)
                title = text[start:end].strip()
                if title:
                    return title
            except Exception:
                pass
        if "504" in lowered:
            return "The image provider timed out while processing the request."
        if "502" in lowered:
            return "The image provider returned a bad gateway response."
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if not lines:
        return ""
    if len(lines) == 1:
        return lines[0]
    tail = lines[-1]
    if len(tail) >= 12:
        return tail
    return " | ".join(lines[-2:])


def _extract_generation_error_message(error: Exception, default: str = "Generation failed") -> str:
    seen: set[str] = set()
    candidates: List[str] = []

    def add_candidate(value: Any) -> None:
        text = _normalize_error_text(value)
        if not text:
            return
        key = text.lower()
        if key in seen:
            return
        seen.add(key)
        candidates.append(text)

    add_candidate(str(error))
    for attr in ("message", "detail", "error", "reason"):
        add_candidate(getattr(error, attr, None))

    prediction = getattr(error, "prediction", None)
    args = getattr(error, "args", ()) or ()
    if prediction is None:
        for arg in args:
            if isinstance(arg, str):
                add_candidate(arg)
            elif prediction is None:
                prediction = arg

    def walk(value: Any, depth: int = 0) -> None:
        if value is None or depth > 3:
            return
        if isinstance(value, str):
            add_candidate(value)
            return
        if isinstance(value, dict):
            for key in ("error", "detail", "message", "logs", "status"):
                if key in value:
                    walk(value.get(key), depth + 1)
            return
        if isinstance(value, (list, tuple)):
            for item in value:
                walk(item, depth + 1)
            return
        for attr in ("error", "detail", "message", "logs", "status"):
            try:
                walk(getattr(value, attr, None), depth + 1)
            except Exception:
                continue

    walk(prediction)

    if candidates:
        return candidates[0]

    cls_name = error.__class__.__name__.strip()
    if cls_name:
        return f"{default} ({cls_name})"
    return default


def _to_abs(path: str) -> str:
    """Convert /static/... or static/... into absolute path under STATIC_ROOT, else return as-is if absolute.
    """
    if not isinstance(path, str):
        return path
    if path.startswith("http://") or path.startswith("https://"):
        return path
    if path.startswith("/storage/v1/") or path.startswith("storage/v1/"):
        return path
    static_root = os.getenv("STATIC_ROOT", "/static")
    # Handle static scheme used by orchestrator/frontend
    if path.startswith("static://"):
        rel = path[len("static://") :]
        return os.path.join(static_root, rel.lstrip("/"))
    if path.startswith("/static/"):
        rel = path[len("/static/") :]
        return os.path.join(static_root, rel)
    if path.startswith("static/"):
        rel = path[len("static/") :]
        return os.path.join(static_root, rel)
    if os.path.isabs(path):
        return path
    # default to relative to STATIC_ROOT
    return os.path.join(static_root, path)


def _is_remote_like_path(path: Any) -> bool:
    if not isinstance(path, str):
        return False
    return (
        path.startswith("http://")
        or path.startswith("https://")
        or path.startswith("/storage/v1/")
        or path.startswith("storage/v1/")
    )


def _should_cleanup_temp_input(path: Any) -> bool:
    if not isinstance(path, str) or not path:
        return False
    try:
        abs_path = os.path.abspath(path)
        static_root = os.path.abspath(os.getenv("STATIC_ROOT", "/static"))
        return not abs_path.startswith(static_root.rstrip(os.sep) + os.sep)
    except Exception:
        return False


def _safe_image_suffix(path_or_url: Optional[str], default: str = ".png") -> str:
    """Return a safe image suffix for temporary downloads.

    Signed URLs often include query tokens containing dots, which can confuse
    naive ``splitext`` handling. We parse only the URL path and allow known
    image extensions to keep temp filenames valid and stable.
    """
    try:
        raw = str(path_or_url or "")
        if not raw:
            return default
        if raw.startswith("http://") or raw.startswith("https://"):
            raw = urlparse(raw).path or ""
        ext = os.path.splitext(raw)[1].lower().strip()
        if ext in {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff"}:
            return ext
    except Exception:
        pass
    return default


def _upload_and_get_url(
    file_path: str,
    *,
    owner_id: Optional[str],
    workflow_id: Optional[str],
    step_id: Optional[str],
) -> Optional[str]:
    wf = str(workflow_id or "").strip().lower()
    if wf.startswith("public-tool-session:") or wf.startswith("public-tool:"):
        return None
    bucket = (os.getenv("SUPABASE_STORAGE_BUCKET") or "").strip() or None
    supabase_url = (os.getenv("SUPABASE_URL") or "").strip().rstrip("/") or None
    supabase_key = (os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_KEY") or "").strip() or None
    if not bucket or not supabase_url or not supabase_key:
        return None
    try:
        fname = os.path.basename(file_path)
        uid = str(owner_id or "").replace("/", "-")
        wid = str(workflow_id or "").replace("/", "-")
        sid = str(step_id or "").replace("/", "-")
        key = (
            f"users/{uid}/workflows/{wid}/steps/{sid}/{uuid.uuid4().hex}_{fname}"
            if (uid and wid and sid)
            else f"uploads/{uuid.uuid4().hex}_{fname}"
        )

        url = f"{supabase_url}/storage/v1/object/{bucket}/{key}"
        ctype = mimetypes.guess_type(file_path)[0] or "application/octet-stream"
        headers = {
            "apikey": supabase_key,
            "Content-Type": ctype,
            "x-upsert": "true",
        }
        if not supabase_key.startswith("sb_"):
            headers["Authorization"] = f"Bearer {supabase_key}"
        with open(file_path, "rb") as f:
            resp = requests.put(url, data=f, headers=headers, timeout=120)
        if resp.status_code not in (200, 201):
            return None

        signed = resolve_supabase_url(f"/storage/v1/object/sign/{bucket}/{key}")
        return signed
    except Exception:
        return None


# Lazy Redis connection for streaming events (shared across calls)
_streaming_redis = None


def _get_streaming_redis():
    """Return a shared Redis client for publishing streaming events."""
    global _streaming_redis
    if _streaming_redis is None:
        import redis as _redis_lib
        redis_url = os.getenv("REDIS_URL", "redis://redis:6379/0")
        _streaming_redis = _redis_lib.Redis.from_url(redis_url, decode_responses=True)
    return _streaming_redis


def _is_run_paused(run_id: Optional[str]) -> bool:
    try:
        if not run_id:
            return False
        r = _get_streaming_redis()
        return str(r.get(f"pause:{run_id}") or "0") == "1"
    except Exception:
        return False


def _publish_item_ready_event(
    *,
    run_id: str,
    uri: str,
    step_id: Optional[str] = None,
    item_index: int = 0,
    prompt_index: Optional[int] = None,
    prompt_at_generation: Optional[str] = None,
    producer: str = "image.gen.text_to_image_sequential",
) -> None:
    """Publish an artifact_ready event directly to Redis so the SSE endpoint
    can deliver it to the frontend while the task is still running.

    Writes to the same ``events_list:{run_id}`` Redis list that the API
    process uses via ``publish_event``.
    """
    import json as _json

    try:
        r = _get_streaming_redis()
        # Build a static:// URI if the path is local
        art_uri = uri
        if isinstance(uri, str) and not uri.startswith("http"):
            if uri.startswith("/static/"):
                art_uri = "static://" + uri[len("/static/"):]
            elif uri.startswith("static/"):
                art_uri = "static://" + uri[len("static/"):]

        event = {
            "type": "artifact_ready",
            "run_id": run_id,
            "step_id": step_id,
            "artifact": {
                "type": "image/png",
                "uri": art_uri,
                "producer": producer,
                "metadata": {
                    "step_id": step_id,
                    "t2i_item_index": item_index,
                    "t2i_prompt_index": item_index if prompt_index is None else prompt_index,
                    "t2i_prompt_at_generation": prompt_at_generation,
                },
            },
        }
        list_key = f"events_list:{run_id}"
        r.rpush(list_key, _json.dumps(event))
        r.expire(list_key, 3600)
        logger.info("[streaming] Published artifact_ready for item %d run=%s", item_index, run_id)
    except Exception as e:
        logger.warning("[streaming] Failed to publish item event: %s", e)


@celery_app.task(name="tasks.image_gen_inpaint_batch")
def image_gen_inpaint_batch_task(
    *,
    provider_id: str,
    model_id: str,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
    items: List[Dict[str, Any]],  # {image_path|image_uri, output_path|output_uri, mask_paths|mask_uris?}
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Run image inpainting via a provider (Replicate) for a batch of items.

    Saves generated images to the specified output paths and returns a list of output paths.
    """
    temp_input_paths: List[str] = []
    try:
        prov = (provider_id or "").strip().lower()
        if prov == "replicate":
            # Block disabled models explicitly to avoid confusing 404s from provider
            base_model = str(model_id or "").split(":")[0].strip().lower()
            if base_model in {"fermatresearch/magic-image-refiner", "batouresearch/magic-image-refiner"}:
                raise RuntimeError("The selected model 'magic-image-refiner' is disabled in this app.")

            from ai.vision.providers.replicate import generate_inpaint_result  # lazy import
        elif prov == "atlascloud":
            from ai.vision.providers.atlascloud import generate_inpaint_result  # lazy import
        else:
            raise RuntimeError(f"Unsupported provider: {provider_id}")

        output_paths: List[str] = []
        cleanup_paths: List[str] = []
        for it in items or []:
            # Accept both *_path and *_uri variants
            raw_img = it.get("image_path") or it.get("image_uri")
            raw_out = it.get("output_path") or it.get("output_uri")
            raw_masks = it.get("mask_paths") or it.get("mask_uris") or []

            img_path = _to_abs(raw_img)
            if _is_remote_like_path(img_path):
                try:
                    resolved_img_path = ensure_local_path(img_path, suffix=_safe_image_suffix(raw_img))
                    if _should_cleanup_temp_input(resolved_img_path):
                        temp_input_paths.append(resolved_img_path)
                    img_path = resolved_img_path
                except Exception:
                    img_path = _to_abs(raw_img)
            mask_paths: List[str] = []
            for raw_mask in raw_masks:
                abs_mask = _to_abs(raw_mask)
                if _is_remote_like_path(abs_mask):
                    try:
                        resolved_mask_path = ensure_local_path(abs_mask, suffix=_safe_image_suffix(raw_mask))
                        if _should_cleanup_temp_input(resolved_mask_path):
                            temp_input_paths.append(resolved_mask_path)
                        mask_paths.append(resolved_mask_path)
                    except Exception:
                        mask_paths.append(abs_mask)
                else:
                    mask_paths.append(abs_mask)
            out_path = _to_abs(raw_out)
            # Ensure output dir exists
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)
            # Prefer per-item prompt/options if provided
            it_prompt = it.get("prompt") or prompt
            it_options = it.get("options") or options or {}

            # Support multiple prompts (newline-separated)
            raw_prompt = (it_prompt or "").strip()
            sub_prompts = [p.strip() for p in raw_prompt.split('\n') if p.strip()]
            if not sub_prompts:
                # If no prompt, treat as single empty prompt (for inpaint this might be valid for some models?)
                sub_prompts = [""]
            
            for i, sub_p in enumerate(sub_prompts):
                 # Determine output path for this sub-prompt
                if i == 0:
                    current_out_path = out_path
                else:
                    # Append suffix for subsequent prompts: path/to/image.png -> path/to/image_i.png
                    root, ext = os.path.splitext(out_path)
                    current_out_path = f"{root}_{i}{ext}"

                # Run provider
                res = generate_inpaint_result(
                    model_id=model_id,
                    image_path=img_path,
                    mask_paths=mask_paths if mask_paths else None,
                    prompt=sub_p,
                    options=it_options,
                )
                data = res.get("bytes") if isinstance(res, dict) else None
                url = res.get("url") if isinstance(res, dict) else None
                if data is not None:
                    with open(current_out_path, "wb") as f:
                        f.write(data)
                    output_paths.append(current_out_path)
                elif isinstance(url, str) and url:
                    output_paths.append(url)
                else:
                    raise RuntimeError("Replicate output did not contain an image URL or bytes")

        return {
            "success": True,
            "output_paths": output_paths,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        logger.exception("[tasks.image_gen_inpaint_batch] error: %s", e)
        return {
            "success": False,
            "error": _extract_generation_error_message(e, default="Image edit failed"),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    finally:
        for p in temp_input_paths:
            try:
                if isinstance(p, str) and os.path.exists(p):
                    os.remove(p)
            except Exception:
                continue


@celery_app.task(name="tasks.image_gen_blend_images_batch")
def image_gen_blend_images_batch_task(
    *,
    provider_id: str,
    model_id: str,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
    items: List[Dict[str, Any]],  # {image_uris: [uri, ...], output_path|output_uri, prompt?}
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Blend two or more reference images into a single output via a multi-image capable model.

    Models like Seedream-4 or Nano Banana can accept multiple image inputs (e.g. an array field
    such as `images`). This task resolves static URIs to absolute filesystem paths and delegates
    to the Replicate provider helper for the actual API call.
    """
    logger.info(
        "[tasks.image_gen_blend_images_batch] Called with provider=%s model=%s items=%d",
        provider_id,
        model_id,
        len(items or []),
    )
    try:
        if provider_id == "replicate":
            from ai.vision.providers.replicate import generate_multi_image_blend  # lazy import
        elif provider_id == "atlascloud":
            from ai.vision.providers.atlascloud import generate_multi_image_blend  # lazy import
        else:
            raise RuntimeError(f"Unsupported provider: {provider_id}")

        output_paths: List[str] = []
        cleanup_paths: List[str] = []

        for it in items or []:
            raw_out = it.get("output_path") or it.get("output_uri")
            if not raw_out:
                raise RuntimeError("Missing output path for blend item")
            out_path = _to_abs(raw_out)
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)

            # Resolve input images
            raw_uris = it.get("image_uris") or []
            if not isinstance(raw_uris, list) or not raw_uris:
                raise RuntimeError("image_uris must be a non-empty list for blend item")
            image_paths: List[str] = []
            for u in raw_uris:
                if not isinstance(u, str) or not u:
                    continue
                # Allow remote/Supabase URLs by resolving them to local temp files
                # similar to how video_gen_image_to_video_batch_task handles init images.
                try:
                    # Derive a reasonable suffix from the URL/path, stripping query params.
                    base = str(u).split("?", 1)[0]
                    suffix = os.path.splitext(base)[1] or ".png"
                except Exception:
                    suffix = ".png"
                try:
                    p = _to_abs(u)
                    p = ensure_local_path(p, suffix=suffix)
                except Exception:
                    # Best-effort fallback: use absolute resolution only; provider helper
                    # will surface a clearer error if it cannot be opened.
                    p = _to_abs(u)
                image_paths.append(p)
            if not image_paths:
                raise RuntimeError("No valid image URIs provided for blend item")

            raw_prompt = (it.get("prompt") or prompt or "").strip()
            if not raw_prompt:
                raise RuntimeError("Missing prompt for blend item")
            it_options = it.get("options") or options or {}

            # Support multiple prompts (newline-separated) similar to inpaint/text-to-image
            sub_prompts = [p.strip() for p in raw_prompt.split("\n") if p.strip()]
            if not sub_prompts:
                sub_prompts = [raw_prompt]

            for idx, sub_p in enumerate(sub_prompts):
                if idx == 0:
                    current_out_path = out_path
                else:
                    root, ext = os.path.splitext(out_path)
                    current_out_path = f"{root}_{idx}{ext}"

                data = generate_multi_image_blend(
                    model_id=model_id,
                    image_paths=image_paths,
                    prompt=sub_p,
                    options=it_options,
                )
                with open(current_out_path, "wb") as f:
                    f.write(data)
                uploaded_url = _upload_and_get_url(current_out_path, owner_id=owner_id, workflow_id=workflow_id, step_id=step_id)
                if uploaded_url:
                    output_paths.append(uploaded_url)
                    cleanup_paths.append(current_out_path)
                else:
                    output_paths.append(current_out_path)

        for p in cleanup_paths:
            try:
                if isinstance(p, str) and os.path.exists(p):
                    os.remove(p)
            except Exception:
                pass

        return {
            "success": True,
            "output_paths": output_paths,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        logger.exception("[tasks.image_gen_blend_images_batch] error: %s", e)
        return {
            "success": False,
            "error": _extract_generation_error_message(e, default="Image blend failed"),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.image_gen_text_to_image_sequential")
def image_gen_text_to_image_sequential_task(
    *,
    provider_id: str,
    model_id: str,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
    items: List[Dict[str, Any]],  # {output_path|output_uri, prompt?, init_image_path?|init_image_uri?, init_from_prev?, init_from_index?}
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
    run_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Run text-to-image sequentially where later items may depend on previous outputs.

    Each item can specify:
      - prompt (falls back to global prompt)
      - init_image_path/init_image_uri (explicit)
      - init_from_prev: bool (if true for i>0, uses previous item's output)
      - init_from_index: int (0-based index to use as init)
    """
    logger.info("[tasks.image_gen_text_to_image_sequential] Called with provider=%s model=%s prompt=%s items=%d",
                provider_id, model_id, prompt[:50] if prompt else None, len(items or []))
    for idx, it in enumerate(items or []):
        logger.info("[tasks.image_gen_text_to_image_sequential] Item[%d]: output=%s prompt=%s init_image=%s",
                    idx, it.get("output_uri") or it.get("output_path"), 
                    (it.get("prompt") or prompt or "")[:50],
                    it.get("init_image_uri") or it.get("init_image_path"))

    # Expand multi-line global prompts into multiple sequential items when we
    # have a single base item and no explicit per-item prompts.
    try:
        base_prompt = prompt or ""
        lines: List[str] = []
        if isinstance(base_prompt, str):
            lines = [ln.strip() for ln in base_prompt.splitlines() if ln.strip()]

        if lines and len(lines) > 1 and isinstance(items, list) and len(items) == 1:
            base_item = dict(items[0] or {})
            if not base_item.get("prompt"):
                base_out = base_item.get("output_path") or base_item.get("output_uri")

                def _bump_out(u: str, idx: int) -> str:
                    try:
                        root, ext = os.path.splitext(u)
                        if not ext:
                            return f"{u}_{idx}"
                        return f"{root}_{idx}{ext}"
                    except Exception:
                        return u

                new_items: List[Dict[str, Any]] = []
                for idx, line in enumerate(lines):
                    it = dict(base_item)
                    it["prompt"] = line

                    if idx > 0:
                        # For later items, drop any explicit init image and
                        # chain from the previous output instead.
                        for k in ("init_image_uri", "init_image_path", "image_path"):
                            it.pop(k, None)
                        it["init_from_prev"] = True

                    if isinstance(base_out, str) and base_out:
                        # Respect whether the adapter populated output_path vs output_uri.
                        key = "output_path" if "output_path" in it else "output_uri"
                        it[key] = base_out if idx == 0 else _bump_out(base_out, idx)

                    new_items.append(it)

                items = new_items
    except Exception:
        pass

    try:
        prov = (provider_id or "").strip().lower()
        if prov == "replicate":
            # Replicate-backed text-to-image. We support both single-image and
            # multi-image conditioning here: when an item provides an
            # image_uris list, we call generate_multi_image_blend for that
            # step (typically the first in a chained sequence) and then let
            # later items chain from the blended output via init_from_prev.
            from ai.vision.providers.replicate import (  # lazy import
                generate_text_to_image,
                generate_multi_image_blend,
            )
        elif prov == "atlascloud":
            from ai.vision.providers.atlascloud import generate_text_to_image  # lazy import
        else:
            raise RuntimeError(f"Unsupported provider: {provider_id}")

        output_paths: List[str] = []
        resolved_abs_outputs: List[str] = []
        cleanup_paths: List[str] = []
        items_context: List[Dict[str, Any]] = []
        partial_error: Optional[str] = None
        partial_cancelled = False

        for idx, it in enumerate(items or []):
            try:
                if _is_run_paused(run_id):
                    partial_cancelled = True
                    break

                raw_out = it.get("output_path") or it.get("output_uri")
                out_path = _to_abs(raw_out)
                out_dir = os.path.dirname(out_path)
                if out_dir and not os.path.exists(out_dir):
                    os.makedirs(out_dir, exist_ok=True)

                it_prompt = (it.get("prompt") or prompt or "").strip()
                if not it_prompt:
                    raise RuntimeError("Missing prompt for text-to-image item")
                it_options = dict(it.get("options") or options or {})
                base_model_id = str(model_id or "").split(":", 1)[0].strip()
                if prov == "replicate" and base_model_id == "openai/gpt-image-2" and owner_id and not it_options.get("user_id"):
                    it_options["user_id"] = owner_id
                init_from_prev = bool(it.get("init_from_prev"))
                init_from_index = it.get("init_from_index")
                init_img_path: Optional[str] = None
                num_outputs = 1
                try:
                    raw_num_outputs = it_options.get("number_of_images")
                    if raw_num_outputs is not None:
                        num_outputs = max(1, int(raw_num_outputs))
                except Exception:
                    num_outputs = 1

                # Optional multi-image conditioning: when an item provides a
                # non-empty image_uris list and we are using the Replicate
                # provider, call generate_multi_image_blend to create the first
                # image from all selected inputs. Later items in the sequence
                # will chain from this output via init_from_prev.
                raw_multi_uris = it.get("image_uris")
                if prov == "replicate" and isinstance(raw_multi_uris, list) and raw_multi_uris:
                    image_paths: List[str] = []
                    for u in raw_multi_uris:
                        if not isinstance(u, str) or not u:
                            continue
                        try:
                            base = str(u).split("?", 1)[0]
                            suffix = os.path.splitext(base)[1] or ".png"
                        except Exception:
                            suffix = ".png"
                        try:
                            p = _to_abs(u)
                            p = ensure_local_path(p, suffix=suffix)
                        except Exception:
                            # Best-effort: fall back to absolute resolution only.
                            p = _to_abs(u)
                        image_paths.append(p)

                    if not image_paths:
                        raise RuntimeError("No valid image URIs provided for chained multi-image item")

                    if base_model_id == "openai/gpt-image-2":
                        data = generate_text_to_image(
                            model_id=model_id,
                            prompt=it_prompt,
                            init_image_paths=image_paths,
                            options=it_options,
                            strict_init=True,
                            should_cancel=lambda: _is_run_paused(run_id),
                            return_all=num_outputs > 1,
                        )
                    else:
                        data = generate_multi_image_blend(
                            model_id=model_id,
                            image_paths=image_paths,
                            prompt=it_prompt,
                            options=it_options,
                            should_cancel=lambda: _is_run_paused(run_id),
                        )
                else:
                    # Resolve init image
                    init_img_raw = it.get("init_image_path") or it.get("init_image_uri") or it.get("image_path")
                    if init_img_raw:
                        try:
                            init_img_path = ensure_local_path(
                                _to_abs(init_img_raw),
                                suffix=_safe_image_suffix(init_img_raw),
                            )
                        except Exception:
                            init_img_path = _to_abs(init_img_raw)
                    else:
                        # infer from previous or from specific index
                        if init_from_prev and idx > 0 and idx - 1 < len(resolved_abs_outputs):
                            init_img_path = resolved_abs_outputs[idx - 1]
                        else:
                            try:
                                if isinstance(init_from_index, int) and 0 <= init_from_index < len(resolved_abs_outputs):
                                    init_img_path = resolved_abs_outputs[init_from_index]
                            except Exception:
                                pass

                    data = generate_text_to_image(
                        model_id=model_id,
                        prompt=it_prompt,
                        init_image_path=init_img_path,
                        options=it_options,
                        strict_init=bool(init_img_path),
                        should_cancel=lambda: _is_run_paused(run_id),
                        return_all=num_outputs > 1,
                    )
                data_items = data if isinstance(data, list) else [data]
                first_abs_output: Optional[str] = None
                for image_index, image_bytes in enumerate(data_items):
                    image_out_path = out_path
                    if image_index > 0:
                        img_root, img_ext = os.path.splitext(out_path)
                        image_out_path = f"{img_root}_img_{image_index}{img_ext}"

                    with open(image_out_path, "wb") as f:
                        f.write(image_bytes)
                    uploaded_url = _upload_and_get_url(image_out_path, owner_id=owner_id, workflow_id=workflow_id, step_id=step_id)
                    final_uri = uploaded_url or image_out_path
                    if uploaded_url:
                        output_paths.append(uploaded_url)
                        cleanup_paths.append(image_out_path)
                    else:
                        output_paths.append(image_out_path)
                    if first_abs_output is None:
                        first_abs_output = image_out_path

                    try:
                        items_context.append(
                            {
                                "item_index": idx,
                                "prompt_index": idx,
                                "variant_index": image_index,
                                "prompt_at_generation": it_prompt,
                                "init_from_prev": init_from_prev,
                                "init_from_index": init_from_index if isinstance(init_from_index, int) else None,
                                "init_image_path": init_img_path,
                                "output_path": image_out_path,
                                "output_uri": final_uri,
                            }
                        )
                    except Exception:
                        pass

                    if run_id:
                        try:
                            _publish_item_ready_event(
                                run_id=run_id,
                                uri=final_uri,
                                step_id=step_id,
                                item_index=idx,
                                prompt_index=idx,
                                prompt_at_generation=it_prompt,
                                producer="image.gen.text_to_image_sequential",
                            )
                        except Exception:
                            pass
                if first_abs_output is not None:
                    resolved_abs_outputs.append(first_abs_output)

            except Exception as e_item:
                _msg = str(e_item)
                if "execution cancelled" in _msg.lower():
                    partial_cancelled = True
                    break
                logger.exception("[tasks.image_gen_text_to_image_sequential] item error: %s", _msg)
                partial_error = _msg
                # Stop processing subsequent items since they likely depend on this one
                break

        for p in cleanup_paths:
            try:
                if isinstance(p, str) and os.path.exists(p):
                    os.remove(p)
            except Exception:
                pass

        return {
            "success": partial_error is None,
            "cancelled": partial_cancelled,
            "error": partial_error,
            "output_paths": output_paths,
            "workflow_id": workflow_id,
            "step_id": step_id,
            "items_context": items_context,
        }
    except Exception as e:
        _msg = str(e)
        if "does not support init image inputs" in _msg.lower():
            logger.warning("[tasks.image_gen_text_to_image_sequential] %s", _msg)
        else:
            logger.exception("[tasks.image_gen_text_to_image_sequential] error: %s", e)
        return {
            "success": False,
            "error": _msg,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }

@celery_app.task(name="tasks.image_gen_upscale_batch")
def image_gen_upscale_batch_task(
    *,
    provider_id: str,
    model_id: str,
    options: Optional[Dict[str, Any]] = None,
    items: List[Dict[str, Any]],  # {image_path|image_uri, output_path|output_uri}
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Run image upscaling via a provider (Replicate) for a batch of items.

    Saves generated images to the specified output paths and returns a list of output paths.
    """
    try:
        prov = (provider_id or "").strip().lower()
        if prov == "replicate":
            from ai.vision.providers.replicate import generate_upscale  # lazy import

            # Block disabled models explicitly to avoid confusing 404s from provider
            base_model = str(model_id or "").split(":")[0].strip().lower()
            if base_model in {"fermatresearch/magic-image-refiner", "batouresearch/magic-image-refiner"}:
                raise RuntimeError("The selected model 'magic-image-refiner' is disabled in this app.")
        elif prov == "atlascloud":
            from ai.vision.providers.atlascloud import generate_upscale  # lazy import
        else:
            raise RuntimeError(f"Unsupported provider: {provider_id}")

        output_paths: List[str] = []
        cleanup_paths: List[str] = []
        for it in items or []:
            raw_img = it.get("image_path") or it.get("image_uri")
            raw_out = it.get("output_path") or it.get("output_uri")

            try:
                img_path = ensure_local_path(_to_abs(raw_img), suffix=_safe_image_suffix(raw_img))
            except Exception:
                img_path = _to_abs(raw_img)
            out_path = _to_abs(raw_out)
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)

            it_options = it.get("options") or options or {}

            data = generate_upscale(
                model_id=model_id,
                image_path=img_path,
                options=it_options,
            )
            with open(out_path, "wb") as f:
                f.write(data)
            uploaded_url = _upload_and_get_url(out_path, owner_id=owner_id, workflow_id=workflow_id, step_id=step_id)
            if uploaded_url:
                output_paths.append(uploaded_url)
                cleanup_paths.append(out_path)
            else:
                output_paths.append(out_path)

        for p in cleanup_paths:
            try:
                if isinstance(p, str) and os.path.exists(p):
                    os.remove(p)
            except Exception:
                pass

        return {
            "success": True,
            "output_paths": output_paths,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        logger.exception("[tasks.image_gen_upscale_batch] error: %s", e)
        return {
            "success": False,
            "error": _extract_generation_error_message(e, default="Image upscale failed"),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


# Text-to-Image tasks removed per deprecation request

@celery_app.task(name="tasks.image_gen_text_to_image_batch")
def image_gen_text_to_image_batch_task(
    *,
    provider_id: str,
    model_id: str,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
    items: List[Dict[str, Any]],  # {output_path|output_uri, prompt?, init_image_path?}
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
    run_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Run text-to-image via a provider for a batch of items.

    Saves generated images to the specified output paths and returns a list of output paths.
    Supports optional per-item prompts and optional init_image_path for image-to-image conditioning.
    """
    try:
        prov = (provider_id or "").strip().lower()
        if prov == "replicate":
            from ai.vision.providers.replicate import generate_text_to_image  # lazy import
        elif prov == "atlascloud":
            from ai.vision.providers.atlascloud import generate_text_to_image  # lazy import
        else:
            raise RuntimeError(f"Unsupported provider: {provider_id}")

        output_paths: List[str] = []
        cleanup_paths: List[str] = []
        items_context: List[Dict[str, Any]] = []
        partial_error: Optional[str] = None
        partial_cancelled = False
        emitted_index = 0
        for item_index, it in enumerate(items or []):
            if _is_run_paused(run_id):
                partial_cancelled = True
                break
            raw_out = it.get("output_path") or it.get("output_uri")
            out_path = _to_abs(raw_out)
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)

            # Prefer per-item prompt/options if provided
            it_prompt = (it.get("prompt") or prompt or "").strip()
            if not it_prompt:
                raise RuntimeError("Missing prompt for text-to-image item")
            it_options = dict(it.get("options") or options or {})
            base_model_id = str(model_id or "").split(":", 1)[0].strip()
            if prov == "replicate" and base_model_id == "openai/gpt-image-2" and owner_id and not it_options.get("user_id"):
                it_options["user_id"] = owner_id

            init_img_raw = it.get("init_image_path") or it.get("init_image_uri") or it.get("image_path")
            init_img_path = None
            init_img_paths = []
            raw_multi_uris = it.get("image_uris")
            if isinstance(raw_multi_uris, list) and raw_multi_uris:
                for u in raw_multi_uris:
                    if not isinstance(u, str) or not u:
                        continue
                    try:
                        init_img_paths.append(
                            ensure_local_path(
                                _to_abs(u),
                                suffix=_safe_image_suffix(u),
                            )
                        )
                    except Exception:
                        init_img_paths.append(_to_abs(u))
            if init_img_raw:
                try:
                    init_img_path = ensure_local_path(
                        _to_abs(init_img_raw),
                        suffix=_safe_image_suffix(init_img_raw),
                    )
                except Exception:
                    init_img_path = _to_abs(init_img_raw)
            if not init_img_paths and init_img_path:
                init_img_paths = [init_img_path]

            # Support multiple prompts (newline-separated)
            sub_prompts = [p.strip() for p in it_prompt.split('\n') if p.strip()]
            
            try:
                for i, sub_p in enumerate(sub_prompts):
                    if _is_run_paused(run_id):
                        partial_cancelled = True
                        break

                    # Determine output path for this sub-prompt
                    if i == 0:
                        current_out_path = out_path
                    else:
                        # Append suffix for subsequent prompts: path/to/image.png -> path/to/image_i.png
                        root, ext = os.path.splitext(out_path)
                        current_out_path = f"{root}_{i}{ext}"

                    num_outputs = 1
                    try:
                        raw_num_outputs = it_options.get("number_of_images")
                        if raw_num_outputs is not None:
                            num_outputs = max(1, int(raw_num_outputs))
                    except Exception:
                        num_outputs = 1

                    data = generate_text_to_image(
                        model_id=model_id,
                        prompt=sub_p,
                        init_image_path=init_img_path,
                        init_image_paths=init_img_paths,
                        options=it_options,
                        strict_init=bool(init_img_paths),
                        should_cancel=lambda: _is_run_paused(run_id),
                        return_all=num_outputs > 1,
                    )
                    data_items = data if isinstance(data, list) else [data]
                    for image_index, image_bytes in enumerate(data_items):
                        image_out_path = current_out_path
                        if image_index > 0:
                            img_root, img_ext = os.path.splitext(current_out_path)
                            image_out_path = f"{img_root}_img_{image_index}{img_ext}"

                        with open(image_out_path, "wb") as f:
                            f.write(image_bytes)
                        uploaded_url = _upload_and_get_url(image_out_path, owner_id=owner_id, workflow_id=workflow_id, step_id=step_id)
                        final_uri = uploaded_url or image_out_path
                        if uploaded_url:
                            output_paths.append(uploaded_url)
                            cleanup_paths.append(image_out_path)
                        else:
                            output_paths.append(image_out_path)

                        try:
                            items_context.append(
                                {
                                    "item_index": item_index,
                                    "prompt_index": i,
                                    "variant_index": image_index,
                                    "prompt_at_generation": sub_p,
                                    "init_image_path": init_img_paths[0] if init_img_paths else init_img_path,
                                    "output_path": image_out_path,
                                    "output_uri": final_uri,
                                }
                            )
                        except Exception:
                            pass

                        if run_id:
                            try:
                                _publish_item_ready_event(
                                    run_id=run_id,
                                    uri=final_uri,
                                    step_id=step_id,
                                    item_index=item_index,
                                    prompt_index=i,
                                    prompt_at_generation=sub_p,
                                    producer="image.gen.text_to_image_batch",
                                )
                            except Exception:
                                pass
                        emitted_index += 1
                if partial_cancelled:
                    break
            except Exception as e_item:
                _msg = str(e_item)
                if "execution cancelled" in _msg.lower():
                    partial_cancelled = True
                    break
                logger.exception("[tasks.image_gen_text_to_image_batch] item error: %s", _msg)
                partial_error = _msg
                break

        for p in cleanup_paths:
            try:
                if isinstance(p, str) and os.path.exists(p):
                    os.remove(p)
            except Exception:
                pass

        return {
            "success": partial_error is None,
            "cancelled": partial_cancelled,
            "error": partial_error,
            "output_paths": output_paths,
            "workflow_id": workflow_id,
            "step_id": step_id,
            "items_context": items_context,
        }
    except Exception as e:
        logger.exception("[tasks.image_gen_text_to_image_batch] error: %s", e)
        return {
            "success": False,
            "error": _extract_generation_error_message(e, default="Image generation failed"),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
