from __future__ import annotations

from typing import Dict, Tuple
import os

ProviderModelKey = Tuple[str, str]

_ATLASCLOUD_MODEL_ALIASES: Dict[str, str] = {
    "atlascloud/qwen-image/edit-plus": "alibaba/qwen-image/edit-plus",
    "alibaba/qwen-image/edit-plus-20251215": "alibaba/qwen-image/edit-plus",
    "atlascloud/sedeo-2.0": "bytedance/seedance-2.0",
    "bytedance/seedance-2.0/text-to-video": "bytedance/seedance-2.0",
    "bytedance/seedance-2.0/image-to-video": "bytedance/seedance-2.0",
    "bytedance/seedance-2.0/reference-to-video": "bytedance/seedance-2.0",
    "atlascloud/sedeo-2.0-fast": "bytedance/seedance-2.0-fast",
    "bytedance/seedance-2.0-fast/text-to-video": "bytedance/seedance-2.0-fast",
    "bytedance/seedance-2.0-fast/image-to-video": "bytedance/seedance-2.0-fast",
    "bytedance/seedance-2.0-fast/reference-to-video": "bytedance/seedance-2.0-fast",
}

# Estimated provider-side USD cost per unit for specific provider/model pairs.
# For image models, the unit is typically one generated image. For video
# models, the unit is one second of generated video.
_MODEL_COST_USD: Dict[ProviderModelKey, float] = {
    # Replicate image models (per image)
    ("replicate", "bytedance/seedream-4.5"): 0.04,
    ("replicate", "qwen/qwen-image-edit-plus"): 0.03,
    ("replicate", "qwen/qwen-image"): 0.03,
    ("replicate", "black-forest-labs/flux-2-pro"): 0.015,
    ("replicate", "openai/gpt-image-2"): 0.128,
    ("replicate", "google/nano-banana"): 0.039,
    ("replicate", "google/nano-banana-pro"): 0.30,
    ("replicate", "google/nano-banana-2"): 0.12,
    ("replicate", "prunaai/p-image"): 0.005,
    ("replicate", "prunaai/p-image-edit"): 0.01,
    ("replicate", "recraft-ai/recraft-v3"): 0.04,
    ("replicate", "nightmareai/real-esrgan"): 0.002,
    ("replicate", "philz1337x/clarity-upscaler"): 0.011,
    ("replicate", "recraft-ai/recraft-crisp-upscale"): 0.006,

    # AtlasCloud image models (per image)
    ("atlascloud", "bytedance/seedream-v4.5"): 0.038,
    ("atlascloud", "bytedance/seedream-v4.5/edit"): 0.038,
    ("atlascloud", "google/nano-banana-pro/text-to-image"): 0.192,
    ("atlascloud", "google/nano-banana-pro/edit"): 0.192,
    ("atlascloud", "google/nano-banana-2/text-to-image"): 0.11,
    ("atlascloud", "google/nano-banana-2/edit"): 0.11,
    ("atlascloud", "openai/gpt-image-2/text-to-image"): 0.128,
    ("atlascloud", "openai/gpt-image-2/edit"): 0.20,
    ("atlascloud", "z-image/turbo"): 0.01,
    ("atlascloud", "alibaba/qwen-image/text-to-image-max"): 0.052,
    ("atlascloud", "alibaba/qwen-image/edit-plus"): 0.042,
    ("atlascloud", "recraft-ai/recraft-v3"): 0.04,
    ("atlascloud", "atlascloud/real-esrgan"): 0.002,
    ("atlascloud", "recraft-ai/recraft-crisp-upscale"): 0.004,

    # Replicate video models (per second)
    ("replicate", "bytedance/seedance-1.5-pro"): 0.12,
    ("replicate", "bytedance/seedance-2.0"): 0.12,
    ("replicate", "bytedance/seedance-2.0-fast"): 0.12,
    ("replicate", "google/veo-3.1"): 0.40,
    ("replicate", "google/veo-3.1-fast"): 0.40,
    ("replicate", "wan-video/wan-2.6-t2v"): 0.15,
    ("replicate", "wan-video/wan-2.6-i2v"): 0.15,
    ("replicate", "pixverse/pixverse-v5"): 0.40,
    ("replicate", "bytedance/seedance-1-pro-fast"): 0.15,
    ("replicate", "kwaivgi/kling-v2.6"): 0.14,
    ("replicate", "kwaivgi/kling-v2.6-motion-control"): 0.12,
    ("replicate", "kwaivgi/kling-v2.5-turbo-pro"): 0.07,
    ("replicate", "minimax/hailuo-2.3"): 0.03,
    ("replicate", "minimax/hailuo-2.3-fast"): 0.03,
    ("replicate", "minimax/hailuo-02"): 0.10,
    ("replicate", "minimax/hailuo-02-fast"): 0.03,
    ("replicate", "openai/sora-2"): 0.10,
    ("replicate", "openai/sora-2-pro"): 0.50,
    ("replicate", "kwaivgi/kling-v3-video"): 0.224,
    ("replicate", "kwaivgi/kling-v3-omni-video"): 0.28,
    ("replicate", "veed/fabric-1.0"): 0.15,
    ("replicate", "kwaivgi/kling-lip-sync"): 0.014,
    ("replicate", "sync/lipsync-2-pro"): 0.084,
    ("replicate", "shreejalmaharjan-27/tiktok-short-captions"): 0.15,

    # AtlasCloud video models (per second)
    ("atlascloud", "bytedance/seedance-v1.5-pro/text-to-video"): 0.593,
    ("atlascloud", "bytedance/seedance-v1.5-pro/image-to-video"): 0.593,
    ("atlascloud", "bytedance/seedance-2.0"): 0.11,
    ("atlascloud", "atlascloud/sedeo-2.0"): 0.16,
    ("atlascloud", "bytedance/seedance-2.0-fast"): 0.09,
    ("atlascloud", "atlascloud/sedeo-2.0-fast"): 0.128,
    ("atlascloud", "alibaba/wan-2.6/text-to-video"): 0.03,
    ("atlascloud", "alibaba/wan-2.6/image-to-video"): 0.03,
    ("atlascloud", "alibaba/wan-2.6/image-to-video-flash"): 0.03,
    ("atlascloud", "google/veo3.1-fast/text-to-video"): 0.40,
    ("atlascloud", "google/veo3.1-fast/image-to-video"): 0.40,
    ("atlascloud", "google/veo3.1/text-to-video"): 0.40,
    ("atlascloud", "google/veo3.1/image-to-video"): 0.40,
    ("atlascloud", "pixverse/pixverse-v5/text-to-video"): 0.40,
    ("atlascloud", "pixverse/pixverse-v5/image-to-video"): 0.40,
    ("atlascloud", "bytedance/seedance-v1-pro-fast/text-to-video"): 0.15,
    ("atlascloud", "bytedance/seedance-v1-pro-fast/image-to-video"): 0.15,
    ("atlascloud", "kwaivgi/kling-v2.6/text-to-video"): 0.14,
    ("atlascloud", "kwaivgi/kling-v2.6/image-to-video"): 0.14,
    ("atlascloud", "kwaivgi/kling-v2.5-turbo-pro/text-to-video"): 0.07,
    ("atlascloud", "kwaivgi/kling-v2.5-turbo-pro/image-to-video"): 0.07,
    ("atlascloud", "minimax/hailuo-2.3/text-to-video"): 0.03,
    ("atlascloud", "minimax/hailuo-2.3/image-to-video"): 0.03,
    ("atlascloud", "minimax/hailuo-2.3-fast"): 0.03,
    ("atlascloud", "openai/sora-2/text-to-video"): 0.10,
    ("atlascloud", "openai/sora-2/image-to-video"): 0.10,
    ("atlascloud", "openai/sora-2-pro/text-to-video"): 0.50,
    ("atlascloud", "openai/sora-2-pro/image-to-video"): 0.50,
    ("atlascloud", "kwaivgi/kling-v2.6-motion-control"): 0.12,
    ("atlascloud", "minimax/hailuo-02/text-to-video"): 0.10,
    ("atlascloud", "minimax/hailuo-02/image-to-video"): 0.10,
    ("atlascloud", "minimax/hailuo-02-fast"): 0.03,
    ("atlascloud", "kwaivgi/kling-lip-sync"): 0.014,
    ("atlascloud", "sync/lipsync-2-pro"): 0.084,
    # New AtlasCloud video IDs aligned with video_providers.py
    ("atlascloud", "kwaivgi/kling-v2.6-pro/text-to-video"): 0.12,
    ("atlascloud", "kwaivgi/kling-v2.6-pro/image-to-video"): 0.12,
    ("atlascloud", "minimax/hailuo-2.3/t2v-pro"): 0.08,
    ("atlascloud", "minimax/hailuo-2.3/i2v-pro"): 0.08,
    ("atlascloud", "openai/sora-2/text-to-video-pro-developer"): 0.15,
    ("atlascloud", "openai/sora-2/image-to-video-pro-developer"): 0.15,
    ("atlascloud", "kwaivgi/kling-v2.6-pro/motion-control"): 0.998,
    ("atlascloud", "minimax/hailuo-02/pro"): 0.08,
    ("atlascloud", "kwaivgi/kling-lipsync/text-to-video"): 0.014,
    ("atlascloud", "kwaivgi/kling-lipsync/audio-to-video"): 0.014,
    ("atlascloud", "kwaivgi/kling-v3.0-pro/text-to-video"): 0.168,
    ("atlascloud", "kwaivgi/kling-v3.0-pro/image-to-video"): 0.168,
}

