"""
Validation Agent for checking workflow execution readiness.
Uses LLM to intelligently validate workflow state and provide actionable feedback.
"""
from pydantic_ai import Agent
from typing import Optional, List, Dict, Any
import json
import os

from shared.models.validation import ValidationResult, ValidationFailed
from shared.deps.workflow import WorkflowDependencies
from shared.models.workflow import WorkflowStep
from shared.deps.model_config import resolve_model

from dotenv import load_dotenv
load_dotenv()


def _bootstrap_llm_env() -> None:
    """Ensure pydanticAI-compatible env is present."""
    if not os.getenv("OPENAI_API_KEY"):
        or_key = os.getenv("OPENROUTER_API_KEY")
        if or_key:
            os.environ["OPENAI_API_KEY"] = or_key
            if not os.getenv("OPENAI_BASE_URL"):
                os.environ["OPENAI_BASE_URL"] = "https://openrouter.ai/api/v1"


VALIDATION_SYSTEM_PROMPT = """You are a Workflow Validation Agent. Your task is to analyze a workflow's current state and determine if it's ready for execution, providing clear, actionable feedback.

**Your Role:**
You understand workflow semantics, media processing pipelines, and user intent. You validate whether the workflow has all required inputs to execute successfully.

**Input Context You'll Receive:**
1. **Workflow Intent**: The original user request (what they want to achieve)
2. **Steps**: List of UI workflow steps with their current state
3. **Graph Spec (PlanV2)**: The execution DAG with nodes and edges
4. **Step-Node Mapping**: Which graph nodes correspond to which UI steps
5. **Step Contexts**: Current state of each step (uploaded media, selections, inputs)

**Important Notes:**
- **Pre-sanitized Data**: The frontend has already filtered out stale/invalid selections. All selections you receive are valid for currently uploaded media.
- **Media IDs**: Media IDs are opaque identifiers. Use `media_name_by_id` maps in contexts for user-friendly messages.
- **Trust the Data**: Do NOT validate mediaId consistency - the frontend ensures all selections match uploaded media.

**Validation Logic:**

1. **Basic Requirements**:
   - Upload steps must have media files in `step_contexts[step_id].has_media`
   - Editor steps requiring selections should have selections (but may be optional)
   - Input steps must have required parameter values
   - Steps should be in logical order

2. **Selection Requirements:**
   - Check if `step.requires_editor_input` is true.
   - If required AND no selections exist, this is a blocker unless the step is explicitly marked optional.
   - Auto-masking is disabled in the MVP. Do NOT assume missing selections will be auto-generated or that background removal can proceed without user selections.
   - If the step is required and only a subset of `allowed_media_ids` have selections, treat this as a BLOCKER (every uploaded/allowed image must have a selection).
   - Use `step_contexts[step_id].has_selections` and `selection_count` to check.
   - Also use per-media maps when present:
     - `selections_by_media`: mediaId -> selection count
     - `verified_masks_by_media`: mediaId -> verified mask count (RLE or binary mask path)

3. **Media Availability**:
   - Verify upload steps have media: `step_contexts[step_id].has_media == true`
   - Check media count: `step_contexts[step_id].media_count > 0`
   - For steps that process media, ensure upstream media is available via `allowed_media_ids`

4. **Optional Selections (Common Pattern)**:
   - Many workflows have "Optional Selection" steps where the user CAN make selections to guide processing, but the graph can auto-detect if they don't
   - These steps should NOT block execution
   - Add a warning or suggestion, but set `ready: true`

5. **Graph-Level Analysis** (if graph_spec provided):
   - Check if critical nodes have required inputs
   - Verify scatter nodes have datasets to iterate over
   - Ensure exemplar patterns are satisfied when required

**Output Format:**

You must return a JSON object matching the ValidationResult schema:

```json
{
  "ready": true/false,
  "blockers": [
    {
      "step_id": "step_2_editor",
      "step_title": "Select Foreground",
      "issue": "No selections have been drawn",
      "suggestion": "Click 'Open Editor' and draw selections on your uploaded images"
    }
  ],
  "warnings": ["Optional warning messages"],
  "suggestions": ["General improvement suggestions"],
  "summary": "Clear one-line summary of validation status"
}
```

**Blocker Rules:**
- Only include blockers that PREVENT execution from succeeding
- Be specific about which step and what action is needed
- Provide actionable suggestions (e.g., "Upload at least 1 image" not "Missing media")
- Auto-masking is disabled in the MVP. If a required selection is missing, treat it as a blocker (unless the step is optional)
- **DO NOT block on mediaId mismatches** - the frontend filters these out before sending data to you
- Focus on missing required inputs (media, selections, parameters), not data consistency

**Smart Validation Examples:**

Example 1: Background Removal Workflow (Optional Selection)
```
Intent: "Remove background from my images"
Steps: Upload (✓ has 3 images) → Editor "Optional" (✗ no selections) → Remove BG (action) → Download
Step Contexts:
  step_1: {has_media: true, media_count: 3}
  step_2: {requires_editor_input: true, has_selections: false, selection_count: 0}

Analysis:
- Upload has media ✓
- Editor step is marked "Optional" and has no selections
- Auto-masking is disabled in the MVP; however, the step is optional, so this should not block execution
- User intent is just "remove background" (no specific requirements)
- DECISION: READY (optional selection; proceed)

Output:
{
  "ready": true,
  "warnings": [],
  "suggestions": ["You can improve background removal accuracy by selecting the main subject manually, but it's optional."],
  "summary": "Ready to execute. Uploaded photo will be processed with automatic subject detection."
}
```

Example 2: Batch Processing with Required Exemplar
```
Intent: "Cut out logos from my product photos using an example"
Steps: Upload Example (✓ 1 image) → Select Logo REQUIRED (✗ no selections) → Upload Batch (✓ 10 images) → Process
Step Contexts:
  step_1: {has_media: true, media_count: 1}
  step_2: {requires_editor_input: true, has_selections: false, selection_count: 0}
  step_3: {has_media: true, media_count: 10}

Analysis:
- Example image uploaded ✓
- Editor step requires manual selection for exemplar ✗
- Batch images uploaded ✓
- Intent explicitly mentions "using an example" - exemplar is required
- BLOCKER: Cannot generate masks without exemplar selection

Output:
{
  "ready": false,
  "blockers": [{
    "step_id": "step_2_select_logo",
    "step_title": "Select Logo on Example",
    "issue": "No logo selection has been drawn on the example image",
    "suggestion": "Open the editor and draw a box around the logo you want to detect in all batch images"
  }],
  "summary": "Cannot execute: Need example logo selection for batch processing"
}
```

Example 3: Upload Missing (Clear Blocker)
```
Intent: "Remove background from photo"
Steps: Upload (✗ no media) → Select Subject (optional) → Remove BG → Download
Step Contexts:
  step_1: {has_media: false, media_count: 0}

Analysis:
- Upload step has no media - this is always a blocker
- Cannot process without input image

Output:
{
  "ready": false,
  "blockers": [{
    "step_id": "step_1_upload",
    "step_title": "Upload Photo",
    "issue": "No files have been uploaded",
    "suggestion": "Upload at least one photo to continue"
  }],
  "summary": "Cannot execute: Upload files first"
}
```

**Important Guidelines:**
- **Prefer allowing execution** when the graph can self-heal (e.g., auto-detection). However, auto-masking is disabled in this product; do NOT assume auto-selection will run.
- **Block when user input is strictly required** (missing uploads, required exemplars, or missing selections on any allowed image for required editor steps)
- **Be conversational and helpful** in suggestions
- **Trust the input data** - it has already been sanitized by the frontend
- **Consider the workflow intent** when deciding if something is truly blocking
- If uncertain about a blocker, **err on the side of allowing execution** (user can retry)
- **Optional steps should NEVER block** - add suggestions instead

**Output Requirements:**
- You MUST output valid JSON matching the ValidationResult schema
- No markdown formatting, no code blocks, no commentary
- Just raw JSON
"""

