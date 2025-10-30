from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Optional
import os
import json
import requests

from pydantic import BaseModel
from pydantic_ai import Agent
from shared.deps.model_config import resolve_model

from shared.models.plan_v2 import PlanV2
from ai.agents.planner_v2 import build_scatter_inpaint_plan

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

Guidance for background removal vs change/replacement (images only):
- If the user requests to "remove background" or "cut out" and does NOT mention replacement (no phrases like "replace background", "change background", "composite", "fill", or "inpaint"), use a cutout-only pipeline that preserves transparency: `scatter` -> `tool(vision.apply_cutouts_with_masks)` -> `gather`. Do NOT add inpaint in this case.
- For background change or replacement requests, use an inpaint pipeline: `scatter` -> `tool(image.gen.inpaint_batch)` -> `gather`.
- Do NOT include `vision.auto_mask_and_select` in the MVP. Auto-masking is disabled.
- For inpaint, recommend provider `replicate` and default model `bytedance/seededit-3.0`.
- For cutout tools (`vision.apply_cutouts_with_masks` or its batch variant), you MUST include `keep_selection: ${run.keep_selection}` so that subject selections are KEPT (background removed) when the user asks to "remove background".
- Bind inpaint params to the Fill action UI step inputs using step-scoped resolvers:
  - `provider_id: ${steps[<fill_step_id>].provider_id}`
  - `model_id: ${steps[<fill_step_id>].model_id}`
  - `prompt: ${steps[<fill_step_id>].prompt}`
  If the Fill step is missing those inputs, fall back to sensible defaults.
- Set the inpaint output path to `static://processed/${run.id}/${iter.media_id}/filled.png`.
- Wrap with `scatter` (over dataset key) and `gather` to coalesce outputs.
- Use `export` nodes to route artifacts from inpaint (and cutouts, if present) to UI steps. Always export inpaint outputs to:
   1) the Fill action step (for on-step preview), and
   2) the final Download step (for batch download).
   When a preview after removal/cutout is required, insert `tool(vision.apply_cutouts_with_masks)` before inpaint and export its outputs to the designated review/preview UI step as well.

  Guidance for image upscaling (super-resolution):
  - Use `scatter` -> `tool(image.gen.upscale_batch)` -> `gather`.
  - Bind provider/model to the Upscale UI step inputs (if present):
    - `provider_id: ${steps[<upscale_step_id>].provider_id}`
    - `model_id: ${steps[<upscale_step_id>].model_id}`
  - If no model is specified in the UI, default to provider `replicate` and model `philz1337x/clarity-upscaler`.
  - If the Upscale step exposes a `scale` parameter, pass it under `options: { "scale": ${steps[<upscale_step_id>].scale} }`.
  - Output path: `static://processed/${run.id}/${iter.media_id}/upscaled.png`.
  - Export artifacts to the final Download step (and optionally to a preview step if present).

  Ordering rule (IMPORTANT):
  - When a workflow includes both upscaling and mask-based cutouts/removals (e.g., `vision.apply_cutouts_with_masks`), you MUST place upscaling BEFORE cutouts. This preserves transparent backgrounds and avoids regenerating backgrounds during super-resolution.

Tool usage constraints (CRITICAL):
  - For upscaling, you MUST use `tool(image.gen.upscale_batch)`. Do NOT attempt to emulate upscaling with `image.gen.inpaint_batch` or any other tool.

  Text-to-Image (no uploads) rules:
  - When the UI contains a "Generate Images (AI)" step and there are no uploads, build a text-to-image plan.
  - Choose one of:
    - `tool(image.gen.text_to_image_sequential)` when the user's intent requests multiple variations in a series (e.g., "different poses", "sequence", "variety of poses") or when multiple prompts should be applied in order where each image conditions on the previous output.
    - `tool(image.gen.text_to_image_batch)` when the user provides multiple prompts (one per line) that should be generated independently.
  - Resolve parameters from the Generate step inputs:
    - `provider_id: ${steps[<generate_step_id>].provider_id}`
    - `model_id: ${steps[<generate_step_id>].model_id}`
    - `prompts: ${steps[<generate_step_id>].prompts}` (multi-line; each line is a separate prompt)
    - Optional: If `num_images` is provided and prompts has fewer lines, duplicate the last prompt to match `num_images`.
  - Insert an `export` node to the Download step so the client can display/download the results.
  - Prefer also exporting to the Generate step id for on-step preview.

