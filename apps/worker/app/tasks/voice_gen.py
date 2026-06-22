from __future__ import annotations

from typing import Any, Dict, List, Optional

import logging
import mimetypes
import os
import uuid

import requests

from app.celery_app import celery_app
from ai.utils.image_loader import resolve_supabase_url, ensure_local_path
from ai.utils.tts_provider import get_active_tts_provider_name, replicate_text_to_speech, replicate_text_to_speech_output, extract_replicate_audio_url, extract_replicate_audio_bytes, tts_supports_voice_change, tts_supports_voice_clone


logger = logging.getLogger(__name__)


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
    """Upload a local file to Supabase storage and return a signed URL.

    Mirrors the image/video helpers so audio artifacts are persisted in the
    same bucket layout and served via signed URLs when available.
    """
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


@celery_app.task(name="tasks.voice_gen_text_to_speech")
def voice_gen_text_to_speech_task(
    *,
    voice_id: str,
    model_id: str,
    text: Optional[str] = None,
    prompt: Optional[str] = None,
    output_format: str = "mp3_44100_128",
    voice_settings: Optional[Dict[str, Any]] = None,
    items: List[Dict[str, Any]],
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Run ElevenLabs Text-to-Speech for a batch of items.

    Each item may override the global text via an optional "text" field and
    must provide an "output_uri" (or legacy "output_path") indicating where
    the audio file should be written.

    When the script contains ElevenLabs-style audio tags such as ``[laughs]``
    or ``[excited]``, we automatically switch to the Eleven v3 (alpha) model
    (``model_id = "eleven_v3"``) which is designed for expressive tagged
    prompting. For plain text without tags, we respect the requested
    ``model_id`` (typically ``eleven_multilingual_v2`` or similar).
    """
    try:
        from ai.utils.elevenlabs import text_to_speech as _tts
        tts_provider = get_active_tts_provider_name(model_id)

        # -----------------------------
        # Model selection (v3 alpha vs default)
        # -----------------------------
        base_model_id = (model_id or "").strip()

        def _contains_v3_audio_tags(s: str) -> bool:
            """Heuristic detection of Eleven v3-style audio tags.

            We look for bracketed tags commonly used with Eleven v3 such as
            [laughs], [whispers], [excited], [sarcastic], [applause],
            [strong French accent], [sings], etc. This does not need to be
            perfect; it just needs to reliably catch typical tagged scripts.
            """
            if not s or "[" not in s or "]" not in s:
                return False
            lowered = s.lower()
            keywords = [
                "laugh", "whisper", "sigh", "exhale", "gasp", "giggle",
                "sarcastic", "curious", "excited", "crying", "snort",
                "mischiev", "applause", "clapping", "explosion", "gunshot",
                "swallow", "gulp", "accent", "sings", "singing", "woo",
                "fart", "pause", "professional", "sympathetic",
                "questioning", "reassuring", "cute",
            ]
            for kw in keywords:
                # match either at tag start or before closing bracket
                if f"[{kw}" in lowered or f" {kw}]" in lowered:
                    return True
            return False

        all_texts: List[str] = []
        for it in items or []:
            t = (it.get("text") or text or "").strip()
            if t:
                all_texts.append(t)

        use_v3 = any(_contains_v3_audio_tags(t) for t in all_texts)
        effective_model_id = os.getenv("ELEVENLABS_V3_MODEL_ID", "eleven_v3") if use_v3 else base_model_id

        logger.info(
            "[tasks.voice_gen_text_to_speech] provider=%s model_id=%s (tags_present=%s, requested=%s)",
            tts_provider,
            effective_model_id if tts_provider == "elevenlabs" else (model_id or ""),
            use_v3,
            base_model_id,
        )

        output_paths: List[str] = []
        for it in items or []:
            raw_out = it.get("output_path") or it.get("output_uri")
            if not raw_out:
                raise RuntimeError("Missing output path for TTS item")
            current_text = (it.get("text") or text or "").strip()
            if not current_text:
                raise RuntimeError("Missing text for TTS item")

            out_path = _to_abs(raw_out)
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)

            is_public = str(workflow_id or "").startswith("public-tool-session:") or str(workflow_id or "").startswith("public-tool:")

            if tts_provider == "replicate" and is_public:
                raw_output = replicate_text_to_speech_output(
                    model_id=model_id,
                    text=current_text,
                    voice_id=voice_id,
                    voice_settings=voice_settings,
                    style_prompt=prompt,
                )
                direct_url = extract_replicate_audio_url(raw_output)
                if direct_url:
                    output_paths.append(direct_url)
                    continue
                audio_bytes = extract_replicate_audio_bytes(raw_output)
            elif tts_provider == "replicate":
                audio_bytes = replicate_text_to_speech(
                    model_id=model_id,
                    text=current_text,
                    voice_id=voice_id,
                    voice_settings=voice_settings,
                    style_prompt=prompt,
                )
            else:
                audio_bytes = _tts(
                    voice_id=voice_id,
                    text=current_text,
                    model_id=effective_model_id,
                    output_format=output_format,
                    voice_settings=voice_settings,
                )
            with open(out_path, "wb") as f:
                f.write(audio_bytes)

            uploaded_url = _upload_and_get_url(out_path, owner_id=owner_id, workflow_id=workflow_id, step_id=step_id)
            if uploaded_url:
                output_paths.append(uploaded_url)
                try:
                    if isinstance(out_path, str) and os.path.exists(out_path):
                        os.remove(out_path)
                except Exception:
                    pass
            else:
                output_paths.append(out_path)

        return {
            "success": True,
            "output_paths": output_paths,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        logger.exception("[tasks.voice_gen_text_to_speech] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.audio_transcribe")
def audio_transcribe_task(
    *,
    provider_id: str,
    model_id: str,
    audio_uri: str,
    options: Optional[Dict[str, Any]] = None,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    try:
        prov = (provider_id or "").strip().lower()
        if prov != "replicate":
            raise RuntimeError(f"Unsupported provider: {provider_id}")

        from ai.vision.providers.replicate import generate_audio_transcription

        if not isinstance(audio_uri, str) or not audio_uri:
            raise RuntimeError("audio_uri is required for transcription")

        local_path = ensure_local_path(_to_abs(audio_uri), suffix=os.path.splitext(str(audio_uri))[1] or ".mp3")
        result = generate_audio_transcription(
            model_id=model_id,
            audio_path=local_path,
            options=options or {},
        )

        segments = result.get("segments") if isinstance(result, dict) else result
        detected_language = ""
        if isinstance(result, dict):
            detected_language = str(result.get("detected_language") or result.get("language") or "")

        return {
            "success": True,
            "segments": segments,
            "detected_language": detected_language,
            "result": result,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        logger.exception("[tasks.audio_transcribe] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.voice_gen_speech_to_speech")
def voice_gen_speech_to_speech_task(
    *,
    voice_id: str,
    model_id: str,
    output_format: str = "mp3_44100_128",
    voice_settings: Optional[Dict[str, Any]] = None,
    items: List[Dict[str, Any]] = None,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Run ElevenLabs Speech-to-Speech (Voice Changer) for a batch of items.

    Each item must provide an ``input_uri`` (audio or video up to 50MB) and an
    ``output_uri`` indicating where the converted audio file should be
    written. The task resolves the input URIs to local files (downloading
    when necessary), enforces the 50MB size limit, calls the ElevenLabs STS
    API, saves the results, and uploads them to Supabase when configured.
    """
    try:
        if not tts_supports_voice_change():
            raise RuntimeError("Voice changing is unavailable for the active TTS provider")
        from ai.utils.elevenlabs import speech_to_speech_convert as _sts, list_models as _list_models

        if not isinstance(items, list) or not items:
            raise RuntimeError("items list is required for speech-to-speech task")

        max_bytes = 50 * 1024 * 1024  # 50MB limit from ElevenLabs docs

        # Resolve the requested model_id to one that supports voice conversion.
        # ElevenLabs exposes this via the can_do_voice_conversion flag on models
        # returned from GET /v1/models. If the requested model does not support
        # voice conversion, fall back to the first compatible model.
        resolved_model_id: str = model_id
        try:
            models = _list_models(timeout_sec=15) or []

            def _model_id(m: Dict[str, Any]) -> Optional[str]:
                # Recent APIs typically use "model_id"; older ones may use "id".
                mid = m.get("model_id") or m.get("id")
                return str(mid) if isinstance(mid, str) and mid.strip() else None

            # Filter to models that can do voice conversion.
            vc_models: List[Dict[str, Any]] = []
            for m in models:
                if not isinstance(m, dict):
                    continue
                if not m.get("can_do_voice_conversion"):
                    continue
                if _model_id(m):
                    vc_models.append(m)

            if vc_models:
                # Prefer the user-selected model if it supports voice conversion.
                requested = str(model_id) if isinstance(model_id, str) and model_id else None
                chosen_id: Optional[str] = None
                if requested:
                    for m in vc_models:
                        mid = _model_id(m)
                        if mid == requested:
                            chosen_id = requested
                            break
                # Otherwise, fall back to the first voice-conversion-capable model.
                if not chosen_id:
                    chosen_id = _model_id(vc_models[0]) or requested
                if isinstance(chosen_id, str) and chosen_id:
                    resolved_model_id = chosen_id
        except Exception:
            # Best-effort only; fall back to the originally requested model on error.
            resolved_model_id = model_id

        output_paths: List[str] = []
        for it in items:
            if not isinstance(it, dict):
                continue

            input_uri = it.get("input_uri")
            output_uri = it.get("output_uri") or it.get("output_audio_uri")
            if not input_uri or not output_uri:
                raise RuntimeError("Each item must include input_uri and output_uri for speech-to-speech")

            # Ensure we have a local file for the input media. For remote URLs
            # we let ensure_local_path download to a temp file.
            # Use .mp4 as a generic suffix for mixed audio/video inputs.
            local_input = ensure_local_path(input_uri, suffix=".mp4")

            try:
                size_bytes = os.path.getsize(local_input)
            except OSError:
                size_bytes = 0
            if size_bytes and size_bytes > max_bytes:
                raise RuntimeError(
                    f"Input media exceeds 50MB limit for ElevenLabs Voice Changer (got {size_bytes} bytes)"
                )

            out_path = _to_abs(output_uri)
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)

            audio_bytes = _sts(
                voice_id=voice_id,
                audio_path=local_input,
                model_id=resolved_model_id,
                output_format=output_format,
                voice_settings=voice_settings,
            )

            with open(out_path, "wb") as f:
                f.write(audio_bytes)

            uploaded_url = _upload_and_get_url(
                out_path,
                owner_id=owner_id,
                workflow_id=workflow_id,
                step_id=step_id,
            )
            if uploaded_url:
                output_paths.append(uploaded_url)
                try:
                    if isinstance(out_path, str) and os.path.exists(out_path):
                        os.remove(out_path)
                except Exception:
                    pass
            else:
                output_paths.append(out_path)

        return {
            "success": True,
            "output_paths": output_paths,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        logger.exception("[tasks.voice_gen_speech_to_speech] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.voice_gen_voice_clone")
def voice_gen_voice_clone_task(
    *,
    audio_uri: str,
    name: str,
    description: Optional[str] = None,
    labels: Optional[Dict[str, Any]] = None,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Clone a voice in ElevenLabs from an input audio sample.

    This task resolves the input URI to a local file (downloading if necessary)
    and calls the ElevenLabs voice cloning API. It returns the JSON payload
    from ElevenLabs (including the new voice_id) in the "result" field.
    """
    try:
        if not tts_supports_voice_clone():
            raise RuntimeError("Voice cloning is unavailable for the active TTS provider")
        from ai.utils.elevenlabs import create_voice_clone

        if not isinstance(audio_uri, str) or not audio_uri:
            raise RuntimeError("audio_uri is required for voice cloning")
        if not isinstance(name, str) or not name.strip():
            raise RuntimeError("name is required for voice cloning")

        # Ensure we have a local file path for the sample audio
        # Use .mp3 as a safe default suffix when downloading URLs.
        local_path = ensure_local_path(audio_uri, suffix=".mp3")

        result = create_voice_clone(
            audio_path=local_path,
            name=name.strip(),
            description=description,
            labels=labels,
        )

        return {
            "success": True,
            "result": result,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        logger.exception("[tasks.voice_gen_voice_clone] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
