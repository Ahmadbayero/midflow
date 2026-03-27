from __future__ import annotations

from typing import Any, Dict, List, Optional

import requests

from shared.models.video_providers import list_providers


def _get_model_schema(model_id: str) -> Optional[Dict[str, Any]]:
    """Fetch AtlasCloud OpenAPI schema for a given model id.

    This mirrors the helper in ai.vision.providers.atlascloud but is
    implemented locally to avoid importing the full ai.vision package
    (which pulls in OpenAI/pydantic dependencies we don't need here).
    """
    try:
        base = (model_id or "").split(":", 1)[0].strip()
        if not base:
            return None
        url = f"https://static.atlascloud.ai/model/schema/{base}.json"
        r = requests.get(url, timeout=10)
        if not r.ok:
            return None
        data = r.json() or {}
        if isinstance(data, dict):
            return data
    except Exception:
        return None
    return None


def _get_input_props_from_schema(schema: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Return the properties dict for the Input schema, when present.

    Copied from ai.vision.providers.atlascloud to faithfully match
    AtlasCloud's schema layout.
    """
    try:
        if not isinstance(schema, dict):
            return None
        comps = schema.get("components") or {}
        if not isinstance(comps, dict):
            return None
        sch = comps.get("schemas") or {}
        if not isinstance(sch, dict):
            return None
        inp = sch.get("Input") or sch.get("input")
        if not isinstance(inp, dict):
            return None
        props = inp.get("properties")
        if isinstance(props, dict):
            return props
    except Exception:
        return None
    return None


def get_model_advanced_input_params(model_id: str) -> List[Dict[str, Any]]:
    """Return non-basic input fields for an AtlasCloud model.

    This mirrors ai.vision.providers.atlascloud.get_model_advanced_input_params
    so the generated static registry exactly matches what AtlasCloud expects.
    """
    try:
        schema = _get_model_schema(model_id)
        if not isinstance(schema, dict):
            return []
        props = _get_input_props_from_schema(schema)
        if not isinstance(props, dict):
            return []

        reserved: set[str] = {
            "model",
            "prompt",
            "image",
            "images",
            "last_image",
        }

        advanced: List[Dict[str, Any]] = []

        for name, prop in props.items():
            if not isinstance(name, str) or not name:
                continue
            if name in reserved:
                continue
            if not isinstance(prop, dict):
                continue

            meta: Dict[str, Any] = {"key": name}

            desc = prop.get("description") or prop.get("title")
            if isinstance(desc, str) and desc.strip():
                meta["description"] = desc.strip()

            p_type = prop.get("type")
            if isinstance(p_type, str) and p_type:
                meta["type"] = p_type

            enum_vals = prop.get("enum")
            if isinstance(enum_vals, list) and enum_vals:
                meta["enum"] = enum_vals

            for fld in ("default", "minimum", "maximum"):
                if fld in prop:
                    meta[fld] = prop[fld]

            advanced.append(meta)

        advanced.sort(key=lambda x: str(x.get("key") or ""))
        return advanced
    except Exception:
        return []


def main() -> None:
    providers = list_providers()
    atlascloud_models: List[str] = []

    for prov in providers:
        if not isinstance(prov, dict):
            continue
        if prov.get("id") != "atlascloud":
            continue
        for m in prov.get("models") or []:
            if not isinstance(m, dict):
                continue
            mid = m.get("id")
            if isinstance(mid, str) and mid:
                atlascloud_models.append(mid)

    # Deduplicate and sort for stable output
    atlascloud_models = sorted(set(atlascloud_models))

    # Fallback: if no AtlasCloud provider is configured in this environment
    # (e.g., ATLASCLOUD_API_KEY is not set), use the full list of AtlasCloud
    # video model ids from shared.models.video_providers. This ensures we
    # still generate a static registry that matches the models exposed by
    # the app, even when running the script outside the deployed runtime.
    if not atlascloud_models:
        atlascloud_models = [
            "alibaba/wan-2.6/text-to-video",
            "alibaba/wan-2.6/image-to-video",
            "alibaba/wan-2.6/image-to-video-flash",
            "bytedance/seedance-v1.5-pro/text-to-video",
            "bytedance/seedance-v1.5-pro/image-to-video",
            "google/veo3.1-fast/text-to-video",
            "google/veo3.1-fast/image-to-video",
            "google/veo3.1/text-to-video",
            "google/veo3.1/image-to-video",
            "pixverse/pixverse-v5/text-to-video",
            "pixverse/pixverse-v5/image-to-video",
            "bytedance/seedance-v1-pro-fast/text-to-video",
            "bytedance/seedance-v1-pro-fast/image-to-video",
            "kwaivgi/kling-v2.6/text-to-video",
            "kwaivgi/kling-v2.6/image-to-video",
            "kwaivgi/kling-v2.5-turbo-pro/text-to-video",
            "kwaivgi/kling-v2.5-turbo-pro/image-to-video",
            "minimax/hailuo-2.3/text-to-video",
            "minimax/hailuo-2.3/image-to-video",
            "minimax/hailuo-2.3-fast",
            "openai/sora-2/text-to-video",
            "openai/sora-2/image-to-video",
            "openai/sora-2-pro/text-to-video",
            "openai/sora-2-pro/image-to-video",
            "kwaivgi/kling-v2.6-motion-control",
            "minimax/hailuo-02/text-to-video",
            "minimax/hailuo-02/image-to-video",
            "minimax/hailuo-02-fast",
            "kwaivgi/kling-lip-sync",
            "sync/lipsync-2-pro",
        ]

    out: Dict[str, Any] = {}

    for mid in atlascloud_models:
        adv = get_model_advanced_input_params(mid)
        # Ensure it's JSON-serializable / Python-literal friendly
        if not isinstance(adv, list):
            adv = []
        out[mid] = adv

    # Print a Python dict snippet you can paste into ATLASCLOUD_VIDEO_MODEL_ADVANCED_PARAMS
    import pprint

    print("ATLASCLOUD_VIDEO_MODEL_ADVANCED_PARAMS_DUMP = ")
    pprint.pprint(out, width=120, sort_dicts=True)


if __name__ == "__main__":
    main()