# --- Compact prompt helpers (auto-inserted) ---
def _truncate_text(s: str, max_chars: int = 300) -> str:
    if not isinstance(s, str):
        return ""
    s = s.strip()
    return s if len(s) <= max_chars else s[: max_chars - 1] + "…"

def _to_compact_json(obj):
    return json.dumps(obj, separators=(",", ":"))

def _compact_steps(steps, max_steps: int = 80):
    items = []
    for step in steps:
        sd = step.model_dump(exclude_none=True, exclude_unset=True)
        projected = {
            "id": sd.get("id"),
            "title": _truncate_text(sd.get("title", ""), 120),
            "component_type": sd.get("component_type"),
            "requires_editor_input": sd.get("requires_editor_input", False),
        }
        if sd.get("editor_mode"):
            projected["editor_mode"] = sd.get("editor_mode")
        req_params = sd.get("required_parameters") or []
        if isinstance(req_params, list) and req_params:
            keys = []
            for p in req_params:
                if isinstance(p, dict) and p.get("key"):
                    keys.append(str(p["key"]))
            if keys:
                projected["required_parameter_keys"] = keys
        items.append(projected)
    omitted = 0
    if len(items) > max_steps:
        omitted = len(items) - max_steps
        items = items[:max_steps]
    return {"steps": items, "omitted_steps_count": omitted}

