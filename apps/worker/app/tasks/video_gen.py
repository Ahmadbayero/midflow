from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple
import os
import logging
import uuid
import mimetypes
import subprocess
import tempfile
import shutil
import re
from urllib.parse import urlparse

import requests

from app.celery_app import celery_app
from ai.utils.image_loader import ensure_local_path
from ai.utils.image_loader import resolve_supabase_url

logger = logging.getLogger(__name__)


def _safe_image_suffix(path_or_url: Optional[str], default: str = ".png") -> str:
    try:
        raw = str(path_or_url or "")
        if not raw:
            return default
        if raw.startswith("http://") or raw.startswith("https://"):
            raw = urlparse(raw).path or ""
        ext = os.path.splitext(raw)[1].lower().strip()
        if ext in {".png", ".PNG", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff"}:
            return ext
    except Exception:
        pass
    return default


def _should_preserve_remote_image_urls(provider_id: Optional[str], model_id: Optional[str]) -> bool:
    prov = str(provider_id or "").strip().lower()
    base_model = str(model_id or "").strip().split(":", 1)[0]
    return prov == "replicate" and base_model == "wan-video/wan-2.6-i2v"


def _resolve_video_image_input(
    raw_path: Optional[str],
    *,
    provider_id: Optional[str],
    model_id: Optional[str],
) -> str:
    resolved = _to_abs(raw_path)
    if _should_preserve_remote_image_urls(provider_id, model_id) and isinstance(resolved, str):
        if resolved.startswith("/storage/v1/") or resolved.startswith("storage/v1/"):
            return resolve_supabase_url(resolved) or resolved
        if resolved.startswith("http://") or resolved.startswith("https://"):
            return resolved
    return ensure_local_path(resolved, suffix=_safe_image_suffix(raw_path))


def _is_atlascloud_seedance_model(model_id: Optional[str]) -> bool:
    base_model = str(model_id or "").strip().split(":", 1)[0].lower()
    return base_model in {
        "atlascloud/sedeo-2.0",
        "atlascloud/sedeo-2.0-fast",
        "bytedance/seedance-2.0",
        "bytedance/seedance-2.0/text-to-video",
        "bytedance/seedance-2.0/image-to-video",
        "bytedance/seedance-2.0/reference-to-video",
        "bytedance/seedance-2.0-fast",
        "bytedance/seedance-2.0-fast/text-to-video",
        "bytedance/seedance-2.0-fast/image-to-video",
        "bytedance/seedance-2.0-fast/reference-to-video",
    }


def _resolve_atlascloud_image_input(
    raw_path: Optional[str],
    *,
    model_id: Optional[str],
    owner_id: Optional[str],
    workflow_id: Optional[str],
    step_id: Optional[str],
) -> Optional[str]:
    if not isinstance(raw_path, str) or not raw_path:
        return None
    resolved = _to_abs(raw_path)
    if not isinstance(resolved, str) or not resolved:
        return resolved
    if resolved.startswith("/storage/v1/") or resolved.startswith("storage/v1/"):
        return resolve_supabase_url(resolved) or resolved
    if resolved.startswith("http://") or resolved.startswith("https://"):
        return resolved
    if _is_atlascloud_seedance_model(model_id):
        uploaded = _upload_and_get_url(
            resolved,
            owner_id=owner_id,
            workflow_id=workflow_id,
            step_id=step_id,
        )
        if uploaded:
            return uploaded
    return resolved


def _probe_video_size(path: str) -> Tuple[Optional[int], Optional[int]]:
    """Best-effort probe of a video's width/height using ffmpeg.

    Returns (width, height) or (None, None) on failure.
    """
    try:
        # ffmpeg prints stream info to stderr
        proc = subprocess.run(
            ["ffmpeg", "-hide_banner", "-i", path],
            capture_output=True,
            text=True,
        )
        info = proc.stderr or proc.stdout or ""
        # Look for patterns like ", 1920x1080" or " 1080x1920"
        m = re.search(r"[ ,](?P<w>\d+)x(?P<h>\d+)[ ,]", info)
        if not m:
            return None, None
        w = int(m.group("w"))
        h = int(m.group("h"))
        if w <= 0 or h <= 0:
            return None, None
        return w, h
    except Exception:
        return None, None


def _has_audio_stream(path: str) -> bool:
    try:
        proc = subprocess.run(
            ["ffmpeg", "-hide_banner", "-i", path],
            capture_output=True,
            text=True,
        )
        info = proc.stderr or proc.stdout or ""
        return "Audio:" in info
    except Exception:
        return True


def _map_visual_transition_type(raw: Optional[str]) -> str:
    transition = str(raw or "").strip().lower()
    mapping = {
        "crossfade": "fade",
        "wipe_left": "wipeleft",
        "slide_left": "slideleft",
        "dip_to_black": "fadeblack",
        "none": "fade",
    }
    return mapping.get(transition, "fade")


def _resolve_visual_transition(prev_seg: Dict[str, Any], cur_seg: Dict[str, Any]) -> Tuple[str, float, float]:
    prev_clip = prev_seg.get("clip") if isinstance(prev_seg.get("clip"), dict) else {}
    cur_clip = cur_seg.get("clip") if isinstance(cur_seg.get("clip"), dict) else {}
    try:
        prev_end = float(prev_seg.get("end", 0) or 0)
    except Exception:
        prev_end = 0.0
    try:
        cur_start = float(cur_seg.get("start", 0) or 0)
    except Exception:
        cur_start = 0.0
    overlap_duration = max(0.0, prev_end - cur_start)

    transition = cur_clip.get("transition") if isinstance(cur_clip, dict) else None
    transition_type = "none"
    if isinstance(transition, dict):
        requested_prev = str(transition.get("previousClipId") or "")
        prev_id = str(prev_clip.get("id") or "")
        if not requested_prev or requested_prev == prev_id:
            transition_type = str(transition.get("type") or "none").strip().lower() or "none"

    if overlap_duration > 0:
        effect_duration = overlap_duration if transition_type != "none" else min(0.03, overlap_duration)
        effect_duration = max(0.001, min(effect_duration, overlap_duration))
        return _map_visual_transition_type(transition_type), overlap_duration, effect_duration

    return _map_visual_transition_type("none"), 0.0, 0.001


def _is_non_empty_local_file(path: Optional[str]) -> bool:
    try:
        if not isinstance(path, str) or not path:
            return False
        if path.startswith("http://") or path.startswith("https://"):
            return True
        return os.path.exists(path) and os.path.getsize(path) > 0
    except Exception:
        return False


def _extract_chain_keyframe(video_path: str, keyframe_path: str) -> Optional[str]:
    """Best-effort keyframe extraction for sequential chaining.

    We first try a near-end frame (intended last-frame chaining). If that
    fails or yields an empty file, we fall back to the first frame so chaining
    still remains image-conditioned instead of silently degrading.
    """
    attempts: List[List[str]] = [
        ["ffmpeg", "-y", "-sseof", "-0.1", "-i", video_path, "-vframes", "1", keyframe_path],
        ["ffmpeg", "-y", "-i", video_path, "-vf", "select=eq(n\\,0)", "-vframes", "1", keyframe_path],
    ]
    for a_idx, cmd in enumerate(attempts):
        try:
            result = subprocess.run(cmd, capture_output=True, text=True)
            if result.returncode == 0 and _is_non_empty_local_file(keyframe_path):
                return keyframe_path
            logger.warning(
                "[video_chain] keyframe extraction attempt %d failed for %s: rc=%s stderr=%s",
                a_idx,
                video_path,
                result.returncode,
                (result.stderr or "")[:300],
            )
        except Exception:
            logger.exception("[video_chain] keyframe extraction attempt %d crashed for %s", a_idx, video_path)
    return None


def _to_abs(path: str) -> str:
    """Convert static-style paths into absolute paths under STATIC_ROOT.

    HTTP/HTTPS URLs (including Supabase storage URLs) are returned unchanged so
    that higher-level helpers like ensure_local_path can download them when
    needed. This avoids treating remote URLs as local filesystem paths.
    """
    if not isinstance(path, str):
        return path
    # Remote URLs: leave as-is
    if path.startswith("http://") or path.startswith("https://"):
        return path
    static_root = os.getenv("STATIC_ROOT", "/static")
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
    return os.path.join(static_root, path)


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
        key = f"users/{uid}/workflows/{wid}/steps/{sid}/{uuid.uuid4().hex}_{fname}" if (uid and wid and sid) else f"uploads/{uuid.uuid4().hex}_{fname}"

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
        return signed or f"{supabase_url}/storage/v1/object/{bucket}/{key}"
    except Exception:
        return None


@celery_app.task(name="tasks.video_gen_text_to_video_batch")
def video_gen_text_to_video_batch_task(
    *,
    provider_id: str,
    model_id: str,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
    items: List[Dict[str, Any]],
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Run text-to-video generation via a provider (Replicate) for a batch of items.

    Saves generated videos to the specified output paths and returns a list of output paths.
    """
    try:
        prov = (provider_id or "").strip().lower()
        if prov == "replicate":
            from ai.vision.providers.replicate import (
                generate_text_to_video_result,  # lazy import
            )
        elif prov == "atlascloud":
            from ai.vision.providers.atlascloud import (
                generate_text_to_video_result,  # lazy import
            )
        else:
            raise RuntimeError(f"Unsupported provider: {provider_id}")


        output_paths: List[str] = []
        for it in items or []:
            raw_out = it.get("output_path") or it.get("output_uri")
            if not raw_out:
                raise RuntimeError("Missing output path for video item")
            out_path = _to_abs(raw_out)
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)

            # Use per-item prompt if present; otherwise fall back to the global prompt.
            it_prompt = (it.get("prompt") or prompt or "").strip()
            if not it_prompt:
                raise RuntimeError("Missing prompt for text-to-video item")
            it_options = it.get("options") or options or {}

            res = generate_text_to_video_result(
                model_id=model_id,
                prompt=it_prompt,
                options=it_options,
            )
            data = res.get("bytes") if isinstance(res, dict) else None
            url = res.get("url") if isinstance(res, dict) else None

            if data is not None:
                # Normal path: we have video bytes, write to disk and upload.
                with open(out_path, "wb") as f:
                    f.write(data)
                uploaded_url = _upload_and_get_url(
                    out_path,
                    owner_id=owner_id,
                    workflow_id=workflow_id,
                    step_id=step_id,
                )
                if uploaded_url:
                    output_paths.append(uploaded_url)
                    try:
                        os.remove(out_path)
                    except Exception:
                        pass
                else:
                    output_paths.append(out_path)
            elif isinstance(url, str) and url:
                # Fallback: worker could not download the video (e.g. DNS
                # failure reaching replicate.delivery), but the provider
                # returned a usable URL. Surface that URL directly so the UI
                # can still play the video.
                output_paths.append(url)
            else:
                raise RuntimeError("Replicate output did not contain a video URL or bytes")

        return {
            "success": True,
            "output_paths": output_paths,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        logger.exception("[tasks.video_gen_text_to_video_batch] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.video_gen_video_lipsync_batch")
def video_gen_video_lipsync_batch_task(
    *,
    provider_id: str,
    model_id: str,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
    items: List[Dict[str, Any]],
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    try:
        if provider_id != "replicate":
            raise RuntimeError(f"Unsupported provider: {provider_id}")

        model_base = (model_id or "").split(":", 1)[0].strip()
        supported_models = {
            "sync/lipsync-2-pro": "video",
            "veed/fabric-1.0": "image",
        }
        expected_input = supported_models.get(model_base)
        if expected_input is None:
            raise RuntimeError(f"Unsupported lipsync model: {model_id}")

        from ai.vision.providers.replicate import generate_video_lipsync  # lazy import

        output_paths: List[str] = []
        cleanup_paths: List[str] = []

        for it in items or []:
            raw_image = it.get("image_path") or it.get("image_uri")
            raw_video = it.get("video_path") or it.get("video_uri")
            raw_audio = it.get("audio_path") or it.get("audio_uri")
            raw_out = it.get("output_path") or it.get("output_uri")

            if expected_input == "image" and not raw_image:
                raise RuntimeError("Missing input image for talking-head lipsync item")
            if expected_input == "video" and not raw_video:
                raise RuntimeError("Missing input video for lipsync item")
            if not raw_audio:
                raise RuntimeError("Missing input audio for lipsync item")
            if not raw_out:
                raise RuntimeError("Missing output path for lipsync item")

            image_path = None
            if raw_image:
                try:
                    image_path = _resolve_video_image_input(
                        raw_image,
                        provider_id=provider_id,
                        model_id=model_id,
                    )
                except Exception:
                    image_path = _to_abs(raw_image)

            video_path = None
            if raw_video:
                try:
                    video_path = ensure_local_path(
                        _to_abs(raw_video),
                        suffix=os.path.splitext(str(raw_video))[1] or ".mp4",
                    )
                except Exception:
                    video_path = _to_abs(raw_video)

            try:
                audio_path = ensure_local_path(
                    _to_abs(raw_audio),
                    suffix=os.path.splitext(str(raw_audio))[1] or ".wav",
                )
            except Exception:
                audio_path = _to_abs(raw_audio)

            out_path = _to_abs(raw_out)
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)

            it_options = it.get("options") or options or {}

            data = generate_video_lipsync(
                model_id=model_id,
                audio_path=audio_path,
                image_path=image_path,
                video_path=video_path,
                prompt=None,
                options=it_options,
            )

            with open(out_path, "wb") as f:
                f.write(data)

            uploaded_url = _upload_and_get_url(
                out_path,
                owner_id=owner_id,
                workflow_id=workflow_id,
                step_id=step_id,
            )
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
        logger.exception("[tasks.video_gen_video_lipsync_batch] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.video_gen_video_to_video_batch")
def video_gen_video_to_video_batch_task(
    *,
    provider_id: str,
    model_id: str,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
    items: List[Dict[str, Any]],  # {image_uri|image_path, video_uri|video_path, output_uri|output_path, prompt?, options?}
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Run video-to-video control generation via Replicate for a batch of items.

    This is intended for models like `kwaivgi/kling-v2.6-motion-control` that
    take a driving image + input video + text prompt and return a new video.
    """
    try:
        if provider_id != "replicate":
            raise RuntimeError(f"Unsupported provider: {provider_id}")

        # Hard-limit this task to the Kling motion-control model so that the
        # corresponding tool/step only supports this specific model. If a
        # different model_id is provided (e.g., from older workflows that used
        # WAN I2V defaults), override it to the expected Kling model instead of
        # failing the entire run.
        expected_model = "kwaivgi/kling-v2.6-motion-control"
        if (model_id or "").split(":")[0] != expected_model.split(":")[0]:
            logger.warning(
                "[tasks.video_gen_video_to_video_batch] overriding model_id '%s' to expected Kling model '%s'",
                model_id,
                expected_model,
            )
            model_id = expected_model

        from ai.vision.providers.replicate import generate_video_to_video_control  # lazy import

        output_paths: List[str] = []
        cleanup_paths: List[str] = []

        for it in items or []:
            raw_image = it.get("image_path") or it.get("image_uri")
            raw_video = it.get("video_path") or it.get("video_uri")
            raw_out = it.get("output_path") or it.get("output_uri")

            if not raw_image:
                raise RuntimeError("Missing driving image for video-to-video item")
            if not raw_video:
                raise RuntimeError("Missing input video for video-to-video item")
            if not raw_out:
                raise RuntimeError("Missing output path for video-to-video item")

            # Resolve image path; allow remote/Supabase URLs via ensure_local_path.
            try:
                image_path = _resolve_video_image_input(
                    raw_image,
                    provider_id=provider_id,
                    model_id=model_id,
                )
            except Exception:
                image_path = _to_abs(raw_image)

            # Resolve video path; allow remote/Supabase URLs via ensure_local_path.
            try:
                video_path = ensure_local_path(
                    _to_abs(raw_video),
                    suffix=os.path.splitext(str(raw_video))[1] or ".mp4",
                )
            except Exception:
                video_path = _to_abs(raw_video)

            out_path = _to_abs(raw_out)
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)

            it_prompt = (it.get("prompt") or prompt or "").strip()
            it_options = it.get("options") or options or {}

            data = generate_video_to_video_control(
                model_id=model_id,
                image_path=image_path,
                video_path=video_path,
                prompt=it_prompt or None,
                options=it_options,
            )

            with open(out_path, "wb") as f:
                f.write(data)

            uploaded_url = _upload_and_get_url(
                out_path,
                owner_id=owner_id,
                workflow_id=workflow_id,
                step_id=step_id,
            )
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
        logger.exception("[tasks.video_gen_video_to_video_batch] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.video_gen_image_to_video_batch")
def video_gen_image_to_video_batch_task(
    *,
    provider_id: str,
    model_id: str,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
    items: List[Dict[str, Any]],
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Run image-to-video generation via a provider (Replicate) for a batch of items.

    Each item must provide an init image, and may optionally provide an end image.
    """
    try:

        prov = (provider_id or "").strip().lower()
        if prov == "replicate":
            from ai.vision.providers.replicate import (
                generate_image_to_video_result,  # lazy import
            )
        elif prov == "atlascloud":
            from ai.vision.providers.atlascloud import (
                generate_image_to_video_result,  # lazy import
            )
        else:
            raise RuntimeError(f"Unsupported provider: {provider_id}")

        output_paths: List[str] = []
        for it in items or []:
            raw_out = it.get("output_path") or it.get("output_uri")
            if not raw_out:
                raise RuntimeError("Missing output path for video item")
            out_path = _to_abs(raw_out)
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)

            ref_uris = it.get("ref_image_uris") or []
            init_raw = it.get("init_image_path") or it.get("init_image_uri") or it.get("image_path")
            init_path = None
            if init_raw:
                init_path = init_raw
                if prov == "atlascloud":
                    init_path = _resolve_atlascloud_image_input(
                        init_raw,
                        model_id=model_id,
                        owner_id=owner_id,
                        workflow_id=workflow_id,
                        step_id=step_id,
                    )
                else:
                    # Allow remote/Supabase paths by resolving them to a local temp file
                    # when necessary via ensure_local_path. Local static paths still go
                    # through _to_abs first.
                    try:
                        init_path = _resolve_video_image_input(
                            init_raw,
                            provider_id=provider_id,
                            model_id=model_id,
                        )
                    except Exception:
                        # Best-effort: fall back to raw path resolution; generate_image_to_video
                        # will surface a clearer error if it cannot be opened.
                        init_path = _to_abs(init_raw)
            else:
                has_ref_images = isinstance(ref_uris, list) and any(isinstance(r, str) and r for r in ref_uris)
                if not has_ref_images:
                    raise RuntimeError("Missing init image for image-to-video item")

            end_raw = it.get("end_image_path") or it.get("end_image_uri")
            if end_raw:
                if prov == "atlascloud":
                    end_path = _resolve_atlascloud_image_input(
                        end_raw,
                        model_id=model_id,
                        owner_id=owner_id,
                        workflow_id=workflow_id,
                        step_id=step_id,
                    )
                else:
                    try:
                        end_path = _resolve_video_image_input(
                            end_raw,
                            provider_id=provider_id,
                            model_id=model_id,
                        )
                    except Exception:
                        end_path = _to_abs(end_raw)
            else:
                end_path = None

            # Optional reference images for models that support additional
            # conditioning frames (e.g., Type A video style with >2 images).
            extra_paths: List[str] = []
            try:
                if isinstance(ref_uris, list):
                    for r in ref_uris:
                        if not isinstance(r, str) or not r:
                            continue
                        try:
                            if prov == "atlascloud":
                                p = _resolve_atlascloud_image_input(
                                    r,
                                    model_id=model_id,
                                    owner_id=owner_id,
                                    workflow_id=workflow_id,
                                    step_id=step_id,
                                )
                            else:
                                p = _resolve_video_image_input(
                                    r,
                                    provider_id=provider_id,
                                    model_id=model_id,
                                )
                        except Exception:
                            p = _to_abs(r)
                        extra_paths.append(p)
            except Exception:
                extra_paths = []

            reference_video_raw = it.get("reference_video_path") or it.get("reference_video_uri")
            if reference_video_raw:
                if prov == "atlascloud":
                    reference_video_path = _to_abs(reference_video_raw)
                    if isinstance(reference_video_path, str) and (
                        reference_video_path.startswith("/storage/v1/") or reference_video_path.startswith("storage/v1/")
                    ):
                        reference_video_path = resolve_supabase_url(reference_video_path) or reference_video_path
                else:
                    try:
                        reference_video_path = _to_abs(reference_video_raw)
                        reference_video_path = ensure_local_path(
                            reference_video_path,
                            suffix=os.path.splitext(str(reference_video_raw))[1] or ".mp4",
                        )
                    except Exception:
                        reference_video_path = _to_abs(reference_video_raw)
            else:
                reference_video_path = None

            it_prompt = (it.get("prompt") or prompt or "").strip()
            it_options = it.get("options") or options or {}

            gen_kwargs: Dict[str, Any] = {
                "model_id": model_id,
                "init_image_path": init_path,
                "end_image_path": end_path,
                "prompt": it_prompt or None,
                "options": it_options,
                "extra_image_paths": extra_paths or None,
            }
            if reference_video_path and prov in {"replicate", "atlascloud"}:
                gen_kwargs["reference_video_path"] = reference_video_path

            res = generate_image_to_video_result(**gen_kwargs)
            data = res.get("bytes") if isinstance(res, dict) else None
            url = res.get("url") if isinstance(res, dict) else None

            if data is not None:
                # Normal path: we have video bytes, write to disk and upload.
                with open(out_path, "wb") as f:
                    f.write(data)
                uploaded_url = _upload_and_get_url(
                    out_path,
                    owner_id=owner_id,
                    workflow_id=workflow_id,
                    step_id=step_id,
                )
                if uploaded_url:
                    output_paths.append(uploaded_url)
                    try:
                        os.remove(out_path)
                    except Exception:
                        pass
                else:
                    output_paths.append(out_path)
            elif isinstance(url, str) and url:
                # Fallback: worker could not download the video (e.g. DNS
                # failure reaching replicate.delivery), but the provider
                # returned a usable URL. Surface that URL directly so the UI
                # can still play the video.
                output_paths.append(url)
            else:
                raise RuntimeError("Replicate output did not contain a video URL or bytes")

        return {
            "success": True,
            "output_paths": output_paths,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        logger.exception("[tasks.video_gen_image_to_video_batch] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.video_gen_image_to_video_sequential")
def video_gen_image_to_video_sequential_task(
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
    """Run image-to-video sequentially where later clips may depend on previous outputs.

    Each item can specify:
      - prompt (falls back to global prompt)
      - init_image_path/init_image_uri (explicit)
      - init_from_prev: bool (if true for i>0, uses previous clip's last frame)
      - init_from_index: int (0-based index to use as init, based on earlier clips' last frames)

    The task emits one short video clip per item (no concatenation).
    """
    # If a global prompt is provided, split into per-item prompts by newline.
    prompt_lines: List[str] = []
    if isinstance(prompt, str):
        prompt_lines = [ln.strip() for ln in prompt.splitlines() if ln.strip()]

    logger.info(
        "[tasks.video_gen_image_to_video_sequential] Called with provider=%s model=%s prompt=%s items=%d",
        provider_id,
        model_id,
        (prompt[:50] if isinstance(prompt, str) else None),
        len(items or []),
    )
    for idx, it in enumerate(items or []):
        # Derive an item-level prompt if not already set.
        it_prompt_raw = it.get("prompt")
        if not it_prompt_raw and prompt_lines:
            line_idx = min(idx, len(prompt_lines) - 1)
            it_prompt_raw = prompt_lines[line_idx]
            it["prompt"] = it_prompt_raw
        elif not it_prompt_raw:
            it_prompt_raw = prompt or ""

        logger.info(
            "[tasks.video_gen_image_to_video_sequential] Item[%d]: output=%s prompt=%s init_image=%s",
            idx,
            it.get("output_uri") or it.get("output_path"),
            (it_prompt_raw or "")[:50],
            it.get("init_image_uri") or it.get("init_image_path"),
        )

    temp_dir: Optional[str] = None
    try:

        prov = (provider_id or "").strip().lower()
        if prov == "replicate":
            from ai.vision.providers.replicate import (
                generate_image_to_video,  # lazy import
                generate_text_to_video,
            )
        elif prov == "atlascloud":
            from ai.vision.providers.atlascloud import (
                generate_image_to_video,  # lazy import
                generate_text_to_video,
            )
        else:
            raise RuntimeError(f"Unsupported provider: {provider_id}")

        # Directory for extracted keyframes used as init images for chained clips.
        temp_dir = tempfile.mkdtemp(prefix="video_seq_")

        output_paths: List[str] = []
        # Store keyframes by clip index so init_from_prev/init_from_index can
        # resolve deterministically even if an extraction attempt is skipped.
        resolved_keyframes_by_index: Dict[int, str] = {}
        generated_video_paths: List[str] = []
        cleanup_paths: List[str] = []

        for idx, it in enumerate(items or []):
            raw_out = it.get("output_path") or it.get("output_uri")
            if not raw_out:
                raise RuntimeError("Missing output path for video item")
            out_path = _to_abs(raw_out)
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)

            it_prompt = (it.get("prompt") or prompt or "").strip()
            it_options = it.get("options") or options or {}

            # Resolve init image for this clip
            init_img_path: Optional[str] = None
            init_img_raw = it.get("init_image_path") or it.get("init_image_uri") or it.get("image_path")
            if init_img_raw:
                try:
                    if prov == "atlascloud":
                        init_img_path = _resolve_atlascloud_image_input(
                            init_img_raw,
                            model_id=model_id,
                            owner_id=owner_id,
                            workflow_id=workflow_id,
                            step_id=step_id,
                        )
                    else:
                        init_img_path = _resolve_video_image_input(
                            init_img_raw,
                            provider_id=provider_id,
                            model_id=model_id,
                        )
                except Exception:
                    init_img_path = _to_abs(init_img_raw)
            else:
                # infer from previous or from specific index
                if bool(it.get("init_from_prev")) and idx > 0:
                    prev_idx = idx - 1
                    init_img_path = resolved_keyframes_by_index.get(prev_idx)
                    if not _is_non_empty_local_file(init_img_path):
                        init_img_path = None
                        if prev_idx < len(generated_video_paths):
                            retry_keyframe_path = os.path.join(temp_dir, f"keyframe_retry_{prev_idx:04d}.png")
                            regenerated = _extract_chain_keyframe(generated_video_paths[prev_idx], retry_keyframe_path)
                            if regenerated:
                                init_img_path = regenerated
                                resolved_keyframes_by_index[prev_idx] = regenerated
                                cleanup_paths.append(regenerated)
                else:
                    try:
                        ref_idx = it.get("init_from_index")
                        if isinstance(ref_idx, int) and ref_idx >= 0:
                            init_img_path = resolved_keyframes_by_index.get(ref_idx)
                            if not _is_non_empty_local_file(init_img_path):
                                init_img_path = None
                                if ref_idx < len(generated_video_paths):
                                    retry_keyframe_path = os.path.join(temp_dir, f"keyframe_retry_{ref_idx:04d}.png")
                                    regenerated = _extract_chain_keyframe(generated_video_paths[ref_idx], retry_keyframe_path)
                                    if regenerated:
                                        init_img_path = regenerated
                                        resolved_keyframes_by_index[ref_idx] = regenerated
                                        cleanup_paths.append(regenerated)
                    except Exception:
                        pass

            end_img_raw = it.get("end_image_path") or it.get("end_image_uri")
            end_img_path: Optional[str] = None
            if end_img_raw:
                try:
                    if prov == "atlascloud":
                        end_img_path = _resolve_atlascloud_image_input(
                            end_img_raw,
                            model_id=model_id,
                            owner_id=owner_id,
                            workflow_id=workflow_id,
                            step_id=step_id,
                        )
                    else:
                        end_img_path = _resolve_video_image_input(
                            end_img_raw,
                            provider_id=provider_id,
                            model_id=model_id,
                        )
                except Exception:
                    end_img_path = _to_abs(end_img_raw)

            ref_uris = it.get("ref_image_uris") or []
            extra_paths: List[str] = []
            try:
                if isinstance(ref_uris, list):
                    for r in ref_uris:
                        if not isinstance(r, str) or not r:
                            continue
                        try:
                            if prov == "atlascloud":
                                p = _resolve_atlascloud_image_input(
                                    r,
                                    model_id=model_id,
                                    owner_id=owner_id,
                                    workflow_id=workflow_id,
                                    step_id=step_id,
                                )
                            else:
                                p = _resolve_video_image_input(
                                    r,
                                    provider_id=provider_id,
                                    model_id=model_id,
                                )
                        except Exception:
                            p = _to_abs(r)
                        extra_paths.append(p)
            except Exception:
                extra_paths = []

            reference_video_raw = it.get("reference_video_path") or it.get("reference_video_uri")
            if reference_video_raw:
                if prov == "atlascloud":
                    reference_video_path = _to_abs(reference_video_raw)
                    if isinstance(reference_video_path, str) and (
                        reference_video_path.startswith("/storage/v1/") or reference_video_path.startswith("storage/v1/")
                    ):
                        reference_video_path = resolve_supabase_url(reference_video_path) or reference_video_path
                else:
                    try:
                        reference_video_path = _to_abs(reference_video_raw)
                        reference_video_path = ensure_local_path(
                            reference_video_path,
                            suffix=os.path.splitext(str(reference_video_raw))[1] or ".mp4",
                        )
                    except Exception:
                        reference_video_path = _to_abs(reference_video_raw)
            else:
                reference_video_path = None

            text_only = bool(it.get("text_only"))
            if not init_img_path and not text_only and not extra_paths and not reference_video_path:
                raise RuntimeError("Missing init image for image-to-video sequential item")

            if text_only and not init_img_path:
                # Prompt-only chaining: first clip can be generated via text-to-video.
                if not it_prompt:
                    raise RuntimeError("Missing prompt for text-to-video sequential item")
                data = generate_text_to_video(
                    model_id=model_id,
                    prompt=it_prompt,
                    options=it_options,
                )
            else:
                logger.info(
                    "[tasks.video_gen_image_to_video_sequential] Item[%d] resolved init=%s prompt_len=%d",
                    idx,
                    (init_img_path or "")[:120],
                    len(it_prompt or ""),
                )
                data = generate_image_to_video(
                    model_id=model_id,
                    init_image_path=init_img_path,
                    end_image_path=end_img_path,
                    prompt=it_prompt or None,
                    options=it_options,
                    extra_image_paths=extra_paths or None,
                    reference_video_path=reference_video_path,
                )
            with open(out_path, "wb") as f:
                f.write(data)
            generated_video_paths.append(out_path)

            # Extract last frame from this clip as an image to chain into later clips.
            try:
                keyframe_path = os.path.join(temp_dir, f"keyframe_{idx:04d}.png")
                extracted = _extract_chain_keyframe(out_path, keyframe_path)
                if extracted:
                    resolved_keyframes_by_index[idx] = extracted
                    cleanup_paths.append(extracted)
                else:
                    logger.warning(
                        "[tasks.video_gen_image_to_video_sequential] Keyframe extraction failed for item %d",
                        idx,
                    )
            except Exception:
                logger.exception(
                    "[tasks.video_gen_image_to_video_sequential] Unexpected error while extracting keyframe for item %d",
                    idx,
                )

            uploaded_url = _upload_and_get_url(
                out_path,
                owner_id=owner_id,
                workflow_id=workflow_id,
                step_id=step_id,
            )
            if uploaded_url:
                output_paths.append(uploaded_url)
                cleanup_paths.append(out_path)
            else:
                output_paths.append(out_path)

        # Cleanup temporary files we created (keyframes and any local video copies)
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
        logger.exception("[tasks.video_gen_image_to_video_sequential] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    finally:
        if temp_dir and os.path.exists(temp_dir):
            try:
                shutil.rmtree(temp_dir)
            except Exception:
                pass


@celery_app.task(name="tasks.video_gen_auto_caption_batch")
def video_gen_auto_caption_batch_task(
    *,
    provider_id: str,
    model_id: str,
    options: Optional[Dict[str, Any]] = None,
    items: List[Dict[str, Any]],  # {video_path|video_uri, output_path|output_uri}
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Run video captioning via a provider (Replicate) for a batch of items.

    Each item must provide a video path/URI and an output path/URI. The
    underlying model (e.g., fictions-ai/autocaption) adds captions to the
    input video and returns a new captioned video file.
    """
    try:
        if provider_id != "replicate":
            raise RuntimeError(f"Unsupported provider: {provider_id}")

        from ai.vision.providers.replicate import generate_video_autocaption  # lazy import

        output_paths: List[str] = []
        cleanup_paths: List[str] = []

        for it in items or []:
            raw_video = it.get("video_path") or it.get("video_uri")
            raw_out = it.get("output_path") or it.get("output_uri")

            if not raw_video:
                raise RuntimeError("Missing video path/URI for auto-caption item")
            if not raw_out:
                raise RuntimeError("Missing output path for auto-caption item")

            # Resolve video path; allow remote/Supabase URLs via ensure_local_path.
            try:
                video_path = ensure_local_path(
                    _to_abs(raw_video),
                    suffix=os.path.splitext(str(raw_video))[1] or ".mp4",
                )
            except Exception:
                video_path = _to_abs(raw_video)

            out_path = _to_abs(raw_out)
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)

            it_options = it.get("options") or options or {}

            data = generate_video_autocaption(
                model_id=model_id,
                video_path=video_path,
                options=it_options,
            )

            with open(out_path, "wb") as f:
                f.write(data)

            uploaded_url = _upload_and_get_url(
                out_path,
                owner_id=owner_id,
                workflow_id=workflow_id,
                step_id=step_id,
            )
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
        logger.exception("[tasks.video_gen_auto_caption_batch] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.video_export_timeline")
def video_export_timeline_task(
    *,
    tracks: List[Dict[str, Any]],
    width: Optional[int] = None,
    height: Optional[int] = None,
    fps: Optional[int] = None,
    format: str = "mp4",
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Export a timeline to a video file using ffmpeg.

    Takes video track clips, trims them according to mediaOffset and duration,
    concatenates them in order, and optionally mixes in audio track.
    Returns the URL of the exported video.
    """
    temp_dir = None
    try:
        temp_dir = tempfile.mkdtemp(prefix="video_export_")
        
        # Find video, image, and audio tracks
        video_track = None
        image_track = None
        audio_track = None
        for t in tracks:
            tid = str(t.get("id", "")).lower()
            if tid == "video":
                video_track = t
            elif tid in ("image", "images"):
                image_track = t
            elif tid == "audio":
                audio_track = t

        # Build a combined list of visual segments from video + image tracks.
        # Priority at any given time is: video > image > audio. To keep the
        # implementation simple while matching editor behavior reasonably
        # well, we:
        #   - Always include all video clips
        #   - Only include image clips for time ranges that do not overlap any
        #     video clip (if they overlap at all, video wins and we drop the
        #     entire image clip)

        visual_segments: List[Dict[str, Any]] = []
        video_intervals: List[Tuple[float, float]] = []

        if video_track and video_track.get("clips"):
            video_clips = video_track.get("clips", [])
            for clip in video_clips:
                start = float(clip.get("startTime", 0) or 0)
                duration = float(clip.get("duration", 0) or 0)
                if duration <= 0:
                    end_t = float(clip.get("endTime", 0) or 0)
                    duration = end_t - start
                if duration <= 0:
                    continue
                end = start + duration
                video_intervals.append((start, end))
                visual_segments.append(
                    {
                        "kind": "video",
                        "clip": clip,
                        "start": start,
                        "end": end,
                    }
                )

        # Optionally add image clips as fallback visual segments when no
        # video is present for their time window.
        if image_track and image_track.get("clips"):
            image_clips = image_track.get("clips", [])
            for clip in image_clips:
                start = float(clip.get("startTime", 0) or 0)
                duration = float(clip.get("duration", 0) or 0)
                if duration <= 0:
                    end_t = float(clip.get("endTime", 0) or 0)
                    duration = end_t - start
                if duration <= 0:
                    continue
                end = start + duration

                # Drop image clip entirely if it overlaps any video interval,
                # since video has priority.
                has_overlap = False
                for v_start, v_end in video_intervals:
                    if not (end <= v_start or start >= v_end):
                        has_overlap = True
                        break
                if has_overlap:
                    continue

                visual_segments.append(
                    {
                        "kind": "image",
                        "clip": clip,
                        "start": start,
                        "end": end,
                    }
                )

        # Sort combined visual segments by timeline start; for ties, put
        # video segments before image segments to respect priority.
        visual_segments.sort(
            key=lambda s: (float(s.get("start", 0) or 0), 0 if s.get("kind") == "video" else 1)
        )

        # Compute master timeline end as the max of visual and audio ends so
        # that dark gaps and audio-only tails are preserved in the export.
        visual_max_end = 0.0
        for seg in visual_segments:
            try:
                e = float(seg.get("end", 0) or 0)
            except Exception:
                e = 0.0
            if e > visual_max_end:
                visual_max_end = e

        audio_max_end = 0.0
        if audio_track and audio_track.get("clips"):
            audio_clips = audio_track.get("clips", [])
            for clip in audio_clips:
                start = float(clip.get("startTime", 0) or 0)
                duration = float(clip.get("duration", 0) or 0)
                if duration <= 0:
                    end_t = float(clip.get("endTime", 0) or 0)
                    duration = end_t - start
                if duration <= 0:
                    continue
                end = start + duration
                if end > audio_max_end:
                    audio_max_end = end

        timeline_end = max(visual_max_end, audio_max_end)
        if timeline_end <= 0:
            raise RuntimeError("Timeline has no duration to export")

        # Expand visual segments to a full set of timeline segments by
        # inserting explicit black gaps wherever there is no visual clip.
        timeline_segments: List[Dict[str, Any]] = []
        cursor = 0.0
        for seg in visual_segments:
            try:
                start = float(seg.get("start", 0) or 0)
                end = float(seg.get("end", 0) or 0)
            except Exception:
                continue
            if end <= start:
                continue
            if start > cursor:
                timeline_segments.append(
                    {
                        "kind": "black",
                        "clip": None,
                        "start": cursor,
                        "end": start,
                    }
                )
            timeline_segments.append(seg)
            cursor = max(cursor, end)

        if cursor < timeline_end:
            timeline_segments.append(
                {
                    "kind": "black",
                    "clip": None,
                    "start": cursor,
                    "end": timeline_end,
                }
            )

        if not timeline_segments:
            # No visual clips at all; synthesize a single black segment for the
            # entire timeline duration so audio-only timelines can still be
            # exported as black video.
            timeline_segments.append(
                {
                    "kind": "black",
                    "clip": None,
                    "start": 0.0,
                    "end": timeline_end,
                }
            )

        # Determine target output resolution (crop-to-fill project size).
        # Priority: explicit width/height from API, otherwise infer from
        # the first source clip's native resolution.
        target_width: Optional[int] = int(width) if width else None
        target_height: Optional[int] = int(height) if height else None

        # Step 1: Download and render each timeline segment (video, image, or
        # black fill), scaling/cropping to the common target resolution so
        # concat works cleanly without stretching. We use crop-to-fill
        # (Option B).
        rendered_segments: List[Dict[str, Any]] = []
        for i, seg in enumerate(timeline_segments):
            kind = seg.get("kind") or "video"
            clip = seg.get("clip") or {}
            url = clip.get("url")

            # For video segments we honor mediaOffset; for image segments we
            # treat them as stills, starting at 0. Black segments are
            # synthetic and rendered with no source media.
            media_offset = 0.0
            if kind == "video":
                media_offset = float(clip.get("mediaOffset", 0) or 0)

            # Segment duration: prefer explicit clip.duration when present,
            # otherwise fall back to the timeline segment's [start,end] span.
            duration = float(clip.get("duration", 0) or 0)
            if duration <= 0:
                try:
                    start_t = float(seg.get("start", clip.get("startTime", 0) or 0) or 0)
                except Exception:
                    start_t = 0.0
                try:
                    end_t = float(seg.get("end", clip.get("endTime", 0) or 0) or 0)
                except Exception:
                    end_t = 0.0
                duration = end_t - start_t
            if duration <= 0:
                logger.warning(
                    "Segment %s (%s) has zero/negative duration, skipping",
                    i,
                    kind,
                )
                continue

            volume = float(
                clip.get("volume", 1.0) if clip.get("volume") is not None else 1.0
            )
            speed = float(
                clip.get("speed", 1.0) if clip.get("speed") is not None else 1.0
            )
            if speed <= 0:
                speed = 1.0

            local_src: Optional[str] = None
            if kind == "video":
                # Download the source file
                if not url:
                    raise RuntimeError(f"Segment {i} has no URL for video clip")
                local_src = ensure_local_path(url, suffix=".mp4")
            elif kind == "image":
                if not url:
                    raise RuntimeError(f"Segment {i} has no URL for image clip")
                # Image segment: allow any input format, re-encode to video
                local_src = ensure_local_path(url, suffix=".png")

            # Infer project resolution from first real source if not
            # provided. Black segments do not participate in inference.
            if local_src is not None and (target_width is None or target_height is None):
                src_w, src_h = _probe_video_size(local_src)
                if src_w and src_h:
                    if target_width is None:
                        target_width = src_w
                    if target_height is None:
                        target_height = src_h
                    logger.info(
                        "[video_export_timeline] Using inferred target resolution %sx%s",
                        target_width,
                        target_height,
                    )

            # Render with ffmpeg
            trimmed_path = os.path.join(temp_dir, f"clip_{i:04d}.mp4")

            cmd: List[str] = ["ffmpeg", "-y"]
            if kind == "video":
                # For sped-up video, we need to read a longer slice of the
                # source (duration * speed) and then compress the timeline
                # with setpts so that the final segment length on the
                # exported video matches the timeline duration.
                #
                # IMPORTANT: Place -t before -i so it acts as an *input*
                # duration (how much source to read) rather than an output
                # clamp. When combined with setpts, this allows slowed-down
                # clips (speed < 1.0) to extend beyond the source duration on
                # the timeline without the final render being truncated back
                # to the original length.
                input_duration = duration * speed if speed > 0 else duration
                cmd.extend([
                    "-ss",
                    str(media_offset),
                    "-t",
                    str(input_duration),
                    "-i",
                    local_src,
                ])
            elif kind == "image":
                # Still image -> short video segment
                cmd.extend([
                    "-loop",
                    "1",
                    "-i",
                    local_src,
                    "-t",
                    str(duration),
                    "-f",
                    "lavfi",
                    "-i",
                    "anullsrc=channel_layout=stereo:sample_rate=48000",
                ])
            else:
                # Black segment: synthesize solid color frames for the gap
                # duration at the target resolution. Fallback to 1920x1080 if
                # resolution is still unspecified.
                bw = target_width or 1920
                bh = target_height or 1080
                cmd.extend([
                    "-f",
                    "lavfi",
                    "-i",
                    f"color=c=black:s={bw}x{bh}:d={duration}",
                    "-f",
                    "lavfi",
                    "-i",
                    "anullsrc=channel_layout=stereo:sample_rate=48000",
                ])

            # Per-segment video filters: crop-to-fill to target resolution if
            # known, and apply a setpts filter for video speed when needed.
            vf_filters: List[str] = []
            if target_width and target_height:
                vf_filters.append(
                    f"scale={target_width}:{target_height}:force_original_aspect_ratio=increase"
                )
                vf_filters.append(f"crop={target_width}:{target_height}")

            if kind == "video" and abs(speed - 1.0) > 0.001:
                vf_filters.append(f"setpts=PTS/{speed}")

            if vf_filters:
                cmd.extend(["-vf", ",".join(vf_filters)])

            # Apply volume filter only for video segments (image segments have
            # no inherent audio).
            if kind == "video" and abs(volume - 1.0) > 0.01:
                cmd.extend(["-af", f"volume={volume}"])

            # Output settings
            if kind == "video":
                cmd.extend(
                    [
                        "-c:v",
                        "libx264",
                        "-preset",
                        "medium",
                        "-crf",
                        "18",
                        # Normalize audio sample rate/channels for all
                        # video-based segments so concat/mix are stable.
                        "-ar",
                        "48000",
                        "-ac",
                        "2",
                        "-c:a",
                        "aac",
                        "-b:a",
                        "128k",
                        "-movflags",
                        "+faststart",
                        trimmed_path,
                    ]
                )
            else:
                cmd.extend(
                    [
                        "-c:v",
                        "libx264",
                        "-preset",
                        "medium",
                        "-crf",
                        "18",
                        "-pix_fmt",
                        "yuv420p",
                        "-shortest",
                        "-ar",
                        "48000",
                        "-ac",
                        "2",
                        "-c:a",
                        "aac",
                        "-b:a",
                        "128k",
                        "-movflags",
                        "+faststart",
                        trimmed_path,
                    ]
                )

            logger.info(
                "Rendering %s segment %s: offset=%ss, duration=%ss",
                kind,
                i,
                media_offset,
                duration,
            )
            result = subprocess.run(cmd, capture_output=True, text=True)
            if result.returncode != 0:
                logger.error("ffmpeg render failed for segment %s: %s", i, result.stderr)
                raise RuntimeError(
                    f"Failed to render segment {i} ({kind}): {result.stderr[:500]}"
                )

            rendered_segments.append(
                {
                    "path": trimmed_path,
                    "kind": kind,
                    "clip": clip,
                    "start": float(seg.get("start", 0) or 0),
                    "end": float(seg.get("end", 0) or 0),
                    "duration": duration,
                    "has_audio": _has_audio_stream(trimmed_path),
                }
            )

        if not rendered_segments:
            raise RuntimeError("No clips were processed successfully")

        # Step 2: Concatenate all trimmed video clips
        # Output filename
        output_filename = f"export_{uuid.uuid4().hex}.{format}"
        output_path = os.path.join(temp_dir, output_filename)
        has_visual_overlap = any(
            float(rendered_segments[idx].get("start", 0) or 0) < float(rendered_segments[idx - 1].get("end", 0) or 0) - 1e-6
            for idx in range(1, len(rendered_segments))
        )

        if len(rendered_segments) == 1:
            shutil.copy2(rendered_segments[0]["path"], output_path)
        elif has_visual_overlap:
            transition_cmd: List[str] = ["ffmpeg", "-y"]
            ffmpeg_input_index = 0
            for seg in rendered_segments:
                seg["video_input_index"] = ffmpeg_input_index
                transition_cmd.extend(["-i", seg["path"]])
                ffmpeg_input_index += 1
                if seg.get("has_audio"):
                    seg["audio_input_index"] = seg["video_input_index"]
                else:
                    seg["audio_input_index"] = ffmpeg_input_index
                    transition_cmd.extend(
                        [
                            "-f",
                            "lavfi",
                            "-t",
                            str(max(float(seg.get("duration", 0) or 0), 0.05)),
                            "-i",
                            "anullsrc=channel_layout=stereo:sample_rate=48000",
                        ]
                    )
                    ffmpeg_input_index += 1

            filter_parts: List[str] = []
            video_label = f"[{int(rendered_segments[0]['video_input_index'])}:v]"
            audio_label = f"[{int(rendered_segments[0]['audio_input_index'])}:a]"
            current_output_duration = float(rendered_segments[0].get("end", rendered_segments[0].get("duration", 0)) or 0)

            for idx in range(1, len(rendered_segments)):
                seg = rendered_segments[idx]
                prev_seg = rendered_segments[idx - 1]
                transition_name, overlap_duration, effect_duration = _resolve_visual_transition(prev_seg, seg)
                try:
                    seg_start = float(seg.get("start", 0) or 0)
                except Exception:
                    seg_start = current_output_duration
                offset = max(0.0, min(seg_start, max(0.0, current_output_duration - effect_duration)))
                next_video_label = f"[v{idx}]"
                next_audio_label = f"[a{idx}]"
                filter_parts.append(
                    f"{video_label}[{int(seg['video_input_index'])}:v]xfade=transition={transition_name}:duration={effect_duration}:offset={offset}{next_video_label}"
                )
                filter_parts.append(
                    f"{audio_label}[{int(seg['audio_input_index'])}:a]acrossfade=d={effect_duration}:c1=tri:c2=tri{next_audio_label}"
                )
                video_label = next_video_label
                audio_label = next_audio_label
                try:
                    seg_end = float(seg.get("end", 0) or 0)
                except Exception:
                    seg_end = current_output_duration + float(seg.get("duration", 0) or 0) - overlap_duration
                current_output_duration = max(current_output_duration, seg_end)

            final_video_label = video_label
            if fps:
                filter_parts.append(f"{video_label}fps={int(fps)}[vfinal]")
                final_video_label = "[vfinal]"

            transition_cmd.extend(
                [
                    "-filter_complex",
                    ";".join(filter_parts),
                    "-map",
                    final_video_label,
                    "-map",
                    audio_label,
                    "-c:v",
                    "libx264",
                    "-preset",
                    "medium",
                    "-crf",
                    "18",
                    "-ar",
                    "48000",
                    "-ac",
                    "2",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "128k",
                    "-movflags",
                    "+faststart",
                    output_path,
                ]
            )

            logger.info("Compositing %s visual timeline segments with overlap-aware transitions", len(rendered_segments))
            result = subprocess.run(transition_cmd, capture_output=True, text=True)
            if result.returncode != 0:
                logger.error("ffmpeg transition composition failed: %s", result.stderr)
                raise RuntimeError(f"Failed to compose transitions: {result.stderr[:500]}")
        else:
            concat_list_path = os.path.join(temp_dir, "concat_list.txt")
            with open(concat_list_path, "w") as f:
                for seg in rendered_segments:
                    escaped = seg["path"].replace("'", "'\\''")
                    f.write(f"file '{escaped}'\n")

            concat_cmd = [
                "ffmpeg", "-y",
                "-f", "concat",
                "-safe", "0",
                "-i", concat_list_path,
            ]

            vf_filters = []
            if fps:
                vf_filters.append(f"fps={fps}")

            if vf_filters:
                concat_cmd.extend(["-vf", ",".join(vf_filters)])

            concat_cmd.extend([
                "-c:v", "libx264",
                "-preset", "medium",
                "-crf", "18",
                "-ar", "48000",
                "-ac", "2",
                "-c:a", "aac",
                "-b:a", "128k",
                "-movflags", "+faststart",
                output_path,
            ])

            logger.info(f"Concatenating {len(rendered_segments)} clips")
            result = subprocess.run(concat_cmd, capture_output=True, text=True)
            if result.returncode != 0:
                logger.error(f"ffmpeg concat failed: {result.stderr}")
                raise RuntimeError(f"Failed to concatenate clips: {result.stderr[:500]}")

        # Step 3: Handle audio track overlay if present.
        # We start from the concatenated video (with its own audio) and, if an
        # "audio" track exists, download & trim each audio clip, then use
        # adelay+amix to time-align and mix them. When an explicit audio track
        # is present, we treat it as the authoritative soundtrack and ignore
        # any embedded audio from the base video to avoid echo/doubling.

        final_output_path = output_path

        if audio_track and audio_track.get("clips"):
            try:
                audio_clips = audio_track.get("clips", [])
                # Sort audio clips by startTime so we have deterministic order
                audio_clips = sorted(
                    audio_clips,
                    key=lambda c: float(c.get("startTime", 0) or 0),
                )

                audio_segments: List[Dict[str, Any]] = []
                for idx, clip in enumerate(audio_clips):
                    url = clip.get("url")
                    if not url:
                        logger.warning("Audio clip %s has no URL, skipping", idx)
                        continue

                    media_offset = float(clip.get("mediaOffset", 0) or 0)
                    duration = float(clip.get("duration", 0) or 0)
                    if duration <= 0:
                        start_t = float(clip.get("startTime", 0) or 0)
                        end_t = float(clip.get("endTime", 0) or 0)
                        duration = end_t - start_t
                    if duration <= 0:
                        logger.warning("Audio clip %s has zero/negative duration, skipping", idx)
                        continue

                    # Timeline position where this clip begins (seconds)
                    start_time = float(clip.get("startTime", 0) or 0)
                    current_transition = clip.get("transition") if isinstance(clip.get("transition"), dict) else None

                    fade_in_duration = 0.0
                    if idx > 0 and isinstance(current_transition, dict):
                        prev_clip = audio_clips[idx - 1]
                        prev_id = str(prev_clip.get("id") or "")
                        current_prev_id = str(current_transition.get("previousClipId") or "")
                        current_type = str(current_transition.get("type") or "none").strip().lower()
                        if current_type == "audio_crossfade" and (not current_prev_id or current_prev_id == prev_id):
                            overlap = float(current_transition.get("duration") or 0) or max(
                                0.0,
                                float((audio_clips[idx - 1].get("endTime") or 0) or 0) - start_time,
                            )
                            fade_in_duration = max(0.0, min(duration, overlap))

                    fade_out_duration = 0.0
                    if idx + 1 < len(audio_clips):
                        next_clip = audio_clips[idx + 1]
                        next_transition = next_clip.get("transition") if isinstance(next_clip.get("transition"), dict) else None
                        next_type = str((next_transition or {}).get("type") or "none").strip().lower()
                        next_prev_id = str((next_transition or {}).get("previousClipId") or "")
                        if next_type == "audio_crossfade" and (not next_prev_id or next_prev_id == str(clip.get("id") or "")):
                            overlap = float((next_transition or {}).get("duration") or 0) or max(
                                0.0,
                                (start_time + duration) - float(next_clip.get("startTime", 0) or 0),
                            )
                            fade_out_duration = max(0.0, min(duration, overlap))

                    volume = float(
                        clip.get("volume", 1.0) if clip.get("volume") is not None else 1.0
                    )
                    speed = float(
                        clip.get("speed", 1.0) if clip.get("speed") is not None else 1.0
                    )

                    # Download the audio source
                    local_src = ensure_local_path(url, suffix=".m4a")

                    trimmed_audio_path = os.path.join(
                        temp_dir, f"audio_{idx:04d}.m4a"
                    )

                    # Input duration depends on speed
                    input_duration = duration * speed

                    cmd: List[str] = [
                        "ffmpeg",
                        "-y",
                        "-ss",
                        str(media_offset),
                        "-t",
                        str(input_duration),
                        "-i",
                        local_src,
                        "-vn",
                    ]

                    # Audio filters
                    af_filters: List[str] = []

                    if fade_in_duration > 0.001:
                        af_filters.append(f"afade=t=in:st=0:d={fade_in_duration}")
                    if fade_out_duration > 0.001:
                        fade_out_start = max(0.0, duration - fade_out_duration)
                        af_filters.append(f"afade=t=out:st={fade_out_start}:d={fade_out_duration}")

                    # Per-clip volume for audio track
                    if abs(volume - 1.0) > 0.01:
                        af_filters.append(f"volume={volume}")
                    
                    # Apply speed (atempo) filter
                    if abs(speed - 1.0) > 0.001:
                        # atempo supports 0.5 to 2.0. Chain if needed.
                        s = speed
                        while s > 2.0:
                            af_filters.append("atempo=2.0")
                            s /= 2.0
                        while s < 0.5:
                            af_filters.append("atempo=0.5")
                            s /= 0.5
                        if abs(s - 1.0) > 0.001:
                            af_filters.append(f"atempo={s}")

                    if af_filters:
                        cmd.extend(["-af", ",".join(af_filters)])

                    cmd.extend(
                        [
                            # Normalize audio track clips to common
                            # sample rate/channels so amix behaves
                            # consistently regardless of source.
                            "-ar",
                            "48000",
                            "-ac",
                            "2",
                            "-acodec",
                            "aac",
                            "-b:a",
                            "128k",
                            trimmed_audio_path,
                        ]
                    )

                    logger.info(
                        "Trimming audio clip %s: offset=%ss, duration=%ss, start_time=%ss",
                        idx,
                        media_offset,
                        duration,
                        start_time,
                    )
                    result = subprocess.run(cmd, capture_output=True, text=True)
                    if result.returncode != 0:
                        logger.error(
                            "ffmpeg audio trim failed for clip %s: %s",
                            idx,
                            result.stderr,
                        )
                        raise RuntimeError(
                            f"Failed to trim audio clip {idx}: {result.stderr[:500]}"
                        )

                    audio_segments.append(
                        {
                            "path": trimmed_audio_path,
                            "start_time": max(0.0, start_time),
                        }
                    )

                if audio_segments:
                    # Build ffmpeg command to mix video audio (input 0, if any)
                    # with each delayed audio segment.
                    mix_output_path = os.path.join(
                        temp_dir,
                        f"export_mixed_{uuid.uuid4().hex}.{format}",
                    )

                    mix_cmd: List[str] = [
                        "ffmpeg",
                        "-y",
                        "-i",
                        output_path,  # 0: video (+ base audio if present)
                    ]

                    # Additional inputs: one per trimmed audio segment
                    for seg in audio_segments:
                        mix_cmd.extend(["-i", seg["path"]])

                    filter_parts: List[str] = []

                    # Detect whether concatenated video has an audio stream
                    # so we can optionally mix it with the explicit audio
                    # track instead of muting it completely.
                    base_has_audio = _has_audio_stream(output_path)

                    mix_inputs = ""

                    # Optionally include the concatenated video's own audio
                    # stream as the first amix input when it exists so that
                    # exports preserve both the video track audio and any
                    # explicit timeline audio clips, matching the editor
                    # playback experience.
                    if base_has_audio:
                        mix_inputs += "[0:a]"

                    for idx, seg in enumerate(audio_segments):
                        in_index = idx + 1  # first audio segment is input 1
                        delay_ms = int(max(0.0, seg["start_time"]) * 1000)
                        # Apply the same delay to all channels of this input
                        filter_parts.append(
                            f"[{in_index}:a]adelay={delay_ms}|{delay_ms}[a{idx}]"
                        )
                        mix_inputs += f"[a{idx}]"

                    total_inputs = len(audio_segments) + (1 if base_has_audio else 0)
                    # Mix all inputs into a single stream and resample with
                    # a stable clock so audio does not glitch with different
                    # FPS settings. Disable amix normalization so that per-clip
                    # volumes correspond more directly to the editor's playback
                    # levels instead of being scaled down by the number of
                    # inputs.
                    filter_parts.append(
                        f"{mix_inputs}amix=inputs={total_inputs}:duration=longest:dropout_transition=0:normalize=0,aresample=async=1:first_pts=0[aout]"
                    )

                    filter_complex = ";".join(filter_parts)

                    mix_cmd.extend(
                        [
                            "-filter_complex",
                            filter_complex,
                            "-map",
                            "0:v",
                            "-map",
                            "[aout]",
                            "-shortest",  # clamp output to video duration to avoid long audio tails
                            "-c:v",
                            "copy",  # avoid re-encoding video
                            "-c:a",
                            "aac",
                            "-b:a",
                            "192k",
                            "-movflags",
                            "+faststart",
                            mix_output_path,
                        ]
                    )

                    logger.info(
                        "Mixing %s audio segments on top of video audio", len(audio_segments)
                    )
                    result = subprocess.run(
                        mix_cmd, capture_output=True, text=True
                    )
                    if result.returncode != 0:
                        logger.error("ffmpeg audio mix failed: %s", result.stderr)
                        raise RuntimeError(
                            f"Failed to mix audio track: {result.stderr[:500]}"
                        )

                    final_output_path = mix_output_path
            except Exception:
                # If audio mixing fails, log and fall back to video-only audio
                logger.exception("[tasks.video_export_timeline] audio mixing failed")

        # Step 4: Persist the result to the local static exports directory
        #
        # For timeline exports we no longer upload the rendered video to
        # Supabase storage. Instead, we always copy the final output file
        # into STATIC_ROOT/exports and return a /static/exports/... URL. This
        # avoids consuming long-term storage for transient editor exports
        # while still providing a direct URL the frontend can open.

        static_root = os.getenv("STATIC_ROOT", "/static")
        exports_dir = os.path.join(static_root, "exports")
        os.makedirs(exports_dir, exist_ok=True)

        # Use the basename of the final output path so that if audio mixing
        # produced a different file than the initial concat, we still copy
        # the correct artifact.
        final_basename = os.path.basename(final_output_path)
        final_path = os.path.join(exports_dir, final_basename)
        shutil.copy2(final_output_path, final_path)
        final_url = f"/static/exports/{final_basename}"

        return {
            "success": True,
            "output_url": final_url,
            "workflow_id": workflow_id,
        }

    except Exception as e:
        logger.exception("[tasks.video_export_timeline] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
        }
    finally:
        # Cleanup temp directory
        if temp_dir and os.path.exists(temp_dir):
            try:
                shutil.rmtree(temp_dir)
            except Exception:
                pass
