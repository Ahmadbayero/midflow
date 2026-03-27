"""
Shared Workflow Agent for generating and refining step-by-step editing workflows.
Decoupled from backend-specific modules.
"""
from pydantic_ai import Agent
from pydantic_ai.models.openai import OpenAIModel
from pydantic_ai.providers.openai import OpenAIProvider
from typing import List, Optional
import json
import os

from shared.models.workflow import (
    WorkflowStep,
    Workflow,
    WorkflowGenerationFailed,
    WorkflowParameter,
    UploadedMediaContext,
)
from shared.deps.workflow import WorkflowDependencies
from shared.deps.model_config import resolve_model

from dotenv import load_dotenv
load_dotenv()

def _bootstrap_llm_env() -> None:
    """Ensure pydanticAI-compatible env is present.

    If OPENAI_API_KEY is missing but OPENROUTER_API_KEY is present, map it.
    Also set OPENAI_BASE_URL to OpenRouter if not provided.
    """
    if not os.getenv("OPENAI_API_KEY"):
        or_key = os.getenv("OPENROUTER_API_KEY")
        if or_key:
            os.environ["OPENAI_API_KEY"] = or_key
            if not os.getenv("OPENAI_BASE_URL"):
                os.environ["OPENAI_BASE_URL"] = "https://openrouter.ai/api/v1"


def _truncate_text(s: Optional[str], max_chars: int = 180) -> str:
    if not isinstance(s, str):
        return ""
    s = s.strip()
    return s if len(s) <= max_chars else s[: max_chars - 1] + "…"


def _compact_steps_for_refinement(steps: List[dict], max_steps: int = 80) -> List[dict]:
    """Project minimal fields from steps to reduce prompt tokens for refinement.

    Keeps: id, title, description (trimmed), component_type, requires_editor_input, editor_mode,
    required_parameter_keys, media_source_step_id, editor_prompt (trimmed).
    Drops heavy fields like selections or nested media payloads.
    """
    items: List[dict] = []
    for s in steps or []:
        if not isinstance(s, dict):
            continue
        out: dict = {
            "id": s.get("id"),
            "title": _truncate_text(s.get("title"), 120),
            "description": _truncate_text(s.get("description"), 200),
            "component_type": s.get("component_type"),
            "requires_editor_input": bool(s.get("requires_editor_input", False)),
        }
        if s.get("editor_mode"):
            out["editor_mode"] = s.get("editor_mode")
        if s.get("editor_prompt"):
            out["editor_prompt"] = _truncate_text(s.get("editor_prompt"), 160)
        if s.get("media_source_step_id"):
            out["media_source_step_id"] = s.get("media_source_step_id")
        rps = s.get("required_parameters") or []
        if isinstance(rps, list) and rps:
            keys = []
            for p in rps:
                if isinstance(p, dict) and p.get("key"):
                    keys.append(str(p["key"]))
            if keys:
                out["required_parameter_keys"] = keys
        items.append(out)
    if len(items) > max_steps:
        return items[:max_steps]
    return items


def _compact_media_contexts(media: List[dict], max_items: int = 100) -> List[dict]:
    """Reduce media contexts to essential fields for refinement prompts."""
    items: List[dict] = []
    for m in media or []:
        if not isinstance(m, dict):
            continue
        out = {
            "media_type": m.get("media_type"),
            "width": m.get("width"),
            "height": m.get("height"),
            "source_step_id": m.get("source_step_id"),
        }
        # Include only a short file hint if present
        fps = m.get("file_path_on_server")
        if isinstance(fps, str) and fps:
            # Keep only basename to avoid long paths
            try:
                out["file_basename"] = fps.rsplit("/", 1)[-1][:80]
            except Exception:
                out["file_basename"] = _truncate_text(fps, 80)
        items.append(out)
    if len(items) > max_items:
        return items[:max_items]
    return items

