"""
Prompts & Parameters Agent

An LLM-powered agent that enriches workflow step configurations produced by
the Component Arranger. For each step, it selects the best model, writes
production-ready prompts, and sets advanced parameters (aspect ratio,
duration, resolution, chain_prompts, blend_images, etc.).

Architecture mirrors the arranger agent: pydantic-ai first, direct
OpenRouter fallback, deterministic fallback if both fail.
"""

from __future__ import annotations

import json
import os
import logging
import re
from typing import Any, Dict, List, Optional
from ai.utils.tts_provider import get_default_tts_model_id

logger = logging.getLogger(__name__)

StepConfig = Dict[str, Any]
DEFAULT_TTS_MODEL_ID = get_default_tts_model_id()

# ---------------------------------------------------------------------------
# System prompt – tells the LLM about available models, params, and rules
# ---------------------------------------------------------------------------

PROMPT_PARAMS_SYSTEM_PROMPT = """You are a prompt-and-parameters agent for a media workflow platform.

You receive:
1. The user's original request.
2. A JSON array of arranged workflow step configs.

Your job is to ENRICH the existing steps. Keep the SAME step order and SAME kinds. You are responsible for writing creative prompts/scripts, selecting supported models, and setting safe default parameters.

## What you may set

For creative steps (`generate`, `style`, `blend`, `video_generate`, `video_style`):
- `prompt`
- `provider_id`
- `model_id`
- `advanced_defaults`
- `description`
- `tool_name` only when needed for a real execution pattern

For `tts`:
- `text` = the spoken script
- `prompt` = optional style instructions for how the speech should sound
- `voice_id`
- `model_id` = `__DEFAULT_TTS_MODEL_ID__`

For `upload`:
- `description`

For `analyze_video`, `editor`, `download`, `upscale`, `video_lipsync`, `auto_caption`:
- improve and `description`
- set provider/model defaults when relevant

## Supported models

Use ONLY model IDs from this catalogue.

### Image models

Provider `replicate`
- `qwen/qwen-image-edit-plus`
- `qwen/qwen-image`
- `bytedance/seedream-4.5`
- `black-forest-labs/flux-2-pro`
- `google/nano-banana`
- `google/nano-banana-pro`
- `google/nano-banana-2`
- `prunaai/p-image`
- `prunaai/p-image-edit`
- `recraft-ai/recraft-v3`
- `nightmareai/real-esrgan`
- `philz1337x/clarity-upscaler`
- `recraft-ai/recraft-crisp-upscale`

Provider `atlascloud`
- `bytedance/seedream-v4.5`
- `bytedance/seedream-v4.5/edit`
- `google/nano-banana-pro/text-to-image`
- `google/nano-banana-pro/edit`
- `google/nano-banana-2/text-to-image`
- `google/nano-banana-2/edit`
- `z-image/turbo`
- `alibaba/qwen-image/text-to-image-max`
- `alibaba/qwen-image/edit-plus`
- `atlascloud/real-esrgan`
- `recraft-ai/recraft-crisp-upscale`

### Video models

Provider `replicate`
- `wan-video/wan-2.6-t2v`
- `wan-video/wan-2.6-i2v`
- `google/veo-3.1-fast`
- `google/veo-3.1`
- `pixverse/pixverse-v5`
- `bytedance/seedance-1.5-pro`
- `bytedance/seedance-1-pro-fast`
- `kwaivgi/kling-v2.6`
- `kwaivgi/kling-v2.6-motion-control`
- `kwaivgi/kling-v2.5-turbo-pro`
- `minimax/hailuo-2.3`
- `minimax/hailuo-2.3-fast`
- `minimax/hailuo-02`
- `minimax/hailuo-02-fast`
- `openai/sora-2`
- `openai/sora-2-pro`
- `sync/lipsync-2-pro`
- `shreejalmaharjan-27/tiktok-short-captions:46bf1c12c77ad1782d6f87828d4d8ba4d48646b8e1271b490cb9e95ccdbc4504`
- `kwaivgi/kling-v3-video`
- `kwaivgi/kling-v3-omni-video`
- `veed/fabric-1.0`

Provider `atlascloud`
- `alibaba/wan-2.6/text-to-video`
- `alibaba/wan-2.6/image-to-video`
- `alibaba/wan-2.6/image-to-video-flash`
- `google/veo3.1-fast/text-to-video`
- `google/veo3.1-fast/image-to-video`
- `google/veo3.1/text-to-video`
- `google/veo3.1/image-to-video`
- `bytedance/seedance-v1.5-pro/text-to-video`
- `bytedance/seedance-v1.5-pro/image-to-video`
- `bytedance/seedance-2.0/text-to-video`
- `bytedance/seedance-2.0/image-to-video`
- `bytedance/seedance-2.0/reference-to-video`
- `bytedance/seedance-2.0-fast/text-to-video`
- `bytedance/seedance-2.0-fast/image-to-video`
- `bytedance/seedance-2.0-fast/reference-to-video`
- `kwaivgi/kling-v2.6-pro/text-to-video`
- `kwaivgi/kling-v2.6-pro/image-to-video`
- `kwaivgi/kling-v2.5-turbo-pro/text-to-video`
- `kwaivgi/kling-v2.5-turbo-pro/image-to-video`
- `minimax/hailuo-2.3/t2v-pro`
- `minimax/hailuo-2.3/i2v-pro`
- `openai/sora-2/text-to-video-pro-developer`
- `openai/sora-2/image-to-video-pro-developer`
- `kwaivgi/kling-v2.6-pro/motion-control`
- `minimax/hailuo-02/pro`
- `kwaivgi/kling-lipsync/text-to-video`
- `kwaivgi/kling-lipsync/audio-to-video`
- `kwaivgi/kling-v3.0-pro/text-to-video`
- `kwaivgi/kling-v3.0-pro/image-to-video`

### TTS and captioning
- `google/gemini-3.1-flash-tts`
- `eleven_v3`
- `eleven_multilingual_v2`
- `elevenlabs/v3`
- `qwen/qwen3-tts`
- `shreejalmaharjan-27/tiktok-short-captions:46bf1c12c77ad1782d6f87828d4d8ba4d48646b8e1271b490cb9e95ccdbc4504`

## Model-selection guidance

- Prefer `replicate` unless the request strongly benefits from an AtlasCloud-only model.
- For general text-to-image, prefer `google/nano-banana-2`.
- For image editing / style transfer on uploaded images, prefer `google/nano-banana-pro`, `google/nano-banana-2`, or `qwen/qwen-image-edit-plus`.
- For multi-image blending/compositing, prefer `google/nano-banana-pro`.
- For upscale, prefer `philz1337x/clarity-upscaler`.
- For pure text-to-video, prefer `google/veo-3.1-fast` or `wan-video/wan-2.6-t2v`.
- For image-to-video, prefer `wan-video/wan-2.6-i2v`, `google/veo-3.1`, or `kwaivgi/kling-v3-video` depending on the request.
- For talking-head or portrait animation, prefer `veed/fabric-1.0`.
- For generic lipsync, prefer `sync/lipsync-2-pro` unless a portrait/talking-head request clearly fits `veed/fabric-1.0` better.
- For product-photo-to-social-video workflows, `bytedance/seedance-2.0/reference-to-video` is a strong choice.

## `advanced_defaults` rules

- `advanced_defaults` must always be a JSON object whose values are STRINGS.
- Common keys include `aspect_ratio`, `duration`, `resolution`, `size`, `quality`, `chain_prompts`, `blend_images`, `generate_audio`, `max_scenes`.
- Use platform-aware defaults:
  - TikTok / Reels / Shorts / Stories -> `aspect_ratio: "9:16"`
  - YouTube / landscape -> `aspect_ratio: "16:9"`
  - Instagram feed -> `aspect_ratio: "1:1"` or `"4:5"`
- Use `chain_prompts: "true"` only when each NON-EMPTY line of the prompt should run as a separate linked prompt.
- For image `generate` and `style` steps, if you output multiple prompt lines for the same request, default `chain_prompts` to `"true"`.
- Use `blend_images: "true"` only when the step should combine multiple source images into one composite.

## Prompt-writing rules

- The arranger is NOT responsible for writing prompts anymore; you are.
- Write production-ready prompts/scripts from scratch when needed.
- Do not simply restate the user request.
- For `style`, describe the transformation of existing images, not a brand-new scene from scratch.
- For image `generate` and `style` prompts, each prompt line must describe exactly ONE image / ONE scene / ONE composition.
- Do NOT pack multiple shots, angles, locations, reactions, or moments into a single image prompt line.
- If the user wants several scenes, angles, or moments, split them into multiple prompt lines instead of combining them inside one image prompt.
- Prefer multi-line prompts plus `chain_prompts: "true"` over single prompts that list many scenes for one image.
- Only keep multiple scenes inside one image prompt when the user explicitly asks for a multi-panel or multi-scene composition such as a collage, grid, diptych, triptych, split-screen, storyboard, contact sheet, or similar layout.
- For `video_style`, describe motion, camera movement, pacing, and shot energy.
- For `tts`, write natural narration that can actually be spoken.
- For Gemini-style `tts`, put delivery/tone/accent/emotion guidance in `prompt`, not in `text`.
- Default `tts` to `model_id: "__DEFAULT_TTS_MODEL_ID__"`.

## Multi-line prompt rules (CRITICAL)

- When a step needs multiple prompts, return ONE string with entries separated by a single `\n`.
- NEVER use double newlines.
- NEVER leave an empty prompt line.
- NEVER start or end the prompt with a newline.
- Every line must contain real text.
- Trim whitespace around every line.
- If you intend 3 prompts, the string must contain exactly 3 non-empty lines.
- **Maximum of 6 prompts per step** — if more scenes are needed, prefer creating separate steps or use the most important 6.

## Hard constraints

- Do NOT change any step `kind`.
- Do NOT add or remove steps.
- Do NOT reorder steps.
- Do NOT set fields that do not apply to the step kind.
- Return ONLY JSON in the form `{\"steps\": [...]}`.
"""