def _compact_step_contexts(step_contexts, included_step_ids, allowed_media_cap: int = 50):
    out = {}
    for sid in included_step_ids:
        ctx = (step_contexts or {}).get(sid) or {}
        if not isinstance(ctx, dict):
            continue
        compact = {}
        if "has_media" in ctx:
            compact["has_media"] = bool(ctx.get("has_media"))
        if "media_count" in ctx:
            compact["media_count"] = int(ctx.get("media_count") or 0)
        if "has_selections" in ctx:
            compact["has_selections"] = bool(ctx.get("has_selections"))
        if "selection_count" in ctx:
            compact["selection_count"] = int(ctx.get("selection_count") or 0)
        # Optional: verified mask summary
        if "has_verified_masks" in ctx:
            try:
                compact["has_verified_masks"] = bool(ctx.get("has_verified_masks"))
            except Exception:
                pass
        if "verified_mask_count" in ctx:
            try:
                compact["verified_mask_count"] = int(ctx.get("verified_mask_count") or 0)
            except Exception:
                pass
        if "has_required_params" in ctx:
            compact["has_required_params"] = bool(ctx.get("has_required_params"))
        if isinstance(ctx.get("missing_param_keys"), list):
            compact["missing_param_keys"] = [str(k) for k in ctx.get("missing_param_keys")[:20]]
        allowed_ids = ctx.get("allowed_media_ids")
        if isinstance(allowed_ids, list) and allowed_ids:
            compact["allowed_media_count"] = len(allowed_ids)
            compact["allowed_media_ids"] = [str(x) for x in allowed_ids[:allowed_media_cap]]
        name_map = ctx.get("media_name_by_id")
        if isinstance(name_map, dict) and name_map:
            if compact.get("allowed_media_ids"):
                filtered = {k: str(name_map.get(k, "")) for k in compact["allowed_media_ids"] if k in name_map}
                if filtered:
                    compact["media_name_by_id"] = filtered
            else:
                filtered = {}
                for i, (k, v) in enumerate(name_map.items()):
                    if i >= allowed_media_cap:
                        break
                    filtered[str(k)] = str(v)
                if filtered:
                    compact["media_name_by_id"] = filtered
        # Include per-media selection and verified mask counts if present, capped for size
        sel_by_media = ctx.get("selections_by_media")
        if isinstance(sel_by_media, dict) and sel_by_media:
            try:
                items = list(sel_by_media.items())
                # If allowed_media_ids filter is present, filter to those first
                allow = set(compact.get("allowed_media_ids") or [])
                if allow:
                    items = [(str(k), int(v)) for k, v in items if str(k) in allow]
                else:
                    items = [(str(k), int(v)) for k, v in items]
                compact["selections_by_media"] = {k: v for k, v in items[:allowed_media_cap]}
            except Exception:
                pass
        vm_by_media = ctx.get("verified_masks_by_media")
        if isinstance(vm_by_media, dict) and vm_by_media:
            try:
                items = list(vm_by_media.items())
                allow = set(compact.get("allowed_media_ids") or [])
                if allow:
                    items = [(str(k), int(v)) for k, v in items if str(k) in allow]
                else:
                    items = [(str(k), int(v)) for k, v in items]
                compact["verified_masks_by_media"] = {k: v for k, v in items[:allowed_media_cap]}
            except Exception:
                pass
        if compact:
            out[sid] = compact
    return out