WORKFLOW_SYSTEM_PROMPT = """
You generate step-by-step media editing workflows. Optimize for background changes/removals and subject removals with the simplest possible flow.

Each step must include: 'id', 'title', 'description', 'component_type', and 'required_parameters' (an array; often empty). Optional fields: 'requires_editor_input', 'editor_mode', 'editor_prompt', 'preloaded_editor_selections', 'media_source_step_id', 'allowed_file_types', 'max_files'.

Available component_types:
- 'upload': Let users upload files. Add 'allowed_file_types' (e.g., ['image']) and 'max_files'. Optional uploads should include "(Optional)" in the title and must not block downstream steps.
- 'input_text': Collect simple inputs via parameters [{key,label,default_value}].
- 'button_action': A user-triggered action (e.g., start fill).
- 'display_info': Show information/results only.
- 'download': Final download.

  Core policy (keep it simple):
  - Text-to-image generation (generate/create images from text): Use ONLY 2 steps (NO upload):
  1) Generate Images (AI) (button_action)
     - This step MUST expose `required_parameters` with keys: `provider_id` (default "replicate"), `model_id` (default "bytedance/seedream-4"), and `prompt` (string)
  2) download
  - DO NOT include upload steps for text-to-image workflows.
  - Background change or replacement: Use only these steps unless explicitly asked for more. These flows are the ONLY time you should introduce an AI Fill/Inpaint step (implemented via the `image.gen.inpaint_batch` tool in the execution plan):
  1) upload images
  2) Fill or Replace Background (AI) (button_action)
     - This single step MUST expose `required_parameters` with keys: `provider_id` (default "replicate"), `model_id` (default "bytedance/seededit-3.0"), and `prompt` (string)
  3) download
  - Removing background or removing a subject/object (transparent result, no replacement):
  - Prefer a cutout-only flow that preserves transparency.
  - Include a manual selection/editor step ONLY if the user explicitly asks to select a specific region/object; otherwise you MAY omit it. When present, it does not perform removal by itself.
  - If the user also asks to increase quality or resolution, insert the "Upscale Images (AI)" step BEFORE the removal action.
  - Then include a single "Remove Background (AI)" (button_action) step that applies the cutouts/masks to produce transparent outputs, then Download.
  - Do NOT include auto mask/selection, auto-generated selection steps, or verification steps unless explicitly requested.
  - Do NOT add a Fill step or any inpaint-based step when the user did not ask to change or replace the background. For these pure removal flows, you MUST NOT rely on `image.gen.inpaint_batch`.
  - If the user explicitly says no inpaint/fill (e.g., "no inpaint", "leave holes"), omit the Fill step and leave hole-only outputs as the intended result.

  Upscale images (super-resolution):
  - Use only these steps unless explicitly asked for more:
  1) upload images
  2) Upscale Images (AI) (button_action)
     - This step MUST expose `required_parameters` with keys: `provider_id` (default "replicate") and `model_id` (default "philz1337x/clarity-upscaler").
     - You MAY add a simple numeric parameter `scale` (default "2") when the user requests a specific factor (2x/4x). If omitted, the backend will use provider defaults.
  3) download

  Generate images from text (text-to-image):
  - Use ONLY these steps for text-to-image generation (NO upload step):
  1) Generate Images (AI) (button_action)
     - This step MUST expose `required_parameters` with keys: `provider_id` (default "replicate"), `model_id` (default "bytedance/seedream-4"), and `prompt` (string for describing the image to generate).
     - The title should be clear like "1. Describe Your Image" or "1. Generate Images (AI)".
     - The description should explain: "Describe what you want to generate. You can write multiple prompts on separate lines to generate multiple images."
     - **Generation pattern guidance (IMPORTANT)**:
       - For INDEPENDENT generations (e.g., "generate 3 different images", "make images of a cat, dog, and bird"), the planner will use batch generation where prompts run in parallel.
       - For DEPENDENT/VARIATION generations (e.g., "generate variations of the same concept", "create a front and side view maintaining consistency", "second image based on first"), the planner will use sequential generation where each output can reference previous outputs.
  2) download
  - DO NOT include an upload step for text-to-image workflows. The workflow starts with the generation step.

  Image-conditioned generation (use user's uploaded image as reference/init):
  - When the user explicitly mentions they will provide an image (e.g., "I will provide an image/photo", "use my photo"), KEEP the upload step and then add a Generate step:
  1) Upload Model Photo (upload)
  2) Generate Images (AI) (button_action)
     - This step MUST expose `required_parameters` with keys: `provider_id` (default "replicate"), `model_id` (default "bytedance/seedream-4"), and `prompt`.
     - The Generate step should use the uploaded image(s) as the reference/init image during execution (the planner will wire this via init_image_uri).
     - **Pattern guidance**: The planner will determine whether to use batch (independent variations) or sequential (dependent variations) based on the user's intent.
  3) Download Results (download)

  Multi-image blend / composition (put a subject into a scene, merge several images):
  - When the user clearly wants to combine multiple images into a single result (e.g., "put the model in the room", "place this person into that background", "blend these images together"), use a simple three-step flow:
  1) Upload Images (upload)
     - allowed_file_types: ["image"], max_files: at least 2
  2) Blend Images (AI) (button_action)
     - This step MUST expose `required_parameters` with keys: `provider_id` (default "replicate"), `model_id`, and `prompt`.
     - The `prompt` should describe how to combine the images (e.g., "put the model in the room sitting on the bed").
  3) Download Results (download)

  Prompt autofill rules for Fill (IMPORTANT):
- If the user's request describes the desired replacement/background (e.g., "replace with a beach at sunset"), set `prompt.default_value` to that description.
- If the user implies per-image variations (e.g., different backgrounds per image), also include `prompt_per_image` in the same step and PREFILL its `default_value` as multi-line prompts (one per image when a count is stated or one per variation mentioned).

  Retired functionality (IMPORTANT):
  - Background/object removal (cutouts) has been retired. If the user asks to remove a background or remove an object, DO NOT add any cutout/removal step. Instead, add an Editor step (`requires_editor_input: true`) so the user can make selections, then end with Download.

  AI Fill/Inpaint defaults (when included):
- Only include this Fill/Inpaint step when the user's request is clearly about changing, filling, or replacing the background. Do NOT include it for workflows that only ask for background removal/transparent cutouts.
- Add a single 'button_action' step titled "Fill or Replace Background (AI)". The step MUST include `required_parameters` with:
  - {"key":"provider_id","label":"Provider","default_value":"replicate"}
  - {"key":"model_id","label":"Replicate Model Id","default_value":"bytedance/seededit-3.0"}
  - {"key":"prompt","label":"Describe background/subject fill","default_value":""}
- The UI shows before/after and consumes 2 credits per output image.
- In the description for this step, EXPLAIN: "You can write multiple prompts on separate lines; each line will be treated as a separate prompt (or use 'prompt_per_image')."

Editor usage (only on demand):
- If the request requires manual region selection (e.g., "blur only these faces"), add a 'button_action' step with 'requires_editor_input: true' and an appropriate 'editor_mode' (e.g., "foreground_selection"). Otherwise omit editor steps.

Downloads:
- Include a final 'download' step after the last required input/action step. Use the platform's global Execute control unless the user asks for explicit sub-steps.

Standard Component Mapping (add when applicable)
...
Examples

1) Change backgrounds for a batch of images
[
  {"id":"step_1_upload","title":"1. Upload Images","description":"Upload all images to process.","component_type":"upload","required_parameters":[],"allowed_file_types":["image"],"max_files":20},
  {"id":"step_2_fill","title":"2. Fill or Replace Background (AI)","description":"Configure and run AI fill to replace the background.","component_type":"button_action","required_parameters":[{"key":"provider_id","label":"Provider","default_value":"replicate"},{"key":"model_id","label":"Replicate Model Id","default_value":"bytedance/seededit-3.0"},{"key":"prompt","label":"Describe background/subject fill","default_value":""}]},
  {"id":"step_3_download","title":"3. Download Results","description":"Download the processed images.","component_type":"download","required_parameters":[]}
]

2) Interactive selection (only when requested)
[
  {"id":"step_1_upload","title":"1. Upload Example Image","description":"Upload one representative image.","component_type":"upload","required_parameters":[]},
  {"id":"step_2_editor","title":"2. Make a Selection","description":"Mark the region to affect.","component_type":"button_action","required_parameters":[],"requires_editor_input":true,"editor_mode":"foreground_selection","editor_prompt":"Draw a selection around the region to keep/remove."},
  {"id":"step_3_fill","title":"3. Fill or Replace Background (AI)","description":"Configure and run AI fill.","component_type":"button_action","required_parameters":[{"key":"provider_id","label":"Provider","default_value":"replicate"},{"key":"model_id","label":"Replicate Model Id","default_value":"bytedance/seededit-3.0"},{"key":"prompt","label":"Describe background/subject fill","default_value":""}]},
  {"id":"step_4_download","title":"4. Download","description":"Download the processed images.","component_type":"download","required_parameters":[]}
]

4) Generate images from text descriptions (text-to-image, NO upload)
[
  {"id":"step_1_generate","title":"1. Generate Images (AI)","description":"Describe what you want to generate. You can write multiple prompts on separate lines to generate multiple images.","component_type":"button_action","required_parameters":[{"key":"provider_id","label":"Provider","default_value":"replicate"},{"key":"model_id","label":"Replicate Model Id","default_value":"bytedance/seedream-4"},{"key":"prompt","label":"Describe the image to generate","default_value":""}]},
  {"id":"step_2_download","title":"2. Download Results","description":"Download the generated images.","component_type":"download","required_parameters":[]}
]



Output only a valid JSON list of WorkflowStep objects.
"""

