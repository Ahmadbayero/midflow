from __future__ import annotations

import json
import logging
import os
import re
from typing import Any, Dict, Optional, Tuple

logger = logging.getLogger(__name__)

ERRORS_AGENT_SYSTEM_PROMPT = """You are an error-rewriting agent for a media workflow platform.

You receive raw backend/provider errors plus execution context such as provider, model, tool name, and the current fallback message.

Your job is to rewrite the error into a short, friendly, user-facing message that explains:
1. What happened.
2. What the user should do next.

Rules:
- Use simple plain English.
- Be honest and do not invent capabilities or fixes.
- Never expose stack traces, filesystem paths, payload field names, class names, or internal exception names unless absolutely necessary.
- Mention the provider or model only when it helps the user choose what to do.
- If the issue is a model/input mismatch, clearly say whether the model needs an input image/video or does not support one.
- If the provider is busy or temporarily unavailable, tell the user to retry or switch provider/model.
- If the request was blocked for safety or sensitive content, say that clearly and suggest changing the prompt or media.
- If the user lacks credits, say that clearly and suggest upgrading, buying credits, or reducing expensive settings.
- Keep the response concise, usually 1-2 sentences.
- Return ONLY JSON in the form {"message": "..."}.
"""


def _normalize_pydantic_model_name(model_name: str) -> str:
    normalized = str(model_name or "").strip()
    if not normalized:
        return normalized
    if normalized.startswith(("openrouter:", "openai:", "anthropic:", "google:", "groq:", "ollama:")):
        return normalized
    if normalized.startswith("openai/"):
        if os.getenv("OPENROUTER_API_KEY") or "openrouter.ai" in str(os.getenv("OPENAI_BASE_URL") or ""):
            return f"openrouter:{normalized}"
        return f"openai:{normalized.split('/', 1)[1]}"
    if "/" in normalized and (os.getenv("OPENROUTER_API_KEY") or "openrouter.ai" in str(os.getenv("OPENAI_BASE_URL") or "")):
        return f"openrouter:{normalized}"
    return normalized


def _normalize_openrouter_model_name(model_name: str) -> str:
    normalized = str(model_name or "").strip()
    if not normalized:
        return normalized
    if normalized.startswith("openrouter:"):
        return normalized.split(":", 1)[1]
    if ":" in normalized and "/" not in normalized:
        provider, raw_name = normalized.split(":", 1)
        return f"{provider}/{raw_name}"
    return normalized


def _resolve_llm_models(model: Optional[str] = None) -> Dict[str, str]:
    configured_model = str(
        model
        or os.getenv("AI_MEDIA_LLM_MODEL")
        or os.getenv("PYDANTIC_AI_MODEL")
        or ""
    ).strip()
    if configured_model:
        return {
            "pydantic": _normalize_pydantic_model_name(configured_model),
            "openrouter": _normalize_openrouter_model_name(configured_model),
        }
    if os.getenv("OPENROUTER_API_KEY") or "openrouter.ai" in str(os.getenv("OPENAI_BASE_URL") or ""):
        return {
            "pydantic": "openrouter:openai/gpt-4.1",
            "openrouter": "openai/gpt-4.1",
        }
    return {
        "pydantic": "openai:gpt-4o",
        "openrouter": "gpt-4o",
    }


def _bootstrap_llm_env(model: Optional[str] = None) -> None:
    resolved_models = _resolve_llm_models(model)
    os.environ["PYDANTIC_AI_MODEL"] = resolved_models["pydantic"]


def _llm_available() -> bool:
    try:
        if os.getenv("OPENROUTER_API_KEY") or os.getenv("OPENAI_API_KEY"):
            return True
        return "openrouter.ai" in str(os.getenv("OPENAI_BASE_URL") or "")
    except Exception:
        return False


def _tool_label(tool_name: Optional[str]) -> str:
    tool = str(tool_name or "").strip().lower()
    if tool.startswith("image.gen."):
        return "image step"
    if tool.startswith("video.gen."):
        return "video step"
    if tool.startswith("voice.gen."):
        return "audio step"
    return "step"


def _clean_message(text: str) -> str:
    cleaned = re.sub(r"\s+", " ", str(text or "").strip())
    cleaned = cleaned.strip('`\"\' ')
    return cleaned


def _looks_user_friendly(message: str) -> bool:
    msg = _clean_message(message)
    if not msg:
        return False
    lower = msg.lower()
    technical_markers = (
        "traceback",
        "errno",
        "httpx.",
        "httpcore.",
        "replicateerror",
        "validationerror",
        "filenotfounderror",
        "/static/",
        "storage/v1",
        "status:",
        "contents[",
        "api/v1/",
    )
    if any(marker in lower for marker in technical_markers):
        return False
    return len(msg) <= 260