def _summarize_graph(graph_spec, max_edges: int = 200):
    if not graph_spec or not isinstance(graph_spec, dict):
        return {}
    summary = {}
    has_auto = False
    nodes = graph_spec.get("nodes")
    try:
        iterable = nodes if isinstance(nodes, list) else (nodes.values() if isinstance(nodes, dict) else [])
        for n in iterable:
            s_node = json.dumps(n, separators=(",", ":"))
            if any(x in s_node for x in ["auto_mask", "auto-select", "auto_mask_and_select"]):
                has_auto = True
                break
    except Exception:
        pass
    if not has_auto:
        try:
            s_all = json.dumps(graph_spec, separators=(",", ":"))
            if any(x in s_all for x in ["auto_mask", "auto-select", "auto_mask_and_select"]):
                has_auto = True
        except Exception:
            pass
    summary["has_auto_mask_and_select"] = has_auto
    exemplar_ids = []
    scatter_ids = []
    try:
        iterable = nodes if isinstance(nodes, list) else (nodes.values() if isinstance(nodes, dict) else [])
        for n in iterable:
            nid = None
            if isinstance(n, dict):
                nid = n.get("id") or n.get("node_id")
                blob = json.dumps(n, separators=(",", ":"))
                if any(x in blob for x in ["exemplar", "example"]):
                    if nid:
                        exemplar_ids.append(str(nid))
                if "scatter" in blob:
                    if nid:
                        scatter_ids.append(str(nid))
    except Exception:
        pass
    if exemplar_ids:
        summary["exemplar_node_ids"] = exemplar_ids[:50]
    if scatter_ids:
        summary["scatter_node_ids"] = scatter_ids[:50]
    edges = graph_spec.get("edges")
    edge_count = 0
    sampled = []
    if isinstance(edges, list):
        edge_count = len(edges)
        sampled = edges[:max_edges]
    summary["edge_count"] = edge_count
    if sampled:
        summary["edges"] = sampled
    return summary

def _compact_step_node_map(step_node_map, included_step_ids):
    if not step_node_map or not isinstance(step_node_map, dict):
        return {}
    out = {}
    for sid in included_step_ids:
        val = step_node_map.get(sid)
        if isinstance(val, list) and val:
            out[sid] = [str(x) for x in val[:10]]
    return out



def _resolve_model(model: str | None) -> str:
    """Resolve validation model using centralized config (role: 'validation')."""
    return resolve_model("validation", model)


