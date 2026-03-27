from __future__ import annotations

from typing import Any, Dict, Optional

import json
import logging
import mimetypes
import os

import requests


logger = logging.getLogger(__name__)


def _get_base_url() -> str:
    """Return the ElevenLabs API base URL.

    Defaults to the public API base but can be overridden via ELEVENLABS_BASE_URL.
    """
    base = (os.getenv("ELEVENLABS_BASE_URL", "") or "").strip()
    if not base:
        base = "https://api.elevenlabs.io"
    return base.rstrip("/")


def _require_api_key() -> str:
    """Return the ElevenLabs API key from environment.

    Looks for ELEVENLABS_API_KEY first, then XI_API_KEY as a fallback.
    """
    key = (os.getenv("ELEVENLABS_API_KEY", "") or os.getenv("XI_API_KEY", "") or "").strip()
    if not key:
        raise RuntimeError("ELEVENLABS_API_KEY (or XI_API_KEY) not set in environment")
    return key


def text_to_speech(
    *,
    voice_id: str,
    text: str,
    model_id: str,
    output_format: str = "mp3_44100_128",
    voice_settings: Optional[Dict[str, Any]] = None,
    extra_body: Optional[Dict[str, Any]] = None,
    timeout_sec: int = 60,
) -> bytes:
    """Call ElevenLabs Text-to-Speech API and return raw audio bytes.

    This is a small, dependency-free HTTP helper so worker tasks can
    synthesize speech without pulling in the official SDK.
    """
    if not isinstance(voice_id, str) or not voice_id:
        raise ValueError("voice_id is required for ElevenLabs TTS")
    if not isinstance(text, str) or not text.strip():
        raise ValueError("text is required for ElevenLabs TTS")
    if not isinstance(model_id, str) or not model_id:
        raise ValueError("model_id is required for ElevenLabs TTS")

    api_key = _require_api_key()
    base_url = _get_base_url()

    # The output format is passed as a query parameter, e.g.
    #   /v1/text-to-speech/{voice_id}?output_format=mp3_44100_128
    url = f"{base_url}/v1/text-to-speech/{voice_id}"
    if output_format:
        url = f"{url}?output_format={output_format}"

    headers = {
        "xi-api-key": api_key,
        "Content-Type": "application/json",
    }

    body: Dict[str, Any] = {
        "text": text,
        "model_id": model_id,
    }
    if voice_settings:
        body["voice_settings"] = voice_settings
    if extra_body:
        for k, v in extra_body.items():
            # Do not overwrite core fields unless explicitly intended.
            if k in ("text", "model_id"):
                continue
            body[k] = v

    logger.info("[elevenlabs] TTS request model=%s voice=%s format=%s len(text)=%d", model_id, voice_id, output_format, len(text))

    resp = requests.post(url, json=body, headers=headers, timeout=timeout_sec)
    try:
        resp.raise_for_status()
    except Exception:
        # Log a short snippet of the response body for debugging.
        snippet = resp.text[:200] if isinstance(resp.text, str) else str(resp.text)
        logger.error("[elevenlabs] TTS error status=%s body=%s", resp.status_code, snippet)
        raise

    return resp.content


def speech_to_speech_convert(
    *,
    voice_id: str,
    audio_path: str,
    model_id: str,
    output_format: str = "mp3_44100_128",
    voice_settings: Optional[Dict[str, Any]] = None,
    extra_body: Optional[Dict[str, Any]] = None,
    timeout_sec: int = 300,
) -> bytes:
    """Call ElevenLabs Speech-to-Speech (Voice Changer) API.

    This helper streams an existing audio or video file to ElevenLabs and
    returns the converted audio bytes. The caller is responsible for
    ensuring that ``audio_path`` points to a local file and that it
    satisfies any upstream size limits (e.g., 50MB for video).
    """
    if not isinstance(voice_id, str) or not voice_id:
        raise ValueError("voice_id is required for ElevenLabs speech-to-speech")
    if not isinstance(audio_path, str) or not audio_path:
        raise ValueError("audio_path is required for ElevenLabs speech-to-speech")
    if not isinstance(model_id, str) or not model_id:
        raise ValueError("model_id is required for ElevenLabs speech-to-speech")

    api_key = _require_api_key()
    base_url = _get_base_url()

    # The output format is passed as a query parameter, mirroring the
    # text-to-speech API.
    url = f"{base_url}/v1/speech-to-speech/{voice_id}"
    if output_format:
        url = f"{url}?output_format={output_format}"

    headers = {
        "xi-api-key": api_key,
        # Let requests set the multipart boundary Content-Type.
    }

    data: Dict[str, Any] = {
        "model_id": model_id,
    }
    if voice_settings:
        data["voice_settings"] = voice_settings
    if extra_body:
        for k, v in extra_body.items():
            if k in ("model_id",):
                continue
            data[k] = v

    mime = mimetypes.guess_type(audio_path)[0] or "application/octet-stream"

    logger.info(
        "[elevenlabs] STS request model=%s voice=%s format=%s file=%s",
        model_id,
        voice_id,
        output_format,
        audio_path,
    )

    with open(audio_path, "rb") as f:
        files = {
            "audio": (os.path.basename(audio_path), f, mime),
        }
        resp = requests.post(url, data=data, files=files, headers=headers, timeout=timeout_sec)

    try:
        resp.raise_for_status()
    except Exception:
        snippet = resp.text[:200] if isinstance(resp.text, str) else str(resp.text)
        logger.error("[elevenlabs] STS error status=%s body=%s", resp.status_code, snippet)
        raise

    return resp.content