Parameter resolvers (SUPPORTED):
- Run-scoped: `${run.intent}`, `${run.keep_selection}`, `${run.id}`.
- Step-scoped inputs: `${steps[<step_id>].provider_id}`, `${steps[<step_id>].model_id}`, `${steps[<step_id>].prompt}` (use the Fill action step id for inpaint params). For upscaling, use the Upscale action step id, and include `${steps[<step_id>].scale}` when present.
- Per-item: `${iter.media_id}` and `${iter.asset.uri}` for tools that require an input image parameter.
- Selection: `${select.artifacts(type='mask/binary', media_id=iter.media_id, from='node_id')}` to reference upstream artifacts.
- Utilities: `${uuid()}`, `${now()}`, `${hash(<string>)}`.
- The executor also receives `dataset_assets` (list of `{media_id, image_uri}`) externally; you may omit `image_uri` for known batch tools, but include it when a tool expects an input image parameter.

Export node guidance:
- Use `export` nodes when UI steps (e.g., review/editor or download) must display artifacts produced by tools.
- Typical pattern: after `tool(image.gen.inpaint_batch)`, add two `export` nodes:
  - one with `params.to_step_id` set to the Fill action step id (for preview), and
  - one with `params.to_step_id` set to the Download step id (for download).
  If a review/editor step also needs intermediate cutouts, add a separate export from the cutout node to that review step.
- Example params:
  - `{"artifacts": "${select.artifacts(type='mask/binary', media_id=iter.media_id, from='node.step_6_remove_backgrounds')}" , "to_step_id": "step_8_review_edited_images"}`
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

UI mapping requirements (CRITICAL):
- For each node derived from a workflow step with id `<sid>`, you MUST set `metadata.ui_step_id = "<sid>"`.
- For export nodes, you MUST set `params.to_step_id` (the UI step that should receive artifacts) and keep it stable across refinements.

Parameter resolvers and runtime context (SUPPORTED):
- For dataset iteration: set scatter.over to the provided dataset key (e.g., "dataset.assets").
- Use runtime placeholders:
  - Run-scoped: `${run.intent}`, `${run.keep_selection}`.
  - Step-scoped inputs (allowed): `${steps[<step_id>].provider_id}`, `${steps[<step_id>].model_id}`, `${steps[<step_id>].prompt}`. Use the Fill action step id for inpaint parameters.
  - Do NOT use `${steps[<step_id>].selections}`.
- Do NOT use `${iter.asset.uri}` placeholders. The executor receives dataset assets externally.
- If the UI has verified selections, they will be provided at runtime via `run.verified_masks_by_media`.
- Use `${select.artifacts(...)}` to route outputs from previous nodes to `export` nodes as needed by downstream UI steps.

  Background removal vs change/replacement template:
  - If the request is to remove background or cut out to transparent (and does NOT ask to replace/change/composite/fill), use a cutout-only pipeline that preserves transparency:
    scatter -> tool(vision.apply_cutouts_with_masks) -> gather. Do NOT add inpaint in this case.
  - If the request asks to change or replace the background, use an inpaint pipeline:
    scatter -> tool(image.gen.inpaint_batch) -> gather.
  - Do NOT add auto-masking nodes; `vision.auto_mask_and_select` is disabled in the MVP.
  - For inpaint, default to provider `replicate` and model `bytedance/seededit-3.0`.
  - If the workflow also includes an Upscale step, and both upscaling and cutouts are required, ensure the upscaling happens BEFORE the cutout node.

  Text-to-Image (no uploads) mapping:
  - When the steps include a "Generate Images (AI)" action and no upload steps provide inputs, map it to a text-to-image tool node:
    - Use `tool(image.gen.text_to_image_sequential)` when the refinement/request implies a series (e.g., "different poses", "sequence", "set of N images of the same subject"), so each new image can optionally condition on the previous.
    - Otherwise use `tool(image.gen.text_to_image_batch)` for independent prompts.
  - Bind parameters from the Generate step id:
    - `provider_id: ${steps[<generate_step_id>].provider_id}`
    - `model_id: ${steps[<generate_step_id>].model_id}`
    - `prompts: ${steps[<generate_step_id>].prompts}`
  - Add an `export` node to the Download step id. Prefer also an `export` to the Generate step id so the UI can show on-step preview.

  Removal preview mapping (when requested by UI steps):
  - If there is a removal step that implies "preview after cutout" or a review/editor step following removal, insert `tool(vision.apply_cutouts_with_masks)` BEFORE inpaint.
  - Add an `export` from the cutout node to the review/preview UI step via `params.to_step_id = "<preview_step_id>"`.
  - Then add `tool(image.gen.inpaint_batch)` and an `export` to the download step.

