import os
import json
import logging
import uuid
from typing import List, Dict, Any, Optional
from fastapi import APIRouter, HTTPException, Body, Header, Request

from ..config import STATIC_DIR, RATE_LIMIT_GLOBAL, ADMIN_API_SECRET, ALLOW_TEMPLATE_MUTATIONS
from ..limiter import limiter
from ..db import db_enabled, db_select_where, db_insert, db_update, now_iso

router = APIRouter(
    prefix="/v1/templates",
    tags=["templates"],
)

logger = logging.getLogger("app.routers.templates")

IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".webp", ".gif")


def _first_hero_image_url() -> Optional[str]:
    hero_dir = os.path.join(STATIC_DIR, "hero")
    try:
        if not os.path.isdir(hero_dir):
            return None
        for name in sorted(os.listdir(hero_dir)):
            if isinstance(name, str) and name.lower().endswith(IMAGE_EXTENSIONS):
                return f"/static/hero/{name}"
    except Exception:
        return None
    return None


def _resolve_template_image_url(image_url: Any, hero_fallback_url: Optional[str]) -> Any:
    if not isinstance(image_url, str):
        return image_url
    raw = "/" + image_url.strip().lstrip("/")
    if not raw:
        return hero_fallback_url or image_url

    if raw.startswith("/static/hero/"):
        rel = raw[len("/static/hero/"):].strip("/")
        if rel and os.path.exists(os.path.join(STATIC_DIR, "hero", rel)):
            return f"/static/hero/{rel}"

    if raw.startswith("/static/templates/"):
        rel = raw[len("/static/templates/"):].strip("/")
        if rel:
            if os.path.exists(os.path.join(STATIC_DIR, "hero", rel)):
                return f"/static/hero/{rel}"
            if os.path.exists(os.path.join(STATIC_DIR, "templates", rel)):
                return f"/static/templates/{rel}"

    return hero_fallback_url or raw

@router.get("/health")
@limiter.limit(RATE_LIMIT_GLOBAL)
def health_check(request: Request):
    return {"status": "ok", "module": "templates"}

TEMPLATES_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "templates")
os.makedirs(TEMPLATES_DIR, exist_ok=True)
VARIATION_OVERRIDES_PATH = os.path.join(TEMPLATES_DIR, "_variation_overrides.json")