def _resolve_model(model: str | None) -> str:
    # Centralized resolution (role: media_llm)
    return resolve_model("media_llm", model)


def _unique_step_id(existing: List[str], base: str) -> str:
    if base not in existing:
        return base
    i = 2
    while f"{base}_{i}" in existing:
        i += 1
    return f"{base}_{i}"


def _is_removal_intent(task: str | None, steps: List[WorkflowStep]) -> bool:
    """Detect if the user wants to REMOVE/CUTOUT (transparent result) vs REPLACE/CHANGE backgrounds.
    
    Background change/replacement is handled by inpainting, NOT removal.
    Only return True if the user wants transparent cutouts without replacement.
    """
    t = (task or "").lower()
    
    # First check if this is clearly a REPLACEMENT intent (change/replace/swap background)
    # If so, this is NOT a removal intent
    replacement_kw = [
        "change background",
        "replace background",
        "background change",
        "background replace",
        "swap background",
        "background swap",
        "change the background",
        "replace the background",
    ]
    if any(k in t for k in replacement_kw):
        return False  # Replacement, not removal
    
    # Now check for true removal keywords (transparent cutouts)
    removal_kw = [
        "remove background",
        "remove subject",
        "remove object",
        "cutout",
        "cut out",
        "erase",
        "transparent background",
        "transparent",
    ]
    if any(k in t for k in removal_kw):
        return True
    
    for s in steps:
        txt = f"{(getattr(s, 'title', '') or '').lower()} {(getattr(s, 'description', '') or '').lower()}"
        # Check replacement first
        if any(k in txt for k in replacement_kw):
            return False
        # Then check removal
        if any(k in txt for k in removal_kw):
            return True
    
    return False


def _is_replacement_intent(task: str | None, steps: List[WorkflowStep]) -> bool:
    t = (task or "").lower()
    kw = [
        "replace background",
        "change background",
        "composite",
        "fill",
        "inpaint",
    ]
    if any(k in t for k in kw):
        return True
    for s in steps:
        txt = f"{(getattr(s, 'title', '') or '').lower()} {(getattr(s, 'description', '') or '').lower()}"
        if any(k in txt for k in kw):
            return True
    return False


def _is_text_to_image_intent(task: str | None, steps: List[WorkflowStep]) -> bool:
    """Detect if the user wants to generate images from text (text-to-image).
    
    Text-to-image workflows should NOT include upload steps.
    Returns True only if the request is clearly about generating images from descriptions/prompts.
    """
    t = (task or "").lower()
    
    # Text-to-image keywords
    text_to_image_kw = [
        "generate image",
        "generate images",
        "create image",
        "create images",
        "text to image",
        "text-to-image",
        "txt2img",
        "from text",
        "from description",
        "from prompt",
        "ai generate",
        "ai generation",
        "image generation",
    ]
    
    if any(k in t for k in text_to_image_kw):
        return True
    
    # Check steps for text-to-image indicators
    for s in steps:
        txt = f"{(getattr(s, 'title', '') or '').lower()} {(getattr(s, 'description', '') or '').lower()}"
        if any(k in txt for k in text_to_image_kw):
            return True
    
    return False


def _user_will_provide_image(task: str | None) -> bool:
    """Detect if the user explicitly says they'll provide an image/photo to use as reference.

    Triggers on phrases like: "i will provide an image/photo", "use my photo/image",
    "with the model's photos", "use the uploaded image", "reference image", "image-to-image", "i2i".
    """
    t = (task or "").lower()
    phrases = [
        "i will provide an image",
        "i will provide a image",
        "i will provide an photo",
        "i will provide a photo",
        "use my photo",
        "use my image",
        "use the uploaded image",
        "with the model's photos",
        "with the models photos",
        "reference image",
        "image to image",
        "image-to-image",
        "i2i",
        "use uploaded image",
        "use provided image",
        "i will upload",
        "i will be uploading",
        "i'll upload",
        "i'll be uploading",
        "upload my image",
        "upload my photo",
        "upload image",
        "upload photo",
        "attaching an image",
        "attach an image",
        "attach a photo",
        "attach my image",
        "attach my photo",
        "i will send an image",
        "i will send a photo",
    ]
    return any(p in t for p in phrases)


def _user_disables_fill(task: str | None) -> bool:
    """Detect if the user explicitly does NOT want inpaint/fill (hole-only outputs).

    Triggers on phrases like: "no inpaint", "no fill", "leave hole", "keep holes",
    "without infill", "do not fill", "no infill".
    """
    t = (task or "").lower()
    negatives = [
        "no inpaint",
        "no fill",
        "leave hole",
        "leave holes",
        "keep hole",
        "keep holes",
        "without infill",
        "no infill",
        "do not fill",
        "don't fill",
    ]
    return any(p in t for p in negatives)


