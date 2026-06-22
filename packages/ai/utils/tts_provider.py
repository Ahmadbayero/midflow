from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple
import base64
import os

import requests

from ai.vision.providers.replicate import _find_input_props, _get_model_schema, _normalize_model_id, _replicate_run_with_retries


ELEVEN_V3_VOICES: List[Dict[str, Any]] = [
    {"id": "21m00Tcm4TlvDq8ikWAM", "voice_id": "21m00Tcm4TlvDq8ikWAM", "name": "Rachel", "category": "premade", "description": "Conversational, professional", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "29vD33N1CtxCmqQRPOHJ", "voice_id": "29vD33N1CtxCmqQRPOHJ", "name": "Drew", "category": "premade", "description": "News anchor, direct", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "2EiwWnXF2V4jndOJ75FP", "voice_id": "2EiwWnXF2V4jndOJ75FP", "name": "Clyde", "category": "premade", "description": "Video game voice, calm", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "5Q0t7uMc9ZUB5b96409y", "voice_id": "5Q0t7uMc9ZUB5b96409y", "name": "Paul", "category": "premade", "description": "Reading voice, steady", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "9F4KAnw3Yv9f97902467", "voice_id": "9F4KAnw3Yv9f97902467", "name": "Aria", "category": "premade", "description": "Expressive, female", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "AZnzlk1XvdvUeBnXmlld", "voice_id": "AZnzlk1XvdvUeBnXmlld", "name": "Domi", "category": "premade", "description": "Conversational, clear", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "CYw3kZ02Hs0563khs1Fj", "voice_id": "CYw3kZ02Hs0563khs1Fj", "name": "Dave", "category": "premade", "description": "Conversational, clear male", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "CwhThb5708g6Sg097M8a", "voice_id": "CwhThb5708g6Sg097M8a", "name": "Roger", "category": "premade", "description": "Deep male reading voice", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "D38z5qC7E9q3498897p2", "voice_id": "D38z5qC7E9q3498897p2", "name": "Fin", "category": "premade", "description": "Video game voice, energetic", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "EXAVITQu4vr4xnSDxMaL", "voice_id": "EXAVITQu4vr4xnSDxMaL", "name": "Sarah", "category": "premade", "description": "Expressive, professional female", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "GBv7mTt0atIp3u8bY699", "voice_id": "GBv7mTt0atIp3u8bY699", "name": "James", "category": "premade", "description": "Deep male reading voice", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "RILOU7YmBhvwJGDGjNmP", "voice_id": "RILOU7YmBhvwJGDGjNmP", "name": "Jane", "category": "premade", "description": "Professional Audiobook Reader", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "Juniper", "voice_id": "Juniper", "name": "Juniper", "category": "premade", "description": "Expressive female voice", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "Arabella", "voice_id": "Arabella", "name": "Arabella", "category": "premade", "description": "Expressive female voice", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "tnSpp4vdxKPjI9w0GnoV", "voice_id": "tnSpp4vdxKPjI9w0GnoV", "name": "Hope", "category": "premade", "description": "Upbeat and Clear", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "Bradford", "voice_id": "Bradford", "name": "Bradford", "category": "premade", "description": "Expressive male voice", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "Reginald", "voice_id": "Reginald", "name": "Reginald", "category": "premade", "description": "Expressive male voice", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "Gaming", "voice_id": "Gaming", "name": "Gaming", "category": "premade", "description": "Energetic voice", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "Bj9UqZbhQsanLzgalpEG", "voice_id": "Bj9UqZbhQsanLzgalpEG", "name": "Austin", "category": "premade", "description": "Deep, Raspy and Authentic", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "Kuon", "voice_id": "Kuon", "name": "Kuon", "category": "premade", "description": "Expressive voice", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "exsUS4vynmxd379XN4yO", "voice_id": "exsUS4vynmxd379XN4yO", "name": "Blondie", "category": "premade", "description": "Eleven v3 voice", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "BpjGufoPiobT79j2vtj4", "voice_id": "BpjGufoPiobT79j2vtj4", "name": "Priyanka", "category": "premade", "description": "Calm, Neutral and Relaxed", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "Alexandra", "voice_id": "Alexandra", "name": "Alexandra", "category": "premade", "description": "Expressive voice", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "Monika", "voice_id": "Monika", "name": "Monika", "category": "premade", "description": "Expressive voice", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "Mark", "voice_id": "Mark", "name": "Mark", "category": "premade", "description": "Expressive voice", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
    {"id": "Grimblewood", "voice_id": "Grimblewood", "name": "Grimblewood", "category": "premade", "description": "Expressive voice", "labels": {"provider": "replicate", "family": "eleven_v3"}, "preview_url": None},
]


QWEN_VOICES: List[Dict[str, Any]] = [
    {"id": "Aiden", "voice_id": "Aiden", "name": "Aiden", "category": "preset", "description": "Qwen preset voice", "labels": {"provider": "replicate", "family": "qwen3_tts"}, "preview_url": None},
]


GEMINI_FLASH_TTS_VOICES: List[Dict[str, Any]] = [
    # google/gemini-3.1-flash-tts voice enum from schema
    *[
        {"id": v, "voice_id": v, "name": v, "category": "preset", "description": "Gemini Flash TTS voice", "labels": {"provider": "replicate", "family": "gemini_flash_tts"}, "preview_url": None}
        for v in [
            "Achernar",
            "Achird",
            "Algenib",
            "Algieba",
            "Alnilam",
            "Aoede",
            "Autonoe",
            "Callirrhoe",
            "Charon",
            "Despina",
            "Enceladus",
            "Erinome",
            "Fenrir",
            "Gacrux",
            "Iapetus",
            "Kore",
            "Laomedeia",
            "Leda",
            "Orus",
            "Pulcherrima",
            "Puck",
            "Rasalgethi",
            "Sadachbia",
            "Sadaltager",
            "Schedar",
            "Sulafat",
            "Umbriel",
            "Vindemiatrix",
            "Zephyr",
            "Zubenelgenubi",
        ]
    ]
]


def normalize_tts_provider_name(value: Any) -> Optional[str]:
    normalized = str(value or "").strip().lower()
    if normalized in {"replicate", "elevenlabs"}:
        return normalized
    return None


def _infer_tts_provider_name_from_model_id(model_id: Optional[str]) -> Optional[str]:
    normalized = str(model_id or "").strip().lower()
    if not normalized:
        return None
    if "/" in normalized:
        return "replicate"
    return None


def get_active_tts_provider_name(model_id: Optional[str] = None) -> str:
    inferred = _infer_tts_provider_name_from_model_id(model_id)
    if inferred:
        return inferred
    return normalize_tts_provider_name(os.getenv("TTS_PROVIDER")) or "replicate"


def get_default_tts_model_id() -> str:
    provider = get_active_tts_provider_name()
    if provider == "replicate":
        return str(
            os.getenv("REPLICATE_TTS_MODEL_ID")
            or os.getenv("TTS_MODEL_ID")
            or "google/gemini-3.1-flash-tts"
        ).strip()
    return str(
        os.getenv("ELEVENLABS_TTS_MODEL_ID")
        or os.getenv("TTS_MODEL_ID")
        or "eleven_v3"
    ).strip()


def tts_supports_voice_change() -> bool:
    return get_active_tts_provider_name() != "replicate"


def tts_supports_voice_clone() -> bool:
    return get_active_tts_provider_name() != "replicate"


def is_tts_tool_available(tool_name: str) -> bool:
    if tool_name == "voice.gen.text_to_speech":
        return True
    if tool_name == "voice.gen.speech_to_speech":
        return tts_supports_voice_change()
    if tool_name == "voice.gen.voice_clone":
        return tts_supports_voice_clone()
    return True


def get_tts_voice_catalog_kind(model_id: Optional[str] = None) -> str:
    provider = get_active_tts_provider_name(model_id)
    resolved = str(model_id or "").strip() or get_default_tts_model_id()
    lowered = resolved.lower()
    if provider == "replicate" and "qwen/qwen3-tts" in lowered:
        return "qwen"
    if provider == "replicate" and ("google/gemini-3.1-flash-tts" in lowered or "flash-tts" in lowered):
        return "gemini"
    return "eleven_v3"


def list_tts_voices(model_id: Optional[str] = None) -> List[Dict[str, Any]]:
    kind = get_tts_voice_catalog_kind(model_id)
    if kind == "qwen":
        return [dict(v) for v in QWEN_VOICES]
    if kind == "gemini":
        return [dict(v) for v in GEMINI_FLASH_TTS_VOICES]
    return [dict(v) for v in ELEVEN_V3_VOICES]


def _resolve_replicate_voice_value(model_id: Optional[str], voice_id: Optional[str]) -> str:
    requested = str(voice_id or "").strip()
    if not requested:
        return ""
    kind = get_tts_voice_catalog_kind(model_id)
    if kind == "gemini":
        # Validate against known Gemini Flash TTS voices; fall back to default if invalid
        allowed = {str(v.get("voice_id") or v.get("id") or "").strip() for v in GEMINI_FLASH_TTS_VOICES}
        if requested in allowed:
            return requested
        return str(os.getenv("REPLICATE_GEMINI_TTS_DEFAULT_VOICE") or "Kore").strip()
    if kind != "eleven_v3":
        return requested
    lowered = requested.lower()
    for voice in ELEVEN_V3_VOICES:
        candidate_ids = {
            str(voice.get("id") or "").strip().lower(),
            str(voice.get("voice_id") or "").strip().lower(),
        }
        if lowered in candidate_ids:
            return str(voice.get("name") or requested).strip() or requested
    return requested


def _is_legacy_elevenlabs_model_id(value: Optional[str]) -> bool:
    normalized = str(value or "").strip().lower()
    if not normalized:
        return False
    if "/" in normalized:
        return False
    return normalized.startswith("eleven_")


def resolve_tts_model_id(requested_model_id: Optional[str] = None) -> str:
    requested = str(requested_model_id or "").strip()
    if not requested:
        return get_default_tts_model_id()
    if get_active_tts_provider_name(requested) == "replicate" and _is_legacy_elevenlabs_model_id(requested):
        return get_default_tts_model_id()
    return requested or get_default_tts_model_id()


def _pick_schema_key(props: Dict[str, Any], names: Tuple[str, ...]) -> Optional[str]:
    for name in names:
        if name in props:
            return name
    return None


def build_replicate_tts_input(
    *,
    model_id: Optional[str],
    text: str,
    voice_id: Optional[str],
    voice_settings: Optional[Dict[str, Any]] = None,
    style_prompt: Optional[str] = None,
) -> Tuple[str, Dict[str, Any]]:
    resolved_model_id = _normalize_model_id(resolve_tts_model_id(model_id))
    schema = _get_model_schema(resolved_model_id) or {}
    props = _find_input_props(schema) or {}

    text_key = _pick_schema_key(props, ("text", "prompt", "input_text", "script", "transcript")) or "text"
    voice_key = _pick_schema_key(props, ("voice_id", "speaker", "voice", "speaker_id", "voice_name", "speaker_name"))

    inputs: Dict[str, Any] = {text_key: text}

    effective_voice_id = _resolve_replicate_voice_value(resolved_model_id, voice_id)
    if not effective_voice_id and get_tts_voice_catalog_kind(resolved_model_id) == "qwen":
        effective_voice_id = str(os.getenv("REPLICATE_QWEN_TTS_DEFAULT_SPEAKER") or "Aiden").strip()

    if effective_voice_id and voice_key:
        inputs[voice_key] = effective_voice_id
    elif effective_voice_id and "voice_id" not in inputs:
        inputs["voice_id"] = effective_voice_id

    # Optional style prompt for models like Gemini Flash TTS
    if isinstance(style_prompt, str) and style_prompt.strip():
        if "prompt" in props and "prompt" not in inputs:
            inputs["prompt"] = style_prompt.strip()

    if "mode" in props and "mode" not in inputs:
        enum_vals = props.get("mode", {}).get("enum") if isinstance(props.get("mode"), dict) else None
        if isinstance(enum_vals, list) and enum_vals:
            preferred = None
            if get_tts_voice_catalog_kind(resolved_model_id) == "qwen":
                for cand in ("voice", "preset_voice", "text"):
                    if cand in enum_vals:
                        preferred = cand
                        break
            if preferred is None:
                preferred = enum_vals[0]
            inputs["mode"] = preferred

    if "language" in props and "language" not in inputs:
        enum_vals = props.get("language", {}).get("enum") if isinstance(props.get("language"), dict) else None
        if isinstance(enum_vals, list) and "auto" in enum_vals:
            inputs["language"] = "auto"

    if "output_format" in props and "output_format" not in inputs:
        enum_vals = props.get("output_format", {}).get("enum") if isinstance(props.get("output_format"), dict) else None
        if isinstance(enum_vals, list) and enum_vals:
            for cand in ("mp3", "wav"):
                if cand in enum_vals:
                    inputs["output_format"] = cand
                    break

    if isinstance(voice_settings, dict):
        for key, value in voice_settings.items():
            if key in props and value not in (None, ""):
                inputs[key] = value

    return resolved_model_id, inputs


def _download_binary_url(url: str) -> Optional[bytes]:
    if not isinstance(url, str):
        return None
    if not (url.startswith("http://") or url.startswith("https://")):
        return None
    response = requests.get(url, timeout=120)
    response.raise_for_status()
    return response.content


def _decode_data_url(value: str) -> Optional[bytes]:
    if not isinstance(value, str):
        return None
    if value.startswith("data:") and "," in value:
        try:
            return base64.b64decode(value.split(",", 1)[1])
        except Exception:
            return None
    return None


def _coerce_output_items(output: Any) -> List[Any]:
    if isinstance(output, list):
        return list(output)
    if isinstance(output, tuple):
        return list(output)
    if isinstance(output, dict):
        for key in ("audio", "audios", "output", "outputs", "result", "data", "url", "uri", "file"):
            value = output.get(key)
            if isinstance(value, list):
                return list(value)
            if value is not None:
                return [value]
        return []
    if output is None:
        return []
    return [output]


def extract_replicate_audio_url(output: Any) -> Optional[str]:
    for item in _coerce_output_items(output):
        if isinstance(item, str) and (item.startswith("http://") or item.startswith("https://")):
            return item
        if isinstance(item, dict):
            for key in ("audio", "url", "uri", "file", "output"):
                value = item.get(key)
                if isinstance(value, str) and (value.startswith("http://") or value.startswith("https://")):
                    return value
        try:
            url_attr = getattr(item, "url", None)
            if isinstance(url_attr, str) and (url_attr.startswith("http://") or url_attr.startswith("https://")):
                return url_attr
        except Exception:
            pass
        try:
            str_value = str(item)
            if str_value.startswith("http://") or str_value.startswith("https://"):
                return str_value
        except Exception:
            pass
    return None


def extract_replicate_audio_bytes(output: Any) -> bytes:
    if isinstance(output, (bytes, bytearray)):
        return bytes(output)
    for item in _coerce_output_items(output):
        if isinstance(item, (bytes, bytearray)):
            return bytes(item)
        if isinstance(item, str):
            downloaded = _download_binary_url(item)
            if downloaded is not None:
                return downloaded
            decoded = _decode_data_url(item)
            if decoded is not None:
                return decoded
        if isinstance(item, dict):
            for key in ("audio", "url", "uri", "file", "output"):
                value = item.get(key)
                if isinstance(value, (bytes, bytearray)):
                    return bytes(value)
                if isinstance(value, str):
                    downloaded = _download_binary_url(value)
                    if downloaded is not None:
                        return downloaded
                    decoded = _decode_data_url(value)
                    if decoded is not None:
                        return decoded
        try:
            url_attr = getattr(item, "url", None)
            if isinstance(url_attr, str):
                downloaded = _download_binary_url(url_attr)
                if downloaded is not None:
                    return downloaded
        except Exception:
            pass
        try:
            str_value = str(item)
            downloaded = _download_binary_url(str_value)
            if downloaded is not None:
                return downloaded
        except Exception:
            pass
    raise RuntimeError("Replicate TTS did not return downloadable audio output")


def replicate_text_to_speech_output(
    *,
    model_id: Optional[str],
    text: str,
    voice_id: Optional[str],
    voice_settings: Optional[Dict[str, Any]] = None,
    style_prompt: Optional[str] = None,
) -> Any:
    resolved_model_id, inputs = build_replicate_tts_input(
        model_id=model_id,
        text=text,
        voice_id=voice_id,
        voice_settings=voice_settings,
        style_prompt=style_prompt,
    )
    return _replicate_run_with_retries(resolved_model_id, inputs)


def replicate_text_to_speech(
    *,
    model_id: Optional[str],
    text: str,
    voice_id: Optional[str],
    voice_settings: Optional[Dict[str, Any]] = None,
    style_prompt: Optional[str] = None,
) -> bytes:
    output = replicate_text_to_speech_output(
        model_id=model_id,
        text=text,
        voice_id=voice_id,
        voice_settings=voice_settings,
        style_prompt=style_prompt,
    )
    return extract_replicate_audio_bytes(output)