def _extract_credit_numbers(text: str) -> Tuple[Optional[str], Optional[str]]:
    raw = str(text or "")
    patterns = [
        r"need\s*(\d+)\s*,?\s*have\s*(\d+)",
        r"required\s*[:=]\s*(\d+).*available\s*[:=]\s*(\d+)",
    ]
    for pattern in patterns:
        match = re.search(pattern, raw, flags=re.IGNORECASE | re.DOTALL)
        if match:
            return match.group(1), match.group(2)
    return None, None


def _deterministic_rewrite(
    raw_error: Any,
    *,
    provider_id: Optional[str] = None,
    model_id: Optional[str] = None,
    tool_name: Optional[str] = None,
    current_message: Optional[str] = None,
) -> Tuple[str, bool]:
    raw_msg = _clean_message(str(raw_error or ""))
    current_msg = _clean_message(str(current_message or ""))
    combined = " ".join(part for part in [raw_msg, current_msg] if part).lower()
    label = _tool_label(tool_name)

    if not combined:
        return (f"This {label} could not be completed. Please try again, or switch to a different model if it keeps failing.", False)

    if "insufficient credits" in combined or ("credits" in combined and "upgrade" in combined) or ("credits" in combined and "available" in combined and "required" in combined):
        needed, available = _extract_credit_numbers(f"{raw_msg} {current_msg}")
        if needed and available:
            return (
                f"You do not have enough credits for this step. It needs {needed} credits and you currently have {available}, so please buy more credits, upgrade, or reduce expensive settings like duration before trying again.",
                True,
            )
        return (
            "You do not have enough credits for this step. Please buy more credits, upgrade, or reduce expensive settings like duration before trying again.",
            True,
        )

    missing_phrases = (
        "no such file or directory",
        "file not found",
        "does not exist",
        "cannot identify image file",
        "cannot open",
        "failed to open",
        "could not read image",
        "cannot read image",
    )
    if any(p in combined for p in missing_phrases) and any(p in combined for p in ("/static/", "static://", "storage/v1", "supabase")):
        return (
            "Your uploaded files could not be loaded for this step. Please reload the page to refresh your uploads, then try the step again.",
            True,
        )

    if any(p in combined for p in ("contents[0].text.duration", "specified duration is not supported", "duration` specified in the request is not valid", "duration is not supported")):
        return (
            "The selected video duration is not supported by this model. Choose a different duration and try again.",
            True,
        )

    if any(p in combined for p in ("init image inputs", "does not support image input", "does not accept image input", "input image is not supported", "image input is not supported", "cannot use an input image")):
        return (
            "The selected model cannot use an existing image as input for this step. Switch to a model that supports image input, or remove the input image and run it as a text-only generation.",
            True,
        )

    if any(p in combined for p in ("image is required", "input image is required", "start image is required", "end image is required", "must provide an image", "requires an image input", "missing image")):
        return (
            "The selected model needs an input image for this step. Upload or select an image first, or switch to a model that can work without one.",
            True,
        )

    if "invalid combination of prompts, images, and model" in combined or "model/input mismatch" in combined:
        return (
            "This model and input combination is not compatible with this step. Choose a model that supports the media you provided, then try again.",
            True,
        )

    if any(p in combined for p in ("flagged as sensitive", "safety", "content policy", "moderation", "(e005")):
        return (
            "This request was blocked by the provider's safety checks. Please adjust the prompt or source media and try again.",
            True,
        )

    if any(p in combined for p in ("429", "rate limit", "too many requests")):
        return (
            "The provider is rate-limiting requests right now. Please wait a moment and try again, or switch to a different model/provider.",
            True,
        )

    if any(p in combined for p in ("503", "service unavailable", "temporarily unavailable", "currently unavailable", "high demand", "overloaded", "too busy", "model is busy", "busy", "(e003")):
        target = "provider"
        if provider_id:
            target = f"{str(provider_id).strip()} provider"
        return (
            f"The {target} is busy right now and could not start this request. Please try again in a moment, or switch to a different model/provider.",
            True,
        )

    if any(p in combined for p in ("timeout", "timed out", "connecterror", "connection error", "certificate_verify_failed", "certificate verify failed", "hostname mismatch", "ssl")):
        return (
            "We could not reach the provider for this step. Please try again in a moment, or switch to another model/provider if it keeps failing.",
            True,
        )

    if current_msg and _looks_user_friendly(current_msg) and current_msg.lower() not in {"planv2 execution failed", "tool execution failed"}:
        return (current_msg, False)

    target = "selected model"
    if model_id:
        target = f"selected model ({str(model_id).strip()})"
    return (
        f"This {label} failed with the {target}. Please try again, and if it keeps failing switch to a different model or provider.",
        False,
    )