_DEFAULT_MODEL_COST_USD: float = 0.03
_CREDITS_PER_PACK: int = 250
# Default image tools (text-to-image, inpaint, upscale) charge 2 credits
# per artifact via ToolCreditSpec. Video tools are billed via the configured
# per-model credits-per-second mappings below.
_CREDITS_PER_ARTIFACT: int = 2
_MODEL_CREDITS_PER_UNIT: Dict[ProviderModelKey, int] = {
    # Premium image models
    ("replicate", "google/nano-banana-pro"): 8,
    ("atlascloud", "google/nano-banana-pro/text-to-image"): 8,
    ("atlascloud", "google/nano-banana-pro/edit"): 8,
    ("replicate", "openai/gpt-image-2"): 4,
    ("replicate", "google/nano-banana-2"): 4,
    ("atlascloud", "google/nano-banana-2/text-to-image"): 4,
    ("atlascloud", "google/nano-banana-2/edit"): 4,
    ("atlascloud", "openai/gpt-image-2/text-to-image"): 4,
    ("atlascloud", "openai/gpt-image-2/edit"): 8,

    # All configured video models are billed at 8 credits per second
    ("replicate", "bytedance/seedance-1.5-pro"): 4,
    ("replicate", "bytedance/seedance-2.0"): 8,
    ("replicate", "bytedance/seedance-2.0-fast"): 8,
    ("replicate", "google/veo-3.1"): 8,
    ("replicate", "google/veo-3.1-fast"): 8,
    ("replicate", "wan-video/wan-2.6-t2v"): 4,
    ("replicate", "wan-video/wan-2.6-i2v"): 4,
    ("replicate", "pixverse/pixverse-v5"): 8,
    ("replicate", "bytedance/seedance-1-pro-fast"): 4,
    ("replicate", "kwaivgi/kling-v2.6"): 4,
    ("replicate", "kwaivgi/kling-v2.6-motion-control"): 4,
    ("replicate", "kwaivgi/kling-v2.5-turbo-pro"): 4,
    ("replicate", "minimax/hailuo-2.3"): 4,
    ("replicate", "minimax/hailuo-2.3-fast"): 4,
    ("replicate", "minimax/hailuo-02"): 4,
    ("replicate", "minimax/hailuo-02-fast"): 4,
    ("replicate", "openai/sora-2"): 4,
    ("replicate", "openai/sora-2-pro"): 8,
    ("replicate", "kwaivgi/kling-v3-video"): 10,
    ("replicate", "kwaivgi/kling-v3-omni-video"): 10,
    ("replicate", "veed/fabric-1.0"): 4,
    ("replicate", "kwaivgi/kling-lip-sync"): 4,
    ("replicate", "sync/lipsync-2-pro"): 4,
    ("replicate", "shreejalmaharjan-27/tiktok-short-captions"): 4,
    ("atlascloud", "bytedance/seedance-v1.5-pro/text-to-video"): 8,
    ("atlascloud", "bytedance/seedance-v1.5-pro/image-to-video"): 8,
    ("atlascloud", "bytedance/seedance-2.0"): 8,
    ("atlascloud", "atlascloud/sedeo-2.0"): 8,
    ("atlascloud", "bytedance/seedance-2.0-fast"): 8,
    ("atlascloud", "atlascloud/sedeo-2.0-fast"): 8,
    ("atlascloud", "alibaba/wan-2.6/text-to-video"): 4,
    ("atlascloud", "alibaba/wan-2.6/image-to-video"): 4,
    ("atlascloud", "alibaba/wan-2.6/image-to-video-flash"): 4,
    ("atlascloud", "google/veo3.1-fast/text-to-video"): 8,
    ("atlascloud", "google/veo3.1-fast/image-to-video"): 8,
    ("atlascloud", "google/veo3.1/text-to-video"): 8,
    ("atlascloud", "google/veo3.1/image-to-video"): 8,
    ("atlascloud", "pixverse/pixverse-v5/text-to-video"): 8,
    ("atlascloud", "pixverse/pixverse-v5/image-to-video"): 8,
    ("atlascloud", "bytedance/seedance-v1-pro-fast/text-to-video"): 4,
    ("atlascloud", "bytedance/seedance-v1-pro-fast/image-to-video"): 4,
    ("atlascloud", "kwaivgi/kling-v2.6/text-to-video"): 4,
    ("atlascloud", "kwaivgi/kling-v2.6/image-to-video"): 4,
    ("atlascloud", "kwaivgi/kling-v2.5-turbo-pro/text-to-video"): 4,
    ("atlascloud", "kwaivgi/kling-v2.5-turbo-pro/image-to-video"): 4,
    ("atlascloud", "minimax/hailuo-2.3/text-to-video"): 4,
    ("atlascloud", "minimax/hailuo-2.3/image-to-video"): 4,
    ("atlascloud", "minimax/hailuo-2.3-fast"): 4,
    ("atlascloud", "openai/sora-2/text-to-video"): 4,
    ("atlascloud", "openai/sora-2/image-to-video"): 4,
    ("atlascloud", "openai/sora-2-pro/text-to-video"): 8,
    ("atlascloud", "openai/sora-2-pro/image-to-video"): 8,
    ("atlascloud", "kwaivgi/kling-v2.6-motion-control"): 4,
    ("atlascloud", "minimax/hailuo-02/text-to-video"): 4,
    ("atlascloud", "minimax/hailuo-02/image-to-video"): 4,
    ("atlascloud", "minimax/hailuo-02-fast"): 4,
    ("atlascloud", "kwaivgi/kling-lip-sync"): 4,
    ("atlascloud", "sync/lipsync-2-pro"): 4,
    # New AtlasCloud video IDs aligned with video_providers.py
    ("atlascloud", "kwaivgi/kling-v2.6-pro/text-to-video"): 4,
    ("atlascloud", "kwaivgi/kling-v2.6-pro/image-to-video"): 4,
    ("atlascloud", "minimax/hailuo-2.3/t2v-pro"): 4,
    ("atlascloud", "minimax/hailuo-2.3/i2v-pro"): 4,
    ("atlascloud", "openai/sora-2/text-to-video-pro-developer"): 4,
    ("atlascloud", "openai/sora-2/image-to-video-pro-developer"): 4,
    ("atlascloud", "kwaivgi/kling-v2.6-pro/motion-control"): 4,
    ("atlascloud", "minimax/hailuo-02/pro"): 4,
    ("atlascloud", "kwaivgi/kling-lipsync/text-to-video"): 4,
    ("atlascloud", "kwaivgi/kling-lipsync/audio-to-video"): 4,
    ("atlascloud", "kwaivgi/kling-v3.0-pro/text-to-video"): 8,
    ("atlascloud", "kwaivgi/kling-v3.0-pro/image-to-video"): 8,
}