# ---------------------------------------------------------------------------
# LLM bootstrap (shared with arranger)
# ---------------------------------------------------------------------------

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


def _bootstrap_llm_env(model: Optional[str] = None):
    """Ensure LLM environment is configured."""
    resolved_models = _resolve_llm_models(model)
    os.environ["PYDANTIC_AI_MODEL"] = resolved_models["pydantic"]


# ---------------------------------------------------------------------------
# Build the user message from request + arranger output
# ---------------------------------------------------------------------------

def _build_user_message(user_request: str, step_configs: List[StepConfig]) -> str:
    """Compose the user-role message sent to the LLM."""
    sanitized = []
    for cfg in step_configs:
        sanitized.append({k: v for k, v in cfg.items() if v is not None})
    return (
        f"User request:\n{user_request}\n\n"
        f"Workflow steps from arranger:\n{json.dumps(sanitized, indent=2)}"
    )


# ---------------------------------------------------------------------------
# LLM call: pydantic-ai → direct OpenRouter fallback
# ---------------------------------------------------------------------------

def _call_llm_for_enrichment(user_message: str, model: Optional[str] = None) -> str:
    """Call the LLM to enrich step configs with prompts and parameters."""
    resolved_models = _resolve_llm_models(model)
    _bootstrap_llm_env(model)
    logger.info(
        "[PromptsParametersAgent] Using models pydantic=%s openrouter=%s",
        resolved_models["pydantic"],
        resolved_models["openrouter"],
    )
    resolved_system_prompt = PROMPT_PARAMS_SYSTEM_PROMPT.replace("__DEFAULT_TTS_MODEL_ID__", DEFAULT_TTS_MODEL_ID)

    # Try pydantic-ai first
    try:
        from pydantic_ai import Agent

        model_name = resolved_models["pydantic"]
        agent = Agent(
            model=model_name,
            system_prompt=resolved_system_prompt,
        )

        import asyncio
        result = asyncio.run(agent.run(user_message))
        return str(result.data) if hasattr(result, 'data') else str(result.output) if hasattr(result, 'output') else str(result)
    except Exception as e:
        logger.warning(f"[PromptsParametersAgent] pydantic-ai failed: {e}, trying direct OpenRouter")

    # Fallback to direct OpenRouter call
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
                    {"role": "system", "content": resolved_system_prompt},
                    {"role": "user", "content": user_message},
                ],
                "temperature": 0.2,
                "max_tokens": 4000,
            },
            timeout=45.0,
        )
        response.raise_for_status()
        data = response.json()
        return data["choices"][0]["message"]["content"]
    except Exception as e:
        logger.error(f"[PromptsParametersAgent] Direct OpenRouter call failed: {e}")
        raise


