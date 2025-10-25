from __future__ import annotations

from typing import Any, Dict, List
import os

# Simple, env-driven provider registry for image generation/editing
# Currently supports Replicate only (per product decision).
# Developers can extend this list or override via IMAGE_PROVIDERS_JSON in the future.


def _replicate_available() -> bool:
    token = (os.getenv("REPLICATE_API_TOKEN", "") or "").strip()
    return bool(token)


def list_providers() -> List[Dict[str, Any]]:
    providers: List[Dict[str, Any]] = []
    if _replicate_available():
        providers.append(
            {
                "id": "replicate",
                "name": "Replicate",
                "capabilities": ["edit", "inpaint", "text_to_image"],
                "models": [
                    # Default for inpaint/edit
                    {
                        "id": "bytedance/seededit-3.0",
                        "name": "SeedEdit 3.0 (ByteDance)",
                        "modes": ["edit", "inpaint"],
                        "default_for": ["inpaint"],
                    },
                    {
                        "id": "qwen/qwen-image-edit",
                        "name": "Qwen Image Edit",
                        "modes": ["edit", "inpaint"],
                        "default_for": [],
                    },
                    {
                        "id": "qwen/qwen-image-edit-plus",
                        "name": "Qwen Image Edit Plus",
                        "modes": ["edit", "inpaint"],
                        "default_for": [],
                    },
                    {
                        "id": "black-forest-labs/flux-kontext-pro",
                        "name": "FLUX.1 Kontext [pro]",
                        "modes": ["edit"],
                        "default_for": [],
                    },
                    {
                        "id": "black-forest-labs/flux-kontext-max",
                        "name": "FLUX.1 Kontext [max]",
                        "modes": ["edit"],
                        "default_for": [],
                    },
                    {
                        "id": "black-forest-labs/flux-kontext-dev",
                        "name": "FLUX.1 Kontext [dev]",
                        "modes": ["edit"],
                        "default_for": [],
                    },
                    {
                        "id": "bytedance/seedream-4",
                        "name": "Seedream 4 (ByteDance)",
                        "modes": ["text_to_image", "edit"],
                        "default_for": [],
                    },
                    {
                        "id": "google/nano-banana",
                        "name": "Nano Banana (Google)",
                        "modes": ["edit"],
                        "default_for": [],
                    },
                    {
                        "id": "google/imagen-4-fast",
                        "name": "Imagen 4 Fast (Google)",
                        "modes": ["text_to_image"],
                        "default_for": [],
                    },
                ],
            }
        )
    return providers


def default_model_for_mode(mode: str) -> Dict[str, str] | None:
    """Return default provider+model for a given mode (e.g., "inpaint").

    Per product requirement: default inpaint model is SeedEdit 3.0 via Replicate.
    """
    if mode.lower() == "inpaint" and _replicate_available():
        return {"provider_id": "replicate", "model_id": "bytedance/seededit-3.0"}
    return None
