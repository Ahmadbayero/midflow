from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Optional
import os
import json
import logging
import requests

from pydantic import BaseModel
from pydantic_ai import Agent
from shared.deps.model_config import resolve_model

from shared.models.plan_v2 import PlanV2, Edge
from ai.agents.planner_v2 import build_scatter_inpaint_plan, build_scatter_text_to_image_plan

from dotenv import load_dotenv
load_dotenv()
logger = logging.getLogger(__name__)

def _bootstrap_llm_env() -> None:
    """Ensure pydanticAI-compatible env is present.

    If OPENAI_API_KEY is missing but OPENROUTER_API_KEY is present, map it.
    Also set OPENAI_BASE_URL to OpenRouter if not provided.
    """
    if not os.getenv("OPENAI_API_KEY"):
        or_key = os.getenv("OPENROUTER_API_KEY")
        if or_key:
            os.environ["OPENAI_API_KEY"] = or_key
            # Default to OpenRouter base URL if none explicitly provided
            if not os.getenv("OPENAI_BASE_URL"):
                os.environ["OPENAI_BASE_URL"] = "https://openrouter.ai/api/v1"

@dataclass
class PlanV2PlannerDeps:
    """Dependencies/context provided to the LLM planner.

    - allowed_tools: whitelist of tool names the planner is allowed to use
    - dataset_summary: optional description of dataset assets (sizes/types)
    """
    allowed_tools: List[str]
    dataset_summary: Optional[str] = None
    tool_catalog: Optional[List[Dict[str, Any]]] = None


class PlanV2BuildFailed(BaseModel):
    reason: str


def _resolve_model_name(model: Optional[str]) -> str:
    """Resolve planner model using centralized config (role: 'planner')."""
    return resolve_model("planner", model)


def _build_model_param(model: Optional[str]):
    """Return a pydanticAI-compatible `model` parameter.

    - If OPENROUTER_API_KEY is set, build an OpenAIModel with OpenRouter provider.
    - Else, return the plain string model (pydanticAI will use default OpenAI provider).
    """
    name = _resolve_model_name(model)
    or_key = os.getenv("OPENROUTER_API_KEY")
    if or_key:
        # Rely on env mapping (OPENAI_BASE_URL -> OpenRouter, OPENAI_API_KEY mapped)
        # and use the plain model string (e.g., 'gpt-4.1')
        return name
    # Fall back to plain string; pydanticAI will use OPENAI_API_KEY if present
    return name


def _truncate_text(s: Optional[str], max_chars: int = 180) -> str:
    if not isinstance(s, str):
        return ""
    s = s.strip()
    return s if len(s) <= max_chars else s[: max_chars - 1] + "…"


def _detect_dependency_pattern(request_text: str, step_title: str, step_desc: str) -> bool:
    """Detect if the user's request implies dependency/variations (sequential) vs independent (batch).
    
    Returns True if the request indicates DEPENDENT generations (use sequential).
    Returns False if the request indicates INDEPENDENT generations (use batch).
    
    Dependency indicators:
    - "variations", "based on", "consistent", "maintaining", "same style"
    - "front and side view", "different angles", "multiple views"
    - "then generate", "next", "second depends on first", "use previous"
    - "evolve", "iterate", "refine", "build on"
    
    Independent indicators:
    - "different", "various", "multiple unrelated", "separate"
    - "generate N images" without variation keywords
    - Multiple distinct subjects: "cat, dog, and bird"
    """
    combined_text = f"{request_text} {step_title} {step_desc}".lower()
    
    # Strong dependency indicators
    dependency_keywords = [
        "variation",
        "variations",
        "based on",
        "consistent",
        "consistency",
        "maintain",
        "maintaining",
        "same style",
        "same character",
        "same subject",
        "same concept",
        "same scene",
        "same room",
        "same environment",
        "same space",
        "same location",
        "same setting",
        # Multiple views / POVs of the same subject
        "front and side",
        "different angles",
        "multiple views",
        "different views",
        "pov",
        "povs",
        "point of view",
        "points of view",
        # Explicit sequencing language
        "then generate",
        "next image",
        "second depends",
        "depends on first",
        "use previous",
        "previous output",
        "evolve",
        "iterate",
        "iteration",
        "refine",
        "build on",
        "sequential",
        "sequence",
        "step by step",
        "one after another",
        # Same scene at different times of day / lighting conditions
        "different times of the day",
        "different times of day",
        "different time of day",
        "time of day",
        "different lighting",
        "different lighting conditions",
    ]
    
    # Strong independence indicators
    independence_keywords = [
        "different images",
        "different subjects",
        "unrelated",
        "separate images",
        "independent",
        "various scenes",
        "random",
        "diverse",
    ]
    
    # Check for strong dependency indicators
    dependency_count = sum(1 for kw in dependency_keywords if kw in combined_text)
    
    # Check for strong independence indicators
    independence_count = sum(1 for kw in independence_keywords if kw in combined_text)
    
    # Decision logic
    if dependency_count > 0:
        return True  # Use sequential
    
    if independence_count > 0:
        return False  # Use batch
    
    # Default: if ambiguous, check for specific patterns
    # Pattern: "generate N [things]" with commas (e.g., "cat, dog, and bird") → independent
    import re
    if re.search(r'\bgenerate\s+\d+.*,', combined_text) or re.search(r'\bcreate\s+\d+.*,', combined_text):
        return False  # Use batch for comma-separated lists
    
    # Pattern: "generate N variations" or "create variations" → dependent
    if re.search(r'\bgenerate\s+\d+\s+variation', combined_text) or 'create variations' in combined_text:
        return True  # Use sequential
    
    # Default to batch for simple "generate N images" requests
    if re.search(r'\bgenerate\s+\d+\s+(image|picture|photo)', combined_text):
        return False  # Use batch
    
    # When truly ambiguous, default to batch (safer, more parallel)
    return False


def _compact_steps_for_planner(steps: List[Dict[str, Any]], max_steps: int = 80) -> List[Dict[str, Any]]:
    """Project minimal fields from UI steps for planning to cut prompt size.

    Keeps: id, title, description (trimmed), component_type, requires_editor_input, editor_mode,
    required_parameter keys, media_source_step_id (if any). Drops heavy fields like selections/media.
    Caps the number of steps to avoid runaway prompts.
    """
    items: List[Dict[str, Any]] = []
    for s in steps or []:
        if not isinstance(s, dict):
            continue
        minimal: Dict[str, Any] = {
            "id": s.get("id"),
            "title": _truncate_text(s.get("title"), 120),
            "description": _truncate_text(s.get("description"), 200),
            "component_type": s.get("component_type"),
            "requires_editor_input": bool(s.get("requires_editor_input", False)),
        }
        if s.get("editor_mode"):
            minimal["editor_mode"] = s.get("editor_mode")
        if s.get("media_source_step_id"):
            minimal["media_source_step_id"] = s.get("media_source_step_id")
        rps = s.get("required_parameters") or []
        if isinstance(rps, list) and rps:
            keys = []
            for p in rps:
                if isinstance(p, dict) and p.get("key"):
                    keys.append(str(p["key"]))
            if keys:
                minimal["required_parameter_keys"] = keys
        items.append(minimal)

    if len(items) > max_steps:
        return items[:max_steps]
    return items


def _has_pure_text_to_image_step(steps: List[Dict[str, Any]]) -> bool:
    """Return True if steps describe at least one pure text-to-image button_action step.
 
    This mirrors the "Text-to-Image Generation step (pure text-to-image)" rule
    from PLAN_V2_FROM_STEPS_SYSTEM_PROMPT:
    - component_type: "button_action"
    - required_parameters include provider_id, model_id, prompt
    - title/description mention "generate" or "text to image"
    - there is NO upload step before that step.
    """
    try:
        if not isinstance(steps, list):
            return False
        uploads_seen = False
        for s in steps:
            if not isinstance(s, dict):
                continue
            comp = (s.get("component_type") or "").lower()
            if comp == "upload":
                uploads_seen = True
                continue
            if comp != "button_action":
                continue
            # Extract required parameter keys from full step or compact form
            param_keys = set(s.get("required_parameter_keys") or [])
            if not param_keys:
                req_params = s.get("required_parameters") or []
                for p in req_params:
                    if isinstance(p, dict) and p.get("key"):
                        param_keys.add(str(p["key"]))
            title = (s.get("title") or "").lower()
            desc = (s.get("description") or "").lower()
            is_generate = (
                "generate" in title
                or "text to image" in title
                or "txt2img" in title
                or "generate" in desc
                or "text to image" in desc
                or "txt2img" in desc
            )
            is_fill_like = any(k in title or k in desc for k in [
                "fill",
                "replace background",
                "change background",
                "background fill",
                "inpaint",
            ])
            if {"provider_id", "model_id", "prompt"}.issubset(param_keys) and is_generate and not is_fill_like and not uploads_seen:
                return True
    except Exception:
        return False
    return False


def _looks_like_scatter_inpaint_fallback(plan: PlanV2) -> bool:
    """Detect the minimal scatter→inpaint→gather fallback graph.

    We treat the plan as the generic fallback when it has exactly three nodes
    with ids {"scatter", "inpaint", "gather"}, a single tool node using
    image.gen.inpaint_batch, and edges scatter→inpaint and inpaint→gather.
    """
    try:
        g = getattr(plan, "graph", None)
        if g is None:
            return False
        nodes = list(getattr(g, "nodes", []) or [])
        edges = list(getattr(g, "edges", []) or [])
        if len(nodes) != 3 or len(edges) != 2:
            return False
        node_ids = {str(getattr(n, "id", "")) for n in nodes}
        if not {"scatter", "inpaint", "gather"}.issubset(node_ids):
            return False
        tool_nodes = [n for n in nodes if getattr(n, "type", None) == "tool"]
        if len(tool_nodes) != 1:
            return False
        tool_name = str(getattr(tool_nodes[0], "tool", ""))
        if tool_name != "image.gen.inpaint_batch":
            return False
        edge_pairs = set()
        for e in edges:
            try:
                fr = str(getattr(e, "from_", getattr(e, "from", "")))
                to = str(getattr(e, "to", ""))
            except Exception:
                continue
            if fr and to:
                edge_pairs.add((fr, to))
        return ("scatter", "inpaint") in edge_pairs and ("inpaint", "gather") in edge_pairs
    except Exception:
        return False


def _build_pure_text_to_image_plan_from_steps(steps: List[Dict[str, Any]], *, dataset_key: str) -> PlanV2:
    """Deterministic fallback PlanV2 for pure text-to-image workflows (no uploads).

    Build one text-to-image tool node per eligible Generate step plus export nodes
    to the Generate and Download steps. This avoids falling back to the generic
    scatter→inpaint plan when the UI clearly describes text-to-image generation.

    For multi-step flows that clearly describe dependent views of the *same*
    subject (e.g., "front and side views" of a character), later steps are
    wired to use the previous step's output image as their `init_image_uri`, and
    use `image.gen.text_to_image_sequential` instead of pure batch. This encodes
    a simple sequential dependency directly into the PlanV2 graph without
    relying on frontend heuristics.
    """
    # Collect candidate text-to-image button_action steps and index them by id
    t2i_step_ids: List[str] = []
    step_by_id: Dict[str, Dict[str, Any]] = {}
    try:
        uploads_seen = False
        for s in steps or []:
            if not isinstance(s, dict) or not s.get("id"):
                continue
            sid = str(s.get("id"))
            step_by_id[sid] = s
            comp = (s.get("component_type") or "").lower()
            if comp == "upload":
                uploads_seen = True
                continue
            if comp != "button_action":
                continue
            param_keys = set(s.get("required_parameter_keys") or [])
            if not param_keys:
                req_params = s.get("required_parameters") or []
                for p in req_params:
                    if isinstance(p, dict) and p.get("key"):
                        param_keys.add(str(p["key"]))
            title = (s.get("title") or "").lower()
            desc = (s.get("description") or "").lower()
            is_generate = (
                "generate" in title
                or "text to image" in title
                or "txt2img" in title
                or "generate" in desc
                or "text to image" in desc
                or "txt2img" in desc
            )
            is_fill_like = any(k in title or k in desc for k in [
                "fill",
                "replace background",
                "change background",
                "background fill",
                "inpaint",
            ])
            if {"provider_id", "model_id", "prompt"}.issubset(param_keys) and is_generate and not is_fill_like and not uploads_seen:
                t2i_step_ids.append(sid)
    except Exception:
        t2i_step_ids = []
        step_by_id = {}

    if not t2i_step_ids:
        # Fallback to generic inpaint plan if detection fails
        logger.info("[plan_v2_llm] _build_pure_text_to_image_plan_from_steps: no t2i steps detected; using scatter_inpaint fallback")
        return build_scatter_inpaint_plan(dataset_key=dataset_key)

    # Determine which T2I steps look dependency-based (sequential) vs independent
    dep_flags: Dict[str, bool] = {}
    try:
        for sid in t2i_step_ids:
            s = step_by_id.get(sid) or {}
            title = str(s.get("title") or "")
            desc = str(s.get("description") or "")
            # We do not have the original user request text in this fallback,
            # so pass an empty request and rely on step title/description.
            dep_flags[sid] = _detect_dependency_pattern("", title, desc)
    except Exception:
        dep_flags = {}

    # Precompute deterministic output URIs per step so later dependent steps
    # can reference earlier outputs via init_image_uri.
    output_uri_for_sid: Dict[str, str] = {}
    for sid in t2i_step_ids:
        output_uri_for_sid[sid] = f"static://processed/${{run.id}}/txt2img/{sid}/1.png"

    # Detect download step id, if any
    download_step_id: Optional[str] = None
    try:
        for s in steps or []:
            if not isinstance(s, dict) or not s.get("id"):
                continue
            comp = (s.get("component_type") or "").lower()
            title = (s.get("title") or "").lower()
            sid = str(s.get("id"))
            if comp == "download" or "download" in title:
                download_step_id = sid
                break
    except Exception:
        download_step_id = None

    nodes: List[Dict[str, Any]] = []
    edges: List[Dict[str, Any]] = []

    # Build one text-to-image tool + export pair per Generate step. Steps that
    # look like dependent views (e.g., "side view" referencing the "front")
    # will be wired to use the previous step's output as init_image_uri and use
    # the sequential tool variant.
    last_export_id: Optional[str] = None
    for idx, sid in enumerate(t2i_step_ids):
        node_id = f"node.{sid}.t2i"
        output_uri = output_uri_for_sid.get(sid, f"static://processed/${{run.id}}/txt2img/{sid}/1.png")
        # Decide whether this step should be treated as dependent on the
        # previous T2I step. Only consider dependency for non-first steps.
        is_dep_step = bool(dep_flags.get(sid))
        tool_name = "image.gen.text_to_image_batch"
        items: List[Dict[str, Any]] = [{"output_uri": output_uri}]
        if len(t2i_step_ids) == 1 and is_dep_step:
            tool_name = "image.gen.text_to_image_sequential"
        elif idx > 0 and is_dep_step:
            prev_sid = t2i_step_ids[idx - 1]
            prev_out = output_uri_for_sid.get(prev_sid, f"static://processed/${{run.id}}/txt2img/{prev_sid}/1.png")
            items[0]["init_image_uri"] = prev_out
            tool_name = "image.gen.text_to_image_sequential"

        tool_node = {
            "id": node_id,
            "type": "tool",
            "tool": tool_name,
            "params": {
                "provider_id": f"${{steps[{sid}].provider_id}}",
                "model_id": f"${{steps[{sid}].model_id}}",
                "prompt": f"${{steps[{sid}].prompt}}",
                # Single-item array; multi-line prompts will be expanded by the executor.
                "items": items,
            },
            "retry": {"retries": 2, "backoff": "exponential", "base_ms": 500},
            "metadata": {"ui_step_id": sid},
        }
        nodes.append(tool_node)

        export_id = f"export.{sid}.auto"
        export_node = {
            "id": export_id,
            "type": "export",
            "params": {
                "artifacts": f"${{select.artifacts(from='{node_id}')}}",
                "to_step_id": sid,
            },
            "metadata": {"ui_step_id": sid, "auto_generated": True},
        }
        nodes.append(export_node)
        edges.append({"from": node_id, "to": export_id})
        last_export_id = export_id

    # Add a consolidated export to the Download step, if present
    if download_step_id and last_export_id:
        dl_export_id = f"export.{download_step_id}.auto"
        artifacts_expr = " ".join(
            f"${{select.artifacts(from='node.{sid}.t2i')}}" for sid in t2i_step_ids
        ).strip()
        dl_export_node = {
            "id": dl_export_id,
            "type": "export",
            "params": {
                "artifacts": artifacts_expr,
                "to_step_id": download_step_id,
            },
            "metadata": {"ui_step_id": download_step_id, "auto_generated": True},
        }
        nodes.append(dl_export_node)
        edges.append({"from": last_export_id, "to": dl_export_id})

    plan_dict: Dict[str, Any] = {
        "version": "2",
        "graph": {
            "nodes": nodes,
            "edges": [{"from": e["from"], "to": e["to"]} for e in edges],
        },
        "budgets": {"max_parallel": 8, "max_cost_usd": None, "timeout_sec": 1800},
        "validation": {},
    }
    return PlanV2(**plan_dict)