def _normalize_key(provider_id: str | None, model_id: str | None) -> ProviderModelKey:
    prov = (provider_id or "").strip().lower()
    base_model = (model_id or "").split(":", 1)[0].strip()
    if prov == "atlascloud":
        base_model = _ATLASCLOUD_MODEL_ALIASES.get(base_model, base_model)
    return prov, base_model


def get_model_cost_usd(provider_id: str | None, model_id: str | None) -> float:
    """Return approximate provider USD cost per artifact for a model.

    Falls back to a default when the pair is unknown.
    """
    key = _normalize_key(provider_id or "", model_id or "")
    return _MODEL_COST_USD.get(key, _DEFAULT_MODEL_COST_USD)


def get_credits_per_unit(provider_id: str | None, model_id: str | None) -> int:
    key = _normalize_key(provider_id or "", model_id or "")
    return _MODEL_CREDITS_PER_UNIT.get(key, _CREDITS_PER_ARTIFACT)


def get_credits_pack_usd() -> float:
    """Return the USD price of a 250-credit pack.

    Controlled via the CREDITS_PACK_USD env var; defaults to 10.5 USD.
    """
    try:
        raw = os.getenv("CREDITS_PACK_USD", "").strip()
        if not raw:
            return 10.5
        val = float(raw)
        if val <= 0:
            return 10.5
        return val
    except Exception:
        return 10.5


def get_provider_cost_factor(
    provider_id: str | None,
    model_id: str | None,
    credits_pack_usd: float | None = None,
) -> float:
    """Return fraction of revenue (per credit) paid to the provider for a model.

    The factor is dimensionless and defined as:

        provider_cost_factor = (provider_cost_per_artifact_usd / revenue_per_artifact_usd)

    where revenue_per_artifact_usd is derived from the USD price of a
    250-credit pack and the default credits-per-artifact for image tools.
    """
    if credits_pack_usd is None:
        credits_pack_usd = get_credits_pack_usd()
    try:
        if not credits_pack_usd or credits_pack_usd <= 0:
            return 0.3
    except Exception:
        return 0.3

    cost_usd = get_model_cost_usd(provider_id, model_id)
    credits_per_unit = get_credits_per_unit(provider_id, model_id)
    try:
        # revenue_per_unit_usd = (credits_per_unit * credits_pack_usd / CREDITS_PER_PACK)
        # factor = cost_usd / revenue_per_unit_usd
        return (cost_usd * _CREDITS_PER_PACK) / (float(credits_per_unit) * float(credits_pack_usd))
    except Exception:
        return 0.3
