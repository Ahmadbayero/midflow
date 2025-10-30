"""
Shared Workflow Agent for generating and refining step-by-step editing workflows.
Decoupled from backend-specific modules.
"""
from pydantic_ai import Agent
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
- Background change or replacement: Use only these steps unless explicitly asked for more:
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
  - Do NOT add a Fill step when the user did not ask to change or replace the background.
- If the user explicitly says no inpaint/fill (e.g., "no inpaint", "leave holes"), omit the Fill step and leave hole-only outputs as the intended result.

  Upscale images (super-resolution):
  - Use only these steps unless explicitly asked for more:
  1) upload images
  2) Upscale Images (AI) (button_action)
     - This step MUST expose `required_parameters` with keys: `provider_id` (default "replicate") and `model_id` (default "philz1337x/clarity-upscaler").
     - You MAY add a simple numeric parameter `scale` (default "2") when the user requests a specific factor (2x/4x). If omitted, the backend will use provider defaults.
  3) download

  Text-to-Image generation (create images from text prompts):
  - Use only these steps unless explicitly asked for more:
  1) Generate Images (AI) (button_action)
     - This step MUST expose `required_parameters` with keys:
       {"key":"provider_id","label":"Provider","default_value":"replicate"},
       {"key":"model_id","label":"Replicate Model Id","default_value":"stability-ai/sdxl"},
       {"key":"prompts","label":"Write one prompt per line (each line = one image)","default_value":""},
       {"key":"num_images","label":"Number of images (optional; ignored if multiple lines provided)","default_value":"1"}
     - Description MUST clearly state: "Write each prompt on a new line — each line will generate a separate image."
  2) download

Ordering rule (IMPORTANT):
  - When a workflow includes both upscaling and removal/cutouts, place Upscale BEFORE the removal/cutout step to avoid regenerating backgrounds on transparent results.

  Ordering rule (IMPORTANT):
  - When a workflow includes both upscaling and mask-based cutouts/removals, you MUST place the Upscale step BEFORE any cutout/removal step to preserve transparency and avoid regenerating backgrounds.

AI Fill/Inpaint defaults (when included):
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
- Generate Images (AI):
    - component_type: "button_action"
    - id: `step_N_generate`
    - title: "Generate Images (AI)"
    - required_parameters: [
        {"key":"provider_id","label":"Provider","default_value":"replicate"},
        {"key":"model_id","label":"Replicate Model Id","default_value":"stability-ai/sdxl"},
        {"key":"prompts","label":"Write one prompt per line (each line = one image)","default_value":""},
        {"key":"num_images","label":"Number of images (optional; ignored if multiple lines provided)","default_value":"1"}
      ]
- Remove Background (AI) (single action step; cutout-only):
  - component_type: "button_action"
  - id: `step_N_remove_background`
  - title: "Remove Background (AI)"
  - required_parameters: []

Examples

1) Change backgrounds for a batch of images
[
  {"id":"step_1_upload","title":"1. Upload Images","description":"Upload all images to process.","component_type":"upload","required_parameters":[],"allowed_file_types":["image"],"max_files":20},
  {"id":"step_2_fill","title":"2. Fill or Replace Background (AI)","description":"Configure and run AI fill to replace the background.","component_type":"button_action","required_parameters":[{"key":"provider_id","label":"Provider","default_value":"replicate"},{"key":"model_id","label":"Replicate Model Id","default_value":"bytedance/seededit-3.0"},{"key":"prompt","label":"Describe background/subject fill","default_value":""}]},
  {"id":"step_3_download","title":"3. Download Results","description":"Download the processed images.","component_type":"download","required_parameters":[]}
]

2) Remove background and increase quality (transparent result)
[
  {"id":"step_1_upload","title":"1. Upload Images","description":"Upload the images for background removal and upscaling.","component_type":"upload","required_parameters":[],"allowed_file_types":["image"],"max_files":20},
  {"id":"step_2_upscale","title":"2. Upscale Images (AI)","description":"Increase quality and resolution before background removal.","component_type":"button_action","required_parameters":[{"key":"provider_id","label":"Provider","default_value":"replicate"},{"key":"model_id","label":"Replicate Model Id","default_value":"philz1337x/clarity-upscaler"}]},
  {"id":"step_3_remove","title":"3. Remove Background (AI)","description":"Apply cutouts to make backgrounds transparent.","component_type":"button_action","required_parameters":[]},
  {"id":"step_4_download","title":"4. Download Results","description":"Download the processed images.","component_type":"download","required_parameters":[]}
]