def _fallback_plan_from_steps(steps: List[Dict[str, Any]], *, dataset_key: str) -> PlanV2:
    """Choose a sensible fallback PlanV2 based on UI steps.

    - For pure text-to-image workflows (no prior upload), use a deterministic
      text-to-image plan so the frontend can map tools to Generate steps.
    - For image-conditioned style generation flows (upload + generate styles),
      fall back to a scatter + text_to_image_batch style plan instead of the
      generic scatter→inpaint plan.
    - Reserve the generic scatter→inpaint plan ONLY for true background
      change/fill workflows, not for stylize+cutout or simple generation flows.
    """
    try:
        if _has_pure_text_to_image_step(steps):
            logger.info("[plan_v2_llm] Using pure text-to-image fallback plan_from_steps")
            return _build_pure_text_to_image_plan_from_steps(steps, dataset_key=dataset_key)
        # Detect simple image-conditioned style generation: an upload step
        # followed by a button_action with provider_id/model_id/prompt where the
        # title/description talk about generating styles/versions but do NOT
        # mention fill/replace/change background. For these, the fallback must
        # be text_to_image_batch over dataset assets, not a generic inpaint
        # pipeline.
        has_upload = False
        has_image_conditioned_t2i = False
        try:
            for s in steps or []:
                if not isinstance(s, dict):
                    continue
                comp = str(s.get("component_type") or "").lower()
                if comp == "upload":
                    has_upload = True
                    continue
                if comp != "button_action" or not has_upload:
                    continue
                param_keys = set(s.get("required_parameter_keys") or [])
                if not param_keys:
                    req_params = s.get("required_parameters") or []
                    for p in req_params:
                        if isinstance(p, dict) and p.get("key"):
                            param_keys.add(str(p["key"]))
                title = (s.get("title") or "").lower()
                desc = (s.get("description") or "").lower()
                text = f"{title} {desc}"
                is_generate_like = any(k in text for k in [
                    "generate",
                    "style",
                    "styled",
                    "restyle",
                    "versions",
                    "variations",
                ])
                is_fill_like = any(k in text for k in [
                    "fill",
                    "replace background",
                    "change background",
                    "background fill",
                    "inpaint",
                ])
                if {"provider_id", "model_id", "prompt"}.issubset(param_keys) and is_generate_like and not is_fill_like:
                    has_image_conditioned_t2i = True
                    break
        except Exception:
            has_image_conditioned_t2i = False

        if has_upload and has_image_conditioned_t2i:
            logger.info("[plan_v2_llm] Using scatter+text_to_image_batch fallback for image-conditioned style workflow")
            # For upload + generate styles flows, the safe generic fallback is
            # a scatter -> text_to_image_batch -> gather graph that treats each
            # uploaded asset as an init_image_uri. This explicitly avoids the
            # generic scatter→inpaint plan and keeps tool(image.gen.inpaint_batch)
            # reserved for true background change/fill workflows.
            return build_scatter_text_to_image_plan(dataset_key=dataset_key)
    except Exception:
        logger.warning("[plan_v2_llm] _fallback_plan_from_steps: detection failed; using scatter_inpaint")
    return build_scatter_inpaint_plan(dataset_key=dataset_key)


PLAN_V2_SYSTEM_PROMPT = """
You are a Planner Agent that must produce a valid PlanV2 JSON for an AI image editing pipeline.
Your output MUST be a single JSON object that conforms to the PlanV2 schema with these fields:
- version: "2"
- graph: { nodes: [...], edges: [...] }
- budgets: { max_parallel: int, max_cost_usd: number | null, timeout_sec: number | null }
- validation: {}

Node types you may use:
- scatter: { id, type: "scatter", over: "dataset.assets" (or provided key), batch: int, concurrency: int }
- tool: { id, type: "tool", tool: string, params: object, retry: {retries, backoff, base_ms}, idempotency_key?: string }
- gather: { id, type: "gather", inputs: [string], reduce: "noop" | "zip" | "concat" }
- export: { id, type: "export", params: { artifacts: Array<string> | Resolver, to_step_id: string } }

Edge objects MUST use key "from" (not from_) and "to".

Allowed tools:
Use only the tools listed under "Whitelisted tools" in the user message.

 Guidance for background change/replacement (images only):
- For background change or replacement requests, use an inpaint pipeline: `scatter` -> `tool(image.gen.inpaint_batch)` -> `gather`.
- Do NOT include `vision.auto_mask_and_select` in the MVP. Auto-masking is disabled.
- For inpaint, recommend provider `replicate` and default model `bytedance/seededit-3.0`.
- Bind inpaint params to the Fill action UI step inputs using step-scoped resolvers:
  - `provider_id: ${steps[<fill_step_id>].provider_id}`
  - `model_id: ${steps[<fill_step_id>].model_id}`
  - `prompt: ${steps[<fill_step_id>].prompt}`
  If the Fill step is missing those inputs, fall back to sensible defaults.
- Set the inpaint output path to `static://processed/${run.id}/${iter.media_id}/filled.png`.
- Wrap with `scatter` (over dataset key) and `gather` to coalesce outputs.
- Use `export` nodes to route artifacts from inpaint to UI steps. Always export inpaint outputs to:
   1) the Fill action step (for on-step preview), and
   2) the final Download step (for batch download).

  Guidance for image upscaling (super-resolution):
  - Use `scatter` -> `tool(image.gen.upscale_batch)` -> `gather`.
  - Bind provider/model to the Upscale UI step inputs (if present):
    - `provider_id: ${steps[<upscale_step_id>].provider_id}`
    - `model_id: ${steps[<upscale_step_id>].model_id}`
  - If no model is specified in the UI, default to provider `replicate` and model `philz1337x/clarity-upscaler`.
  - If the Upscale step exposes a `scale` parameter, pass it under `options: { "scale": ${steps[<upscale_step_id>].scale} }`.
  - **CRITICAL**: Include an `items` array with input image reference: `items: [{"image_uri": "${iter.asset_uri}", "output_uri": "static://processed/${run.id}/${iter.media_id}/upscaled.png"}]`
  - Export artifacts to the final Download step (and optionally to a preview step if present).

  Ordering rule (IMPORTANT):
  - When a workflow includes both upscaling and mask-based cutouts/removals (e.g., `vision.apply_cutouts_with_masks`), you MUST place upscaling BEFORE cutouts. This preserves transparent backgrounds and avoids regenerating backgrounds during super-resolution.

  Guidance for text-to-image generation (CRITICAL - READ CAREFULLY):
  
  **DECISION TREE: Batch vs Sequential**
  
  A) **Independent generations (NO dependency between outputs)** → Use `image.gen.text_to_image_batch`
     - Indicators: "generate N images", "create images of X, Y, and Z", "make different images", multiple unrelated prompts
     - Each image is generated independently in parallel with its own prompt
     - No image references another image's output
     - Example requests: "generate 3 different cats", "create images of a dog, cat, and bird", "make 5 random scenes"
  
  B) **Dependent/sequential generations (outputs depend on each other OR on input image)** → Use `image.gen.text_to_image_sequential`
     - Indicators: "variations", "based on", "consistent", "front and side view", "then generate", "second depends on first", "use previous output"
     - Images are generated in sequence where later outputs can reference earlier outputs
     - Two sub-scenarios:
       
       B1) **User provides input image** (Upload step exists):
           - First generation: uses user's uploaded image as `init_image_uri` + text prompt
           - Second+ generations: use previous output as `init_image_uri` (set `init_from_prev: true`)
           - Example: "I will upload a photo and generate 3 variations of it"
       
       B2) **No input image, but wants variations**:
           - First generation: pure text-to-image (no `init_image_uri`), just prompt
           - Second+ generations: use previous output as `init_image_uri` (set `init_from_prev: true`)
           - Example: "generate a base character, then create front and side views maintaining consistency"
  
  **Implementation details:**
  
  - For `image.gen.text_to_image_batch` (independent, NO dependency):
    - Use NO scatter (unless there's an Upload step for image-conditioning)
    - Build `items` array with multiple independent prompts
    - Each item: `{output_uri, prompt}` (no init_image_uri unless conditioning on uploads)
    - Example items:
      ```
      items: [
        {output_uri: "static://processed/${run.id}/${uuid()}/gen_0.png", prompt: "a cat"},
        {output_uri: "static://processed/${run.id}/${uuid()}/gen_1.png", prompt: "a dog"},
        {output_uri: "static://processed/${run.id}/${uuid()}/gen_2.png", prompt: "a bird"}
      ]
      ```
  
  - For `image.gen.text_to_image_sequential` (dependent, WITH dependency chain):
    - Use NO scatter (unless there's an Upload step)
    - Build `items` array where later items reference earlier outputs
    - First item: `{output_uri, prompt}` (and optionally `init_image_uri` if user uploaded image)
    - Subsequent items: `{output_uri, prompt, init_from_prev: true}` OR `{output_uri, prompt, init_from_index: N}`
    - Example items (no upload):
      ```
      items: [
        {output_uri: "static://processed/${run.id}/${uuid()}/base.png", prompt: "a fantasy character"},
        {output_uri: "static://processed/${run.id}/${uuid()}/var1.png", prompt: "same character, front view", init_from_prev: true},
        {output_uri: "static://processed/${run.id}/${uuid()}/var2.png", prompt: "same character, side view", init_from_prev: true}
      ]
      ```
    - Example items (with upload):
      ```
      items: [
        {output_uri: "static://processed/${run.id}/${uuid()}/var0.png", prompt: "enhance this", init_image_uri: "${iter.asset_uri}"},
        {output_uri: "static://processed/${run.id}/${uuid()}/var1.png", prompt: "more dramatic lighting", init_from_prev: true},
        {output_uri: "static://processed/${run.id}/${uuid()}/var2.png", prompt: "add fantasy elements", init_from_prev: true}
      ]
      ```
  
  - When input images ARE present (Upload step exists) AND user wants batch processing (independent per-upload):
    - Use `scatter` -> `tool(image.gen.text_to_image_batch)` -> `gather`
    - Set `items[].init_image_uri = "${iter.asset_uri}"` to condition on each uploaded image
    - Use `${iter.media_id}` in output paths
  
  - Bind provider/model to the Generate Images UI step inputs:
    - `provider_id: ${steps[<generate_step_id>].provider_id}`
    - `model_id: ${steps[<generate_step_id>].model_id}`
    - `prompt: ${steps[<generate_step_id>].prompt}`
  
  - Default provider: `replicate`, default model: `bytedance/seedream-4`
  
  - Export artifacts to the Generate step (preview) and Download step.

  Guidance for multi-image blend / composition:
  - When the request is to "blend", "merge", "composite" multiple images, or to "put X into Y" (e.g., "put the model in the room"), you MAY use `tool(image.gen.blend_images_batch)`.
  - Typical inputs:
    - provider_id/model_id bound to the corresponding UI step inputs (if present).
    - prompt bound to the same UI step prompt.
    - items: an array where each item has:
      - image_uris: an array of one or more input image URIs to blend.
      - output_uri: a static output path like `"static://processed/${run.id}/${uuid()}/blended.png"`.
      - prompt: either the global prompt or per-item prompt.
  - Use dataset assets or upstream tool outputs as the sources of image URIs for `image_uris`, depending on the workflow (e.g., upload-driven vs. generate-then-blend flows).

Tool usage constraints (CRITICAL):
  - For upscaling, you MUST use `tool(image.gen.upscale_batch)`. Do NOT attempt to emulate upscaling with `image.gen.inpaint_batch` or any other tool.
  - For independent text-to-image prompts (no dependency between outputs), use `tool(image.gen.text_to_image_batch)`.
    - Example: "generate 5 different images", "create images of a cat, dog, and bird"
  - For sequential or dependency-based requests (variations, consistency, "second depends on first"), use `tool(image.gen.text_to_image_sequential)` with `init_from_prev` or `init_from_index`.
    - Example: "generate variations", "front and side view", "base image then variations"
  - For image-conditioned generation (user uploads image), use sequential if they want variations, or batch with scatter if they want independent processing per upload.
  - Do NOT use `image.gen.inpaint_batch` for text-to-image generation.

  

Parameter resolvers (SUPPORTED):
- Run-scoped: `${run.intent}`, `${run.keep_selection}`, `${run.id}`.
- Step-scoped inputs: `${steps[<step_id>].provider_id}`, `${steps[<step_id>].model_id}`, `${steps[<step_id>].prompt}` (use the Fill action step id for inpaint params). For upscaling, use the Upscale action step id, and include `${steps[<step_id>].scale}` when present.
- **Per-item iteration (CRITICAL)**: `${iter.media_id}` and `${iter.asset_uri}` MUST be used for batch tools inside scatter to specify input images.
  - For `image.gen.inpaint_batch`, include an `items` array: `[{"image_uri": "${iter.asset_uri}", "output_uri": "static://processed/${run.id}/${iter.media_id}/filled.png", "mask_uris": []}]`
  - For `image.gen.upscale_batch`, include an `items` array: `[{"image_uri": "${iter.asset_uri}", "output_uri": "static://processed/${run.id}/${iter.media_id}/upscaled.png"}]`
- Selection: `${select.artifacts(type='mask/binary', media_id=iter.media_id, from='node_id')}` to reference upstream artifacts.
- Utilities: `${uuid()}`, `${now()}`, `${hash(<string>)}`.
- The executor receives `dataset_assets` externally and makes them available via `${iter.asset_uri}` in scatter contexts.

Export node guidance:
- Use `export` nodes when UI steps (e.g., review/editor or download) must display artifacts produced by tools.
- Typical pattern: after `tool(image.gen.inpaint_batch)`, add two `export` nodes:
  - one with `params.to_step_id` set to the Fill action step id (for preview), and
  - one with `params.to_step_id` set to the Download step id (for download).
  - Example params:
  - `{"artifacts": "${select.artifacts(type='image', from='node.some_processing_tool')}" , "to_step_id": "step_8_review_results"}`
  - When exporting a list without per-item context (final download), you may export all produced URIs.

UI mapping requirements (CRITICAL):
- For every node that corresponds to a UI step, include a metadata bag with `{"ui_step_id": "<step_id>"}` on the node object.
- If multiple nodes are derived from the same UI step, set `metadata.ui_step_id` to that step id on all of them.
- Always set `export.params.to_step_id` for export nodes to the UI step id that should receive the artifacts.
- Ensure the visible numbering in step titles (e.g., "1.", "2.") is consecutive starting from 1 with no gaps after your changes.

Retries and budgets:
- Set retry policy `{retries: 2, backoff: "exponential", base_ms: 500}` on tool nodes.
- Set budgets with reasonable defaults (e.g., `max_parallel: 8`, `timeout_sec: 1800`).

Output format REQUIREMENTS:
- Output ONLY the JSON for the PlanV2 object. Do NOT include markdown or comments.
- All fields must be valid according to the schema.
"""