# ---------------------------------------------------------------------------
# Response parser
# ---------------------------------------------------------------------------

def _parse_enrichment_response(response: str, original_configs: List[StepConfig]) -> List[StepConfig]:
    """Parse the LLM response into enriched step configs.

    Falls back to original configs if parsing fails.
    """
    text = response.strip()

    # Remove markdown code blocks if present
    if text.startswith("```"):
        lines = text.split("\n")
        text = "\n".join(lines[1:-1] if lines[-1].startswith("```") else lines[1:])
        text = text.strip()

    # Try to parse as JSON
    try:
        result = json.loads(text)
        if isinstance(result, dict) and "steps" in result:
            steps = result["steps"]
            if isinstance(steps, list) and len(steps) > 0:
                return _merge_enriched_into_original(steps, original_configs)
        if isinstance(result, list) and len(result) > 0:
            return _merge_enriched_into_original(result, original_configs)
    except json.JSONDecodeError:
        pass

    # Try to find JSON in text
    match = re.search(r'\{[\s\S]*"steps"\s*:\s*\[[\s\S]*\]\s*\}', text)
    if match:
        try:
            result = json.loads(match.group(0))
            steps = result.get("steps", [])
            if isinstance(steps, list) and len(steps) > 0:
                return _merge_enriched_into_original(steps, original_configs)
        except json.JSONDecodeError:
            pass

    logger.warning("[PromptsParametersAgent] Could not parse LLM response, returning originals")
    return original_configs