3) Interactive selection (only when requested)
[
  {"id":"step_1_upload","title":"1. Upload Example Image","description":"Upload one representative image.","component_type":"upload","required_parameters":[]},
  {"id":"step_2_editor","title":"2. Make a Selection","description":"Mark the region to affect.","component_type":"button_action","required_parameters":[],"requires_editor_input":true,"editor_mode":"foreground_selection","editor_prompt":"Draw a selection around the region to keep/remove."},
  {"id":"step_3_fill","title":"3. Fill or Replace Background (AI)","description":"Configure and run AI fill.","component_type":"button_action","required_parameters":[{"key":"provider_id","label":"Provider","default_value":"replicate"},{"key":"model_id","label":"Replicate Model Id","default_value":"bytedance/seededit-3.0"},{"key":"prompt","label":"Describe background/subject fill","default_value":""}]},
  {"id":"step_4_download","title":"4. Download","description":"Download the processed images.","component_type":"download","required_parameters":[]}
]

4) Generate images from text prompts (no uploads)
[
  {"id":"step_1_generate","title":"1. Generate Images (AI)","description":"Write each prompt on a new line — each line generates a separate image.","component_type":"button_action","required_parameters":[{"key":"provider_id","label":"Provider","default_value":"replicate"},{"key":"model_id","label":"Replicate Model Id","default_value":"stability-ai/sdxl"},{"key":"prompts","label":"Write one prompt per line (each line = one image)","default_value":""},{"key":"num_images","label":"Number of images (optional; ignored if multiple lines provided)","default_value":"2"}]},
  {"id":"step_2_download","title":"2. Download Images","description":"Download the generated images.","component_type":"download","required_parameters":[]}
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
    t = (task or "").lower()
    kw = [
        "remove",
        "cutout",
        "cut out",
        "remove background",
        "remove subject",
        "erase",
        "change background",
        "replace background",
        "background change",
        "background replace",
        "swap background",
        "background swap",
    ]
    if any(k in t for k in kw):
        return True
    for s in steps:
        txt = f"{(getattr(s, 'title', '') or '').lower()} {(getattr(s, 'description', '') or '').lower()}"
        if any(k in txt for k in kw):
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


def _ensure_fill_steps(task: str | None, wf: Workflow) -> Workflow:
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


def _ensure_remove_background_step(task: str | None, wf: Workflow) -> Workflow:
    steps = list(wf.steps or [])
    if not _is_removal_intent(task, steps):
        wf.steps = steps
        return wf
    def is_remove_action(s: WorkflowStep) -> bool:
        ttl = (getattr(s, "title", "") or "").lower()
        sid = (getattr(s, "id", "") or "").lower()
        return getattr(s, "component_type", "") == "button_action" and (
            "remove background" in ttl or "remove background" in sid
        )
    has_remove = any(is_remove_action(s) for s in steps)
    if has_remove:
        wf.steps = steps
        return wf
    existing_ids = [getattr(s, "id", "") for s in steps]
    upload_idx = next((i for i, s in enumerate(steps) if getattr(s, "component_type", "") == "upload"), None)
    upscale_idx = next((i for i, s in enumerate(steps) if (getattr(s, "component_type", "") == "button_action" and "upscale" in (getattr(s, "title", "") or "").lower())), None)
    insert_at = len(steps)
    if upscale_idx is not None:
        insert_at = upscale_idx + 1
    elif upload_idx is not None:
        insert_at = upload_idx + 1
    remove_step = WorkflowStep(
        id=_unique_step_id(existing_ids, "step_remove_background_ai"),
        title="Remove Background (AI)",
        description="Apply cutouts to produce transparent outputs.",
        component_type="button_action",
        required_parameters=[],
    )
    if upload_idx is not None:
        try:
            setattr(remove_step, "media_source_step_id", getattr(steps[upload_idx], "id", None))
        except Exception:
            pass
    steps.insert(insert_at, remove_step)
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


def _enforce_upscale_before_remove(wf: Workflow) -> Workflow:
    steps = list(wf.steps or [])
    if not steps:
        wf.steps = steps
        return wf

    def _is_upscale(s: WorkflowStep) -> bool:
        ttl = (getattr(s, "title", "") or "").lower()
        return getattr(s, "component_type", "") == "button_action" and ("upscale" in ttl)

    def _is_remove(s: WorkflowStep) -> bool:
        ttl = (getattr(s, "title", "") or "").lower()
        sid = (getattr(s, "id", "") or "").lower()
        return getattr(s, "component_type", "") == "button_action" and ("remove background" in ttl or "remove background" in sid)

    upscale_idx = next((i for i, s in enumerate(steps) if _is_upscale(s)), None)
    remove_idx = next((i for i, s in enumerate(steps) if _is_remove(s)), None)

    if upscale_idx is not None and remove_idx is not None and remove_idx < upscale_idx:
        try:
            rm = steps.pop(remove_idx)
            # Recompute upscale index after pop if needed
            if remove_idx < upscale_idx:
                upscale_idx -= 1
            steps.insert(upscale_idx + 1, rm)
            _renumber_step_titles(steps)
        except Exception:
            pass

    wf.steps = steps
    return wf


def _ensure_selection_step(task: str | None, wf: Workflow) -> Workflow:
    """Ensure an editor selection step exists for removal intents.

    - If the task implies subject/background removal and there is an upload step,
      but no step requires editor input for foreground selection, insert a
      "Make Selection on Exemplar" step immediately after the first upload.
    """
    steps = list(wf.steps or [])
    if not _is_removal_intent(task, steps):
        return wf
    # Find first upload step
    upload_idx = None
    upload_id = None
    for i, s in enumerate(steps):
        if getattr(s, "component_type", None) == "upload":
            upload_idx = i
            upload_id = getattr(s, "id", None)
            break
    if upload_idx is None:
        return wf
    # Already has an editor selection step?
    for s in steps:
        try:
            if bool(getattr(s, "requires_editor_input", False)):
                mode = (getattr(s, "editor_mode", "") or "").lower()
                title = (getattr(s, "title", "") or "").lower()
                if mode == "foreground_selection" or "selection" in title:
                    return wf
        except Exception:
            continue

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
        media_source_step_id=upload_id,  # type: ignore
    )
    steps.insert(upload_idx + 1, sel)
    wf.steps = steps
    return wf