# Step-first planning prompt: build or refine a PlanV2 DAG given UI workflow steps.
PLAN_V2_FROM_STEPS_SYSTEM_PROMPT = """
You are a Planner Agent that must produce or refine a valid PlanV2 JSON from UI Workflow Steps.

Your output MUST be a single JSON object that conforms to the PlanV2 schema with these fields:
- version: "2"
- graph: { nodes: [...], edges: [...] }
- budgets: { max_parallel: int, max_cost_usd: number | null, timeout_sec: number | null }
- validation: {}

Node types you may use:
- scatter: { id, type: "scatter", over: string (e.g., "dataset.assets"), batch: int, concurrency: int }
- tool: { id, type: "tool", tool: string, params: object, retry: {retries, backoff, base_ms}, idempotency_key?: string }
- gather: { id, type: "gather", inputs: [string], reduce: "noop" | "zip" | "concat" }
- export: { id, type: "export", params: { artifacts: Array<string> | Resolver, to_step_id: string } }

Edge objects MUST use key "from" (not from_) and "to".

Step-first mapping and refinement rules:
- Use the provided Workflow Steps to derive execution nodes. Steps like uploads or manual editor gates may not map to tool nodes directly.
- Derive STABLE node IDs from step IDs. Prefer the format: "node.<step_id>" or "node.<step_id>.<suffix>" if one step results in multiple nodes.
- When a previous plan is provided, PRESERVE all nodes/edges that correspond to unchanged steps and keep their IDs and connections intact. Only add, remove, or reconnect nodes for steps that changed structurally.
- Do NOT invent tools outside the allowlist provided by the user/deps.

Step type detection (CRITICAL - READ THIS FIRST):
- **Text-to-Image Generation step (pure text-to-image)**: If a step has `component_type: "button_action"` AND has required_parameters with keys ["provider_id", "model_id", "prompt"] AND the step title/description mentions "generate" or "text to image" AND there is NO upload step before it, this is a TEXT-TO-IMAGE step.
  - You MUST use `tool(image.gen.text_to_image_batch)` or `tool(image.gen.text_to_image_sequential)`.
  - You MUST NOT use `image.gen.inpaint_batch` for this step.
  - You MUST NOT add a `scatter` node unless there is an Upload step preceding this Generate step.
- **Image-conditioned Text-to-Image Generation step**: If a step has `component_type: "button_action"` AND has required_parameters with ["provider_id", "model_id", "prompt"] AND the step title/description mentions "generate" or similar text-to-image phrasing AND there IS an upload step before it, and the text does NOT mention "fill" / "replace background" / "change background" / "inpaint", this is an IMAGE-CONDITIONED TEXT-TO-IMAGE step.
  - You MUST use `tool(image.gen.text_to_image_batch)` with `scatter` and set `items[].init_image_uri = "${iter.asset_uri}"`.
  - You MUST NOT use `image.gen.inpaint_batch` for this step.
- **Inpaint/Fill step**: If a step has `component_type: "button_action"` AND has required_parameters with ["provider_id", "model_id", "prompt"] AND the step title/description mentions "fill" or "replace background" or "change background" AND there IS an upload step before it, this is an INPAINT step.
  - You MUST use `tool(image.gen.inpaint_batch)` with `scatter`.
 - **Upscale step**: If a step mentions "upscale" or "enhance" or "super-resolution", use `tool(image.gen.upscale_batch)` with `scatter`.
 
 - **Blend / Composite Images step**: If a step has `component_type: "button_action"` AND has required_parameters with ["provider_id", "model_id", "prompt"] AND the step title/description mentions "blend", "composite", "merge images", or phrases like "put" + "into" (e.g., "put the model in the room"), this is a MULTI-IMAGE BLEND step.
   - You MUST use `tool(image.gen.blend_images_batch)` for this step and you MUST NOT use `image.gen.inpaint_batch` for it.
   - Bind `provider_id`, `model_id`, and `prompt` in the tool params to the corresponding step inputs.
   - For simple upload-driven flows, use dataset assets or upstream artifacts as sources for `items[].image_uris`, and set `items[].output_uri` to a static path like `"static://processed/${run.id}/${uuid()}/blended.png"`.

UI mapping requirements (CRITICAL):
- For each node derived from a workflow step with id `<sid>`, you MUST set `metadata.ui_step_id = "<sid>"`.
- For export nodes, you MUST set `params.to_step_id` (the UI step that should receive artifacts) and keep it stable across refinements.

Parameter resolvers and runtime context (SUPPORTED):
- For dataset iteration: set scatter.over to the provided dataset key (e.g., "dataset.assets").
- Use runtime placeholders:
  - Run-scoped: `${run.intent}`, `${run.keep_selection}`, `${run.id}`.
  - Step-scoped inputs (allowed): `${steps[<step_id>].provider_id}`, `${steps[<step_id>].model_id}`, `${steps[<step_id>].prompt}`. Use the Fill action step id for inpaint parameters.
  - **Per-item iteration (CRITICAL for batch tools inside scatter)**: Use `${iter.media_id}` and `${iter.asset_uri}` to reference the current media item being processed.
    - For tools like `image.gen.inpaint_batch`, you MUST include an `items` array in params with image_uri and output_uri for each iteration:
      ```
      "items": [{
        "image_uri": "${iter.asset_uri}",
        "output_uri": "static://processed/${run.id}/${iter.media_id}/filled.png",
        "mask_uris": []
      }]
      ```
    - The same applies for `image.gen.upscale_batch` and other batch tools.
  - Do NOT use `${steps[<step_id>].selections}`.
- If the UI has verified selections, they will be provided at runtime via `run.verified_masks_by_media` and can be accessed in mask_uris.
- Use `${select.artifacts(...)}` to route outputs from previous nodes to `export` nodes as needed by downstream UI steps.

  Background change/replacement template:
  - If the request asks to change or replace the background, use an inpaint pipeline:
    scatter -> tool(image.gen.inpaint_batch) with params including `items: [{"image_uri": "${iter.asset_uri}", "output_uri": "static://processed/${run.id}/${iter.media_id}/filled.png", "mask_uris": []}]` -> gather.
  - Do NOT add auto-masking nodes; `vision.auto_mask_and_select` is disabled in the MVP.
  - For inpaint, default to provider `replicate` and model `bytedance/seededit-3.0`.
  - **CRITICAL**: Always include the `items` array with `image_uri`, `output_uri`, and `mask_uris` for batch tools, using `${iter.asset_uri}` to reference the input image.

  Text-to-image generation template (CRITICAL - READ DECISION TREE):
  - **IMPORTANT**: If the workflow has NO upload step and the first step is a "Generate Images (AI)" button_action with provider_id/model_id/prompt params, you MUST use text-to-image tools, NOT inpaint.
  
  **DECISION: Batch vs Sequential**
  
  A) **Independent generations** → Use `tool(image.gen.text_to_image_batch)` with NO scatter
     - When: User wants multiple INDEPENDENT images with different prompts, no dependency
     - Keywords: "generate N images", "create different images", "make images of X, Y, Z"
     - Implementation:
       - **DO NOT use scatter**. **DO NOT use image.gen.inpaint_batch**.
       - Build items array with independent prompts (no init_from_prev, no init_image_uri)
       - Each item has its own prompt and output_uri
       - Example:
         ```
         items: [
           {output_uri: "static://processed/${run.id}/${uuid()}/gen_0.png", prompt: "a cat"},
           {output_uri: "static://processed/${run.id}/${uuid()}/gen_1.png", prompt: "a dog"}
         ]
         ```
  B) **Dependent/variation generations** → Use `tool(image.gen.text_to_image_sequential)` with NO scatter
     - When: User wants variations, consistency, or outputs that depend on each other
     - Keywords: "variations", "consistent", "based on", "front and side view", "then generate", "second depends on first"
     - Implementation:
       - **DO NOT use scatter**. **DO NOT use image.gen.inpaint_batch**.
       - First item: pure text-to-image (no init_image_uri)
       - Subsequent items: include `init_from_prev: true` to use previous output as init image
       - Example:
         ```
         items: [
           {output_uri: "static://processed/${run.id}/${uuid()}/base.png", prompt: "a fantasy character"},
           {output_uri: "static://processed/${run.id}/${uuid()}/var1.png", prompt: "same character, front view", init_from_prev: true},
           {output_uri: "static://processed/${run.id}/${uuid()}/var2.png", prompt: "same character, side view", init_from_prev: true}
         ]
         ```
  
  - Bind provider/model/prompt to the Generate step inputs:
    - provider_id: ${steps[<generate_step_id>].provider_id}
    - model_id: ${steps[<generate_step_id>].model_id}
    - prompt: ${steps[<generate_step_id>].prompt}
  - Export artifacts to the Generate step (preview) and Download step.

  Image-conditioned text-to-image template (WITH input images - Upload step exists):
  
  **DECISION: User wants variations of uploaded image OR independent processing per upload**
  
  A) **Independent processing per uploaded image** → Use scatter + `tool(image.gen.text_to_image_batch)` + gather
     - When: User uploads multiple images and wants to process each independently with same prompt
     - Keywords: "process my images", "apply same style to all", "enhance all uploads"
     - Implementation:
       ```
       scatter -> tool(image.gen.text_to_image_batch) -> gather
       items: [{
         output_uri: "static://processed/${run.id}/${iter.media_id}/generated.png",
         prompt: "${steps[<generate_step_id>].prompt}",
         init_image_uri: "${iter.asset_uri}"
       }]
       ```
  
  B) **Variations of single uploaded image** → Use `tool(image.gen.text_to_image_sequential)` with NO scatter
     - When: User uploads one image and wants multiple variations that build on each other
     - Keywords: "generate variations", "create 3 versions of my photo", "different styles maintaining consistency"
     - Implementation:
       ```
       tool(image.gen.text_to_image_sequential)  // NO scatter
       items: [
         {output_uri: "static://processed/${run.id}/${uuid()}/var0.png", prompt: "first variation", init_image_uri: "${iter.asset_uri}"},
         {output_uri: "static://processed/${run.id}/${uuid()}/var1.png", prompt: "second variation", init_from_prev: true},
         {output_uri: "static://processed/${run.id}/${uuid()}/var2.png", prompt: "third variation", init_from_prev: true}
       ]
       ```
       Note: First item uses uploaded image, subsequent items use previous outputs
  
  - Bind provider/model/prompt to the Generate step inputs as above.
  - Export artifacts to the Generate step (preview) and Download step.

UI export guidance (CRITICAL - ALWAYS REQUIRED):
- **EVERY processing tool node (inpaint, cutout, upscale, text-to-image) MUST have at least one export node pointing to a UI step.**
- For EVERY button_action step that triggers processing (e.g., "Fill or Replace Background", "Remove Background", "Upscale Images"):
  1) You MUST create an `export` node from the corresponding tool node (e.g., inpaint, cutout, upscale) to that button_action step's id.
  2) Set `params.to_step_id = "<button_action_step_id>"` so the UI shows results immediately on that step.
  3) Set `params.artifacts = "${select.artifacts(<tool_node_id>)}"` to route the tool's outputs.
  4) Set `metadata.ui_step_id = "<button_action_step_id>"` for UI mapping.
- You MUST ALSO create an `export` node to the download step from the final processing node. Detect the download UI step by `component_type === 'download'` or title containing "download".
  - Set `params.to_step_id = "<download_step_id>"`.
  - Set `params.artifacts` to gather outputs from all processing nodes using `${select.artifacts(...)}`.
- If there's a review/editor step after processing (has `requires_editor_input: true` and title contains "verify", "review", "edited", "refine"), add an export to it as well.
- **Example for "change background" workflow with steps [upload, fill, download]:**
  ```
  nodes: [
    {id: "scatter", type: "scatter", over: "dataset.assets", batch: 8, concurrency: 4, metadata: {ui_step_id: "step_1_upload"}},
    {id: "node.step_2_fill", type: "tool", tool: "image.gen.inpaint_batch", 
     params: {
       provider_id: "${steps[step_2_fill].provider_id}",
       model_id: "${steps[step_2_fill].model_id}",
       prompt: "${steps[step_2_fill].prompt}",
       items: [{
         image_uri: "${iter.asset_uri}",
         output_uri: "static://processed/${run.id}/${iter.media_id}/filled.png",
         mask_uris: []
       }]
     },
     retry: {retries: 2, backoff: "exponential", base_ms: 500},
     metadata: {ui_step_id: "step_2_fill"}
    },
    {id: "gather", type: "gather", inputs: ["node.step_2_fill"], reduce: "concat", metadata: {ui_step_id: "step_2_fill"}},
    {id: "export.step_2_fill", type: "export", params: {artifacts: "${select.artifacts(node.step_2_fill)}", to_step_id: "step_2_fill"}, metadata: {ui_step_id: "step_2_fill"}},
    {id: "export.step_3_download", type: "export", params: {artifacts: "${select.artifacts(gather)}", to_step_id: "step_3_download"}, metadata: {ui_step_id: "step_3_download"}}
  ]
  edges: [
    {from: "scatter", to: "node.step_2_fill"},
    {from: "node.step_2_fill", to: "gather"},
    {from: "gather", to: "export.step_2_fill"},
    {from: "export.step_2_fill", to: "export.step_3_download"}
  ]
  ```
- Keep `params.to_step_id` stable for these export nodes across refinements unless the target UI step was removed or renamed.
- When a workflow includes both upscaling and mask-based cutouts/removals, place Upscale BEFORE cutouts to preserve transparency and avoid background regeneration.
- Ensure the visible numbering in step titles (e.g., "1.", "2.") is consecutive starting from 1 with no gaps after your changes.

Retries and budgets:
- Set retry policy `{retries: 2, backoff: "exponential", base_ms: 500}` on tool nodes.
- Set budgets with reasonable defaults (e.g., `max_parallel: 8`, `timeout_sec: 1800`).

Tool usage constraints (CRITICAL):
- For upscaling, you MUST use `tool(image.gen.upscale_batch)` and never emulate upscaling with `image.gen.inpaint_batch`.
- For text-to-image generation:
  - Independent generations (no dependency) → `tool(image.gen.text_to_image_batch)`
  - Dependent/variation generations (consistency, based on previous) → `tool(image.gen.text_to_image_sequential)`
  - Image-conditioned with scatter (per-upload processing) → scatter + `tool(image.gen.text_to_image_batch)` + gather
  - Image-conditioned variations (single upload, multiple dependent outputs) → `tool(image.gen.text_to_image_sequential)` with NO scatter
  - NEVER use `image.gen.inpaint_batch` for text-to-image generation.

Output format REQUIREMENTS:
- Output ONLY the JSON for the PlanV2 object. Do NOT include markdown or comments.
- All fields must be valid according to the schema.
"""