def _merge_enriched_into_original(enriched: List[Dict], originals: List[StepConfig]) -> List[StepConfig]:
    """Merge enriched step data back into the original configs.

    The LLM must not change kinds or step order. We iterate in parallel and
    merge only the fields the agent is allowed to set. If the LLM returned a
    different number of steps, we fall back to originals.
    """
    if len(enriched) != len(originals):
        logger.warning(
            "[PromptsParametersAgent] LLM returned %d steps but expected %d, using originals",
            len(enriched), len(originals),
        )
        return originals

    ENRICHABLE_FIELDS = {
        "prompt", "text", "provider_id", "model_id", "voice_id",
        "advanced_defaults",
        "description", "tool_name", "use_blend_images",
    }

    def _normalize_prompt_text(value: Any) -> Any:
        if not isinstance(value, str):
            return value
        text = value.replace("\r\n", "\n").replace("\r", "\n")
        lines = [line.strip() for line in text.split("\n")]
        non_empty = [line for line in lines if line]
        if not non_empty:
            return ""
        return "\n".join(non_empty)

    merged = []
    for orig, enr in zip(originals, enriched):
        if not isinstance(enr, dict):
            merged.append(dict(orig))
            continue

        # Verify kind matches
        orig_kind = str(orig.get("kind") or "")
        enr_kind = str(enr.get("kind") or "")
        if enr_kind and enr_kind != orig_kind:
            logger.warning(
                "[PromptsParametersAgent] Kind mismatch orig=%s enr=%s, keeping original",
                orig_kind, enr_kind,
            )
            merged.append(dict(orig))
            continue

        step = dict(orig)
        for field in ENRICHABLE_FIELDS:
            if field in enr and enr[field] is not None:
                val = enr[field]
                if field == "prompt":
                    val = _normalize_prompt_text(val)
                # Ensure advanced_defaults values are strings
                if field == "advanced_defaults" and isinstance(val, dict):
                    val = {k: str(v) for k, v in val.items()}
                step[field] = val
        merged.append(step)

    return merged