def _build_user_message(
    raw_error: str,
    *,
    provider_id: Optional[str],
    model_id: Optional[str],
    tool_name: Optional[str],
    current_message: Optional[str],
) -> str:
    payload = {
        "raw_error": raw_error,
        "provider_id": provider_id,
        "model_id": model_id,
        "tool_name": tool_name,
        "current_message": current_message,
    }
    return json.dumps(payload, indent=2)


def _call_llm_for_rewrite(user_message: str, model: Optional[str] = None) -> str:
    resolved_models = _resolve_llm_models(model)
    _bootstrap_llm_env(model)
    logger.info(
        "[ErrorsAgent] Using models pydantic=%s openrouter=%s",
        resolved_models["pydantic"],
        resolved_models["openrouter"],
    )

    try:
        from pydantic_ai import Agent

        agent = Agent(
            model=resolved_models["pydantic"],
            system_prompt=ERRORS_AGENT_SYSTEM_PROMPT,
        )

        import asyncio
        result = asyncio.run(agent.run(user_message))
        return str(result.data) if hasattr(result, "data") else str(result.output) if hasattr(result, "output") else str(result)
    except Exception as e:
        logger.warning("[ErrorsAgent] pydantic-ai failed: %s, trying direct OpenRouter", e)

    try:
        import httpx

        api_key = os.getenv("OPENROUTER_API_KEY")
        if not api_key:
            raise RuntimeError("No OPENROUTER_API_KEY set")

        response = httpx.post(
            "https://openrouter.ai/api/v1/chat/completions",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json={
                "model": resolved_models["openrouter"],
                "messages": [
                    {"role": "system", "content": ERRORS_AGENT_SYSTEM_PROMPT},
                    {"role": "user", "content": user_message},
                ],
                "temperature": 0.1,
                "max_tokens": 250,
            },
            timeout=20.0,
        )
        response.raise_for_status()
        data = response.json()
        return data["choices"][0]["message"]["content"]
    except Exception as e:
        logger.error("[ErrorsAgent] Direct OpenRouter call failed: %s", e)
        raise


def _parse_rewrite_response(response: str, fallback_message: str) -> str:
    text = str(response or "").strip()
    if not text:
        return fallback_message
    if text.startswith("```"):
        lines = text.split("\n")
        text = "\n".join(lines[1:-1] if lines[-1].startswith("```") else lines[1:]).strip()
    try:
        result = json.loads(text)
        if isinstance(result, dict) and isinstance(result.get("message"), str):
            parsed = _clean_message(result["message"])
            return parsed or fallback_message
        if isinstance(result, str):
            parsed = _clean_message(result)
            return parsed or fallback_message
    except json.JSONDecodeError:
        pass
    match = re.search(r'\{[\s\S]*"message"\s*:\s*"[\s\S]*"\s*\}', text)
    if match:
        try:
            result = json.loads(match.group(0))
            parsed = _clean_message(result.get("message") or "")
            return parsed or fallback_message
        except Exception:
            pass
    parsed = _clean_message(text)
    return parsed or fallback_message


def rewrite_workflow_error_for_user(
    raw_error: Any,
    *,
    provider_id: Optional[str] = None,
    model_id: Optional[str] = None,
    tool_name: Optional[str] = None,
    current_message: Optional[str] = None,
    model: Optional[str] = None,
) -> str:
    default_message, matched = _deterministic_rewrite(
        raw_error,
        provider_id=provider_id,
        model_id=model_id,
        tool_name=tool_name,
        current_message=current_message,
    )

    raw_msg = _clean_message(str(raw_error or ""))
    if matched:
        return default_message
    if not raw_msg and current_message and _looks_user_friendly(current_message):
        return _clean_message(current_message)
    if not _llm_available():
        return default_message

    try:
        user_message = _build_user_message(
            raw_msg or str(current_message or ""),
            provider_id=provider_id,
            model_id=model_id,
            tool_name=tool_name,
            current_message=current_message,
        )
        raw_response = _call_llm_for_rewrite(user_message, model=model)
        rewritten = _parse_rewrite_response(raw_response, default_message)
        return rewritten or default_message
    except Exception as exc:
        logger.warning("[ErrorsAgent] Error rewrite failed (%s), using fallback", exc)
        return default_message
