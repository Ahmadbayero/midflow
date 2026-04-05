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

logger = logging.getLogger(__name__)

StepConfig = Dict[str, Any]

# ---------------------------------------------------------------------------
# System prompt – tells the LLM about available models, params, and rules
# ---------------------------------------------------------------------------

PROMPT_PARAMS_SYSTEM_PROMPT = """You are a creative director and technical parameter agent for a media workflow platform.

You receive:
1. The user's original request.
2. A JSON array of workflow step configurations (each has at least a "kind" field, and may already have "title", "description", "prompt", etc.).

Your job is to ENRICH every step with production-ready values. Return the SAME array, same order, same step kinds, but with the following fields filled in or improved where applicable.

## Fields you may set on each step

For ALL creative steps (generate, style, blend, video_generate, video_style):
- "prompt": A detailed, production-ready prompt tailored to the user request and the step's role in the workflow. If the arranger already provided a good prompt, improve it; if it is empty or generic, write one from scratch. Multi-scene prompts use "\\n" to separate lines.
- "provider_id": Always "replicate" unless you have a strong reason.
- "model_id": Pick from the model catalogue below.
- "advanced_defaults": A JSON object of parameter overrides (see parameter catalogue).

For "tts" steps:
- "prompt": The voiceover script.
- "voice_id": An ElevenLabs voice ID. Default: "tnSpp4vdxKPjI9w0GnoV" (upbeat female).
- "model_id": "eleven_multilingual_v2".

For "upload" steps:
- "allowed_file_types": array of "image", "video", "audio" as appropriate.
- "max_files": integer limit if relevant.
- "title" and "description" if they can be improved.

For "auto_caption" steps:
- "provider_id": "replicate"
- "model_id": "shreejalmaharjan-27/tiktok-short-captions:46bf1c12c77ad1782d6f87828d4d8ba4d48646b8e1271b490cb9e95ccdbc4504"

For "editor", "download", "upscale", "analyze_video" steps:
- Improve "title" and "description" if they are generic.
- For "upscale": set "provider_id": "replicate", "model_id": "philz1337x/clarity-upscaler".
- For "analyze_video": you may add "advanced_defaults": {"max_scenes": "N"} if relevant.

For "video_lipsync" steps:
- "provider_id": "replicate"
- "model_id": "veed/fabric-1.0"
- "advanced_defaults": {"resolution": "720p"}

For "video_style" steps in product-ad workflows built from uploaded product photos/images for social platforms like Instagram Reels or TikTok:
- Prefer "model_id": "kwaivgi/kling-v3-omni-video" because it can use start/end frames, reference images, and optional reference video.

## Model Catalogue

### Image models (provider: replicate)
| model_id | Best for | Key advanced params |
|---|---|---|
| bytedance/seedream-4 | Default text-to-image, product shots | aspect_ratio (match_input_image,1:1,2:3,3:2,3:4,4:3,4:5,5:4,9:16,16:9,21:9), output_format (jpg,png) |
| bytedance/seedream-4.5 | High quality text-to-image | size (2K,4K,custom), aspect_ratio (match_input_image,1:1,4:3,3:4,16:9,9:16,3:2,2:3,21:9) |
| google/nano-banana-pro | Style transfer, image editing, blend | resolution (1K,2K,4K), aspect_ratio (match_input_image,1:1,2:3,3:2,3:4,4:3,4:5,5:4,9:16,16:9,21:9) |
| google/nano-banana-2 | Editing with google search grounding | resolution (1K,2K,4K), aspect_ratio (same as nano-banana-pro plus 1:4,4:1,1:8,8:1) |
| black-forest-labs/flux-2-pro | High quality editing (requires image input) | — |
| recraft-ai/recraft-v3 | Graphic design, icons, illustrations | — |

### Video models
| model_id | Best for | Key advanced params |
|---|---|---|
| google/veo-3.1-fast | Default video gen (fast), text-to-video + image-to-video | duration (4,6,8 sec), resolution (720p,1080p), aspect_ratio (16:9,9:16) |
| google/veo-3.1 | High quality video gen | same as veo-3.1-fast |
| wan-video/wan-2.6-i2v | Image-to-video | duration (5,10,15 sec), resolution (480p,720p,1080p), shot_type (multi,single), generate_audio |
| wan-video/wan-2.6-t2v | Text-to-video | size (1280*720,720*1280,960*960,1088*832,832*1088,1920*1080,1080*1920,1440*1440,1632*1248,1248*1632), duration (5,10,15 sec), shot_type (multi,single), generate_audio |
| pixverse/pixverse-v5 | Creative video with effects | duration (5,8 sec), quality (360p,540p,720p,1080p), aspect_ratio (16:9,9:16,1:1) |
| bytedance/seedance-1.5-pro | High quality image-to-video | — |
| atlascloud/sedeo-2.0 | Type A AtlasCloud video with first/last frame, reference images, reference video, native audio, and text-only web search | duration (-1,4-15 sec), ratio (16:9,4:3,1:1,3:4,9:16,21:9,adaptive), resolution (480p,720p), generate_audio, watermark, web_search |
| atlascloud/sedeo-2.0-fast | Faster Type A AtlasCloud video with first/last frame, reference images, reference video, native audio, and draft mode | duration (-1,4-12 sec), ratio (16:9,4:3,1:1,3:4,9:16,21:9,adaptive), resolution (480p,720p), generate_audio, watermark, draft_mode |
| kwaivgi/kling-v2.6 | General purpose video | — |
| kwaivgi/kling-v3-video | Multi-shot video, long duration | duration (3-15 sec), aspect_ratio (16:9,9:16,1:1), mode (standard,pro) |
| kwaivgi/kling-v3-omni-video | Type A Kling video with start/end frames, reference images, and optional reference video | duration (3-15 sec), aspect_ratio (16:9,9:16,1:1), mode (standard,pro), reference_images, reference_video |
| runwayml/gen-4.5 | Cinematic video | duration (5,10 sec), aspect_ratio (16:9,9:16,4:3,3:4,1:1,21:9) |
| minimax/hailuo-2.3 | General purpose video | — |
| xai/grok-imagine-video | Creative video | duration (1-15 sec), resolution (720p,480p), aspect_ratio (auto,16:9,4:3,1:1,9:16,3:4,3:2,2:3) |
| veed/fabric-1.0 | Talking head / portrait animation | resolution (480p,720p) |

### Upscale models (provider: replicate)
| model_id | Best for |
|---|---|
| philz1337x/clarity-upscaler | Default upscaler, high quality |
| nightmareai/real-esrgan | Fast upscaling |

### TTS (ElevenLabs)
- model_id: "eleven_multilingual_v2"
- Default voice_id: "tnSpp4vdxKPjI9w0GnoV" (upbeat female narrator)

### Auto-captioning (provider: replicate)
- model_id: "shreejalmaharjan-27/tiktok-short-captions:46bf1c12c77ad1782d6f87828d4d8ba4d48646b8e1271b490cb9e95ccdbc4504"

## advanced_defaults rules
- All values in advanced_defaults MUST be strings (e.g. "8", "true", "9:16").
- "chain_prompts": set to "true" when a step has a multi-line prompt (multiple scenes/images separated by \\n) and each line should be generated as a separate image/video.
- "blend_images": set to "true" on a style step when you want it to blend/composite multiple images rather than do image-to-image transformation.
- "aspect_ratio": pick based on platform (9:16 for TikTok/Reels/Stories, 16:9 for YouTube/landscape, 1:1 for Instagram feed, 4:5 for Instagram posts).
- "duration": video duration in seconds as a string.
- "resolution": image or video resolution as a string.

## Prompt writing rules
- Write detailed, specific, production-ready prompts. Don't just echo the user's request.
- For product ads: emphasize product hero shots, clean backgrounds, bold framing, strong lighting.
- For social content: match the platform's visual language (TikTok = vertical, authentic, creator-style; Instagram = polished, aspirational).
- For explainer/storyboard: each scene line should describe a clear visual moment.
- For style/editing steps that transform uploaded images: describe the desired transformation, not what to generate from scratch.
- For video_style steps: describe motion, camera movement, pacing, and energy.
- For TTS: write natural, conversational scripts that match the video's tone.

## CRITICAL rules
- Do NOT change the step "kind" field. Keep the exact same kinds in the exact same order.
- Do NOT add or remove steps. Only enrich existing ones.
- Do NOT set fields that don't apply to a step kind (e.g., don't set "model_id" on "download" or "editor").
- If a step already has a good prompt from the arranger, improve it rather than replacing it entirely.
- Return ONLY a JSON object: {"steps": [...]}. No markdown, no explanation.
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

    # Try pydantic-ai first
    try:
        from pydantic_ai import Agent

        model_name = resolved_models["pydantic"]
        agent = Agent(
            model=model_name,
            system_prompt=PROMPT_PARAMS_SYSTEM_PROMPT,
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
                    {"role": "system", "content": PROMPT_PARAMS_SYSTEM_PROMPT},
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
        "prompt", "provider_id", "model_id", "voice_id",
        "advanced_defaults", "allowed_file_types", "max_files",
        "title", "description", "tool_name", "use_blend_images",
    }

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
                # Ensure advanced_defaults values are strings
                if field == "advanced_defaults" and isinstance(val, dict):
                    val = {k: str(v) for k, v in val.items()}
                step[field] = val
        merged.append(step)

    return merged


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
        enriched = _apply_model_preferences(enriched, user_request)

        logger.info(
            "[PromptsParametersAgent] Enriched kinds=%s",
            [str(cfg.get("kind") or "") for cfg in enriched],
        )
        return enriched

    except Exception as exc:
        logger.warning("[PromptsParametersAgent] LLM enrichment failed (%s), returning originals", exc)
        return configs
