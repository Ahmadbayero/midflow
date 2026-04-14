from __future__ import annotations

from typing import Any, Dict, List
import os


# Simple, env-driven provider registry for video generation/editing.
# Mirrors the structure used for image providers, but focused on
# text-to-video and image-to-video models on Replicate.


def _replicate_available() -> bool:
    token = (os.getenv("REPLICATE_API_TOKEN", "") or "").strip()
    return bool(token)

def _atlascloud_available() -> bool:
    token = (os.getenv("ATLASCLOUD_API_KEY", "") or "").strip()
    return bool(token)


def _sort_video_models(models: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    order = {"A": 0, "B": 1, "C": 2}
    indexed: List[tuple[int, int, Dict[str, Any]]] = []
    for idx, m in enumerate(models or []):
        t = m.get("video_style_type")
        key = str(t or "").upper() if isinstance(t, str) else ""
        rank = order.get(key, 9)
        indexed.append((rank, idx, m))
    indexed.sort(key=lambda x: (x[0], x[1]))
    return [m for _, __, m in indexed]

def list_providers() -> List[Dict[str, Any]]:
    providers: List[Dict[str, Any]] = []
    if _replicate_available():
        providers.append(
            {
                "id": "replicate",
                "name": "Replicate",
                "capabilities": ["text_to_video", "image_to_video", "video_to_video"],
                "models": [
                    {
                        "id": "wan-video/wan-2.6-t2v",
                        "name": "Wan 2.6 T2V (Alibaba)",
                        "modes": ["text_to_video"],
                        "default_for": [],
                        "image_input": "none",
                        "video_style_type": "C",
                    },
                    {
                        "id": "wan-video/wan-2.6-i2v",
                        "name": "Wan 2.6 I2V (Alibaba)",
                        "modes": ["image_to_video"],
                        "default_for": ["image_to_video"],
                        "image_input": "required",
                        "video_style_type": "B",
                    },
                    {
                        "id": "google/veo-3.1-fast",
                        "name": "Veo 3.1 Fast (Google)",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": ["text_to_video"],
                        "image_input": "optional",
                        "video_style_type": "A",
                        "type_a_multi_image_mode": "first_last_only",
                    },
                    {
                        "id": "google/veo-3.1",
                        "name": "Veo 3.1 (Google)",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "A",
                        "type_a_multi_image_mode": "reference_images_only",
                    },
                    {
                        "id": "pixverse/pixverse-v5",
                        "name": "PixVerse V5",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "A",
                    },
                    {
                        "id": "bytedance/seedance-1.5-pro",
                        "name": "Seedance 1.5 Pro (ByteDance)",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "A",
                    },
                    {
                        "id": "bytedance/seedance-2.0",
                        "name": "Seedance 2.0 (ByteDance)",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "A",
                        "type_a_multi_image_mode": "reference_images_only",
                    },
                    {
                        "id": "bytedance/seedance-2.0-fast",
                        "name": "Seedance 2.0 Fast (ByteDance)",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "A",
                        "type_a_multi_image_mode": "reference_images_only",
                    },
                    {
                        "id": "bytedance/seedance-1-pro-fast",
                        "name": "Seedance 1 Pro Fast (ByteDance)",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "B",
                    },
                    {
                        "id": "kwaivgi/kling-v2.6",
                        "name": "Kling 2.6 (Kling)",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "B",
                    },
                    {
                        "id": "kwaivgi/kling-v2.6-motion-control",
                        "name": "Kling 2.6 Motion Control (Kling)",
                        "modes": ["video_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                    },
                    {
                        "id": "kwaivgi/kling-v2.5-turbo-pro",
                        "name": "Kling V2.5 Turbo Pro",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "B",
                    },
                    {
                        "id": "minimax/hailuo-2.3",
                        "name": "Hailuo 2.3 (MiniMax)",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "B",
                    },
                    {
                        "id": "minimax/hailuo-2.3-fast",
                        "name": "Hailuo 2.3 Fast (MiniMax)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "required",
                        "video_style_type": "B",
                    },
                    {
                        "id": "minimax/hailuo-02",
                        "name": "Hailuo 02 (MiniMax)",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "A",
                    },
                    {
                        "id": "minimax/hailuo-02-fast",
                        "name": "Hailuo 02 Fast (MiniMax)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "required",
                        "video_style_type": "A",
                    },
                    {
                        "id": "openai/sora-2",
                        "name": "Sora 2 (OpenAI)",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "B",
                    },
                    {
                        "id": "openai/sora-2-pro",
                        "name": "Sora 2 pro (OpenAI)",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "B",
                    },
                    {
                        "id": "sync/lipsync-2-pro",
                        "name": "Lipsync 2 Pro (Sync Labs)",
                        "modes": ["video_to_video", "talking_head"],
                        "default_for": [],
                        "image_input": "none",
                    },
                    {
                        "id": "shreejalmaharjan-27/tiktok-short-captions:46bf1c12c77ad1782d6f87828d4d8ba4d48646b8e1271b490cb9e95ccdbc4504",
                        "name": "TikTok Short Captions",
                        # This is a video-to-video captioning model (takes video input,
                        # returns captioned video). Mark its mode accordingly so the
                        # UI does not treat it as image_to_video.
                        "modes": ["video_to_video"],
                        "default_for": [],
                        # No image input is involved; uploads are videos instead.
                        "image_input": "none",
                    },
                    {
                        "id": "kwaivgi/kling-v3-video",
                        "name": "Kling V3 Video",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "A",
                        "type_a_multi_image_mode": "first_last_only",
                    },
                    {
                        "id": "kwaivgi/kling-v3-omni-video",
                        "name": "Kling V3 Omni Video",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "A",
                        "type_a_multi_image_mode": "reference_images_only",
                    },
                    {
                        "id": "veed/fabric-1.0",
                        "name": "Fabric 1.0 (VEED)",
                        "modes": ["image_to_video", "talking_head"],
                        "default_for": ["talking_head"],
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
                "capabilities": ["text_to_video", "image_to_video", "video_to_video"],
                "models": [
                    {
                        "id": "alibaba/wan-2.6/text-to-video",
                        "name": "Wan 2.6 T2V (AtlasCloud)",
                        "modes": ["text_to_video"],
                        "default_for": [],
                        "image_input": "none",
                        "video_style_type": "C",
                    },
                    {
                        "id": "alibaba/wan-2.6/image-to-video",
                        "name": "Wan 2.6 I2V (AtlasCloud)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "required",
                        "video_style_type": "B",
                    },
                    {
                        "id": "alibaba/wan-2.6/image-to-video-flash",
                        "name": "Wan 2.6 I2V Flash (AtlasCloud)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "required",
                        "video_style_type": "B",
                    },
                    {
                        "id": "google/veo3.1-fast/text-to-video",
                        "name": "Veo 3.1 Fast T2V (Google, AtlasCloud)",
                        "modes": ["text_to_video"],
                        "default_for": [],
                        "image_input": "none",
                        "video_style_type": "C",
                    },
                    {
                        "id": "google/veo3.1-fast/image-to-video",
                        "name": "Veo 3.1 Fast I2V (Google, AtlasCloud)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "required",
                        "video_style_type": "B",
                    },
                    {
                        "id": "google/veo3.1/text-to-video",
                        "name": "Veo 3.1 T2V (Google, AtlasCloud)",
                        "modes": ["text_to_video"],
                        "default_for": [],
                        "image_input": "none",
                        "video_style_type": "C",
                    },
                    {
                        "id": "google/veo3.1/image-to-video",
                        "name": "Veo 3.1 I2V (Google, AtlasCloud)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "required",
                        "video_style_type": "A",
                    },
                    {
                        "id": "bytedance/seedance-v1.5-pro/text-to-video",
                        "name": "Seedance 1.5 Pro T2V (ByteDance, AtlasCloud)",
                        "modes": ["text_to_video"],
                        "default_for": [],
                        "image_input": "none",
                        "video_style_type": "C",
                    },
                    {
                        "id": "bytedance/seedance-v1.5-pro/image-to-video",
                        "name": "Seedance 1.5 Pro I2V (ByteDance, AtlasCloud)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "required",
                        "video_style_type": "A",
                    },
                    {
                        "id": "bytedance/seedance-2.0/text-to-video",
                        "name": "Seedance 2.0 T2V (ByteDance, AtlasCloud)",
                        "modes": ["text_to_video"],
                        "default_for": [],
                        "image_input": "none",
                        "video_style_type": "C",
                    },
                    {
                        "id": "bytedance/seedance-2.0/image-to-video",
                        "name": "Seedance 2.0 I2V (ByteDance, AtlasCloud)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "required",
                        "video_style_type": "A",
                        "type_a_multi_image_mode": "first_last_only",
                    },
                    {
                        "id": "bytedance/seedance-2.0/reference-to-video",
                        "name": "Seedance 2.0 R2V (ByteDance, AtlasCloud)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "A",
                        "type_a_multi_image_mode": "reference_images_only",
                    },
                    {
                        "id": "bytedance/seedance-2.0-fast/text-to-video",
                        "name": "Seedance 2.0 Fast T2V (ByteDance, AtlasCloud)",
                        "modes": ["text_to_video"],
                        "default_for": [],
                        "image_input": "none",
                        "video_style_type": "C",
                    },
                    {
                        "id": "bytedance/seedance-2.0-fast/image-to-video",
                        "name": "Seedance 2.0 Fast I2V (ByteDance, AtlasCloud)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "required",
                        "video_style_type": "A",
                        "type_a_multi_image_mode": "first_last_only",
                    },
                    {
                        "id": "bytedance/seedance-2.0-fast/reference-to-video",
                        "name": "Seedance 2.0 Fast R2V (ByteDance, AtlasCloud)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "A",
                        "type_a_multi_image_mode": "reference_images_only",
                    },
                    {
                        "id": "kwaivgi/kling-v2.6-pro/text-to-video",
                        "name": "Kling 2.6 Pro T2V (Kling, AtlasCloud)",
                        "modes": ["text_to_video"],
                        "default_for": [],
                        "image_input": "none",
                        "video_style_type": "C",
                    },
                    {
                        "id": "kwaivgi/kling-v2.6-pro/image-to-video",
                        "name": "Kling 2.6 Pro I2V (Kling, AtlasCloud)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "required",
                        "video_style_type": "B",
                    },
                    {
                        "id": "kwaivgi/kling-v2.5-turbo-pro/text-to-video",
                        "name": "Kling V2.5 Turbo Pro T2V (AtlasCloud)",
                        "modes": ["text_to_video"],
                        "default_for": [],
                        "image_input": "none",
                        "video_style_type": "C",
                    },
                    {
                        "id": "kwaivgi/kling-v2.5-turbo-pro/image-to-video",
                        "name": "Kling V2.5 Turbo Pro I2V (AtlasCloud)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "required",
                        "video_style_type": "B",
                    },
                    {
                        "id": "minimax/hailuo-2.3/t2v-pro",
                        "name": "Hailuo 2.3 T2V Pro (MiniMax, AtlasCloud)",
                        "modes": ["text_to_video"],
                        "default_for": [],
                        "image_input": "none",
                        "video_style_type": "C",
                    },
                    {
                        "id": "minimax/hailuo-2.3/i2v-pro",
                        "name": "Hailuo 2.3 I2V Pro (MiniMax, AtlasCloud)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "required",
                        "video_style_type": "B",
                    },
                    {
                        "id": "openai/sora-2/text-to-video-pro-developer",
                        "name": "Sora 2 T2V Pro Developer (OpenAI, AtlasCloud)",
                        "modes": ["text_to_video"],
                        "default_for": [],
                        "image_input": "none",
                        "video_style_type": "C",
                    },
                    {
                        "id": "openai/sora-2/image-to-video-pro-developer",
                        "name": "Sora 2 I2V Pro Developer (OpenAI, AtlasCloud)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "required",
                        "video_style_type": "B",
                    },
                    {
                        "id": "kwaivgi/kling-v2.6-pro/motion-control",
                        "name": "Kling 2.6 Pro Motion Control (Kling, AtlasCloud)",
                        "modes": ["video_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                    },
                    {
                        "id": "minimax/hailuo-02/pro",
                        "name": "Hailuo 02 Pro (MiniMax, AtlasCloud)",
                        "modes": ["text_to_video", "image_to_video"],
                        "default_for": [],
                        "image_input": "optional",
                        "video_style_type": "A",
                    },
                    {
                        "id": "kwaivgi/kling-lipsync/text-to-video",
                        "name": "Kling Lipsync Text (Kling, AtlasCloud)",
                        "modes": ["video_to_video"],
                        "default_for": [],
                        "image_input": "none",
                    },
                    {
                        "id": "kwaivgi/kling-lipsync/audio-to-video",
                        "name": "Kling Lipsync Audio (Kling, AtlasCloud)",
                        "modes": ["video_to_video"],
                        "default_for": [],
                        "image_input": "none",
                    },
                    {
                        "id": "kwaivgi/kling-v3.0-pro/text-to-video",
                        "name": "Kling 3.0 Pro T2V (Kling, AtlasCloud)",
                        "modes": ["text_to_video"],
                        "default_for": [],
                        "image_input": "none",
                        "video_style_type": "C",
                    },
                    {
                        "id": "kwaivgi/kling-v3.0-pro/image-to-video",
                        "name": "Kling 3.0 Pro I2V (Kling, AtlasCloud)",
                        "modes": ["image_to_video"],
                        "default_for": [],
                        "image_input": "required",
                        "video_style_type": "A",
                    },
                ],
            }
        )
    for p in providers:
        try:
            models = p.get("models")
            if isinstance(models, list):
                p["models"] = _sort_video_models(models)
        except Exception:
            pass
    return providers


def default_model_for_mode(mode: str) -> Dict[str, str] | None:
    """Return default provider+model for a given video mode.

    Example modes: "text_to_video", "image_to_video".
    """
    m = mode.lower()
    if m in {"text_to_video", "txt2video", "txt2vid"} and _replicate_available():
        return {"provider_id": "replicate", "model_id": "wan-video/wan-2.6-t2v"}
    if m in {"image_to_video", "i2v"} and _replicate_available():
        return {"provider_id": "replicate", "model_id": "wan-video/wan-2.6-i2v"}
    if m in {"talking_head", "video_lipsync", "lipsync", "audio_to_video"} and _replicate_available():
        return {"provider_id": "replicate", "model_id": "veed/fabric-1.0"}
    
    # Fallback defaults when Replicate is not configured but AtlasCloud is.
    # Prefer Seedance 1.5 Pro text-to-video on AtlasCloud for pure T2V flows
    # so users get a high-quality alternative when Replicate is unavailable.
    if m in {"text_to_video", "txt2video", "txt2vid"} and not _replicate_available() and _atlascloud_available():
        return {"provider_id": "atlascloud", "model_id": "bytedance/seedance-v1.5-pro/text-to-video"}
    if m in {"image_to_video", "i2v"} and not _replicate_available() and _atlascloud_available():
        return {"provider_id": "atlascloud", "model_id": "alibaba/wan-2.6"}
    return None


def _get_video_model_metadata(provider_id: str, model_id: str) -> Dict[str, Any] | None:
    if not provider_id or not model_id:
        return None
    lookup_model_id = model_id
    if provider_id == "atlascloud":
        lookup_model_id = {
            "atlascloud/sedeo-2.0": "bytedance/seedance-2.0/reference-to-video",
            "atlascloud/sedeo-2.0-fast": "bytedance/seedance-2.0-fast/reference-to-video",
        }.get(model_id, model_id)
    providers = list_providers()
    for prov in providers:
        if not isinstance(prov, dict):
            continue
        if prov.get("id") != provider_id:
            continue
        models = prov.get("models") or []
        if not isinstance(models, list):
            continue
        for m in models:
            if not isinstance(m, dict):
                continue
            if m.get("id") == lookup_model_id:
                return m
    return None


def get_video_style_type_for_model(provider_id: str, model_id: str) -> str | None:
    meta = _get_video_model_metadata(provider_id, model_id)
    if isinstance(meta, dict):
        t = meta.get("video_style_type")
        if isinstance(t, str) and t in {"A", "B", "C"}:
            return t
    return None


def get_type_a_multi_image_mode_for_model(provider_id: str, model_id: str) -> str | None:
    meta = _get_video_model_metadata(provider_id, model_id)
    if isinstance(meta, dict):
        mode = meta.get("type_a_multi_image_mode")
        if isinstance(mode, str) and mode in {
            "first_last_only",
            "reference_images_only",
            "first_last_and_reference_images",
        }:
            base_model_id = str(model_id or "").split(":", 1)[0]
            if mode == "first_last_and_reference_images" and base_model_id not in {
                "kwaivgi/kling-v3-omni-video",
            }:
                return "first_last_only"
            return mode
    return None


def plan_video_style_execution(
    style_type: str,
    num_images: int,
    num_prompts: int,
    chain_prompts: bool,
    type_a_multi_image_mode: str | None = None,
) -> Dict[str, Any]:
    t = (style_type or "").upper()
    k = int(num_images) if num_images and num_images > 0 else 0
    m = int(num_prompts) if num_prompts and num_prompts > 0 else 0
    type_a_mode = (type_a_multi_image_mode or "first_last_only").strip().lower()
    result: Dict[str, Any] = {
        "ok": False,
        "error": None,
        "style_type": t,
        "chain_prompts": bool(chain_prompts),
        "clips": [],
        "summary": "",
    }
    if t not in {"A", "B", "C"}:
        result["error"] = "Unsupported video style type"
        return result
    if m <= 0:
        result["error"] = "Prompt is required"
        return result

    clips: List[Dict[str, Any]] = []

    if t == "A":
        if chain_prompts:
            if k <= 0:
                for pi in range(m):
                    clips.append({"prompt_index": pi})
                summary = f"Will generate {m} chained videos from prompts only."
            elif k == 1:
                for pi in range(m):
                    clips.append(
                        {
                            "prompt_index": pi,
                            "first_image_index": 0,
                            "last_image_index": None,
                            "reference_image_indices": [],
                        }
                    )
                summary = f"Will generate {m} chained videos starting from image 1."
            elif type_a_mode == "reference_images_only":
                if k == 2:
                    for pi in range(m):
                        clips.append(
                            {
                                "prompt_index": pi,
                                "first_image_index": 0,
                                "last_image_index": 1,
                                "reference_image_indices": [],
                            }
                        )
                    summary = (
                        f"Will generate {m} chained videos using image 1 as first frame and image 2 as last frame."
                    )
                else:
                    ref_indices = list(range(k))
                    for pi in range(m):
                        clips.append(
                            {
                                "prompt_index": pi,
                                "first_image_index": None,
                                "last_image_index": None,
                                "reference_image_indices": ref_indices,
                            }
                        )
                    summary = (
                        f"Will generate {m} chained videos using the selected images as reference images."
                    )
            else:
                # Multi-image chained prompts for Type A models that accept
                # first/last frames. We allow either the same number of
                # prompts as images, or one fewer prompt than images, so we
                # can connect adjacent images as keyframes.
                if not (m == k or m == k - 1):
                    result["error"] = (
                        "For this model, chain prompts with multiple images requires either the same number "
                        "of prompts as images, or one fewer prompt than images."
                    )
                    return result

                for pi in range(m):
                    # Map each prompt to a pair of consecutive images when
                    # possible. For k == m + 1 (e.g., 4 images, 3 prompts),
                    # this yields windows (0,1), (1,2), (2,3). For k == m,
                    # the last prompt uses only the final image as an init
                    # frame (no explicit last frame).
                    first_idx = pi if pi < k else k - 1
                    last_idx = None

                    if k >= m + 1:
                        # One more image than prompts → always have a
                        # following frame for this prompt.
                        if pi + 1 < k:
                            last_idx = pi + 1
                    else:
                        # Same number of images and prompts → use
                        # consecutive pairs for all but the final prompt.
                        if pi < k - 1:
                            last_idx = pi + 1

                    clips.append(
                        {
                            "prompt_index": pi,
                            "first_image_index": first_idx,
                            "last_image_index": last_idx,
                            "reference_image_indices": [],
                        }
                    )

                if k == m + 1:
                    summary = (
                        f"Will generate {m} chained videos by connecting adjacent images "
                        f"using each prompt."
                    )
                else:  # k == m
                    summary = (
                        f"Will generate {m} chained videos using the selected images as keyframes in order."
                    )
        else:
            if k <= 0:
                for pi in range(m):
                    clips.append(
                        {
                            "prompt_index": pi,
                            "first_image_index": None,
                            "last_image_index": None,
                            "reference_image_indices": [],
                        }
                    )
                summary = f"Will generate {m} videos from prompts only."
            elif k == 1:
                for pi in range(m):
                    clips.append(
                        {
                            "prompt_index": pi,
                            "first_image_index": 0,
                            "last_image_index": None,
                            "reference_image_indices": [],
                        }
                    )
                summary = f"Will generate {m} videos from image 1 and prompts."
            elif k == 2:
                for pi in range(m):
                    clips.append(
                        {
                            "prompt_index": pi,
                            "first_image_index": 0,
                            "last_image_index": 1,
                            "reference_image_indices": [],
                        }
                    )
                summary = f"Will generate {m} videos using image 1 as first frame and image 2 as last frame."
            else:
                if type_a_mode == "reference_images_only":
                    ref_indices = list(range(k))
                    for pi in range(m):
                        clips.append(
                            {
                                "prompt_index": pi,
                                "first_image_index": None,
                                "last_image_index": None,
                                "reference_image_indices": ref_indices,
                            }
                        )
                    summary = f"Will generate {m} videos using the selected images as reference images (no fixed first/last frame)."
                elif type_a_mode == "first_last_and_reference_images":
                    ref_indices = list(range(2, k))
                    for pi in range(m):
                        clips.append(
                            {
                                "prompt_index": pi,
                                "first_image_index": 0,
                                "last_image_index": 1,
                                "reference_image_indices": ref_indices,
                            }
                        )
                    summary = f"Will generate {m} videos using image 1 as first frame, image 2 as last frame, and the rest as reference images."
                else:
                    for pi in range(m):
                        clips.append(
                            {
                                "prompt_index": pi,
                                "first_image_index": 0,
                                "last_image_index": 1,
                                "reference_image_indices": [],
                            }
                        )
                    summary = f"Will generate {m} videos using image 1 as first frame and image 2 as last frame; additional selected images will not be used."
    elif t == "B":
        if chain_prompts:
            if k > 1:
                result["error"] = "Chain prompts is only supported with zero or one image"
                return result
            for pi in range(m):
                clips.append({"prompt_index": pi})
            if k <= 0:
                summary = f"Will generate {m} chained videos from prompts only."
            else:
                summary = f"Will generate {m} chained videos starting from image 1."
        else:
            if k <= 0:
                for pi in range(m):
                    clips.append({"prompt_index": pi, "image_indices": []})
                summary = f"Will generate {m} videos from prompts only."
            else:
                if m == 1:
                    for idx in range(k):
                        clips.append({"prompt_index": 0, "image_indices": [idx]})
                    summary = f"Will generate {k} videos, one per image, using the same prompt."
                elif m == k:
                    for idx in range(k):
                        clips.append({"prompt_index": idx, "image_indices": [idx]})
                    summary = f"Will generate {k} videos, matching each image to its corresponding prompt."
                else:
                    result["error"] = "For this model, either use a single prompt for all images or provide one prompt per image."
                    return result
    else:
        if k > 0:
            result["error"] = "This model does not support image input for video style."
            return result
        if chain_prompts:
            for pi in range(m):
                clips.append({"prompt_index": pi})
            summary = f"Will generate {m} chained videos from prompts only."
        else:
            for pi in range(m):
                clips.append({"prompt_index": pi})
            summary = f"Will generate {m} videos from prompts only."

    result["ok"] = True
    result["clips"] = clips
    result["summary"] = summary
    return result