def _request_explicitly_allows_multi_scene_single_image(user_request: str) -> bool:
    req = (user_request or "").lower()
    if not req:
        return False
    multi_scene_layout_keywords = [
        "collage",
        "grid",
        "diptych",
        "triptych",
        "split screen",
        "split-screen",
        "multi-panel",
        "multi panel",
        "storyboard",
        "contact sheet",
        "mood board",
        "moodboard",
        "comic panel",
        "comic panels",
        "multiple scenes in one image",
        "single image with multiple scenes",
        "one image with multiple scenes",
        "single image showing multiple moments",
        "one image showing multiple moments",
        "one image with multiple shots",
    ]
    return any(keyword in req for keyword in multi_scene_layout_keywords)


def _apply_image_prompt_preferences(step_configs: List[StepConfig], user_request: str) -> List[StepConfig]:
    adjusted = [dict(cfg) for cfg in (step_configs or []) if isinstance(cfg, dict)]
    if not adjusted:
        return adjusted

    explicit_multi_scene_layout = _request_explicitly_allows_multi_scene_single_image(user_request)

    for cfg in adjusted:
        kind = str(cfg.get("kind") or "").strip().lower()
        if kind not in {"generate", "style"}:
            continue

        prompt = cfg.get("prompt")
        if not isinstance(prompt, str):
            continue

        lines = [line.strip() for line in prompt.replace("\r\n", "\n").replace("\r", "\n").split("\n") if line.strip()]
        if not lines:
            continue

        # Enforce maximum 6 prompts per step
        MAX_PROMPTS = 6
        if len(lines) > MAX_PROMPTS:
            lines = lines[:MAX_PROMPTS]

        cfg["prompt"] = "\n".join(lines)

        if len(lines) <= 1:
            continue

        advanced_defaults = cfg.get("advanced_defaults") if isinstance(cfg.get("advanced_defaults"), dict) else {}
        normalized_defaults = {k: str(v) for k, v in advanced_defaults.items()}
        if not explicit_multi_scene_layout:
            normalized_defaults["chain_prompts"] = "true"
        elif "chain_prompts" in normalized_defaults:
            normalized_defaults["chain_prompts"] = str(normalized_defaults["chain_prompts"])
        cfg["advanced_defaults"] = normalized_defaults

    return adjusted


def _is_product_photo_tiktok_ads_request(user_request: str) -> bool:
    req = (user_request or "").lower()
    if not req:
        return False
    product_photo_keywords = [
        "my product photos",
        "my product photo",
        "my product images",
        "my product image",
        "my product pictures",
        "my catalog photos",
        "my catalog images",
        "our product photos",
        "our product images",
        "product photos",
        "product images",
        "product pictures",
        "my products",
        "my product",
        "our products",
        "our product",
        "my brand",
        "our brand",
        "my catalog",
        "our catalog",
        "my store",
        "our store",
    ]
    video_keywords = [
        "video",
        "videos",
        "video clip",
        "short video",
        "instagram",
        "instagram reel",
        "instagram reels",
        "tiktok-style video",
        "tiktok style video",
        "reel",
        "reels",
        "reference video",
        "reference videos",
        "my video",
        "my videos",
        "video style",
        "style of my video",
        "tiktok-style video",
        "tiktok style video",
        "tiktok video",
    ]
    ad_keywords = [
        "ad",
        "ads",
        "advert",
        "commercial",
        "promo",
        "promotion",
        "campaign",
        "instagram",
        "tiktok",
        "reels",
    ]
    return (
        any(k in req for k in product_photo_keywords)
        and any(k in req for k in video_keywords)
        and any(k in req for k in ad_keywords)
    )


