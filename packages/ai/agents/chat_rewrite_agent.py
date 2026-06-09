"""
Chat Rewrite Agent (pydantic-ai)

Specialized LLM agent that rewrites only prompt-like fields for selected downstream
steps in a workflow. It MUST:
- Keep the same step_ids and step kinds
- Not add/remove/reorder steps
- Only change: prompt, text, and advanced_defaults (stringified values)
- Never change provider_id/model_id/voice_id unless explicitly asked by the user
- Return JSON for the same set/order of input step configs

The arrarnger and compiler are deterministic; this agent only edits prompt/script fields.
"""
from __future__ import annotations

import json
import os
import logging
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)

StepConfig = Dict[str, Any]

PROMPT_CAPABLE_KINDS = {
    "generate",
    "style",
    "video_generate",
    "video_style",
    "video_lipsync",
    "video_character_replace",
}

TEXT_CAPABLE_KINDS = {
    "tts",
}


def _normalize_pydantic_model_name(model_name: str) -> str:
    s = str(model_name or "").strip()
    if not s:
        return s
    if not (":" in s):
        # Default to OpenAI provider namespace
        return f"openai:{s}"
    return s


def _normalize_openrouter_model_name(model_name: str) -> str:
    s = str(model_name or "").strip()
    if not s:
        return s
    if s.startswith("openrouter:"):
        return s.split(":", 1)[1]
    if ":" in s and "/" not in s:
        prov, name = s.split(":", 1)
        return f"{prov}/{name}"
    return s


def _resolve_llm_models(model: Optional[str] = None) -> Dict[str, str]:
    configured_model = str(
        model or os.getenv("AI_MEDIA_LLM_MODEL") or os.getenv("PYDANTIC_AI_MODEL") or ""
    ).strip()
    if configured_model:
        return {
            "pydantic": _normalize_pydantic_model_name(configured_model),
            "openrouter": _normalize_openrouter_model_name(configured_model),
        }
    if os.getenv("OPENROUTER_API_KEY") or "openrouter.ai" in str(os.getenv("OPENAI_BASE_URL") or ""):
        return {"pydantic": "openrouter:openai/gpt-4.1", "openrouter": "openai/gpt-4.1"}
    return {"pydantic": "openai:gpt-4o", "openrouter": "gpt-4o"}


def _bootstrap_llm_env(model: Optional[str] = None):
    resolved = _resolve_llm_models(model)
    os.environ["PYDANTIC_AI_MODEL"] = resolved["pydantic"]


CHAT_REWRITE_SYSTEM_PROMPT = """
You are a careful workflow prompt-rewrite agent.

- INPUT: You'll receive the user's original task and conversation context plus a JSON array
  of the SELECTED downstream step configs (order preserved). Each step will include:
  {step_id, kind, provider_id?, model_id?, voice_id?, prompt?, text?, advanced_defaults?}
- TASK: Propose updated versions of ONLY those selected steps so the story/script/prompt
  better reflects the user's request. Preserve IDs and kinds; DO NOT add, remove, or reorder steps.
- FIELDS YOU MAY CHANGE:
  - prompt (string)
  - text (string)
  - advanced_defaults (object with string values only)
- PROMPT/TEXT POPULATION RULE:
  - If a selected step kind supports prompt or text fields, you MAY populate a missing/empty field
    with a new value when that helps expand or continue the story.
  - Only populate fields that make sense for that step kind. For example, `prompt` is valid for
    image/video generation-style steps, while `text` is valid for TTS/script steps.
- FIELDS YOU MUST NOT CHANGE:
  - step_id, kind
  - provider_id, model_id, voice_id (unless the user explicitly asked for a change)
- STYLE: Keep responses concise, factual, and directly useful.
- OUTPUT: Return ONLY JSON representing the same array of step configs in the SAME ORDER.
  Unknown fields must be preserved from the input, but only the allowed fields may be modified.
  Do NOT wrap in markdown or add comments.
"""


def _build_user_message(original_message: str, step_configs: List[StepConfig]) -> str:
    sanitized: List[StepConfig] = []
    for cfg in step_configs:
        try:
            # Keep a narrow projection; unknown fields are preserved by the merging stage though
            s = {
                "step_id": str(cfg.get("step_id") or cfg.get("id") or ""),
                "kind": str(cfg.get("kind") or ""),
            }
            for k in ("provider_id", "model_id", "voice_id", "prompt", "text"):
                if k in cfg and cfg[k] is not None:
                    s[k] = cfg[k]
            if isinstance(cfg.get("advanced_defaults"), dict):
                s["advanced_defaults"] = {str(k): str(v) for k, v in cfg["advanced_defaults"].items()}
            sanitized.append(s)
        except Exception:
            continue
    return (
        f"{original_message.strip()}\n\n"
        "You may add a missing prompt/text value for a selected step only when that step kind is naturally prompt-capable or text-capable.\n\n"
        f"Selected downstream steps (JSON):\n{json.dumps(sanitized, indent=2)}"
    )


