from __future__ import annotations

from typing import Any, Dict, List
import os

# Simple, env-driven provider registry for image generation/editing
# Currently supports Replicate only (per product decision).
# Developers can extend this list or override via IMAGE_PROVIDERS_JSON in the future.


def _replicate_available() -> bool:
    token = (os.getenv("REPLICATE_API_TOKEN", "") or "").strip()
    return bool(token)


def _atlascloud_available() -> bool:
    token = (os.getenv("ATLASCLOUD_API_KEY", "") or "").strip()
    return bool(token)


def _sort_image_models(models: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    def _rank(m: Dict[str, Any]) -> int:
        modes = m.get("modes")
        norm = [str(x).lower() for x in modes] if isinstance(modes, list) else []
        if any(x in {"text_to_image", "txt2img", "text2image"} for x in norm):
            return 0
        if any(x in {"edit", "inpaint", "image_to_image", "i2i"} for x in norm):
            return 1
        if any(x in {"upscale", "super_res", "super-resolution"} or "upscale" in x for x in norm):
            return 2
        return 9

    indexed: List[tuple[int, int, Dict[str, Any]]] = []
    for idx, m in enumerate(models or []):
        indexed.append((_rank(m), idx, m))
    indexed.sort(key=lambda x: (x[0], x[1]))
    return [m for _, __, m in indexed]


def list_providers() -> List[Dict[str, Any]]:
    providers: List[Dict[str, Any]] = []
    if _replicate_available():
        providers.append(
            {
                "id": "replicate",
                "name": "Replicate",
                "capabilities": ["edit", "inpaint", "text_to_image", "upscale"],
                "models": [
                    # Default for inpaint/edit
                    {
                        "id": "qwen/qwen-image-edit-plus",
                        "name": "Qwen Image Edit Plus",
                        "modes": ["edit", "inpaint"],
                        "default_for": [],
                        "image_input": "required",
                    },
                    {
                        "id": "qwen/qwen-image",
                        "name": "Qwen Image",
                        "modes": ["text_to_image"],
                        "default_for": [],
                        "image_input": "optional",
                    },
                    {
                        "id": "bytedance/seedream-4.5",
                        "name": "Seedream 4.5 (ByteDance)",
                        "modes": ["inpaint", "edit", "text_to_image"],
                        "default_for": ["text_to_image"],
                        "image_input": "optional",
                    },
                    {
                        "id": "black-forest-labs/flux-2-pro",
                        "name": "FLUX.2 Pro",
                        "modes": ["text_to_image", "edit"],
                        "default_for": [],
                        "image_input": "required",
                    },
                    {
                        "id": "openai/gpt-image-2",
                        "name": "GPT Image 2 (OpenAI)",
                        "modes": ["text_to_image", "edit"],
                        "default_for": [],
                        "image_input": "optional",
                    },
                    {
                        "id": "google/nano-banana",
                        "name": "Nano Banana (Google)",
                        "modes": ["edit", "text_to_image"],
                        "default_for": [],
                        "image_input": "optional",
                    },
                    {
                        "id": "google/nano-banana-pro",
                        "name": "Nano Banana Pro (Google)",
                        "modes": ["edit", "text_to_image"],
                        "default_for": [],
                        "image_input": "optional",
                    },
                    {
                        "id": "google/nano-banana-2",
                        "name": "Nano Banana 2 (Google)",
                        "modes": ["edit", "text_to_image"],
                        "default_for": [],
                        "image_input": "optional",
                    },
                    {
                        "id": "prunaai/p-image",
                        "name": "P-Image (PrunaAI)",
                        "modes": ["text_to_image"],
                        "default_for": [],
                        "image_input": "none",
                    },
                    {
                        "id": "prunaai/p-image-edit",
                        "name": "P-Image Edit (PrunaAI)",
                        "modes": ["edit", "text_to_image"],
                        "default_for": [],
                        "image_input": "required",
                    },
                    {
                        "id": "recraft-ai/recraft-v3",
                        "name": "Recraft V3",
                        "modes": ["text_to_image"],
                        "default_for": [],
                        "image_input": "none",
                    },
                    {
                        "id": "nightmareai/real-esrgan",
                        "name": "Real-ESRGAN",
                        "modes": ["upscale"],
                        "default_for": [],
                        "image_input": "required",
                    },
                    {
                        "id": "philz1337x/clarity-upscaler",
                        "name": "Clarity Upscaler",
                        "modes": ["upscale"],
                        "default_for": ["upscale"],
                        "image_input": "required",
                    },
                    {
                        "id": "recraft-ai/recraft-crisp-upscale",
                        "name": "Recraft Crisp Upscale",
                        "modes": ["upscale"],
                        "default_for": [],
                        "image_input": "required",
                    },
                ],
            }
        )
    if _atlascloud_available():
        providers.append(
            {
                "id": "atlascloud",
                "name": "AtlasCloud",
                "capabilities": ["edit", "inpaint", "text_to_image", "upscale"],
                "models": [
                    {
                        "id": "bytedance/seedream-v4.5",
                        "name": "Seedream 4.5 (ByteDance, AtlasCloud)",
                        "modes": ["text_to_image"],
                        "default_for": [],
                        "image_input": "none",
                    },
                    {
                        "id": "bytedance/seedream-v4.5/edit",
                        "name": "Seedream 4.5 Edit (ByteDance, AtlasCloud)",
                        "modes": ["edit", "inpaint"],
                        "default_for": [],
                        "image_input": "required",
                    },
                    {
                        "id": "google/nano-banana-pro/text-to-image",
                        "name": "Nano Banana Pro (Google, AtlasCloud)",
                        "modes": ["text_to_image"],
                        "default_for": [],
                        "image_input": "none",
                    },
                    {
                        "id": "google/nano-banana-pro/edit",
                        "name": "Nano Banana Pro Edit (Google, AtlasCloud)",
                        "modes": ["edit"],
                        "default_for": [],
                        "image_input": "required",
                    },
                    {
                        "id": "google/nano-banana-2/text-to-image",
                        "name": "Nano Banana 2 (Google, AtlasCloud)",
                        "modes": ["text_to_image"],
                        "default_for": [],
                        "image_input": "none",
                    },
                    {
                        "id": "google/nano-banana-2/edit",
                        "name": "Nano Banana 2 Edit (Google, AtlasCloud)",
                        "modes": ["edit"],
                        "default_for": [],
                        "image_input": "required",
                    },
                    {
                        "id": "openai/gpt-image-2/text-to-image",
                        "name": "GPT Image 2 (OpenAI, AtlasCloud)",
                        "modes": ["text_to_image"],
                        "default_for": [],
                        "image_input": "none",
                    },
                    {
                        "id": "openai/gpt-image-2/edit",
                        "name": "GPT Image 2 Edit (OpenAI, AtlasCloud)",
                        "modes": ["edit"],
                        "default_for": [],
                        "image_input": "required",
                    },
                    {
                        "id": "z-image/turbo",
                        "name": "Z-Image Turbo (AtlasCloud)",
                        "modes": ["text_to_image"],
                        "default_for": [],
                        "image_input": "none",
                    },
                    {
                        "id": "alibaba/qwen-image/text-to-image-max",
                        "name": "Qwen Image Max (AtlasCloud)",
                        "modes": ["text_to_image"],
                        "default_for": [],
                        "image_input": "none",
                    },
                    {
                        "id": "alibaba/qwen-image/edit-plus",
                        "name": "Qwen Image Edit Plus (AtlasCloud)",
                        "modes": ["edit", "inpaint"],
                        "default_for": [],
                        "image_input": "required",
                    },
                    # {
                    #     "id": "recraft-ai/recraft-v3",
                    #     "name": "Recraft V3 (AtlasCloud)",
                    #     "modes": ["text_to_image"],
                    #     "default_for": [],
                    #     "image_input": "none",
                    # },
                    {
                        "id": "atlascloud/real-esrgan",
                        "name": "Real-ESRGAN (AtlasCloud)",
                        "modes": ["upscale"],
                        "default_for": [],
                        "image_input": "required",
                    },
                    {
                        "id": "recraft-ai/recraft-crisp-upscale",
                        "name": "Recraft Crisp Upscale (AtlasCloud)",
                        "modes": ["upscale"],
                        "default_for": [],
                        "image_input": "required",
                    },
                ],
            }
        )
    for p in providers:
        try:
            models = p.get("models")
            if isinstance(models, list):
                p["models"] = _sort_image_models(models)
        except Exception:
            pass
    return providers


def default_model_for_mode(mode: str) -> Dict[str, str] | None:
    """Return default provider+model for a given mode (e.g., "inpaint").

    Per product requirement: default inpaint model is SeedEdit 3.0 via Replicate.
    """
    m = mode.lower()
    if m == "inpaint" and _replicate_available():
        return {"provider_id": "replicate", "model_id": "bytedance/seededit-3.0"}
    if m in {"upscale", "super_res", "super-resolution"} and _replicate_available():
        return {"provider_id": "replicate", "model_id": "philz1337x/clarity-upscaler"}
    if m in {"text_to_image", "txt2img", "text2image"} and _replicate_available():
        return {"provider_id": "replicate", "model_id": "bytedance/seedream-4"}
    return None