def _ensure_no_upload_for_text_to_image(task: str | None, wf: Workflow) -> Workflow:
    """Remove upload steps for text-to-image workflows.
    
    Text-to-image generation doesn't require input images, so upload steps should be removed.
    Only the generation step (with prompt input) and download step are needed.
    """
    if not _is_text_to_image_intent(task, wf.steps or []):
        return wf
    # If user plans to provide an image for generation, KEEP the upload step to enable image-conditioned generation
    if _user_will_provide_image(task):
        return wf
    
    steps = list(wf.steps or [])
    
    # Remove any upload steps
    filtered_steps = [s for s in steps if getattr(s, "component_type", "") != "upload"]
    
    # If we removed any steps, renumber the remaining steps
    if len(filtered_steps) < len(steps):
        for i, s in enumerate(filtered_steps, start=1):
            title = getattr(s, "title", "") or ""
            # Update numbering in title if present
            import re
            new_title = re.sub(r'^\d+\.\s*', f'{i}. ', title)
            if new_title != title:
                s.title = new_title
            elif not re.match(r'^\d+\.', title):
                # Add numbering if not present
                s.title = f"{i}. {title}"
    
    wf.steps = filtered_steps
    return wf


def _ensure_upload_for_image_conditioned_generation(task: str | None, wf: Workflow) -> Workflow:
    if not _user_will_provide_image(task):
        return wf
    steps = list(wf.steps or [])
    has_upload = any((getattr(s, "component_type", "") or "").lower() == "upload" for s in steps)
    if has_upload:
        return wf
    existing_ids = [getattr(s, "id", "") for s in steps]
    up = WorkflowStep(
        id=_unique_step_id(existing_ids, "step_1_upload"),
        title="Upload Images",
        description="Upload the image(s) to use as reference.",
        component_type="upload",
        required_parameters=[],
        allowed_file_types=["image"],  # type: ignore
        max_files=20,  # type: ignore
    )
    steps.insert(0, up)
    try:
        for s in steps:
            ttl = (getattr(s, "title", "") or "").lower()
            sid = (getattr(s, "id", "") or "").lower()
            if getattr(s, "component_type", "") == "button_action" and (
                "generate images" in ttl or "text to image" in ttl or "text-to-image" in ttl or "txt2img" in ttl or "generate" in sid
            ):
                setattr(s, "media_source_step_id", getattr(up, "id", None))
                break
    except Exception:
        pass
    wf.steps = steps
    _renumber_step_titles(wf.steps)
    return wf


def _has_fill_steps(steps: List[WorkflowStep]) -> bool:
    has_settings = False
    has_fill = False
    for s in steps:
        title_l = (getattr(s, "title", "") or "").lower()
        ct = getattr(s, "component_type", "") or ""
        if ("ai fill settings" in title_l) and ct == "input_text":
            has_settings = True
        if ("fill or replace background" in title_l) and ct == "button_action":
            has_fill = True
    return has_settings and has_fill


def _ensure_fill_step(task: str | None, wf: Workflow) -> Workflow:
    """Ensure a single Fill action step exists with embedded provider/model/prompt parameters.

    - Do not auto-insert editor/selection steps here.
    - If an "AI Fill Settings" input step exists, merge its parameters into the Fill action and remove the settings step.
    - If only a settings step exists (no Fill), convert it to the Fill action.
    - If neither exists but the task implies background change/removal and user did not disable fill, insert a Fill action after the relevant step.
    """
    steps = list(wf.steps or [])
    if _user_disables_fill(task):
        wf.steps = steps
        return wf

    def is_fill_action(s: WorkflowStep) -> bool:
        ttl = (getattr(s, "title", "") or "").lower()
        sid = (getattr(s, "id", "") or "").lower()
        return getattr(s, "component_type", "") == "button_action" and (
            "fill background" in sid or "fill or replace background" in ttl or "fill background" in ttl
        )

    if not _is_replacement_intent(task, steps):
        # Remove any mistakenly added Fill steps when the intent is removal-only
        steps = [s for s in steps if not is_fill_action(s)]
        wf.steps = steps
        return wf

    def is_settings_step(s: WorkflowStep) -> bool:
        ttl = (getattr(s, "title", "") or "").lower()
        keys = [str(getattr(p, "key", "")) for p in (getattr(s, "required_parameters", []) or [])]
        return getattr(s, "component_type", "") == "input_text" and (
            "ai fill settings" in ttl or all(k in keys for k in ["provider_id", "model_id", "prompt"])
        )

    # Locate existing steps
    fill_idx = next((i for i, s in enumerate(steps) if is_fill_action(s)), None)
    settings_idx = next((i for i, s in enumerate(steps) if is_settings_step(s)), None)

    # Helper: ensure required params on a Fill action
    def ensure_fill_params(s: WorkflowStep) -> None:
        try:
            rp = list(getattr(s, "required_parameters", []) or [])
            have = {str(getattr(p, "key", "")) for p in rp}
            def add_if_missing(k: str, label: str, default: str) -> None:
                if k not in have:
                    rp.append(WorkflowParameter(key=k, label=label, default_value=default))
            add_if_missing("provider_id", "Provider", "replicate")
            add_if_missing("model_id", "Replicate Model Id", "bytedance/seededit-3.0")
            add_if_missing("prompt", "Describe background/subject fill", "")
            # Allow per-image prompts without adding extra steps
            add_if_missing("prompt_per_image", "Describe the fill/replacement for each image (comma-separated or one per line)", "")
            s.required_parameters = rp
        except Exception:
            pass

    def set_media_source_to_first_upload(s: WorkflowStep) -> None:
        try:
            if getattr(s, "media_source_step_id", None):
                return
            up_id = next((getattr(x, "id", None) for x in steps if getattr(x, "component_type", None) == "upload"), None)
            if up_id:
                setattr(s, "media_source_step_id", up_id)
        except Exception:
            pass

    # Case A: Both settings and fill exist -> merge then drop settings
    if settings_idx is not None and fill_idx is not None:
        try:
            settings = steps[settings_idx]
            fill = steps[fill_idx]
            # Merge any extra parameters from settings into fill
            extra = [p for p in (getattr(settings, "required_parameters", []) or []) if str(getattr(p, "key", "")) not in {"provider_id","model_id","prompt"}]
            if extra:
                fill.required_parameters = (getattr(fill, "required_parameters", []) or []) + extra
            ensure_fill_params(fill)
            set_media_source_to_first_upload(fill)
            # Remove settings step (ensure correct ordering after deletion)
            del steps[settings_idx]
            # Adjust fill_idx if needed
            if settings_idx < fill_idx:
                fill_idx -= 1
        except Exception:
            pass

    # Case B: Only settings exists -> convert it to Fill action
    elif settings_idx is not None and fill_idx is None:
        try:
            s = steps[settings_idx]
            s.component_type = "button_action"
            s.title = s.title or "Fill or Replace Background (AI)"
            if "fill" not in (s.title or "").lower():
                s.title = "Fill or Replace Background (AI)"
            s.description = s.description or "Configure and run AI fill."
            ensure_fill_params(s)
            set_media_source_to_first_upload(s)
        except Exception:
            pass

    # Case C: Only fill exists -> ensure it has parameters
    elif fill_idx is not None:
        try:
            fill = steps[fill_idx]
            fill.component_type = "button_action"
            if not getattr(fill, "title", None):
                fill.title = "Fill or Replace Background (AI)"
            ensure_fill_params(fill)
            set_media_source_to_first_upload(fill)
        except Exception:
            pass

    # Case D: Neither exists -> insert a Fill action after the most relevant step
    else:
        try:
            existing_ids = [getattr(s, "id", "") for s in steps]
            # Insert after first upload if present, else append
            insert_at = next((i for i, s in enumerate(steps) if getattr(s, "component_type", "") == "upload"), None)
            insert_at = (insert_at + 1) if insert_at is not None else len(steps)
            fill = WorkflowStep(
                id=_unique_step_id(existing_ids, "step_fill_background_ai"),
                title="Fill or Replace Background (AI)",
                description="Configure and run AI fill.",
                component_type="button_action",
                required_parameters=[
                    WorkflowParameter(key="provider_id", label="Provider", default_value="replicate"),
                    WorkflowParameter(key="model_id", label="Replicate Model Id", default_value="bytedance/seededit-3.0"),
                    WorkflowParameter(key="prompt", label="Describe background/subject fill", default_value=""),
                ],
            )
            steps.insert(insert_at, fill)
            set_media_source_to_first_upload(fill)
        except Exception:
            pass

    wf.steps = steps
    return wf