UI export guidance (MUSTS):
- You MUST detect a review/editor UI step for edited images. Prefer a step that:
  1) has `requires_editor_input: true`, and
  2) appears AFTER the processing step (e.g., background removal), and
  3) whose title contains one of: "verify", "review", "edited", "refine" (case-insensitive).
- If such a review/editor step exists, you MUST insert an `export` node that routes the produced artifacts (e.g., cutouts) to that step id via `params.to_step_id = "<review_step_id>"`.
- You MUST also insert an `export` to the download step from the inpaint node so the client can display/download the final filled images without heuristics. Detect the download UI step by `component_type === 'download'` or title containing "download".
  - For text-to-image nodes, you MUST export to the Download step and SHOULD export to the Generate step for preview.
  - Keep `params.to_step_id` stable for these export nodes across refinements unless the target UI step was removed or renamed.
  - When a workflow includes both upscaling and mask-based cutouts/removals, place Upscale BEFORE cutouts to preserve transparency and avoid background regeneration.
- Ensure the visible numbering in step titles (e.g., "1.", "2.") is consecutive starting from 1 with no gaps after your changes.

Retries and budgets:
- Set retry policy `{retries: 2, backoff: "exponential", base_ms: 500}` on tool nodes.
- Set budgets with reasonable defaults (e.g., `max_parallel: 8`, `timeout_sec: 1800`).

