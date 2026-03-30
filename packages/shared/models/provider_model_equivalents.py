from __future__ import annotations

from typing import Dict, Optional, Tuple

ReplicateKey = Tuple[str, str]
ProviderKey = Tuple[str, str]

_REPLICATE_TO_ATLASCLOUD: Dict[ReplicateKey, ProviderKey] = {
    ("replicate", "bytedance/seedream-4.5"): ("atlascloud", "bytedance/seedream-v3"),
    ("replicate", "bytedance/seededit-3.0"): ("atlascloud", "bytedance/seededit-v3"),
    ("replicate", "black-forest-labs/flux-2-flex"): (
        "atlascloud",
        "black-forest-labs/flux-2-flex/text-to-image",
    ),
    ("replicate", "black-forest-labs/flux-2-dev"): (
        "atlascloud",
        "black-forest-labs/flux-2-dev/text-to-image",
    ),
    ("replicate", "black-forest-labs/flux-2-pro"): (
        "atlascloud",
        "black-forest-labs/flux-2-pro/text-to-image",
    ),
    ("replicate", "google/nano-banana-2"): (
        "atlascloud",
        "google/nano-banana-2/text-to-image",
    ),
    ("replicate", "google/imagen-4-fast"): ("atlascloud", "google/imagen4-fast"),
    ("replicate", "prunaai/z-image-turbo"): ("atlascloud", "z-image/turbo"),
    ("replicate", "qwen/qwen-image-edit-plus"): (
        "atlascloud",
        "alibaba/qwen-image/edit-plus",
    ),
    ("replicate", "recraft-ai/recraft-crisp-upscale"): (
        "atlascloud",
        "recraft-ai/recraft-crisp-upscale",
    ),
    # Video: map Wan 2.5 Replicate models to Wan 2.6 on AtlasCloud
    ("replicate", "wan-video/wan-2.5-t2v"): ("atlascloud", "alibaba/wan-2.6/text-to-video"),
    ("replicate", "wan-video/wan-2.5-t2v-fast"): ("atlascloud", "alibaba/wan-2.6/text-to-video"),
    ("replicate", "wan-video/wan-2.5-i2v"): ("atlascloud", "alibaba/wan-2.6/image-to-video"),
    ("replicate", "wan-video/wan-2.5-i2v-fast"): ("atlascloud", "alibaba/wan-2.6/image-to-video-flash"),

    # Other Video mappings
    ("replicate", "google/veo-3.1-fast"): ("atlascloud", "google/veo3.1-fast/text-to-video"),
    ("replicate", "google/veo-3.1"): ("atlascloud", "google/veo3.1/text-to-video"),
    ("replicate", "pixverse/pixverse-v5"): ("atlascloud", "pixverse/pixverse-v5/text-to-video"),
    ("replicate", "bytedance/seedance-1.5-pro"): (
        "atlascloud",
        "bytedance/seedance-v1.5-pro/text-to-video",
    ),
    ("replicate", "bytedance/seedance-1-pro-fast"): ("atlascloud", "bytedance/seedance-v1-pro-fast/text-to-video"),
    ("replicate", "kwaivgi/kling-v2.6"): ("atlascloud", "kwaivgi/kling-v2.6/text-to-video"),
    ("replicate", "kwaivgi/kling-v2.5-turbo-pro"): ("atlascloud", "kwaivgi/kling-v2.5-turbo-pro/text-to-video"),
    ("replicate", "minimax/hailuo-2.3"): ("atlascloud", "minimax/hailuo-2.3/text-to-video"),
    ("replicate", "minimax/hailuo-2.3-fast"): ("atlascloud", "minimax/hailuo-2.3-fast"),
    ("replicate", "minimax/hailuo-02"): ("atlascloud", "minimax/hailuo-02/text-to-video"),
    ("replicate", "minimax/hailuo-02-fast"): ("atlascloud", "minimax/hailuo-02-fast"),
    ("replicate", "openai/sora-2"): ("atlascloud", "openai/sora-2/text-to-video"),
    ("replicate", "openai/sora-2-pro"): ("atlascloud", "openai/sora-2-pro/text-to-video"),
    ("replicate", "kwaivgi/kling-v2.6-motion-control"): ("atlascloud", "kwaivgi/kling-v2.6-motion-control"),
    ("replicate", "kwaivgi/kling-lip-sync"): ("atlascloud", "kwaivgi/kling-lip-sync"),
    ("replicate", "sync/lipsync-2-pro"): ("atlascloud", "sync/lipsync-2-pro"),
}

_ATLASCLOUD_REGENERATE_EDIT_EQUIVALENTS: Dict[str, str] = {
    "black-forest-labs/flux-2-pro/text-to-image": "black-forest-labs/flux-2-pro/edit",
    "google/nano-banana-pro/text-to-image": "google/nano-banana-pro/edit",
    "google/nano-banana-2/text-to-image": "google/nano-banana-2/edit",
    "alibaba/qwen-image/text-to-image-max": "alibaba/qwen-image/edit-plus",
    "bytedance/seedream-v3": "bytedance/seededit-v3",
}

_ATLASCLOUD_EDIT_MODELS: set[str] = set(_ATLASCLOUD_REGENERATE_EDIT_EQUIVALENTS.values())


def get_atlascloud_equivalent(
    provider_id: str,
    model_id: str,
    tool_name: str | None = None,
) -> Optional[ProviderKey]:
    try:
        prov = (provider_id or "").strip().lower()
        base_model = (model_id or "").split(":", 1)[0].strip()
        if not prov or not base_model:
            return None

        tool = (tool_name or "").strip().lower()
        if prov == "replicate" and base_model == "google/nano-banana-2":
            if tool.startswith("image.gen.inpaint") or tool.startswith("image.gen.blend"):
                return ("atlascloud", "google/nano-banana-2/edit")
            if tool.startswith("image.gen.text_to_image"):
                return ("atlascloud", "google/nano-banana-2/text-to-image")

        return _REPLICATE_TO_ATLASCLOUD.get((prov, base_model))
    except Exception:
        return None


def get_regenerate_model_equivalent(
    provider_id: str,
    model_id: str,
) -> Optional[ProviderKey]:
    try:
        prov = (provider_id or "").strip().lower()
        base_model = (model_id or "").split(":", 1)[0].strip()
        if prov != "atlascloud" or not base_model:
            return None

        if base_model in _ATLASCLOUD_EDIT_MODELS:
            return (prov, base_model)

        mapped = _ATLASCLOUD_REGENERATE_EDIT_EQUIVALENTS.get(base_model)
        if mapped:
            return (prov, mapped)

        return (prov, "google/nano-banana-2/edit")
    except Exception:
        return None