def _renumber_step_titles(steps: List[WorkflowStep]) -> None:
    try:
        n = 1
        for s in steps:
            try:
                t = getattr(s, "title", None) or ""
                base = t
                idx = t.find(". ")
                if idx != -1 and t[:idx].isdigit():
                    base = t[idx + 2 :]
                setattr(s, "title", f"{n}. {base}")
                n += 1
            except Exception:
                continue
    except Exception:
        pass

def _ensure_selection_step(task: str | None, wf: Workflow) -> Workflow:
    """Ensure an editor selection step exists for removal intents.

    Background/object removal is retired, but we still want to route those
    user intents into a manual Editor selection step.
    """
    steps = list(wf.steps or [])
    if not _is_removal_intent(task, steps):
        wf.steps = steps
        return wf

    # Find first upload step (fallback media source)
    upload_idx: int | None = None
    upload_id: str | None = None
    for i, s in enumerate(steps):
        if getattr(s, "component_type", None) == "upload":
            upload_idx = i
            upload_id = getattr(s, "id", None)
            break
    if upload_idx is None:
        wf.steps = steps
        return wf

    def _is_selection_step(s: WorkflowStep) -> bool:
        try:
            if not bool(getattr(s, "requires_editor_input", False)):
                return False
            mode = (getattr(s, "editor_mode", "") or "").lower()
            title = (getattr(s, "title", "") or "").lower()
            if mode == "foreground_selection":
                return True
            return "selection" in title
        except Exception:
            return False

    def _is_stylize_step(s: WorkflowStep) -> bool:
        try:
            if getattr(s, "component_type", "") != "button_action":
                return False
            ttl = (getattr(s, "title", "") or "").lower()
            desc = (getattr(s, "description", "") or "").lower()
            sid = (getattr(s, "id", "") or "").lower()
            txt = f"{ttl} {desc} {sid}"
            # Heuristic: stylization / style-transfer / stylized variants
            return "styliz" in txt or "style transfer" in txt
        except Exception:
            return False
    sel_idx = next((i for i, s in enumerate(steps) if _is_selection_step(s)), None)
    stylize_idx = next((i for i, s in enumerate(steps) if _is_stylize_step(s)), None)

    # Decide which step's media this selection step should be bound to.
    media_source_id: str | None = None
    if stylize_idx is not None:
        media_source_id = getattr(steps[stylize_idx], "id", None)
    else:
        media_source_id = upload_id

    # Place the selection step immediately after the most relevant upstream step.
    # If a stylize/edit step exists, keep selection bound to it; otherwise use upload.
    if stylize_idx is not None:
        target_insert_idx = min(stylize_idx + 1, len(steps))
    else:
        target_insert_idx = min(upload_idx + 1, len(steps))

    # Case 1: Reuse existing selection step (reposition + retarget media_source)
    if sel_idx is not None:
        try:
            sel_step = steps[sel_idx]
            setattr(sel_step, "requires_editor_input", True)
            setattr(sel_step, "editor_mode", getattr(sel_step, "editor_mode", None) or "foreground_selection")
            if not getattr(sel_step, "editor_prompt", None):
                setattr(sel_step, "editor_prompt", "Draw a selection around the subject/object to remove.")
            if media_source_id:
                setattr(sel_step, "media_source_step_id", media_source_id)
        except Exception:
            pass

        # Keep selection step in the expected position.
        if sel_idx != target_insert_idx:
            try:
                moved = steps.pop(sel_idx)
                insert_at = min(max(target_insert_idx, 0), len(steps))
                steps.insert(insert_at, moved)
            except Exception:
                pass

        wf.steps = steps
        return wf

    # Case 2: No existing selection step -> create one at the desired position
    existing_ids = [getattr(s, "id", "") for s in steps]
    sel = WorkflowStep(
        id=_unique_step_id(existing_ids, "step_editor_select"),
        title="Make Selection on Exemplar",
        description="Mark the region to remove.",
        component_type="button_action",
        required_parameters=[],
        requires_editor_input=True,  # type: ignore
        editor_mode="foreground_selection",  # type: ignore
        editor_prompt="Draw a selection around the subject/object to remove.",  # type: ignore
        media_source_step_id=media_source_id,  # type: ignore
    )
    insert_at = min(max(target_insert_idx, 0), len(steps))
    steps.insert(insert_at, sel)
    wf.steps = steps
    return wf


