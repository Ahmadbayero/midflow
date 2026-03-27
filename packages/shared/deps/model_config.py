"""
Centralized LLM model configuration.

Usage:
- Import resolve_model(role, override=None) to get the model id for a given role.
- Roles: 'media_llm', 'planner', 'validation', 'execution', 'vision'.
- Precedence: explicit override > AI_MODELS_JSON > role-specific env > AI_DEFAULT_MODEL > baked-in defaults.

Env variables:
- AI_MODELS_JSON: optional JSON of role->model, e.g. {"media_llm":"gpt-4o-mini","validation":"gpt-4o-mini"}
- AI_DEFAULT_MODEL: fallback model for all roles when role-specific not provided
- AI_MEDIA_LLM_MODEL, AI_PLANNER_MODEL, AI_VALIDATION_MODEL, AI_EXECUTION_MODEL, AI_VISION_MODEL

Helper:
- get_all_models() returns a dict of role->resolved model.
"""
from __future__ import annotations

import json
import os
from typing import Dict, Optional

# Role names and their env keys
ROLE_ENV_KEYS: Dict[str, str] = {
    "media_llm": "AI_MEDIA_LLM_MODEL",
    "planner": "AI_PLANNER_MODEL",
    "validation": "AI_VALIDATION_MODEL",
    "execution": "AI_EXECUTION_MODEL",
    "vision": "AI_VISION_MODEL",
}

DEFAULTS: Dict[str, str] = {
    # Heavier reasoning but cost-aware
    # "media_llm": os.environ.get("AI_MEDIA_LLM_MODEL", "moonshotai/kimi-k2-thinking"),
    # "planner": os.environ.get("AI_PLANNER_MODEL", "moonshotai/kimi-k2-thinking"),
    "media_llm": os.environ.get("AI_MEDIA_LLM_MODEL", "gpt-4.1"),
    "planner": os.environ.get("AI_PLANNER_MODEL", "gpt-4.1"),
    # Lightweight checks -> cheapest
    "validation": os.environ.get("AI_VALIDATION_MODEL", "gpt-4.1"),
    "execution": os.environ.get("AI_EXECUTION_MODEL", "gpt-4.1"),
    # Vision remains Gemini preview (cost-effective)
    "vision": os.environ.get("AI_VISION_MODEL", "google/gemini-2.5-flash-image-preview"),
}

def _parse_json_env(name: str) -> Optional[Dict[str, str]]:
    raw = (os.getenv(name, "") or "").strip()
    if not raw:
        return None
    try:
        data = json.loads(raw)
        if isinstance(data, dict):
            # Coerce values to strings
            return {str(k): str(v) for k, v in data.items()}
    except Exception:
        pass
    return None


def resolve_model(role: str, override: Optional[str] = None) -> str:
    """Resolve a model id for a given role with clear precedence.

    Precedence:
      1) explicit override param
      2) AI_MODELS_JSON[role]
      3) role-specific env var
      4) AI_DEFAULT_MODEL env var
      5) baked-in default for the role
    """
    if override and isinstance(override, str) and override.strip():
        return override.strip()

    # AI_MODELS_JSON can set all roles in one place
    models_json = _parse_json_env("AI_MODELS_JSON") or {}
    if role in models_json and isinstance(models_json[role], str) and models_json[role].strip():
        return models_json[role].strip()

    # Role-specific env var
    env_key = ROLE_ENV_KEYS.get(role)
    if env_key:
        val = (os.getenv(env_key, "") or "").strip()
        if val:
            return val

    # Global default
    default_all = (os.getenv("AI_DEFAULT_MODEL", "") or "").strip()
    if default_all:
        return default_all

    # Baked-in default
    return DEFAULTS.get(role) or DEFAULTS.get("media_llm", "gpt-4o")


def get_all_models() -> Dict[str, str]:
    return {role: resolve_model(role) for role in ROLE_ENV_KEYS.keys()}


def print_models_summary() -> None:  # pragma: no cover
    all_m = get_all_models()
    print("Resolved LLM models by role:")
    for k, v in all_m.items():
        print(f"- {k}: {v}")


if __name__ == "__main__":  # pragma: no cover
    # Allow quick CLI: python -m packages.shared.deps.model_config
    print_models_summary()