def _load_variation_overrides() -> Dict[str, Any]:
    if not os.path.exists(VARIATION_OVERRIDES_PATH):
        return {}
    try:
        with open(VARIATION_OVERRIDES_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            return data
        return {}
    except Exception as e:
        logger.error(f"Error loading variation overrides: {e}")
        return {}


def _save_variation_overrides(data: Dict[str, Any]) -> None:
    try:
        with open(VARIATION_OVERRIDES_PATH, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
    except Exception as e:
        logger.error(f"Error saving variation overrides: {e}")
        raise HTTPException(status_code=500, detail="Failed to save variation overrides")

# Hardcoded metadata for the cards
TEMPLATE_METADATA = [
    {
        "id": "ugc-ads",
        "title": "Create UGC content ads",
        "description": "Create UCG content ads",
        "icon": "video",
        "badge": None,
        "image_url": "/static/hero/ugc-ads.png",
        "variations": [
            {
                "id": "ugc-ads-tiktok-native",
                "title": "TikTok-Style UGC Ad That Doesn't Look Like an Ad",
                "description": "Fast-paced vertical UGC ad that feels like a native TikTok or Reels post instead of a traditional ad.",
                "preview_video_url": "static/templates/ugc-ads/tiktok-style-ugc.mp4",
                "base_template_id": "ugc-ads",
            },
            {
                "id": "ugc-ads-product-review-reactions",
                "title": "Product Review UGC Video With Real Reactions",
                "description": "Talking-head creator reviewing your product with natural reactions, cuts, and close-up product shots.",
                "preview_video_url": "/static/templates/ugc-ads/product-review-reactions.mp4",
                "base_template_id": "ugc-ads",
            },
            {
                "id": "ugc-ads-voiceover-only",
                "title": "Voiceover-Only UGC",
                "description": "UGC-style edit built around a strong voiceover track with B-roll and product shots instead of on-camera talking.",
                "preview_video_url": "/static/templates/ugc-ads/voiceover-only.mp4",
                "base_template_id": "ugc-ads",
            },
        ],
    },
    {
        "id": "explainer-video",
        "title": "Create Explainer videos",
        "description": "Create Explainer videos",
        "icon": "user",
        "badge": None,
        "image_url": "/static/hero/explainer.png",
        "variations": [
            {
                "id": "explainer-science-short",
                "title": "Short Science Explainer (1530s) for TikTok & Reels",
                "description": "Punchy vertical science explainer optimized for TikTok and Reels with simple visuals and captions.",
                "preview_video_url": "/static/templates/explainer/science-short.mp4",
                "base_template_id": "ugc-ads",
            },
            {
                "id": "explainer-history-doc-style",
                "title": "Animated History or Documentary-Style Explainer",
                "description": "Narrated explainer with documentary-style pacing, transitions, and on-screen text.",
                "preview_video_url": "/static/templates/explainer/history-doc-style.mp4",
                "base_template_id": "ugc-ads",
            },
            {
                "id": "explainer-longform-education",
                "title": "Educational Explainer",
                "description": "educational explainer designed for YouTube or courses, with chapters and slower pacing.",
                "preview_video_url": "/static/templates/explainer/longform-education.mp4",
                "base_template_id": "ugc-ads",
            },
        ],
    },
    {
        "id": "timelapse-video",
        "title": "Create Timelapse videos",
        "description": "Create Timelapse videos",
        "icon": "clock",
        "badge": None,
        "image_url": "/static/hero/timelapse.png",
        "variations": [
            {
                "id": "timelapse-house-transformation",
                "title": "Viral House or Room Transformation Timelapse",
                "description": "Before-to-after room or house transformation timelapse designed for social feeds.",
                "preview_video_url": "/static/templates/timelapse/house-transformation.mp4",
                "base_template_id": "ugc-ads",
            },
            {
                "id": "timelapse-product-evolution",
                "title": "House Construction Timelapse",
                "description": "Show a house being built from empty land to fully finished home in one smooth timelapse.",
                "preview_video_url": "/static/templates/timelapse/House-Construction-Timelapse.mp4",
                "base_template_id": "ugc-ads",
            },
            {
                "id": "timelapse-ai-digital-creation",
                "title": "Luxury Bedroom Makeover Timelapse",
                "description": "Timelapse of an artwork, illustration, or AI creation coming to life from sketch to final.",
                "preview_video_url": "/static/templates/timelapse/luxury-bedroom-makeover-timelapse.mp4",
                "base_template_id": "ugc-ads",
            },
        ],
    },
    {
      "id": "product-photos",
      "title": "Video Style Cloning",
      "description": "Style-clone high-performing professional product ads using a reference video and your own product photos.",
      "icon": "image",
      "badge": None,
      "image_url": "/static/hero/product.png",
    }
]

@router.get("", include_in_schema=False)
@router.get("/")
@limiter.limit(RATE_LIMIT_GLOBAL)
def list_templates(request: Request) -> List[Dict[str, Any]]:
    """List available workflow templates."""
    variation_overrides = _load_variation_overrides()
    hero_fallback_url = _first_hero_image_url()
    result: List[Dict[str, Any]] = []
    for tmpl in TEMPLATE_METADATA:
        t = dict(tmpl)
        t["image_url"] = _resolve_template_image_url(t.get("image_url"), hero_fallback_url)
        variations = t.get("variations")
        if isinstance(variations, list) and variations:
            new_vars: List[Dict[str, Any]] = []
            for v in variations:
                v_copy = dict(v)
                v_id = v_copy.get("id")
                if isinstance(v_id, str) and v_id in variation_overrides:
                    v_copy["overrides"] = variation_overrides[v_id]
                new_vars.append(v_copy)
            t["variations"] = new_vars
        result.append(t)
    return result

@router.get("/{template_id}")
@limiter.limit(RATE_LIMIT_GLOBAL)
def get_template(request: Request, template_id: str) -> Dict[str, Any]:
    """Get a specific template's workflow definition."""
    # Validate template_id
    if not any(t["id"] == template_id for t in TEMPLATE_METADATA):
        raise HTTPException(status_code=404, detail="Template not found")
    
    file_path = os.path.join(TEMPLATES_DIR, f"{template_id}.json")
    
    if not os.path.exists(file_path):
        # Return a skeleton if file doesn't exist yet to allow bootstrapping
        # via the frontend "Update Template" button.
        meta = next((t for t in TEMPLATE_METADATA if t["id"] == template_id), None)
        title = meta["title"] if meta else template_id
        return {
            "name": title,
            "steps": [
                {
                    "id": str(uuid.uuid4()),
                    "component_type": "upload",
                    "title": "Upload Media",
                    "description": "Upload images or videos to start.",
                    "media": [],
                    "selections": []
                }
            ],
            "graph_spec": {},
            "timeline": {
                "tracks": [
                    {"id": "video", "label": "Video", "clips": []},
                    {"id": "image", "label": "Images", "clips": []},
                    {"id": "audio", "label": "Audio", "clips": []}
                ]
            }
        }
        
    try:
        with open(file_path, "r", encoding="utf-8") as f:
            data = json.load(f)
            
        # Ensure name is present from metadata if missing in file
        if "name" not in data:
            meta = next((t for t in TEMPLATE_METADATA if t["id"] == template_id), None)
            if meta:
                data["name"] = meta["title"]
                
        return data
    except Exception as e:
        logger.error(f"Error loading template {template_id}: {e}")
        raise HTTPException(status_code=500, detail="Failed to load template data")

@router.post("/{template_id}")
@limiter.limit(RATE_LIMIT_GLOBAL)
def update_template(request: Request, template_id: str, payload: Dict[str, Any] = Body(...), x_admin_secret: Optional[str] = Header(default=None)):
    """Update a template's workflow definition (Dev only)."""
    if not ALLOW_TEMPLATE_MUTATIONS or not ADMIN_API_SECRET or x_admin_secret != ADMIN_API_SECRET:
        raise HTTPException(status_code=403, detail="Template mutations are disabled")
    if not any(t["id"] == template_id for t in TEMPLATE_METADATA):
        raise HTTPException(status_code=404, detail="Template not found")

    variation_id = payload.get("variation_id")
    if isinstance(variation_id, str) and variation_id:
        steps = payload.get("steps")
        graph_spec = payload.get("graph_spec")
        timeline = payload.get("timeline")
        if not isinstance(steps, list):
            raise HTTPException(status_code=400, detail="Invalid steps for variation override")
        overrides = _load_variation_overrides()
        overrides[variation_id] = {
            "steps_full": steps,
            "graph_spec": graph_spec or {},
            "timeline": timeline,
        }
        _save_variation_overrides(overrides)
        return {"status": "success", "message": f"Variation '{variation_id}' for template '{template_id}' updated"}

    file_path = os.path.join(TEMPLATES_DIR, f"{template_id}.json")

    try:
        with open(file_path, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
        return {"status": "success", "message": f"Template '{template_id}' updated"}
    except Exception as e:
        logger.error(f"Error saving template {template_id}: {e}")
        raise HTTPException(status_code=500, detail="Failed to save template data")