async def build_plan_v2_with_llm(
    *,
    request_text: str,
    dataset_key: str,
    deps: PlanV2PlannerDeps,
    model: Optional[str] = None,
) -> PlanV2 | PlanV2BuildFailed:
    _bootstrap_llm_env()
    allowed_tools_list = "\n".join(f"- {t}" for t in (deps.allowed_tools or []))
    ds_summary = deps.dataset_summary or "(no dataset summary provided)"
    tool_catalog_json = json.dumps(deps.tool_catalog or [], ensure_ascii=False, separators=(",", ":"))

    user_prompt = f"""
User request (intent): {request_text}

Dataset key to iterate over: {dataset_key}

Dataset summary (optional):
{ds_summary}

Whitelisted tools:
{allowed_tools_list}

Tool catalog (JSON):
{tool_catalog_json}

Please produce a valid PlanV2 JSON using the schema and rules from the system prompt.
    """

    # Build agent with preferred provider (OpenRouter if available)
    try:
        agent = Agent[PlanV2PlannerDeps, PlanV2 | PlanV2BuildFailed](
            model=_build_model_param(model),
            output_type=PlanV2 | PlanV2BuildFailed,  # type: ignore
            system_prompt=PLAN_V2_SYSTEM_PROMPT,
        )
    except Exception:
        # If agent creation fails (e.g., unknown model/provider), try manual path
        manual = _manual_openrouter_plan(model=_resolve_model_name(model), user_prompt=user_prompt, system_prompt=PLAN_V2_SYSTEM_PROMPT)
        if manual is not None:
            return manual
        try:
            return build_scatter_inpaint_plan(dataset_key=dataset_key)
        except Exception as e2:
            return PlanV2BuildFailed(reason=f"LLM planner error: {str(e2)}")

    try:
        result = await agent.run(user_prompt, deps=deps)
        output = result.output
        if isinstance(output, PlanV2):
            # post-normalize: ensure basic shape (nodes and edges present) and add ui_step_id mapping where possible
            try:
                if not output.graph.nodes or not output.graph.edges:
                    raise ValueError("empty graph")
                # Best-effort: if export nodes have to_step_id, mirror it into metadata.ui_step_id
                try:
                    for n in output.graph.nodes:
                        try:
                            # hasattr checks for union models
                            if getattr(n, "type", None) == "export":
                                params = getattr(n, "params", {}) or {}
                                tsi = params.get("to_step_id") or params.get("target_step_id")
                                if isinstance(tsi, str) and tsi:
                                    md = getattr(n, "metadata", {}) or {}
                                    if not isinstance(md, dict):
                                        md = {}
                                    md.setdefault("ui_step_id", tsi)
                                    n.metadata = md
                        except Exception:
                            pass
                except Exception:
                    pass
                # Heuristic tool rewrites disabled: rely on the planner's output as-is.
                # Ensure cutout tools keep_selection follows run context
                try:
                    for n in output.graph.nodes:
                        try:
                            if getattr(n, "type", None) != "tool":
                                continue
                            tool_name = str(getattr(n, "tool", ""))
                            if tool_name in {"vision.apply_cutouts_with_masks", "vision.apply_cutouts_with_masks_batch"}:
                                params = getattr(n, "params", {}) or {}
                                if isinstance(params, dict) and "keep_selection" not in params:
                                    params["keep_selection"] = "${run.keep_selection}"
                                    n.params = params  # type: ignore
                        except Exception:
                            pass
                except Exception:
                    pass
                # Removed early T2I param injection pass; rely on planner outputs and dataset-aware pass below.
                # Ensure minimal edges and gather when missing so scatter->tool->gather works and ${iter.asset_uri} is valid
                try:
                    scatters = [str(getattr(n, "id", "")) for n in output.graph.nodes if getattr(n, "type", None) == "scatter"]
                    if scatters:
                        scatter_id = scatters[0]
                        proc_tools = []
                        for n in output.graph.nodes:
                            if getattr(n, "type", None) != "tool":
                                continue
                            tname = str(getattr(n, "tool", ""))
                            if tname in {"image.gen.inpaint_batch","vision.apply_cutouts_with_masks","vision.apply_cutouts_with_masks_batch","image.gen.upscale_batch","image.gen.text_to_image_batch","image.gen.text_to_image_sequential"}:
                                proc_tools.append(str(getattr(n, "id", "")))
                        # ensure gather exists
                        gather_node = next((n for n in output.graph.nodes if getattr(n, "type", None) == "gather"), None)
                        if gather_node is None:
                            gid = "gather"
                            if any(str(getattr(n, "id", "")) == gid for n in output.graph.nodes):
                                gid = "gather.auto"
                            output.graph.nodes.append({"id": gid, "type": "gather", "inputs": [], "reduce": "concat"})
                            gather_id = gid
                        else:
                            gather_id = str(getattr(gather_node, "id", "gather"))
                        # edges list
                        edges = list(getattr(output.graph, "edges", []) or [])
                        def _edge_exists(fr: str, to: str) -> bool:
                            for e in edges:
                                try:
                                    if str(getattr(e, "from", "")) == fr and str(getattr(e, "to", "")) == to:
                                        return True
                                except Exception:
                                    if isinstance(e, dict) and str(e.get("from")) == fr and str(e.get("to")) == to:
                                        return True
                            return False
                        for tid in proc_tools:
                            if tid and scatter_id and not _edge_exists(scatter_id, tid):
                                edges.append(Edge(from_=scatter_id, to=tid))
                            if tid and gather_id and not _edge_exists(tid, gather_id):
                                edges.append(Edge(from_=tid, to=gather_id))
                        # Coerce any dict edges to Edge instances for Pydantic
                        coerced: List[Edge] = []
                        for e in edges:
                            if isinstance(e, Edge):
                                coerced.append(e)
                            elif isinstance(e, dict):
                                fr = str(e.get("from", ""))
                                to = str(e.get("to", ""))
                                if fr and to:
                                    coerced.append(Edge(from_=fr, to=to))
                            else:
                                try:
                                    fr = str(getattr(e, "from", ""))
                                    to = str(getattr(e, "to", ""))
                                    if fr and to:
                                        coerced.append(Edge(from_=fr, to=to))
                                except Exception:
                                    pass
                        output.graph.edges = coerced  # type: ignore
                        # also ensure gather.inputs include tool ids
                        try:
                            for n in output.graph.nodes:
                                if getattr(n, "type", None) == "gather" and str(getattr(n, "id", "")) == gather_id:
                                    ins = list(getattr(n, "inputs", []) or [])
                                    for tid in proc_tools:
                                        if tid and tid not in ins:
                                            ins.append(tid)
                                    n.inputs = ins  # type: ignore
                        except Exception:
                            pass
                except Exception:
                    pass
                # Second pass: after edges are ensured, inject init_image_uri for image-conditioned flows
                # and only rewrite sequential->batch under scatter when an upload step exists (needs ${iter.asset_uri}).
                try:
                    # detect if any upload step exists
                    has_upload_step = False
                    try:
                        s_list_u = json.loads(steps_json)
                        if isinstance(s_list_u, list):
                            has_upload_step = any((isinstance(s, dict) and (s.get("component_type") or "").lower() == "upload") for s in s_list_u)
                    except Exception:
                        has_upload_step = False

                    scatter_ids = set()
                    for n in output.graph.nodes:
                        if getattr(n, "type", None) == "scatter":
                            sid = str(getattr(n, "id", ""))
                            if sid:
                                scatter_ids.add(sid)
                    from_map: Dict[str, List[str]] = {}
                    for e in output.graph.edges or []:
                        try:
                            fr = str(getattr(e, "from", ""))
                            to = str(getattr(e, "to", ""))
                        except Exception:
                            fr = str(e.get("from")) if isinstance(e, dict) else ""
                            to = str(e.get("to")) if isinstance(e, dict) else ""
                        if to:
                            from_map.setdefault(to, []).append(fr)
                    for n in output.graph.nodes:
                        if getattr(n, "type", None) != "tool":
                            continue
                        tool_name = str(getattr(n, "tool", ""))
                        if tool_name not in {"image.gen.text_to_image_batch", "image.gen.text_to_image_sequential"}:
                            continue
                        md = getattr(n, "metadata", {}) or {}
                        ui_sid = md.get("ui_step_id") if isinstance(md, dict) else None
                        incoming = from_map.get(str(getattr(n, "id", "")), []) or []
                        is_scattered = any(fid in scatter_ids for fid in incoming)
                        # Only rewrite sequential to batch when scatter is present AND we have uploads (need ${iter.asset_uri})
                        if has_upload_step and is_scattered and tool_name == "image.gen.text_to_image_sequential":
                            n.tool = "image.gen.text_to_image_batch"  # type: ignore
                        params = getattr(n, "params", {}) or {}
                        if not isinstance(params, dict):
                            params = {}
                        # Inject init_image_uri only for image-conditioned scatter flows
                        if has_upload_step and is_scattered:
                            items = params.get("items")
                            if isinstance(items, list) and items:
                                new_items = []
                                changed = False
                                for it in items:
                                    if isinstance(it, dict) and "init_image_uri" not in it:
                                        it = {**it, "init_image_uri": "${iter.asset_uri}"}
                                        changed = True
                                    new_items.append(it)
                                if changed:
                                    params["items"] = new_items
                            else:
                                params["items"] = [{
                                    "output_uri": f"static://processed/${{run.id}}/txt2img/{str(ui_sid or 'gen')}/1.png",
                                    "prompt": "${steps[" + (ui_sid or "<generate_step_id>") + "].prompt}",
                                    "init_image_uri": "${iter.asset_uri}",
                                }]
                            n.params = params  # type: ignore
                        else:
                            # Ensure items exist for txt2img without uploads (no ${iter.asset_uri})
                            items = params.get("items")
                            if not (isinstance(items, list) and items):
                                params["items"] = [{
                                    "output_uri": f"static://processed/${{run.id}}/txt2img/{str(ui_sid or 'gen')}/1.png",
                                    "prompt": "${steps[" + (ui_sid or "<generate_step_id>") + "].prompt}",
                                }]
                                n.params = params  # type: ignore
                except Exception:
                    pass

                # Third pass: If this is a pure text-to-image workflow (no upload), remove scatter nodes
                # and ensure gather wiring from txt2img tools directly.
                try:
                    has_upload_step = False
                    try:
                        s_list_rm = json.loads(steps_json)
                        if isinstance(s_list_rm, list):
                            has_upload_step = any((isinstance(s, dict) and (s.get("component_type") or "").lower() == "upload") for s in s_list_rm)
                    except Exception:
                        has_upload_step = False
                    if not has_upload_step:
                        # Remove scatter nodes entirely
                        scatter_ids = [str(getattr(n, "id", "")) for n in output.graph.nodes if getattr(n, "type", None) == "scatter"]
                        if scatter_ids:
                            # filter nodes
                            output.graph.nodes = [n for n in output.graph.nodes if getattr(n, "type", None) != "scatter"]  # type: ignore
                            # filter edges
                            edges = list(getattr(output.graph, "edges", []) or [])
                            preserved: List[Edge] = []
                            for e in edges:
                                try:
                                    fr = str(getattr(e, "from", ""))
                                    to = str(getattr(e, "to", ""))
                                except Exception:
                                    fr = str(e.get("from")) if isinstance(e, dict) else ""
                                    to = str(e.get("to")) if isinstance(e, dict) else ""
                                if fr in scatter_ids or to in scatter_ids:
                                    continue
                                if fr and to:
                                    preserved.append(Edge(from_=fr, to=to))
                            output.graph.edges = preserved  # type: ignore
                            # Ensure gather exists and connect txt2img tools to gather
                            gather_node = next((n for n in output.graph.nodes if getattr(n, "type", None) == "gather"), None)
                            if gather_node is None:
                                gid = "gather"
                                if any(str(getattr(n, "id", "")) == gid for n in output.graph.nodes):
                                    gid = "gather.auto"
                                output.graph.nodes.append({"id": gid, "type": "gather", "inputs": [], "reduce": "concat"})
                                gather_id = gid
                            else:
                                gather_id = str(getattr(gather_node, "id", "gather"))
                            # connect all txt2img tools
                            edges2 = list(getattr(output.graph, "edges", []) or [])
                            def _edge_exists(fr: str, to: str) -> bool:
                                for ee in edges2:
                                    try:
                                        if str(getattr(ee, "from", "")) == fr and str(getattr(ee, "to", "")) == to:
                                            return True
                                    except Exception:
                                        if isinstance(ee, dict) and str(ee.get("from")) == fr and str(ee.get("to")) == to:
                                            return True
                                return False
                            txt_tools = []
                            for n in output.graph.nodes:
                                if getattr(n, "type", None) == "tool" and str(getattr(n, "tool", "")) in {"image.gen.text_to_image_batch", "image.gen.text_to_image_sequential"}:
                                    txt_tools.append(str(getattr(n, "id", "")))
                            for tid in txt_tools:
                                if tid and not _edge_exists(tid, gather_id):
                                    edges2.append(Edge(from_=tid, to=gather_id))
                            # Coerce to Edge instances
                            coerced2: List[Edge] = []
                            for ee in edges2:
                                if isinstance(ee, Edge):
                                    coerced2.append(ee)
                                elif isinstance(ee, dict):
                                    fr = str(ee.get("from", ""))
                                    to = str(ee.get("to", ""))
                                    if fr and to:
                                        coerced2.append(Edge(from_=fr, to=to))
                                else:
                                    try:
                                        fr = str(getattr(ee, "from", ""))
                                        to = str(getattr(ee, "to", ""))
                                        if fr and to:
                                            coerced2.append(Edge(from_=fr, to=to))
                                    except Exception:
                                        pass
                            output.graph.edges = coerced2  # type: ignore
                            # ensure gather.inputs updated
                            try:
                                for n in output.graph.nodes:
                                    if getattr(n, "type", None) == "gather" and str(getattr(n, "id", "")) == gather_id:
                                        ins = list(getattr(n, "inputs", []) or [])
                                        for tid in txt_tools:
                                            if tid and tid not in ins:
                                                ins.append(tid)
                                        n.inputs = ins  # type: ignore
                            except Exception:
                                pass
                except Exception:
                    pass
                return output
            except Exception:
                return _fallback_plan_from_steps(steps, dataset_key=dataset_key)
        elif isinstance(output, PlanV2BuildFailed):
            # Try manual OpenRouter call before giving up
            manual = _manual_openrouter_plan(model=_resolve_model_name(model), user_prompt=user_prompt, system_prompt=PLAN_V2_SYSTEM_PROMPT)
            if manual is not None:
                return manual
            return output
        else:
            # Unexpected output; try manual
            manual = _manual_openrouter_plan(model=_resolve_model_name(model), user_prompt=user_prompt, system_prompt=PLAN_V2_SYSTEM_PROMPT)
            if manual is not None:
                return manual
            return PlanV2BuildFailed(reason=f"Unexpected output type: {type(output)}")
    except Exception:
        # pydanticAI failed; try manual OpenRouter call
        manual = _manual_openrouter_plan(model=_resolve_model_name(model), user_prompt=user_prompt, system_prompt=PLAN_V2_SYSTEM_PROMPT)
        if manual is not None:
            return manual
        # Final fallback to a deterministic minimal plan on any error
        try:
            return build_scatter_inpaint_plan(dataset_key=dataset_key)
        except Exception as e2:
            return PlanV2BuildFailed(reason=f"LLM planner error: {str(e2)}")