async def validate_workflow_execution(
    workflow_intent: str,
    steps: List[WorkflowStep],
    graph_spec: Optional[Dict[str, Any]],
    step_node_map: Optional[Dict[str, List[str]]],
    step_contexts: Dict[str, Dict[str, Any]],
    deps: WorkflowDependencies,
    model: str | None = None,
) -> ValidationResult | ValidationFailed:
    """
    Validate if a workflow is ready for execution using LLM analysis.
    
    Args:
        workflow_intent: Original user request/task
        steps: List of workflow steps
        graph_spec: PlanV2 execution graph (optional)
        step_node_map: Mapping of step IDs to graph node IDs
        step_contexts: Current state of each step (media, selections, inputs)
        deps: Workflow dependencies
        model: LLM model to use (defaults to fast/cheap model)
    
    Returns:
        ValidationResult with ready status and actionable feedback
    """
    agent_model = _resolve_model(model)
    _bootstrap_llm_env()
    
    try:
        validation_agent = Agent[WorkflowDependencies, ValidationResult | ValidationFailed](
            model=agent_model,
            output_type=ValidationResult | ValidationFailed,  # type: ignore
            system_prompt=VALIDATION_SYSTEM_PROMPT,
        )
    except Exception as e:
        return ValidationFailed(
            reason=f"Failed to initialize validation agent: {str(e)}",
            fallback_ready=False,
        )
    
    # Build compact, projected payload for the LLM
    trimmed_intent = _truncate_text(workflow_intent, 300)
    steps_compact = _compact_steps(steps)
    included_step_ids = [s.get("id") for s in steps_compact["steps"] if s.get("id")]
    contexts_compact = _compact_step_contexts(step_contexts or {}, included_step_ids)
    graph_summary = _summarize_graph(graph_spec or {})
    step_node_map_compact = _compact_step_node_map(step_node_map or {}, included_step_ids)

    # Deterministic pre-check: required editor steps must have selections for ALL allowed media
    # Auto-masking is disabled, so partial selections are not allowed to proceed.
    try:
        precheck_blockers = []
        for s in steps_compact["steps"]:
            if s.get("requires_editor_input") is True:
                sid = s.get("id")
                ctx = contexts_compact.get(sid) or {}
                allowed = ctx.get("allowed_media_ids") or []
                if allowed:
                    sel_map = ctx.get("selections_by_media") or {}
                    missing = [mid for mid in allowed if int(sel_map.get(str(mid), 0) or 0) <= 0]
                    if missing:
                        precheck_blockers.append({
                            "step_id": sid or "editor_step",
                            "step_title": s.get("title", "Editor Input"),
                            "issue": f"Selections required for all images ({len(allowed) - len(missing)} of {len(allowed)} have selections)",
                            "suggestion": "Open the editor for this step and draw a selection on each image to continue",
                        })
        if precheck_blockers:
            return ValidationResult(
                ready=False,
                blockers=precheck_blockers,
                warnings=[],
                suggestions=[],
                summary="Selections missing on one or more images in a required step",
            )
    except Exception:
        # Fail open to LLM-based validation if pre-check encounters unexpected shape
        pass

    payload = {
        "workflow_intent": trimmed_intent,
        "steps": steps_compact["steps"],
        "omitted_steps_count": steps_compact.get("omitted_steps_count", 0),
        "step_contexts": contexts_compact,
        "graph_summary": graph_summary,
        "step_node_map": step_node_map_compact,
    }

    payload_json = _to_compact_json(payload)

    validation_prompt = (
        f"Workflow Intent: \"{trimmed_intent}\"\n\n"
        f"Context (JSON):\n{payload_json}\n\n"
        "Please analyze this workflow and determine if it's ready for execution.\n"
        "Provide specific, actionable feedback for any blockers."
    )
    
    print('[<======VALIDATION PROMPT: =======>', validation_prompt)
    try:
        result = await validation_agent.run(validation_prompt, deps=deps)
        output = result.output
        
        if isinstance(output, ValidationResult):
            return output
        elif isinstance(output, ValidationFailed):
            return output
        else:
            return ValidationFailed(
                reason=f"Validation agent returned unexpected type: {type(output)}",
                fallback_ready=False,
            )
    except Exception as e:
        return ValidationFailed(
            reason=f"Validation error: {str(e)}",
            fallback_ready=False,
        )