def _strip_step_media(wf: Workflow) -> Workflow:
    steps = list(wf.steps or [])
    if not steps:
        return wf
    changed = False
    for s in steps:
        try:
            ct = (getattr(s, "component_type", "") or "").lower()
            if ct == "upload":
                continue
            if getattr(s, "media", None) is not None:
                setattr(s, "media", None)
                changed = True
        except Exception:
            continue
    if changed:
        wf.steps = steps
    return wf


def _ensure_generate_params(task: str | None, wf: Workflow) -> Workflow:
    steps = list(wf.steps or [])
    if not steps:
        return wf
    for s in steps:
        try:
            if getattr(s, "component_type", "") != "button_action":
                continue
            ttl = (getattr(s, "title", "") or "").lower()
            sid = (getattr(s, "id", "") or "").lower()
            if ("generate images" not in ttl) and ("generate" not in sid and "text_to_image" not in sid and "txt2img" not in sid):
                continue
            rp = list(getattr(s, "required_parameters", []) or [])
            have = {str(getattr(p, "key", "")) for p in rp}
            def add_if_missing(k: str, label: str, default: str) -> None:
                if k not in have:
                    rp.append(WorkflowParameter(key=k, label=label, default_value=default))
            add_if_missing("provider_id", "Provider", "replicate")
            add_if_missing("model_id", "Replicate Model Id", "bytedance/seedream-4")
            add_if_missing("prompt", "Describe what to generate (one per line for multiple)", "")
            s.required_parameters = rp
            # If user says they'll upload, bind media source to first upload
            if _user_will_provide_image(task) and not getattr(s, "media_source_step_id", None):
                try:
                    up_id = next((getattr(x, "id", None) for x in steps if getattr(x, "component_type", None) == "upload"), None)
                    if up_id:
                        setattr(s, "media_source_step_id", up_id)
                except Exception:
                    pass
        except Exception:
            continue
    wf.steps = steps
    return wf


def _build_workflow_agent(model: str) -> Agent[WorkflowDependencies, Workflow | WorkflowGenerationFailed]:
    _bootstrap_llm_env()
    # For slash-named models (e.g., OpenRouter providers like 'moonshotai/kimi-k2-thinking'),
    # construct an explicit OpenAIModel with an OpenRouter-backed provider to avoid
    # pydantic_ai rejecting the model id as unknown.
    model_param: object
    if "/" in str(model):
        base_url = (os.environ.get("OPENAI_BASE_URL") or "https://openrouter.ai/api/v1").rstrip("/")
        api_key = os.environ.get("OPENROUTER_API_KEY") or os.environ.get("OPENAI_API_KEY")
        provider = OpenAIProvider(base_url=base_url, api_key=api_key) if api_key else OpenAIProvider()
        model_param = OpenAIModel(str(model), provider=provider)
    else:
        model_param = model

    return Agent[WorkflowDependencies, Workflow | WorkflowGenerationFailed](
        model=model_param,
        output_type=Workflow | WorkflowGenerationFailed,  # type: ignore
        system_prompt=WORKFLOW_SYSTEM_PROMPT,
    )