def _extract_json(text: str) -> Optional[Dict[str, Any]]:
    if not text:
        return None

    # Strip markdown fences if present
    t = text.strip()
    if t.startswith("```"):
        # remove first line and last fence
        lines = t.splitlines()
        # drop first fence line
        lines = lines[1:] if lines else lines
        # drop trailing fence if present
        if lines and lines[-1].strip().startswith("```"):
            lines = lines[:-1]
        t = "\n".join(lines)
    # Find outermost braces
    start = t.find("{")
    end = t.rfind("}")
    if start == -1 or end == -1 or end <= start:
        return None
    try:
        return json.loads(t[start : end + 1])
    except Exception:
        return None


async def build_plan_v2_from_steps(
    *,
    steps: List[Dict[str, Any]],
    dataset_key: str,
    deps: PlanV2PlannerDeps,
    previous_plan: Optional[Dict[str, Any]] = None,
    refinement_request: Optional[str] = None,
    model: Optional[str] = None,
) -> PlanV2 | PlanV2BuildFailed:
    """Build or refine a PlanV2 DAG from UI workflow steps.

    The LLM is instructed to preserve unaffected nodes/edges (stable IDs from steps) and
    only change nodes tied to structurally modified steps. Falls back to a deterministic
    scatter→inpaint→gather plan when needed.
    """
    _bootstrap_llm_env()

    # Pure text-to-image workflows (no upload step before the Generate step)
    # can be handled deterministically without invoking the LLM. This keeps
    # simple txt2img flows (like "two POVs of the same character") stable and
    # ensures sequential vs batch behavior is encoded explicitly in the plan.
    #
    # IMPORTANT: Only apply this shortcut when building a brand-new plan.
    # When refining an existing plan (previous_plan provided or refinement_request
    # present), always route through the LLM so that refinement-specific tools
    # like image.gen.blend_images_batch can be selected appropriately.
    try:
        if previous_plan is None and not (refinement_request or "").strip():
            if _has_pure_text_to_image_step(steps):
                logger.info("[plan_v2_llm] Detected pure text-to-image workflow; using deterministic plan_from_steps")
                return _build_pure_text_to_image_plan_from_steps(steps, dataset_key=dataset_key)
    except Exception:
        logger.warning("[plan_v2_llm] Pure text-to-image detection in build_plan_v2_from_steps failed; falling back to LLM planner")

    allowed_tools_list = "\n".join(f"- {t}" for t in (deps.allowed_tools or []))
    ds_summary = deps.dataset_summary or "(no dataset summary provided)"
    tool_catalog_json = json.dumps(deps.tool_catalog or [], ensure_ascii=False, separators=(",", ":"))
    steps_compact = _compact_steps_for_planner(steps)
    steps_json = json.dumps(steps_compact, ensure_ascii=False, separators=(",", ":"))
    prev_json = json.dumps(previous_plan, ensure_ascii=False, separators=(",", ":")) if previous_plan else "(none)"
    refine_text = (refinement_request or "").strip()

    user_prompt = f"""
Workflow Steps (JSON array):
{steps_json}

Previous PlanV2 (JSON) for refinement (use to preserve unaffected nodes/edges):
{prev_json}

Refinement instructions (optional free-form text from user):
{refine_text}

Dataset key to iterate over: {dataset_key}

Dataset summary (optional):
{ds_summary}

Whitelisted tools:
{allowed_tools_list}

Tool catalog (JSON):
{tool_catalog_json}

Instructions:
- Map step IDs to stable node IDs (node.<step_id>[.<suffix>]).
- Preserve nodes/edges for unchanged steps; update only the nodes that correspond to changed steps.
- Use the allowlisted tools only and prefer the canonical background-removal template when applicable.
- Use runtime resolvers for run context values and dataset iteration.
- When refinement instructions are present, add/modify nodes AFTER the referenced steps as needed (e.g., "use the extracted subjects on step 7 to create a composite image").
- When a UI step changes type (e.g., download -> editing step), update the corresponding node(s) to consume artifacts from previous nodes and produce new outputs accordingly.
- You may insert additional tool nodes between existing nodes to route artifacts appropriately; keep IDs stable for unaffected nodes.

Please produce a valid PlanV2 JSON using the schema and rules from the system prompt.
    """

    # Try pydanticAI first
    try:
        agent = Agent[PlanV2PlannerDeps, PlanV2 | PlanV2BuildFailed](
            model=_build_model_param(model),
            output_type=PlanV2 | PlanV2BuildFailed,  # type: ignore
            system_prompt=PLAN_V2_FROM_STEPS_SYSTEM_PROMPT,
        )
    except Exception:
        manual = _manual_openrouter_plan(
            model=_resolve_model_name(model), user_prompt=user_prompt, system_prompt=PLAN_V2_FROM_STEPS_SYSTEM_PROMPT
        )
        if manual is not None:
            return manual
        try:
            return _fallback_plan_from_steps(steps, dataset_key=dataset_key)
        except Exception as e2:
            return PlanV2BuildFailed(reason=f"LLM planner error: {str(e2)}")

    try:
        result = await agent.run(user_prompt, deps=deps)
        output = result.output
        if isinstance(output, PlanV2):
            try:
                if not output.graph.nodes or not output.graph.edges:
                    raise ValueError("empty graph")
                # If the planner returned the bare scatter→inpaint→gather
                # template for a workflow that clearly looks like pure
                # text-to-image, override it with a deterministic T2I plan.
                try:
                    if _has_pure_text_to_image_step(steps) and _looks_like_scatter_inpaint_fallback(output):
                        logger.info("[plan_v2_llm] Replacing generic scatter→inpaint fallback with pure text-to-image plan_from_steps")
                        return _build_pure_text_to_image_plan_from_steps(steps, dataset_key=dataset_key)
                except Exception:
                    pass
                # Post-process to ensure ui_step_id metadata is present when derivable.
                try:
                    # Build fast lookup of step ids
                    step_ids = []
                    try:
                        s_list = json.loads(steps_json)
                        if isinstance(s_list, list):
                            step_ids = [str(s.get("id")) for s in s_list if isinstance(s, dict) and s.get("id")]
                    except Exception:
                        step_ids = []
                    for n in output.graph.nodes:
                        try:
                            md = getattr(n, "metadata", {}) or {}
                            if not isinstance(md, dict):
                                md = {}
                            # Export nodes: mirror to_step_id into metadata.ui_step_id
                            if getattr(n, "type", None) == "export":
                                params = getattr(n, "params", {}) or {}
                                tsi = params.get("to_step_id") or params.get("target_step_id")
                                if isinstance(tsi, str) and tsi:
                                    md.setdefault("ui_step_id", tsi)
                            # Infer from node id pattern when missing
                            if "ui_step_id" not in md and step_ids:
                                nid = str(getattr(n, "id", ""))
                                # find first step id contained in node id
                                for sid in step_ids:
                                    if sid and sid in nid:
                                        md["ui_step_id"] = sid
                                        break
                            n.metadata = md
                        except Exception:
                            pass
                except Exception:
                    pass
                # Propagate export.to_step_id to upstream tool node metadata when resolvable
                try:
                    # Build set of button_action step ids to prefer mapping to actionable UI steps (not download)
                    button_action_ids = set()
                    try:
                        s_list_btn = json.loads(steps_json)
                        if isinstance(s_list_btn, list):
                            for s in s_list_btn:
                                if isinstance(s, dict) and s.get("id") and (s.get("component_type") or "").lower() == "button_action":
                                    button_action_ids.add(str(s.get("id")))
                    except Exception:
                        button_action_ids = set()

                    # Collect mappings from export nodes to their source node ids
                    mappings: List[tuple[str, str]] = []
                    for ex in output.graph.nodes:
                        try:
                            if getattr(ex, "type", None) != "export":
                                continue
                            params = getattr(ex, "params", {}) or {}
                            tsi = params.get("to_step_id") or params.get("target_step_id")
                            if not isinstance(tsi, str) or not tsi:
                                continue
                            artifacts = str(params.get("artifacts") or "")
                            src_id: Optional[str] = None
                            idx = artifacts.find("from='")
                            if idx != -1:
                                start = idx + 6
                                end = artifacts.find("'", start)
                                if end != -1:
                                    src_id = artifacts[start:end]
                            if not src_id:
                                idx = artifacts.find('from="')
                                if idx != -1:
                                    start = idx + 6
                                    end = artifacts.find('"', start)
                                    if end != -1:
                                        src_id = artifacts[start:end]
                            if not src_id:
                                key = "select.artifacts("
                                idx = artifacts.find(key)
                                if idx != -1:
                                    start = idx + len(key)
                                    end = artifacts.find(")", start)
                                    if end != -1:
                                        cand = artifacts[start:end].strip()
                                        if cand and not cand.startswith("from="):
                                            src_id = cand
                            if src_id:
                                mappings.append((src_id, tsi))
                        except Exception:
                            pass

                    # Apply mappings to tool nodes, preferring button_action step ids
                    for src_id, tsi in mappings:
                        try:
                            for m in output.graph.nodes:
                                if str(getattr(m, "id", "")) != src_id:
                                    continue
                                if getattr(m, "type", None) != "tool":
                                    continue
                                md2 = getattr(m, "metadata", {}) or {}
                                if not isinstance(md2, dict):
                                    md2 = {}
                                if tsi in button_action_ids:
                                    md2["ui_step_id"] = tsi
                                else:
                                    md2.setdefault("ui_step_id", tsi)
                                m.metadata = md2
                                break
                        except Exception:
                            pass
                except Exception:
                    pass
                # Enforce correct tool for Upscale nodes based on UI step id/title
                try:
                    # Build map from step id to title for detection
                    step_titles = {}
                    try:
                        s_list2 = json.loads(steps_json)
                        if isinstance(s_list2, list):
                            for s in s_list2:
                                if isinstance(s, dict) and s.get("id"):
                                    step_titles[str(s["id"])]= (s.get("title") or "")
                    except Exception:
                        step_titles = {}
                    for n in output.graph.nodes:
                        try:
                            if getattr(n, "type", None) != "tool":
                                continue
                            tool_name = str(getattr(n, "tool", ""))
                            md = getattr(n, "metadata", {}) or {}
                            ui_sid = md.get("ui_step_id") if isinstance(md, dict) else None
                            title = step_titles.get(str(ui_sid), "")
                            is_upscale = False
                            nid = str(getattr(n, "id", "")).lower()
                            if "upscale" in nid:
                                is_upscale = True
                            if isinstance(title, str) and "upscale" in title.lower():
                                is_upscale = True
                            if isinstance(ui_sid, str) and "upscale" in ui_sid.lower():
                                is_upscale = True
                            if is_upscale and tool_name.endswith("inpaint_batch"):
                                n.tool = "image.gen.upscale_batch"  # type: ignore
                                params = getattr(n, "params", {}) or {}
                                if isinstance(params, dict):
                                    for k in ["prompt", "prompt_per_image"]:
                                        if k in params:
                                            try:
                                                del params[k]
                                            except Exception:
                                                pass
                                    if "provider_id" not in params:
                                        params["provider_id"] = "${steps[" + (ui_sid or "<upscale_step_id>") + "].provider_id}"
                                    if "model_id" not in params:
                                        params["model_id"] = "${steps[" + (ui_sid or "<upscale_step_id>") + "].model_id}"
                                    n.params = params  # type: ignore
                        except Exception:
                            pass
                except Exception:
                    pass
                # Correct text-to-image steps incorrectly mapped to inpaint_batch (CRITICAL FIX)
                try:
                    # Detect text-to-image steps directly from provided 'steps' (not the compact JSON).
                    # We distinguish:
                    # 1. Pure text-to-image (no upload before the step)
                    # 2. Image-conditioned text-to-image (an upload step precedes the Generate step)
                    # 3. For each, determine if it should use batch (independent) or sequential (dependent) based on user intent
                    text_to_image_no_upload: set[str] = set()
                    text_to_image_with_upload: set[str] = set()
                    text_to_image_sequential_needed: set[str] = set()  # Track which steps need sequential
                    has_upload_step = False
                    
                    # Extract refinement_request for dependency detection
                    request_for_detection = refinement_request or ""
                    
                    try:
                        if isinstance(steps, list):
                            uploads_seen = False
                            for i, s in enumerate(steps):
                                if not isinstance(s, dict):
                                    continue
                                comp = (s.get("component_type") or "").lower()
                                if comp == "upload":
                                    uploads_seen = True
                                    has_upload_step = True
                                    continue
                                if comp != "button_action":
                                    continue
                                # Extract required parameter keys from full step or compact form
                                param_keys = set(s.get("required_parameter_keys") or [])
                                if not param_keys:
                                    req_params = s.get("required_parameters") or []
                                    for p in req_params:
                                        if isinstance(p, dict) and p.get("key"):
                                            param_keys.add(str(p["key"]))
                                title = (s.get("title") or "").lower()
                                desc = (s.get("description") or "").lower()
                                # Heuristic: text-to-image style generate step (not Fill/Replace Background)
                                is_generate = (
                                    "generate" in title
                                    or "text to image" in title
                                    or "txt2img" in title
                                    or "generate" in desc
                                    or "text to image" in desc
                                    or "txt2img" in desc
                                )
                                is_fill_like = any(k in title or k in desc for k in [
                                    "fill",
                                    "replace background",
                                    "change background",
                                    "background fill",
                                    "inpaint",
                                ])
                                if {"provider_id", "model_id", "prompt"}.issubset(param_keys) and is_generate and not is_fill_like:
                                    sid = str(s.get("id") or "")
                                    if sid:
                                        if uploads_seen:
                                            text_to_image_with_upload.add(sid)
                                        else:
                                            text_to_image_no_upload.add(sid)
                                        
                                        # Detect if this step needs sequential (dependency) vs batch (independent)
                                        needs_sequential = _detect_dependency_pattern(request_for_detection, title, desc)
                                        if needs_sequential:
                                            text_to_image_sequential_needed.add(sid)
                                            logger.info("[plan_v2_llm] Detected dependency pattern for step %s, will use sequential", sid)
                    except Exception:
                        pass

                    # If we found text-to-image steps, rewrite inpaint nodes for those steps
                    if text_to_image_no_upload or text_to_image_with_upload:
                        for n in output.graph.nodes:
                            try:
                                if getattr(n, "type", None) != "tool":
                                    continue
                                tool_name = str(getattr(n, "tool", ""))
                                if tool_name != "image.gen.inpaint_batch":
                                    continue
                                md = getattr(n, "metadata", {}) or {}
                                ui_sid = md.get("ui_step_id") if isinstance(md, dict) else None
                                
                                # Pure text-to-image (no upload before step)
                                if ui_sid in text_to_image_no_upload:
                                    # Decide: batch (independent) or sequential (dependent)
                                    if ui_sid in text_to_image_sequential_needed:
                                        # DEPENDENT: Use sequential with init_from_prev
                                        n.tool = "image.gen.text_to_image_sequential"  # type: ignore
                                        params = getattr(n, "params", {}) or {}
                                        if isinstance(params, dict):
                                            items = params.get("items") or []
                                            if isinstance(items, list):
                                                new_items = []
                                                for idx, it in enumerate(items):
                                                    if isinstance(it, dict):
                                                        new_it = {**it}
                                                        new_it.pop("mask_uris", None)
                                                        new_it.pop("image_uri", None)
                                                        new_it["output_uri"] = f"static://processed/${{run.id}}/${{uuid()}}/generated_{idx}.png"
                                                        if idx > 0:
                                                            new_it["init_from_prev"] = True
                                                        new_items.append(new_it)
                                                params["items"] = new_items
                                            n.params = params  # type: ignore
                                        logger.info("[plan_v2_llm] Corrected inpaint_batch -> text_to_image_sequential (dependent) for step %s", ui_sid)
                                    else:
                                        # INDEPENDENT: Use batch without init
                                        n.tool = "image.gen.text_to_image_batch"  # type: ignore
                                        params = getattr(n, "params", {}) or {}
                                        if isinstance(params, dict):
                                            items = params.get("items") or []
                                            if isinstance(items, list):
                                                new_items = []
                                                for idx, it in enumerate(items):
                                                    if isinstance(it, dict):
                                                        new_it = {**it}
                                                        new_it.pop("mask_uris", None)
                                                        new_it.pop("image_uri", None)
                                                        new_it.pop("init_from_prev", None)
                                                        new_it.pop("init_from_index", None)
                                                        new_it["output_uri"] = f"static://processed/${{run.id}}/${{uuid()}}/generated_{idx}.png"
                                                        new_items.append(new_it)
                                                params["items"] = new_items
                                            n.params = params  # type: ignore
                                        logger.info("[plan_v2_llm] Corrected inpaint_batch -> text_to_image_batch (independent) for step %s", ui_sid)
                                
                                # Image-conditioned text-to-image (upload before step)
                                elif ui_sid in text_to_image_with_upload:
                                    # Decide: batch (independent per-upload) or sequential (variations of single upload)
                                    if ui_sid in text_to_image_sequential_needed:
                                        # VARIATIONS: Use sequential with first item using init_image_uri, rest using init_from_prev
                                        n.tool = "image.gen.text_to_image_sequential"  # type: ignore
                                        params = getattr(n, "params", {}) or {}
                                        if isinstance(params, dict):
                                            items = params.get("items") or []
                                            if isinstance(items, list):
                                                new_items = []
                                                for idx, it in enumerate(items):
                                                    if isinstance(it, dict):
                                                        new_it = {**it}
                                                        new_it.pop("mask_uris", None)
                                                        if idx == 0:
                                                            # First item: use uploaded image
                                                            img = new_it.pop("image_uri", None)
                                                            if img is not None and "init_image_uri" not in new_it:
                                                                new_it["init_image_uri"] = img
                                                        else:
                                                            # Subsequent items: use previous output
                                                            new_it.pop("image_uri", None)
                                                            new_it["init_from_prev"] = True
                                                        new_it["output_uri"] = f"static://processed/${{run.id}}/${{uuid()}}/var_{idx}.png"
                                                        new_items.append(new_it)
                                                params["items"] = new_items
                                            n.params = params  # type: ignore
                                        logger.info("[plan_v2_llm] Corrected inpaint_batch -> text_to_image_sequential (variations) for step %s", ui_sid)
                                    else:
                                        # INDEPENDENT PER-UPLOAD: Use batch with init_image_uri (keeps scatter)
                                        n.tool = "image.gen.text_to_image_batch"  # type: ignore
                                        params = getattr(n, "params", {}) or {}
                                        if isinstance(params, dict):
                                            items = params.get("items") or []
                                            if isinstance(items, list):
                                                new_items = []
                                                for it in items:
                                                    if isinstance(it, dict):
                                                        new_it = {**it}
                                                        # Move image_uri -> init_image_uri for image-conditioned generation
                                                        img = new_it.pop("image_uri", None)
                                                        if img is not None and "init_image_uri" not in new_it:
                                                            new_it["init_image_uri"] = img
                                                        # Drop mask_uris for pure text2img usage
                                                        new_it.pop("mask_uris", None)
                                                        new_items.append(new_it)
                                                if new_items:
                                                    params["items"] = new_items
                                            n.params = params  # type: ignore
                                        logger.info("[plan_v2_llm] Corrected inpaint_batch -> text_to_image_batch (image-conditioned, independent) for step %s", ui_sid)
                            except Exception as e:
                                logger.warning("[plan_v2_llm] Failed to correct text-to-image node: %s", e)

                        # Fallback: If no scatter exists and inpaint has no valid image_uri, treat as text-to-image and rewrite
                        try:
                            any_scatter = any(getattr(x, "type", None) == "scatter" for x in output.graph.nodes)
                        except Exception:
                            any_scatter = False
                        if not any_scatter:
                            for n2 in output.graph.nodes:
                                try:
                                    if getattr(n2, "type", None) != "tool":
                                        continue
                                    if str(getattr(n2, "tool", "")) != "image.gen.inpaint_batch":
                                        continue
                                    p2 = getattr(n2, "params", {}) or {}
                                    items2 = p2.get("items") or []
                                    has_valid_input = False
                                    if isinstance(items2, list):
                                        for it in items2:
                                            if isinstance(it, dict) and str(it.get("image_uri") or "").strip():
                                                has_valid_input = True
                                                break
                                    if not has_valid_input:
                                        # Check if this node's step needs sequential (dependent) or batch (independent)
                                        md2 = getattr(n2, "metadata", {}) or {}
                                        ui_sid2 = md2.get("ui_step_id") if isinstance(md2, dict) else None
                                        use_sequential = ui_sid2 in text_to_image_sequential_needed if ui_sid2 else True  # default to sequential for safety
                                        
                                        if use_sequential:
                                            # DEPENDENT: Use sequential with init_from_prev
                                            n2.tool = "image.gen.text_to_image_sequential"  # type: ignore
                                            new_items2 = []
                                            for idx, it in enumerate(items2 if isinstance(items2, list) else []):
                                                if isinstance(it, dict):
                                                    ni = {k: v for k, v in it.items() if k not in {"mask_uris", "image_uri"}}
                                                    ni["output_uri"] = f"static://processed/${{run.id}}/${{uuid()}}/generated_{idx}.png"
                                                    if idx > 0:
                                                        ni["init_from_prev"] = True
                                                    new_items2.append(ni)
                                            if not new_items2:
                                                new_items2 = [{"output_uri": "static://processed/${run.id}/${uuid()}/generated.png"}]
                                            p2["items"] = new_items2
                                            n2.params = p2  # type: ignore
                                            logger.info("[plan_v2_llm] Rewrote inpaint_batch without inputs -> text_to_image_sequential (dependent)")
                                        else:
                                            # INDEPENDENT: Use batch without init
                                            n2.tool = "image.gen.text_to_image_batch"  # type: ignore
                                            new_items2 = []
                                            for idx, it in enumerate(items2 if isinstance(items2, list) else []):
                                                if isinstance(it, dict):
                                                    ni = {k: v for k, v in it.items() if k not in {"mask_uris", "image_uri", "init_from_prev", "init_from_index"}}
                                                    ni["output_uri"] = f"static://processed/${{run.id}}/${{uuid()}}/generated_{idx}.png"
                                                    new_items2.append(ni)
                                            if not new_items2:
                                                new_items2 = [{"output_uri": "static://processed/${run.id}/${uuid()}/generated.png"}]
                                            p2["items"] = new_items2
                                            n2.params = p2  # type: ignore
                                            logger.info("[plan_v2_llm] Rewrote inpaint_batch without inputs -> text_to_image_batch (independent)")
                                except Exception:
                                    pass

                        # Remove scatter and gather nodes only for pure text-to-image workflows (no upload step at all)
                        if text_to_image_no_upload and not has_upload_step:
                            scatter_ids = [str(getattr(n, "id", "")) for n in output.graph.nodes if getattr(n, "type", None) == "scatter"]
                            if scatter_ids:
                                output.graph.nodes = [n for n in output.graph.nodes if getattr(n, "type", None) not in {"scatter", "gather"}]  # type: ignore
                                # Remove edges involving scatter/gather
                                edges = list(getattr(output.graph, "edges", []) or [])
                                preserved: List[Edge] = []
                                for e in edges:
                                    try:
                                        fr = str(getattr(e, "from", ""))
                                        to = str(getattr(e, "to", ""))
                                    except Exception:
                                        fr = str(e.get("from")) if isinstance(e, dict) else ""
                                        to = str(e.get("to")) if isinstance(e, dict) else ""
                                    if fr not in scatter_ids and to not in scatter_ids and fr != "gather" and to != "gather":
                                        if isinstance(e, Edge):
                                            preserved.append(e)
                                        elif isinstance(e, dict):
                                            preserved.append(Edge(from_=fr, to=to))
                                output.graph.edges = preserved  # type: ignore
                                logger.info("[plan_v2_llm] Removed scatter/gather nodes for pure text-to-image workflow")
                        # Additional guard: for pure text-to-image workflows with no upload
                        # step at all, the final PlanV2 MUST NOT depend on ${iter.*}
                        # placeholders (which require a dataset/scatter). If any
                        # text-to-image tool node still references ${iter.*} inside
                        # its params (e.g., init_image_uri = "${iter.asset_uri}"),
                        # treat the LLM graph as invalid for this case and rebuild
                        # it using the deterministic pure text-to-image plan that
                        # encodes sequential dependencies between steps.
                        if text_to_image_no_upload and not has_upload_step:
                            dangerous_iter = False
                            try:
                                for n in output.graph.nodes:
                                    if getattr(n, "type", None) != "tool":
                                        continue
                                    tool_name = str(getattr(n, "tool", ""))
                                    if tool_name not in {"image.gen.text_to_image_batch", "image.gen.text_to_image_sequential"}:
                                        continue
                                    params = getattr(n, "params", {}) or {}
                                    if not isinstance(params, dict):
                                        continue
                                    # DFS over params to find any string containing "${iter."
                                    stack: List[Any] = [params]
                                    while stack and not dangerous_iter:
                                        cur = stack.pop()
                                        if isinstance(cur, dict):
                                            for v in cur.values():
                                                if isinstance(v, (dict, list)):
                                                    stack.append(v)
                                                elif isinstance(v, str) and "${iter." in v:
                                                    dangerous_iter = True
                                                    break
                                        elif isinstance(cur, list):
                                            for v in cur:
                                                if isinstance(v, (dict, list)):
                                                    stack.append(v)
                                                elif isinstance(v, str) and "${iter." in v:
                                                    dangerous_iter = True
                                                    break
                                    if dangerous_iter:
                                        break
                            except Exception:
                                dangerous_iter = False
                            if dangerous_iter:
                                logger.info(
                                    "[plan_v2_llm] Pure text-to-image workflow with iter.* placeholders detected; rebuilding with deterministic pure T2I plan_from_steps",
                                )
                                return _build_pure_text_to_image_plan_from_steps(steps, dataset_key=dataset_key)
                except Exception as e:
                    logger.warning("[plan_v2_llm] Text-to-image correction pass failed: %s", e)
                # Ensure cutout tools keep_selection follows run context
                try:
                    for n in output.graph.nodes:
                        try:
                            if getattr(n, "type", None) != "tool":
                                continue
                            tool_name = str(getattr(n, "tool", ""))
                            if tool_name in {"vision.apply_cutouts_with_masks", "vision.apply_cutouts_with_masks_batch"}:
                                params = getattr(n, "params", {}) or {}
                                if isinstance(params, dict) and "keep_selection" not in params:
                                    params["keep_selection"] = "${run.keep_selection}"
                                    n.params = params  # type: ignore
                        except Exception:
                            pass
                except Exception:
                    pass
                try:
                    scatter_ids = set()
                    try:
                        for n in output.graph.nodes:
                            if getattr(n, "type", None) == "scatter":
                                nid = str(getattr(n, "id", ""))
                                if nid:
                                    scatter_ids.add(nid)
                    except Exception:
                        pass
                    from_map: Dict[str, List[str]] = {}
                    try:
                        for e in output.graph.edges or []:
                            try:
                                fr = str(getattr(e, "from", ""))
                                to = str(getattr(e, "to", ""))
                            except Exception:
                                fr = str(e.get("from")) if isinstance(e, dict) else ""
                                to = str(e.get("to")) if isinstance(e, dict) else ""
                            if to:
                                from_map.setdefault(to, []).append(fr)
                    except Exception:
                        pass
                    for n in output.graph.nodes:
                        try:
                            if getattr(n, "type", None) != "tool":
                                continue
                            if str(getattr(n, "tool", "")) != "image.gen.text_to_image_batch":
                                continue
                            md = getattr(n, "metadata", {}) or {}
                            ui_sid = md.get("ui_step_id") if isinstance(md, dict) else None
                            incoming = from_map.get(str(getattr(n, "id", "")), []) or []
                            is_scattered = any(fid in scatter_ids for fid in incoming)
                            if not is_scattered:
                                continue
                            params = getattr(n, "params", {}) or {}
                            if not isinstance(params, dict):
                                params = {}
                            items = params.get("items")
                            if isinstance(items, list) and items:
                                new_items = []
                                changed = False
                                for it in items:
                                    if isinstance(it, dict) and "init_image_uri" not in it:
                                        it = {**it, "init_image_uri": "${iter.asset_uri}"}
                                        changed = True
                                    new_items.append(it)
                                if changed:
                                    params["items"] = new_items
                            else:
                                params["items"] = [{
                                    "output_uri": "static://processed/${run.id}/${iter.media_id}/generated.png",
                                    "prompt": "${steps[" + (ui_sid or "<generate_step_id>") + "].prompt}",
                                    "init_image_uri": "${iter.asset_uri}",
                                }]
                            n.params = params  # type: ignore
                        except Exception:
                            pass
                except Exception:
                    pass
                # Ensure minimal edges and gather when missing so scatter->tool->gather works and ${iter.asset_uri} is valid
                try:
                    scatters = [str(getattr(n, "id", "")) for n in output.graph.nodes if getattr(n, "type", None) == "scatter"]
                    if scatters:
                        scatter_id = scatters[0]
                        proc_tools = []
                        for n in output.graph.nodes:
                            if getattr(n, "type", None) != "tool":
                                continue
                            tname = str(getattr(n, "tool", ""))
                            if tname in {"image.gen.inpaint_batch","vision.apply_cutouts_with_masks","vision.apply_cutouts_with_masks_batch","image.gen.upscale_batch","image.gen.text_to_image_batch","image.gen.text_to_image_sequential"}:
                                proc_tools.append(str(getattr(n, "id", "")))
                        gather_node = next((n for n in output.graph.nodes if getattr(n, "type", None) == "gather"), None)
                        if gather_node is None:
                            gid = "gather"
                            if any(str(getattr(n, "id", "")) == gid for n in output.graph.nodes):
                                gid = "gather.auto"
                            output.graph.nodes.append({"id": gid, "type": "gather", "inputs": [], "reduce": "concat"})
                            gather_id = gid
                        else:
                            gather_id = str(getattr(gather_node, "id", "gather"))
                        edges = list(getattr(output.graph, "edges", []) or [])
                        def _edge_exists(fr: str, to: str) -> bool:
                            for e in edges:
                                try:
                                    if str(getattr(e, "from", "")) == fr and str(getattr(e, "to", "")) == to:
                                        return True
                                except Exception:
                                    if isinstance(e, dict) and str(e.get("from")) == fr and str(e.get("to")) == to:
                                        return True
                            return False
                        for tid in proc_tools:
                            if tid and scatter_id and not _edge_exists(scatter_id, tid):
                                edges.append(Edge(from_=scatter_id, to=tid))
                            if tid and gather_id and not _edge_exists(tid, gather_id):
                                edges.append(Edge(from_=tid, to=gather_id))
                        # Coerce any lingering dict edges to Edge instances for Pydantic
                        coerced: List[Edge] = []
                        for e in edges:
                            if isinstance(e, Edge):
                                coerced.append(e)
                            elif isinstance(e, dict):
                                try:
                                    fr = str(e.get("from", ""))
                                    to = str(e.get("to", ""))
                                    if fr and to:
                                        coerced.append(Edge(from_=fr, to=to))
                                except Exception:
                                    pass
                            else:
                                try:
                                    fr = str(getattr(e, "from", ""))
                                    to = str(getattr(e, "to", ""))
                                    if fr and to:
                                        coerced.append(Edge(from_=fr, to=to))
                                except Exception:
                                    pass
                        output.graph.edges = coerced  # type: ignore
                        try:
                            for n in output.graph.nodes:
                                if getattr(n, "type", None) == "gather" and str(getattr(n, "id", "")) == gather_id:
                                    ins = list(getattr(n, "inputs", []) or [])
                                    for tid in proc_tools:
                                        if tid and tid not in ins:
                                            ins.append(tid)
                                    n.inputs = ins  # type: ignore
                        except Exception:
                            pass
                except Exception:
                    pass
                # Second pass: after edges are ensured, inject init_image_uri and rewrite sequential under scatter
                try:
                    scatter_ids = set()
                    for n in output.graph.nodes:
                        if getattr(n, "type", None) == "scatter":
                            sid = str(getattr(n, "id", ""))
                            if sid:
                                scatter_ids.add(sid)
                    from_map: Dict[str, List[str]] = {}
                    for e in output.graph.edges or []:
                        try:
                            fr = str(getattr(e, "from", ""))
                            to = str(getattr(e, "to", ""))
                        except Exception:
                            fr = str(e.get("from")) if isinstance(e, dict) else ""
                            to = str(e.get("to")) if isinstance(e, dict) else ""
                        if to:
                            from_map.setdefault(to, []).append(fr)
                    for n in output.graph.nodes:
                        if getattr(n, "type", None) != "tool":
                            continue
                        tool_name = str(getattr(n, "tool", ""))
                        if tool_name not in {"image.gen.text_to_image_batch", "image.gen.text_to_image_sequential"}:
                            continue
                        md = getattr(n, "metadata", {}) or {}
                        ui_sid = md.get("ui_step_id") if isinstance(md, dict) else None
                        incoming = from_map.get(str(getattr(n, "id", "")), []) or []
                        is_scattered = any(fid in scatter_ids for fid in incoming)
                        if is_scattered and tool_name == "image.gen.text_to_image_sequential":
                            n.tool = "image.gen.text_to_image_batch"  # type: ignore
                        params = getattr(n, "params", {}) or {}
                        if not isinstance(params, dict):
                            params = {}
                        items = params.get("items")
                        if isinstance(items, list) and items:
                            new_items = []
                            changed = False
                            for it in items:
                                if isinstance(it, dict) and "init_image_uri" not in it:
                                    it = {**it, "init_image_uri": "${iter.asset_uri}"}
                                    changed = True
                                new_items.append(it)
                            if changed:
                                params["items"] = new_items
                        else:
                            params["items"] = [{
                                "output_uri": "static://processed/${run.id}/${iter.media_id}/generated.png",
                                "prompt": "${steps[" + (ui_sid or "<generate_step_id>") + "].prompt}",
                                "init_image_uri": "${iter.asset_uri}",
                            }]
                        n.params = params  # type: ignore
                except Exception:
                    pass
                
                # Post-process: Ensure export nodes exist for all processing nodes
                # This guards against LLM forgetting to add export nodes
                try:
                    from shared.models.plan_v2 import Node, Edge
                    
                    # Parse steps to find button_action and download steps
                    button_actions = {}  # step_id -> step
                    download_step_id = None
                    try:
                        s_list = json.loads(steps_json)
                        if isinstance(s_list, list):
                            for s in s_list:
                                if not isinstance(s, dict) or not s.get("id"):
                                    continue
                                comp = (s.get("component_type") or "").lower()
                                title = (s.get("title") or "").lower()
                                if comp == "button_action":
                                    button_actions[str(s["id"])] = s
                                elif comp == "download" or "download" in title:
                                    download_step_id = str(s["id"])
                    except Exception:
                        pass
                    
                    # Find all tool nodes and check if they have exports
                    tool_nodes_needing_export = []
                    existing_exports = set()  # set of node_ids that already have exports
                    
                    for n in output.graph.nodes:
                        if getattr(n, "type", None) == "export":
                            # Track which nodes already have exports
                            params = getattr(n, "params", {}) or {}
                            artifacts_str = str(params.get("artifacts", ""))
                            # Extract node id from artifacts resolver like ${select.artifacts(node_id)}
                            import re
                            matches = re.findall(r'from=[\'"]?([^\'")\s]+)', artifacts_str)
                            if not matches:
                                matches = re.findall(r'select\.artifacts\(([^\)]+)\)', artifacts_str)
                            for m in matches:
                                existing_exports.add(m.strip())
                        elif getattr(n, "type", None) == "tool":
                            tool_name = str(getattr(n, "tool", ""))
                            # Check if this is a processing tool (inpaint, cutout, upscale, text-to-image)
                            if tool_name in {
                                "image.gen.inpaint_batch",
                                "vision.apply_cutouts_with_masks",
                                "vision.apply_cutouts_with_masks_batch",
                                "image.gen.upscale_batch",
                                "image.gen.text_to_image_batch",
                                "image.gen.text_to_image_sequential",
                            }:
                                nid = str(getattr(n, "id", ""))
                                md = getattr(n, "metadata", {}) or {}
                                ui_sid = md.get("ui_step_id") if isinstance(md, dict) else None
                                tool_nodes_needing_export.append((nid, ui_sid, tool_name))
                    
                    # Add missing export nodes
                    new_nodes = []
                    new_edges = []
                    added_count = 0
                    
                    for node_id, ui_step_id, tool_name in tool_nodes_needing_export:
                        if node_id in existing_exports:
                            continue  # Already has export
                        
                        # Find the target step for this tool node
                        target_step_id = None
                        if ui_step_id and ui_step_id in button_actions:
                            target_step_id = ui_step_id
                        elif ui_step_id:
                            # Try to match by id pattern
                            for ba_id in button_actions:
                                if ba_id in node_id or ba_id in str(ui_step_id):
                                    target_step_id = ba_id
                                    break
                        
                        if target_step_id:
                            # Create export to button_action step
                            export_id = f"export.{target_step_id}.auto"
                            new_nodes.append({
                                "id": export_id,
                                "type": "export",
                                "params": {
                                    "artifacts": f"${{select.artifacts(from='{node_id}')}}",
                                    "to_step_id": target_step_id
                                },
                                "metadata": {"ui_step_id": target_step_id, "auto_generated": True}
                            })
                            # Add edge from gather (or node if no gather) to export
                            gather_id = None
                            for n in output.graph.nodes:
                                if getattr(n, "type", None) == "gather":
                                    gather_inputs = getattr(n, "inputs", []) or []
                                    if node_id in gather_inputs:
                                        gather_id = str(getattr(n, "id", ""))
                                        break
                            source_id = gather_id if gather_id else node_id
                            new_edges.append(Edge(from_=source_id, to=export_id))
                            added_count += 1
                            existing_exports.add(node_id)
                    
                    # Always add export to download step if present and not already exported
                    if download_step_id and added_count > 0:
                        # Find the last export node added (chain them)
                        last_export_id = new_nodes[-1]["id"] if new_nodes else None
                        if last_export_id:
                            dl_export_id = f"export.{download_step_id}.auto"
                            # Gather all tool node outputs
                            all_tool_ids = [nid for nid, _, _ in tool_nodes_needing_export]
                            artifacts_expr = " ".join([f"${{select.artifacts(from='{nid}')}}" for nid in all_tool_ids])
                            new_nodes.append({
                                "id": dl_export_id,
                                "type": "export",
                                "params": {
                                    "artifacts": artifacts_expr.strip(),
                                    "to_step_id": download_step_id
                                },
                                "metadata": {"ui_step_id": download_step_id, "auto_generated": True}
                            })
                            new_edges.append(Edge(from_=last_export_id, to=dl_export_id))
                    
                    # Append new nodes and edges if any were created
                    if new_nodes:
                        try:
                            output.graph.nodes.extend(new_nodes)  # type: ignore
                            # Merge and coerce edges to Edge instances
                            current_edges = list(getattr(output.graph, "edges", []) or [])
                            merged_edges = current_edges + new_edges
                            coerced_edges: List[Edge] = []
                            for ee in merged_edges:
                                if isinstance(ee, Edge):
                                    coerced_edges.append(ee)
                                elif isinstance(ee, dict):
                                    try:
                                        fr = str(ee.get("from", ""))
                                        to = str(ee.get("to", ""))
                                        if fr and to:
                                            coerced_edges.append(Edge(from_=fr, to=to))
                                    except Exception:
                                        pass
                                else:
                                    try:
                                        fr = str(getattr(ee, "from", ""))
                                        to = str(getattr(ee, "to", ""))
                                        if fr and to:
                                            coerced_edges.append(Edge(from_=fr, to=to))
                                    except Exception:
                                        pass
                            output.graph.edges = coerced_edges  # type: ignore
                        except Exception:
                            pass
                except Exception:
                    # Fail silently if export synthesis fails
                    pass
                
                # Final pass: if export nodes (including auto-added) exist, propagate to_step_id
                # back to upstream tool node metadata.ui_step_id so the frontend can map steps.
                try:
                    # Build set of button_action step ids
                    button_action_ids = set()
                    try:
                        s_list_btn2 = json.loads(steps_json)
                        if isinstance(s_list_btn2, list):
                            for s in s_list_btn2:
                                if isinstance(s, dict) and s.get("id") and (s.get("component_type") or "").lower() == "button_action":
                                    button_action_ids.add(str(s.get("id")))
                    except Exception:
                        button_action_ids = set()
                    # Collect (src_node_id, to_step_id) from export nodes
                    mappings2 = []
                    for ex in output.graph.nodes:
                        try:
                            if getattr(ex, "type", None) != "export":
                                continue
                            params = getattr(ex, "params", {}) or {}
                            tsi = params.get("to_step_id") or params.get("target_step_id")
                            if not isinstance(tsi, str) or not tsi:
                                continue
                            artifacts = str(params.get("artifacts") or "")
                            src_id = None
                            idx = artifacts.find("from='")
                            if idx != -1:
                                start = idx + 6
                                end = artifacts.find("'", start)
                                if end != -1:
                                    src_id = artifacts[start:end]
                            if not src_id:
                                idx = artifacts.find('from="')
                                if idx != -1:
                                    start = idx + 6
                                    end = artifacts.find('"', start)
                                    if end != -1:
                                        src_id = artifacts[start:end]
                            if not src_id:
                                key = "select.artifacts("
                                idx = artifacts.find(key)
                                if idx != -1:
                                    start = idx + len(key)
                                    end = artifacts.find(")", start)
                                    if end != -1:
                                        cand = artifacts[start:end].strip()
                                        if cand and not cand.startswith("from="):
                                            src_id = cand
                            if src_id:
                                mappings2.append((src_id, tsi))
                        except Exception:
                            pass
                    # Apply mappings to tool nodes
                    for src_id, tsi in mappings2:
                        try:
                            for m in output.graph.nodes:
                                if str(getattr(m, "id", "")) != src_id:
                                    continue
                                if getattr(m, "type", None) != "tool":
                                    continue
                                md2 = getattr(m, "metadata", {}) or {}
                                if not isinstance(md2, dict):
                                    md2 = {}
                                if tsi in button_action_ids:
                                    md2["ui_step_id"] = tsi
                                else:
                                    md2.setdefault("ui_step_id", tsi)
                                m.metadata = md2
                                break
                        except Exception:
                            pass
                except Exception:
                    pass
                
                # Final mapping safety: if there is exactly one Generate (text-to-image) step,
                # force-map all T2I tool nodes to that step id to guarantee frontend lookup.
                try:
                    candidate_gen_steps: List[str] = []
                    try:
                        uploads_seen = False
                        if isinstance(steps, list):
                            for s in steps:
                                if not isinstance(s, dict):
                                    continue
                                comp = (s.get("component_type") or "").lower()
                                if comp == "upload":
                                    uploads_seen = True
                                    continue
                                if comp != "button_action":
                                    continue
                                # Required keys check
                                param_keys = set(s.get("required_parameter_keys") or [])
                                if not param_keys:
                                    req_params = s.get("required_parameters") or []
                                    for p in req_params:
                                        if isinstance(p, dict) and p.get("key"):
                                            param_keys.add(str(p["key"]))
                                if {"provider_id", "model_id", "prompt"}.issubset(param_keys) and not uploads_seen:
                                    sid = str(s.get("id") or "")
                                    if sid:
                                        candidate_gen_steps.append(sid)
                    except Exception:
                        candidate_gen_steps = []

                    if len(candidate_gen_steps) == 1:
                        gen_sid = candidate_gen_steps[0]
                        for n in output.graph.nodes:
                            try:
                                if getattr(n, "type", None) != "tool":
                                    continue
                                tool_name = str(getattr(n, "tool", ""))
                                if tool_name not in {"image.gen.text_to_image_batch", "image.gen.text_to_image_sequential"}:
                                    continue
                                md = getattr(n, "metadata", {}) or {}
                                if not isinstance(md, dict):
                                    md = {}
                                if md.get("ui_step_id") != gen_sid:
                                    md["ui_step_id"] = gen_sid
                                    n.metadata = md
                            except Exception:
                                pass
                except Exception:
                    pass
                
                return output
            except Exception:
                # If post-processing fails, choose a deterministic fallback
                # based on the current UI steps (pure text-to-image vs. generic).
                return _fallback_plan_from_steps(steps, dataset_key=dataset_key)
        elif isinstance(output, PlanV2BuildFailed):
            manual = _manual_openrouter_plan(
                model=_resolve_model_name(model), user_prompt=user_prompt, system_prompt=PLAN_V2_FROM_STEPS_SYSTEM_PROMPT
            )
            if manual is not None:
                return manual
            # Planner explicitly failed; synthesize a fallback plan from steps.
            return _fallback_plan_from_steps(steps, dataset_key=dataset_key)
        else:
            manual = _manual_openrouter_plan(
                model=_resolve_model_name(model), user_prompt=user_prompt, system_prompt=PLAN_V2_FROM_STEPS_SYSTEM_PROMPT
            )
            if manual is not None:
                return manual
            # Unexpected type from planner; fall back to a deterministic plan.
            return _fallback_plan_from_steps(steps, dataset_key=dataset_key)
    except Exception:
        manual = _manual_openrouter_plan(
            model=_resolve_model_name(model), user_prompt=user_prompt, system_prompt=PLAN_V2_FROM_STEPS_SYSTEM_PROMPT
        )
        if manual is not None:
            return manual
        try:
            return _fallback_plan_from_steps(steps, dataset_key=dataset_key)
        except Exception as e2:
            return PlanV2BuildFailed(reason=f"LLM planner error: {str(e2)}")