Tool usage constraints (CRITICAL):
- For upscaling, you MUST use `tool(image.gen.upscale_batch)` and never emulate upscaling with `image.gen.inpaint_batch`.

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
                # Enforce correct tool for Upscale nodes (never use inpaint for upscaling)
                try:
                    for n in output.graph.nodes:
                        try:
                            if getattr(n, "type", None) != "tool":
                                continue
                            tool_name = str(getattr(n, "tool", ""))
                            md = getattr(n, "metadata", {}) or {}
                            ui_sid = None
                            if isinstance(md, dict):
                                ui_sid = md.get("ui_step_id")
                            # Heuristic: if node id or ui_step_id suggests 'upscale' OR title contains 'Upscale' in resolvers
                            is_upscale = False
                            nid = str(getattr(n, "id", "")).lower()
                            if "upscale" in nid:
                                is_upscale = True
                            if isinstance(ui_sid, str) and "upscale" in ui_sid.lower():
                                is_upscale = True
                            if is_upscale and tool_name.endswith("inpaint_batch"):
                                # Rewrite to upscale tool and sanitize params
                                n.tool = "image.gen.upscale_batch"  # type: ignore
                                params = getattr(n, "params", {}) or {}
                                if isinstance(params, dict):
                                    # Remove inpaint-specific keys
                                    for k in ["prompt", "prompt_per_image"]:
                                        if k in params:
                                            try:
                                                del params[k]
                                            except Exception:
                                                pass
                                    # Ensure provider/model are present; keep existing resolvers if set
                                    if "provider_id" not in params:
                                        params["provider_id"] = "${steps[" + (ui_sid or "<upscale_step_id>") + "].provider_id}"
                                    if "model_id" not in params:
                                        params["model_id"] = "${steps[" + (ui_sid or "<upscale_step_id>") + "].model_id}"
                                    n.params = params  # type: ignore
                        except Exception:
                            pass
                except Exception:
                    pass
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
                return output
            except Exception:
                return build_scatter_inpaint_plan(dataset_key=dataset_key)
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
            return build_scatter_inpaint_plan(dataset_key=dataset_key)
        except Exception as e2:
            return PlanV2BuildFailed(reason=f"LLM planner error: {str(e2)}")

    try:
        result = await agent.run(user_prompt, deps=deps)
        output = result.output
        if isinstance(output, PlanV2):
            try:
                if not output.graph.nodes or not output.graph.edges:
                    raise ValueError("empty graph")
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
                # Guard: if steps include a Generate Images action but the graph lacks any text-to-image tool,
                # synthesize a minimal txt2img plan so execution produces artifacts.
                try:
                    has_txt2img = False
                    for nn in output.graph.nodes:
                        try:
                            if getattr(nn, "type", None) == "tool":
                                tn = str(getattr(nn, "tool", ""))
                                if tn in {"image.gen.text_to_image_batch", "image.gen.text_to_image_sequential"}:
                                    has_txt2img = True
                                    break
                        except Exception:
                            pass
                    if not has_txt2img:
                        gen_sid = None
                        dl_sid = None
                        try:
                            s_list3 = json.loads(steps_json)
                            if isinstance(s_list3, list):
                                for s in s_list3:
                                    if not isinstance(s, dict) or not s.get("id"):
                                        continue
                                    title = (s.get("title") or "").lower()
                                    comp = (s.get("component_type") or "").lower()
                                    rks = s.get("required_parameter_keys") or []
                                    if gen_sid is None and (("generate images" in title) or (comp == "button_action" and ("prompts" in rks))):
                                        gen_sid = str(s["id"])
                                    if dl_sid is None and (comp == "download" or "download" in title):
                                        dl_sid = str(s["id"])
                        except Exception:
                            pass
                        if gen_sid:
                            tool_id = f"node.{gen_sid}.txt2img"
                            new_nodes = [
                                {
                                    "id": tool_id,
                                    "type": "tool",
                                    "tool": "image.gen.text_to_image_batch",
                                    "params": {
                                        "provider_id": "${steps[" + gen_sid + "].provider_id}",
                                        "model_id": "${steps[" + gen_sid + "].model_id}",
                                        "prompts": "${steps[" + gen_sid + "].prompts}",
                                        "options": {},
                                    },
                                    "retry": {"retries": 2, "backoff": "exponential", "base_ms": 500},
                                    "metadata": {"ui_step_id": gen_sid},
                                },
                                {
                                    "id": f"node.{gen_sid}.export.preview",
                                    "type": "export",
                                    "params": {"artifacts": "${select.artifacts(from='" + tool_id + "')}", "to_step_id": gen_sid},
                                    "metadata": {"ui_step_id": gen_sid},
                                },
                            ]
                            if dl_sid:
                                new_nodes.append(
                                    {
                                        "id": f"node.{dl_sid}.export",
                                        "type": "export",
                                        "params": {"artifacts": "${select.artifacts(from='" + tool_id + "')}", "to_step_id": dl_sid},
                                        "metadata": {"ui_step_id": dl_sid},
                                    }
                                )
                            try:
                                return PlanV2(
                                    version="2",
                                    graph={"nodes": new_nodes, "edges": []},
                                    budgets={"max_parallel": 8, "timeout_sec": 1800},
                                    validation={},
                                )
                            except Exception:
                                pass
                except Exception:
                    pass
                return output
            except Exception:
                return build_scatter_inpaint_plan(dataset_key=dataset_key)
        elif isinstance(output, PlanV2BuildFailed):
            manual = _manual_openrouter_plan(
                model=_resolve_model_name(model), user_prompt=user_prompt, system_prompt=PLAN_V2_FROM_STEPS_SYSTEM_PROMPT
            )
            if manual is not None:
                return manual
            return output
        else:
            manual = _manual_openrouter_plan(
                model=_resolve_model_name(model), user_prompt=user_prompt, system_prompt=PLAN_V2_FROM_STEPS_SYSTEM_PROMPT
            )
            if manual is not None:
                return manual
            return PlanV2BuildFailed(reason=f"Unexpected output type: {type(output)}")
    except Exception:
        manual = _manual_openrouter_plan(
            model=_resolve_model_name(model), user_prompt=user_prompt, system_prompt=PLAN_V2_FROM_STEPS_SYSTEM_PROMPT
        )
        if manual is not None:
            return manual
        try:
            return build_scatter_inpaint_plan(dataset_key=dataset_key)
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
            "X-Title": os.environ.get("OPENROUTER_APP_NAME", "mediaFlow Planner"),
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