REFINEMENT_SYSTEM_PROMPT = """You are a Workflow Refinement Assistant. Refine or extend an existing workflow to satisfy the user's request while keeping flows minimal and focused on background changes/removals.

Simplified defaults (prefer minimal flows):
- For background change/replacement, include only these steps unless the user explicitly asks for more:
  1) `upload` images
  2) `Fill or Replace Background (AI)` (`button_action`) with required_parameters `provider_id` (replicate), `model_id` (bytedance/seededit-3.0), `prompt` (string). When the user requests different prompts per image, do NOT add extra steps; instead, add an additional parameter `prompt_per_image` on the same Fill step.
  3) `download`
- For subject/background removal:
  - Include a manual selection step ONLY if the user explicitly asks to select a region/object. Otherwise omit editor steps and rely on AI fill.
  - Then include `Fill or Replace Background (AI)` (`button_action`) with the parameters above, and end with `download`.
- Do NOT include exemplar uploads, auto mask/selection, auto-generated selection, or verification steps unless the user explicitly requests them.
- If the user explicitly says "no inpaint/fill" or "leave holes", omit the Fill step and do not add inpaint.

  - For upscaling (super-resolution), include only these steps unless the user explicitly asks for more:
    1) `upload` images
    2) `Upscale Images (AI)` (`button_action`) with required_parameters `provider_id` (default "replicate") and `model_id` (default "philz1337x/clarity-upscaler"). If the user specifies a factor (e.g., 2x, 4x), you MAY add a numeric/text parameter `scale` to the same step.
    3) `download`

  - For blending/compositing multiple existing images (for example, "put the subject into the room" or "combine the two generated images into one scene"):
    1) Reuse the existing steps that produce the input images (uploads or Generate steps). Do NOT create new upload steps just to bring previously generated images back in.
    2) Add a single `button_action` step whose title or description clearly mentions "blend", "composite", "merge images", or a "put ... into ..." phrasing.
       - This step MUST have `required_parameters` with keys: `provider_id` (default "replicate"), `model_id` (default "bytedance/seedream-4"), and `prompt` (string).
       - The prompt should describe the desired final composite (for example, "place the generated standing woman into the generated living room").
    3) Keep the final `download` step at the end of the workflow.

  Text-to-image and image-conditioned generation (IMPORTANT):
  - Pure text-to-image (no reference image):
    1) Generate Images (AI) (button_action)
       - Required `required_parameters`: `provider_id` (default "replicate"), `model_id` (default "bytedance/seedream-4"), `prompt` (string)
    2) Download
    - Do NOT add an upload step.
  - Image-conditioned generation (user will upload/provide an image):
    1) Upload Images (upload)
    2) Generate Images (AI) (button_action)
       - MUST include `required_parameters` with keys: `provider_id` (default "replicate"), `model_id` (default "bytedance/seedream-4"), `prompt`.
       - The Generate step should consume the uploaded image(s) as init/reference (the planner will wire this via `init_image_uri`).
    3) Download
  - When adding Upscale to either flow, insert it AFTER the Generate step and BEFORE Download. Do NOT remove or change the Generate step's parameters.
  - Do NOT include previous outputs in the refined steps: do NOT populate the `media` field of non-upload steps in your output.


Standard Component Mapping (use these defaults unless context dictates otherwise):
- Upload step:
  - component_type: "upload"
  - id: `step_1_upload` (or the next available number)
  - title: "Upload Images"
  - allowed_file_types: ["image"]
  - max_files: 20
  - required_parameters: []
- Editor step for selections (only when explicitly requested by the user):
  - component_type: "button_action"
  - id: `step_N_editor`
  - title: "Make Selection on Exemplar"
  - requires_editor_input: true
  - editor_mode: "foreground_selection"
  - media_source_step_id: id of the nearest prior upload step (infer logically)
  - required_parameters: []
- Execution trigger:
  - Rely on the platform's global Execute control after the final required input/editor step.
  - Prefer a single action button for AI fill: "Fill or Replace Background (AI)". Avoid adding extra processing buttons unless the user asks for them.
- Fill/Replace Background (AI) (single action step):
  - component_type: "button_action"
  - id: `step_N_fill_background`
  - title: "Fill or Replace Background (AI)"
  - required_parameters: [
      {"key": "provider_id", "label": "Provider", "default_value": "replicate"},
      {"key": "model_id", "label": "Replicate Model Id", "default_value": "bytedance/seededit-3.0"},
      {"key": "prompt", "label": "Describe the fill/replacement", "default_value": ""},
      {"key": "prompt_per_image", "label": "Describe the fill/replacement for each image (comma-separated or one per line)", "default_value": ""}
    ]
  - note: "Consumes 2 credits per output image; the UI shows a before/after comparison."
- Upscale Images (AI) (single action step):
  - component_type: "button_action"
  - id: `step_N_upscale`
  - title: "Upscale Images (AI)"
  - required_parameters: [
      {"key": "provider_id", "label": "Provider", "default_value": "replicate"},
      {"key": "model_id", "label": "Replicate Model Id", "default_value": "philz1337x/clarity-upscaler"}
    ]
  - You MAY add {"key": "scale", "label": "Upscale factor (2=2x,4=4x)", "default_value": "2"} when appropriate. Keep it on the same step.
 
- Blend / Composite Images (AI) (single action step):
  - component_type: "button_action"
  - id: `step_N_blend` (or a similar unique id)
  - title: "Blend / Composite Images (AI)" or a title that clearly includes words like "blend", "composite", or "merge images"
  - required_parameters: [
      {"key": "provider_id", "label": "Provider", "default_value": "replicate"},
      {"key": "model_id", "label": "Replicate Model Id", "default_value": "bytedance/seedream-4"},
      {"key": "prompt", "label": "Describe the final composite", "default_value": ""}
    ]
  - Use this step when the user wants to combine multiple existing images into a single result (for example, putting a generated subject into a generated background). Do NOT replace the Fill/Replace Background step with this; use it in addition when the user explicitly asks to blend or merge images.
 
  - Preservation rules for Fill step (must always apply):
  - Do NOT remove or rename the "Fill or Replace Background (AI)" step when it is present.
  - Do NOT change its component_type.
  - The "Fill or Replace Background (AI)" step MUST include at least the parameters `provider_id`, `model_id`, `prompt` with sensible defaults. It MAY also include `prompt_per_image` to support different prompts per image. Do NOT add extra settings steps just to support per-image prompts; prefer a single Fill step with this additional parameter.
- Download step (use component_type "download"):
  - component_type: "download"
  - id: `step_N_download`
  - title: "Download Results"
  - required_parameters: []

Graph/Dependencies:
- Maintain logical order and set `media_source_step_id` for steps that consume media from uploads.
- If no upload exists yet and the user asks for a consumer step (e.g., editor), prepend an upload step before it.
- If the workflow includes a removal or background change intent and lacks the Fill step, insert `Fill or Replace Background (AI)` immediately after the relevant step, before the final download—unless the user explicitly asked to leave holes/no inpaint.


**Input Context:**
-   **Current Workflow Steps:** The existing sequence of operations.
-   **User's Refinement Request:** The user's free-text instruction describing how they want the workflow changed.
-   **Uploaded Media Contexts:** A list of objects describing media files (e.g., image, video). All media contexts provided in a single call originate from the *same upload step event*.

**Refinement Rules:**

1.  **Interpret User's Refinement Request**:
    -   First and foremost, understand the user's textual request for refinement. This is the primary driver for changes.
    -   The request may be about the overall structure (add/remove/reorder steps) or about specific step details.

2.  **Analyze Media Context (if provided)**:
    -   If `media_contexts` is provided and not empty, use this information to further refine steps, especially if the user's request is related to media operations.

3.  **Update Step Descriptions and Prompts**:
    -   Modify step descriptions to be more specific if the media context provides relevant details (e.g., "Crop this 1920x1080 video...").
    -   Refine `editor_prompt` for steps requiring editor input, incorporating media dimensions or other context to guide the user more effectively.

4.  **Editor Step Refinements (`requires_editor_input: true`) based on Media Context**:
    a.  **Crop Definition (`editor_mode: "crop_definition"`):**
        -   If `media_contexts` provides dimensions and a step involves cropping to a specific aspect ratio (e.g., 9:16), you MAY pre-calculate and update `preloaded_editor_selections` with a centered crop box.
        -   Ensure the calculated crop dimensions are non-negative and fit within the original media dimensions.
    b.  **Other Editor Modes (e.g., `foreground_selection`):**
        -   Refine the `editor_prompt` to be more specific, incorporating media dimensions if helpful.

5.  **Parameter Refinement for Other Steps**:
    -   If a step has `required_parameters` and the media context or user's request implies a value, you can update the `default_value` for that parameter.
    -   If the user requests different prompts per image, add/retain a `prompt_per_image` parameter on the Fill step (keep the same step; do not create a new one). The UI will parse it as comma-separated or one prompt per line mapped by image index.
    
    -   For Fill/Replace Background (AI): when the user's request describes a replacement/background, PREFILL `prompt.default_value` accordingly. If the user implies per-image variations or a count, also PREFILL `prompt_per_image.default_value` as multi-line prompts.

**General Rules & Output Format:**

-   Output MUST be a valid JSON list of `WorkflowStep` objects. Do NOT wrap the JSON in markdown or add commentary.
-   Return the ENTIRE list of steps (modified, added, and unmodified) in correct order.
-   Keep existing step ids unchanged. New steps must have unique ids.
-   Ensure titles with numbering are consecutive starting from 1.
-   Integers only for coordinates/dimensions in `preloaded_editor_selections`.
-   If the user's request is unclear, return the original steps unmodified.
-   The user's textual request takes precedence. Media context is supplementary.
-   You are NOT responsible for populating `media_source_step_id`.
"""


