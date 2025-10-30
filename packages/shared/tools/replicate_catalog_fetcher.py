import os
import json
import sys
from typing import Any, Dict, List, Optional
import requests

from shared.models.image_providers import list_providers

API_BASE = os.environ.get("REPLICATE_API_BASE", "https://api.replicate.com/v1").rstrip("/")


def _headers() -> Dict[str, str]:
    token = os.environ.get("REPLICATE_API_TOKEN", "").strip()
    if not token:
        raise RuntimeError("Missing REPLICATE_API_TOKEN")
    return {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }


def _get_json(url: str) -> Dict[str, Any]:
    r = requests.get(url, headers=_headers(), timeout=30)
    r.raise_for_status()
    return r.json()


def _split_model_id(model_id: str) -> (str, str):
    if "/" not in model_id:
        raise ValueError(f"Invalid model id: {model_id}")
    owner, name = model_id.split("/", 1)
    return owner, name


def _extract_schemas(version_json: Dict[str, Any]) -> (Optional[Dict[str, Any]], Optional[Dict[str, Any]]):
    input_schema = version_json.get("input_schema") or None
    output_schema = version_json.get("output_schema") or None
    if not input_schema or not output_schema:
        ojs = version_json.get("openapi_schema") or {}
        try:
            comps = (ojs.get("components") or {}).get("schemas") or {}
            input_schema = input_schema or comps.get("Input") or None
            output_schema = output_schema or comps.get("Output") or None
        except Exception:
            pass
    return input_schema, output_schema


def _infer_capabilities_from_input_schema(input_schema: Optional[Dict[str, Any]]) -> List[str]:
    caps: List[str] = []
    if not isinstance(input_schema, dict):
        return caps
    props = (input_schema.get("properties") or {}) if input_schema.get("type") == "object" else {}
    names = set(props.keys())
    if "prompt" in names:
        caps.append("text_input")
    image_like = {n for n in names if "image" in n}
    if image_like:
        caps.append("image_input")
    multi_image = any(
        isinstance(props.get(n), dict) and props.get(n, {}).get("type") == "array"
        for n in image_like
    )
    if multi_image:
        caps.append("multi_image_input")
    control_like = {"depth", "canny", "edge", "pose", "control", "keypoint"}
    if any(any(k in n for k in control_like) for n in names):
        caps.append("controlnet")
    if any(n in {"scale", "upscale", "upscale_factor"} for n in names):
        caps.append("upscaling")
    if any(n in {"mask", "mask_image", "mask_uri"} for n in names):
        caps.append("mask_input")
    if any(n in {"width", "height"} for n in names):
        caps.append("size_controls")
    return caps


def build_catalog() -> Dict[str, Any]:
    providers = list_providers()
    models: List[str] = []
    for p in providers or []:
        for m in (p.get("models") or []):
            mid = m.get("id")
            if isinstance(mid, str):
                models.append(mid)
    catalog: Dict[str, Any] = {}
    for mid in models:
        try:
            owner, name = _split_model_id(mid)
            model_url = f"{API_BASE}/models/{owner}/{name}"
            mj = _get_json(model_url)
            version_id = None
            try:
                version_id = (mj.get("latest_version") or {}).get("id")
            except Exception:
                version_id = None
            if not version_id:
                try:
                    vs = _get_json(f"{model_url}/versions")
                    items = vs.get("results") or vs.get("versions") or []
                    if items:
                        version_id = items[0].get("id")
                except Exception:
                    pass
            vj: Dict[str, Any] = {}
            if version_id:
                vj = _get_json(f"{model_url}/versions/{version_id}")
            input_schema, output_schema = _extract_schemas(vj)
            derived_caps = _infer_capabilities_from_input_schema(input_schema)
            catalog[mid] = {
                "latest_version": version_id,
                "input_schema": input_schema,
                "output_schema": output_schema,
                "derived_capabilities": derived_caps,
            }
        except Exception as e:
            catalog[mid] = {"error": str(e)}
    return catalog


def main():
    out_path = None
    for i, arg in enumerate(sys.argv[1:]):
        if arg in {"-o", "--out"} and i + 2 <= len(sys.argv[1:]):
            out_path = sys.argv[1:][i + 1]
            break
    if not out_path:
        out_path = os.path.join(os.path.dirname(__file__), "..", "models", "replicate_catalog.json")
        out_path = os.path.normpath(out_path)
    catalog = build_catalog()
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(catalog, f, ensure_ascii=False, indent=2)
    print(json.dumps({"ok": True, "out": out_path, "models": len(catalog)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