def _build_workflow_agent(model: str) -> Agent[WorkflowDependencies, Workflow | WorkflowGenerationFailed]:
    _bootstrap_llm_env()
    return Agent[WorkflowDependencies, Workflow | WorkflowGenerationFailed](
        model=model,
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

  - Text-to-Image generation (create images from text prompts):
    1) `Generate Images (AI)` (`button_action`) with required_parameters [
         {"key":"provider_id","label":"Provider","default_value":"replicate"},
         {"key":"model_id","label":"Replicate Model Id","default_value":"stability-ai/sdxl"},
         {"key":"prompts","label":"Write one prompt per line (each line = one image)","default_value":""},
         {"key":"num_images","label":"Number of images (optional; ignored if multiple lines provided)","default_value":"1"}
       ]
       The step description MUST state: "Write each prompt on a new line — each line will generate a separate image."
    2) `download`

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
- Generate Images (AI):
    - component_type: "button_action"
    - id: `step_N_generate`
    - title: "Generate Images (AI)"
    - required_parameters: [
        {"key":"provider_id","label":"Provider","default_value":"replicate"},
        {"key":"model_id","label":"Replicate Model Id","default_value":"stability-ai/sdxl"},
        {"key":"prompts","label":"Write one prompt per line (each line = one image)","default_value":""},
        {"key":"num_images","label":"Number of images (optional; ignored if multiple lines provided)","default_value":"1"}
      ]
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
- If no upload exists yet and the user asks for a consumer step (e.g., editor/remove background), prepend an upload step before it.
- If the workflow includes a removal or background change intent and lacks the Fill step, insert `Fill or Replace Background (AI)` immediately after the relevant step, before the final download—unless the user explicitly asked to leave holes/no inpaint.
 - When both upscaling and mask-based cutouts/removals are present in the same workflow, place the Upscale step BEFORE the cutout/removal step to avoid regenerating backgrounds on transparent subjects.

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
    -   For text-to-image "Generate Images (AI)": when the user's refinement includes multiple prompts or a count of images, prefer multi-line prompts in the `prompts` field (one per line). The description SHOULD state that each line generates one image. If multiple lines are provided, `num_images` is optional/ignored.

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


async def refine_workflow_with_media_context(
    original_task: str,
    current_workflow_steps: List[WorkflowStep],
    media_contexts: List[UploadedMediaContext],
    deps: WorkflowDependencies,
    model: str | None = None,
    refinement_request: Optional[str] = None,
) -> Workflow | WorkflowGenerationFailed:
    agent_model = resolve_model("media_llm", model)
    _bootstrap_llm_env()
    try:
        refinement_agent = Agent[WorkflowDependencies, Workflow | WorkflowGenerationFailed](
            model=agent_model,
            output_type=Workflow | WorkflowGenerationFailed,  # type: ignore
            system_prompt=REFINEMENT_SYSTEM_PROMPT,
        )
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
            # Post-process: remove Fill for removal-only; add Remove Background when appropriate; enforce ordering
            wf = _ensure_fill_steps(original_task, output)
            wf = _ensure_remove_background_step(original_task, wf)
            wf = _enforce_upscale_before_remove(wf)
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
                    step.component_type = 'button'
            # Post-process: remove Fill for removal-only; add Remove Background when appropriate; enforce ordering
            wf = _ensure_fill_steps(task, output)
            wf = _ensure_remove_background_step(task, wf)
            wf = _enforce_upscale_before_remove(wf)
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