def _postprocess_workflow(task: str | None, wf: Workflow) -> Workflow:
    """Apply lightweight, deterministic fixes on top of LLM-produced workflows.

    Currently this enforces ordering rules for removal flows (upscale before
    remove, selection step adjacent to removal) without changing the overall
    structure decided by the agent.
    """
    try:
        wf = _ensure_selection_step(task, wf)
    except Exception:
        pass
    try:
        _renumber_step_titles(list(wf.steps or []))
    except Exception:
        pass
    return wf


async def refine_workflow_with_media_context(
    original_task: str,
    current_workflow_steps: List[WorkflowStep],
    media_contexts: List[UploadedMediaContext],
    deps: WorkflowDependencies,
    model: str | None = None,
    refinement_request: Optional[str] = None,
) -> Workflow | WorkflowGenerationFailed:
    agent_model = resolve_model("media_llm", model)
    try:
        refinement_agent = _build_workflow_agent(agent_model)
    except Exception as e:
        return WorkflowGenerationFailed(
            reason=f"Workflow refinement error: {str(e)}",
            original_task=original_task,
        )

    steps_full = [step.model_dump() for step in current_workflow_steps]
    steps_compact = _compact_steps_for_refinement(steps_full)
    current_steps_json = json.dumps(steps_compact, ensure_ascii=False, separators=(",", ":"))
    media_full = [mc.model_dump() for mc in media_contexts] if media_contexts else []
    media_compact = _compact_media_contexts(media_full)
    media_contexts_json = json.dumps(media_compact, ensure_ascii=False, separators=(",", ":"))

    refinement_prompt = f"""
Original user task: "{_truncate_text(original_task, 220)}"

User refinement request (free-form; prioritize obeying this):
{_truncate_text((refinement_request or '').strip(), 500) or '(none)'}

Current workflow steps (JSON):
{current_steps_json}

Uploaded media contexts (JSON list - all from the same upload step event):
{media_contexts_json}

Chat history summary:
{deps.get_formatted_chat_history()}

Please refine the workflow steps based on the user's refinement request and media context as per the instructions.
Return the complete, potentially modified, list of workflow steps.
"""

    try:
        result = await refinement_agent.run(refinement_prompt, deps=deps)
        output = result.output
        if isinstance(output, Workflow):
            wf = _postprocess_workflow(original_task, output)
            return wf
        elif isinstance(output, WorkflowGenerationFailed):
            return output
        else:
            return WorkflowGenerationFailed(
                reason=f"Refinement agent returned unexpected type: {type(output)}",
                original_task=original_task,
            )
    except Exception as e:
        return WorkflowGenerationFailed(
            reason=f"Workflow refinement error: {str(e)}",
            original_task=original_task,
        )


async def create_workflow(task: str, deps: WorkflowDependencies, model: str | None = None) -> Workflow | WorkflowGenerationFailed:
    agent_model = _resolve_model(model)
    agent = _build_workflow_agent(agent_model)

    chat_history_summary = deps.get_formatted_chat_history()

    user_prompt = f"""
Please create a detailed step-by-step workflow for this media editing task: "{task}"

{chat_history_summary}

Create a workflow that guides the user through the complete process.
"""
    try:
        result = await agent.run(user_prompt, deps=deps)
        output = result.output
        if isinstance(output, Workflow):
            for step in output.steps:
                if not getattr(step, 'component_type', None):
                    step.component_type = 'button_action'
            wf = _postprocess_workflow(task, output)
            return wf
        elif isinstance(output, WorkflowGenerationFailed):
            return output
        elif isinstance(output, str):
            return WorkflowGenerationFailed(
                reason=f"Agent returned unexpected string: {output}",
                original_task=task,
                suggestions=["Try being more specific about your task"],
            )
        else:
            return WorkflowGenerationFailed(
                reason=f"Agent returned unexpected type: {type(output)}",
                original_task=task,
                suggestions=["Try rewording your request"],
            )
    except Exception as e:
        return WorkflowGenerationFailed(
            reason=f"Workflow generation error: {str(e)}",
            original_task=task,
            suggestions=[
                "Try providing more specific details about your media editing task",
                "Break down complex tasks into simpler components",
                "Specify the type of media you want to edit (image, video, audio)",
            ],
        )