def _can_update_prompt_field(step_config: StepConfig) -> bool:
    kind = str(step_config.get("kind") or "").strip()
    return kind in PROMPT_CAPABLE_KINDS or "prompt" in step_config


def _can_update_text_field(step_config: StepConfig) -> bool:
    kind = str(step_config.get("kind") or "").strip()
    return kind in TEXT_CAPABLE_KINDS or "text" in step_config


def _call_llm_for_chat_rewrite(user_message: str, model: Optional[str] = None) -> str:
    resolved = _resolve_llm_models(model)
    _bootstrap_llm_env(model)
    logger.info(
        "[ChatRewriteAgent] Using models pydantic=%s openrouter=%s",
        resolved["pydantic"],
        resolved["openrouter"],
    )

    # Prefer pydantic-ai
    try:
        from pydantic_ai import Agent  # type: ignore

        agent = Agent(model=resolved["pydantic"], system_prompt=CHAT_REWRITE_SYSTEM_PROMPT)
        import asyncio

        result = asyncio.run(agent.run(user_message))
        return (
            str(result.data)
            if hasattr(result, "data")
            else str(result.output)
            if hasattr(result, "output")
            else str(result)
        )
    except Exception as e:  # pragma: no cover - best-effort
        logger.warning("[ChatRewriteAgent] pydantic-ai failed: %s, trying direct OpenRouter", e)

    # Fallback to direct OpenRouter
    try:
        import httpx  # type: ignore

        api_key = os.getenv("OPENROUTER_API_KEY")
        if not api_key:
            raise RuntimeError("No OPENROUTER_API_KEY set")
        resp = httpx.post(
            "https://openrouter.ai/api/v1/chat/completions",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json={
                "model": resolved["openrouter"],
                "messages": [
                    {"role": "system", "content": CHAT_REWRITE_SYSTEM_PROMPT},
                    {"role": "user", "content": user_message},
                ],
                "temperature": 0.2,
                "max_tokens": 1600,
            },
            timeout=45.0,
        )
        resp.raise_for_status()
        data = resp.json()
        return data["choices"][0]["message"]["content"]
    except Exception as e:  # pragma: no cover - best-effort
        logger.error("[ChatRewriteAgent] Direct OpenRouter call failed: %s", e)
        raise


def _parse_chat_rewrite_response(response: str, originals: List[StepConfig]) -> List[StepConfig]:
    text = response.strip()
    if text.startswith("```"):
        lines = text.split("\n")
        text = "\n".join(lines[1:-1] if lines and lines[-1].startswith("```") else lines[1:]).strip()
    try:
        result = json.loads(text)
    except json.JSONDecodeError:
        # Not parseable; return originals unchanged
        return originals

    if not isinstance(result, list):
        return originals

    updated: List[StepConfig] = []
    for orig in originals:
        step_id = str((orig.get("step_id") or orig.get("id") or ""))
        merged = dict(orig)
        # Find corresponding item in result by step_id
        next_item = None
        for item in result:
            if isinstance(item, dict) and str(item.get("step_id") or item.get("id") or "") == step_id:
                next_item = item
                break
        if not isinstance(next_item, dict):
            updated.append(merged)
            continue
        # Only allow changing or populating prompt/text on compatible step kinds.
        if "prompt" in next_item and next_item["prompt"] is not None and _can_update_prompt_field(orig):
            merged["prompt"] = next_item["prompt"]
        if "text" in next_item and next_item["text"] is not None and _can_update_text_field(orig):
            merged["text"] = next_item["text"]
        if isinstance(next_item.get("advanced_defaults"), dict):
            merged["advanced_defaults"] = {str(k): str(v) for k, v in next_item["advanced_defaults"].items()}
        updated.append(merged)
    return updated


# Public API

def rewrite_downstream_prompts_for_workflow(
    user_request: str,
    step_configs: Optional[List[StepConfig]],
    model: Optional[str] = None,
) -> List[StepConfig]:
    """Rewrite or populate prompt-like fields for selected downstream steps.

    Args:
        user_request: Precomposed message that includes original task, rewrite text, and chat history.
        step_configs: Minimal step configs for the selected downstream steps.
        model: Optional model override.

    Returns:
        Updated step configs, preserving kinds and IDs, modifying only allowed fields.
    """
    configs = [dict(cfg) for cfg in (step_configs or []) if isinstance(cfg, dict)]
    if not configs:
        return []

    logger.info("[ChatRewriteAgent] Rewriting %d steps", len(configs))
    try:
        user_message = _build_user_message(user_request, configs)
        raw = _call_llm_for_chat_rewrite(user_message, model=model)
        logger.debug("[ChatRewriteAgent] Raw LLM response: %s", raw[:500])
        return _parse_chat_rewrite_response(raw, configs)
    except Exception as exc:
        logger.warning("[ChatRewriteAgent] LLM rewrite failed (%s), returning originals", exc)
        return configs