def _normalize_step_model_compatibility(step_configs: List[StepConfig]) -> List[StepConfig]:
    adjusted = [dict(cfg) for cfg in (step_configs or []) if isinstance(cfg, dict)]
    if not adjusted:
        return adjusted

    edit_model_markers = (
        "-edit",
        "/edit",
        "image-edit",
        "edit-plus",
        "qwen/qwen-image-edit-plus",
        "prunaai/p-image-edit",
    )

    for cfg in adjusted:
        kind = str(cfg.get("kind") or "").strip().lower()
        if kind != "generate":
            continue

        model_id = str(cfg.get("model_id") or "").strip()
        model_lower = model_id.lower()
        if model_lower and any(marker in model_lower for marker in edit_model_markers):
            cfg["provider_id"] = "replicate"
            cfg["model_id"] = "google/nano-banana-2"

            advanced_defaults = cfg.get("advanced_defaults") if isinstance(cfg.get("advanced_defaults"), dict) else {}
            normalized_defaults = {k: str(v) for k, v in advanced_defaults.items()}
            blend_value = str(normalized_defaults.get("blend_images") or "").strip().lower()
            if blend_value == "true":
                normalized_defaults.pop("blend_images", None)
            cfg["advanced_defaults"] = normalized_defaults

    return adjusted


def _apply_model_preferences(step_configs: List[StepConfig], user_request: str) -> List[StepConfig]:
    adjusted = [dict(cfg) for cfg in (step_configs or []) if isinstance(cfg, dict)]
    if not adjusted:
        return adjusted

    if not _is_product_photo_tiktok_ads_request(user_request):
        return adjusted

    kinds = [str(cfg.get("kind") or "") for cfg in adjusted]
    if not {"upload", "style", "video_style"}.issubset(set(kinds)):
        return adjusted

    for cfg in adjusted:
        if str(cfg.get("kind") or "") != "video_style":
            continue
        cfg["provider_id"] = "replicate"
        cfg["model_id"] = "kwaivgi/kling-v3-omni-video"
        advanced_defaults = cfg.get("advanced_defaults") if isinstance(cfg.get("advanced_defaults"), dict) else {}
        normalized_defaults = {k: str(v) for k, v in advanced_defaults.items()}
        normalized_defaults.setdefault("aspect_ratio", "9:16")
        cfg["advanced_defaults"] = normalized_defaults
    return adjusted


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def enrich_prompt_parameters_for_workflow(
    user_request: str,
    step_configs: Optional[List[StepConfig]],
    model: Optional[str] = None,
) -> List[StepConfig]:
    """Enrich workflow step configs with LLM-generated prompts and parameters.

    This agent runs after the workflow arranger and before step/spec building.
    It calls an LLM to fill in prompts, select models, and set advanced
    parameters for each step.

    Args:
        user_request: The user's original natural language request.
        step_configs: Step configs produced by the workflow arranger.
        model: Optional LLM model override.

    Returns:
        Enriched step configs (same kinds, same order).
    """
    configs = [dict(cfg) for cfg in (step_configs or []) if isinstance(cfg, dict)]
    if not configs:
        return []

    logger.info(
        "[PromptsParametersAgent] Enriching %d steps for: %s",
        len(configs), user_request[:100],
    )

    try:
        user_message = _build_user_message(user_request, configs)
        raw_response = _call_llm_for_enrichment(user_message, model=model)
        logger.debug("[PromptsParametersAgent] Raw LLM response: %s", raw_response[:500])

        enriched = _parse_enrichment_response(raw_response, configs)
        enriched = _apply_image_prompt_preferences(enriched, user_request)
        enriched = _normalize_step_model_compatibility(enriched)
        enriched = _apply_model_preferences(enriched, user_request)

        logger.info(
            "[PromptsParametersAgent] Enriched kinds=%s",
            [str(cfg.get("kind") or "") for cfg in enriched],
        )
        return enriched

    except Exception as exc:
        logger.warning("[PromptsParametersAgent] LLM enrichment failed (%s), returning originals", exc)
        return configs