def create_voice_clone(
    *,
    audio_path: str,
    name: str,
    description: Optional[str] = None,
    labels: Optional[Dict[str, Any]] = None,
    extra_fields: Optional[Dict[str, Any]] = None,
    timeout_sec: int = 120,
) -> Dict[str, Any]:
    """Create a cloned voice in ElevenLabs using an audio sample.

    This wraps POST /v1/voices/add using multipart/form-data. The caller is
    responsible for ensuring `audio_path` points to a local file.
    """
    if not isinstance(audio_path, str) or not audio_path:
        raise ValueError("audio_path is required for voice cloning")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("name is required for voice cloning")

    api_key = _require_api_key()
    base_url = _get_base_url()
    url = f"{base_url}/v1/voices/add"

    headers = {
        "xi-api-key": api_key,
    }

    data: Dict[str, Any] = {"name": name}
    if isinstance(description, str) and description.strip():
        data["description"] = description.strip()
    if labels:
        # ElevenLabs expects labels as a JSON-encoded object in a string field.
        try:
            if isinstance(labels, str):
                data["labels"] = labels
            else:
                data["labels"] = json.dumps(labels)
        except Exception:
            # If JSON encoding fails, skip labels rather than failing the whole request.
            logger.warning("[elevenlabs] Failed to encode labels for voice clone; skipping labels")
    if extra_fields:
        for k, v in extra_fields.items():
            # Avoid clobbering required fields unless explicitly intended.
            if k in ("name", "description", "labels"):
                continue
            data[k] = v

    mime = mimetypes.guess_type(audio_path)[0] or "audio/mpeg"
    logger.info("[elevenlabs] Voice clone request name=%s audio=%s mime=%s", name, audio_path, mime)

    with open(audio_path, "rb") as f:
        files = [
            (
                "files",
                (os.path.basename(audio_path), f, mime),
            )
        ]
        resp = requests.post(url, headers=headers, data=data, files=files, timeout=timeout_sec)

    try:
        resp.raise_for_status()
    except Exception:
        snippet = resp.text[:200] if isinstance(resp.text, str) else str(resp.text)
        logger.error("[elevenlabs] Voice clone error status=%s body=%s", resp.status_code, snippet)
        raise

    try:
        payload = resp.json()  # type: ignore[no-any-return]
    except Exception:
        logger.warning("[elevenlabs] Voice clone response not JSON; returning empty dict")
        payload = {}
    if not isinstance(payload, dict):
        payload = {"raw": payload}
    return payload


def list_models(timeout_sec: int = 30) -> Any:
    """List models available in the ElevenLabs account.

    Wraps GET /v1/models and returns the raw JSON payload. Most callers will
    see a list[dict], but some API variants may wrap this in a {"models": [...]} dict.
    """
    api_key = _require_api_key()
    base_url = _get_base_url()
    url = f"{base_url}/v1/models"

    headers = {
        "xi-api-key": api_key,
    }

    logger.info("[elevenlabs] Listing models")
    resp = requests.get(url, headers=headers, timeout=timeout_sec)
    try:
        resp.raise_for_status()
    except Exception:
        snippet = resp.text[:200] if isinstance(resp.text, str) else str(resp.text)
        logger.error("[elevenlabs] List models error status=%s body=%s", resp.status_code, snippet)
        raise

    try:
        payload = resp.json()
    except Exception:
        logger.warning("[elevenlabs] List models response not JSON; returning empty list")
        return []

    # Most recent APIs return a top-level list; some older variants may wrap
    # models in a {"models": [...]} dict. Normalize to a list[dict].
    if isinstance(payload, list):
        return payload
    if isinstance(payload, dict):
        models = payload.get("models")
        if isinstance(models, list):
            return models
    return []


def list_voices(timeout_sec: int = 30) -> Dict[str, Any]:
    """List voices available in the ElevenLabs account.

    Wraps GET /v1/voices and returns the raw JSON payload (typically
    `{"voices": [...]}`).
    """
    api_key = _require_api_key()
    base_url = _get_base_url()
    url = f"{base_url}/v1/voices"

    headers = {
        "xi-api-key": api_key,
    }

    logger.info("[elevenlabs] Listing voices")
    resp = requests.get(url, headers=headers, timeout=timeout_sec)
    try:
        resp.raise_for_status()
    except Exception:
        snippet = resp.text[:200] if isinstance(resp.text, str) else str(resp.text)
        logger.error("[elevenlabs] List voices error status=%s body=%s", resp.status_code, snippet)
        raise

    try:
        payload = resp.json()  # type: ignore[no-any-return]
    except Exception:
        logger.warning("[elevenlabs] List voices response not JSON; returning empty payload")
        payload = {"voices": []}
    if not isinstance(payload, dict):
        payload = {"raw": payload}
    return payload