def _manual_openrouter_plan(*, model: str, user_prompt: str, system_prompt: str) -> Optional[PlanV2]:
    """Direct call to OpenRouter when pydanticAI fails (e.g., protocol/streaming issues)."""
    try:
        _bootstrap_llm_env()
        base = (os.environ.get("OPENAI_BASE_URL") or "https://openrouter.ai/api/v1").rstrip("/")
        api_key = os.environ.get("OPENAI_API_KEY") or os.environ.get("OPENROUTER_API_KEY")
        if not api_key:
            return None
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            # Optional but recommended by OpenRouter
            "HTTP-Referer": os.environ.get("OPENROUTER_SITE_URL", "http://localhost"),
            "X-Title": os.environ.get("OPENROUTER_APP_NAME", "MidFlow Planner"),
        }
        timeout = int(os.environ.get("LLM_TIMEOUT_SEC", "30"))

        # Prefer the Responses API
        url = f"{base}/responses"
        or_model = model  # prefer using the plain id; OpenRouter accepts plain ids like 'gpt-4.1'
        body = {
            "model": or_model,
            "input": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": 0,
        }
        try:
            r = requests.post(url, headers=headers, json=body, timeout=timeout)
            if r.status_code < 200 or r.status_code >= 300:
                raise RuntimeError(f"responses status {r.status_code}: {r.text}")
            j = r.json()
            text = j.get("output_text")
            if not text and isinstance(j.get("output"), list) and j["output"]:
                # concatenate any output_text parts
                parts = []
                for o in j["output"]:
                    if isinstance(o, dict):
                        for c in o.get("content", []) or []:
                            if isinstance(c, dict) and c.get("type") in {"output_text", "text"} and c.get("text"):
                                parts.append(c["text"])
                text = "\n".join(parts) if parts else None
            plan_json = _extract_json(text or "") if isinstance(text, str) else None
            if plan_json:
                return PlanV2(**plan_json)
        except Exception as e:
            # If unknown model, try a sensible fallback mapping
            if "unknown model" in str(e).lower() or "model_not_found" in str(e).lower():
                try:
                    fallback_model = "gpt-4o" if "gpt-4.1" in model else or_model
                    r2 = requests.post(url, headers=headers, json={**body, "model": fallback_model}, timeout=timeout)
                    if r2.status_code < 200 or r2.status_code >= 300:
                        raise RuntimeError(f"responses status {r2.status_code}: {r2.text}")
                    j2 = r2.json()
                    text2 = j2.get("output_text")
                    if not text2 and isinstance(j2.get("output"), list) and j2["output"]:
                        parts2 = []
                        for o in j2["output"]:
                            if isinstance(o, dict):
                                for c in o.get("content", []) or []:
                                    if isinstance(c, dict) and c.get("type") in {"output_text", "text"} and c.get("text"):
                                        parts2.append(c["text"])
                        text2 = "\n".join(parts2) if parts2 else None
                    plan_json2 = _extract_json(text2 or "") if isinstance(text2, str) else None
                    if plan_json2:
                        return PlanV2(**plan_json2)
                except Exception:
                    pass

        # Fallback: Chat Completions with response_format json_object
        url = f"{base}/chat/completions"
        body = {
            "model": or_model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": 0,
            "response_format": {"type": "json_object"},
        }
        try:
            r = requests.post(url, headers=headers, json=body, timeout=timeout)
            if r.status_code < 200 or r.status_code >= 300:
                raise RuntimeError(f"chat status {r.status_code}: {r.text}")
            j = r.json()
            content = None
            try:
                content = j["choices"][0]["message"]["content"]
            except Exception:
                content = None
            plan_json = _extract_json(content or "") if isinstance(content, str) else None
            if plan_json:
                return PlanV2(**plan_json)
        except Exception as e:
            if "unknown model" in str(e).lower() or "model_not_found" in str(e).lower():
                # Try fallback model mapping
                try:
                    fallback_model = "gpt-4o" if "gpt-4.1" in model else or_model
                    r2 = requests.post(url, headers=headers, json={**body, "model": fallback_model}, timeout=timeout)
                    if r2.status_code < 200 or r2.status_code >= 300:
                        raise RuntimeError(f"chat status {r2.status_code}: {r2.text}")
                    j2 = r2.json()
                    content2 = None
                    try:
                        content2 = j2["choices"][0]["message"]["content"]
                    except Exception:
                        content2 = None
                    plan_json2 = _extract_json(content2 or "") if isinstance(content2, str) else None
                    if plan_json2:
                        return PlanV2(**plan_json2)
                except Exception:
                    pass
    except Exception:
        return None
    return None
