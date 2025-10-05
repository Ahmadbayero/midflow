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

2. **Selection Requirements**:
   - Check if `step.requires_editor_input` is true
   - If required AND no selections exist, this is typically a blocker
   - EXCEPTION: If the graph has `auto_mask_and_select` nodes that can work without selections, this is NOT a blocker (just add a warning)
   - Use `step_contexts[step_id].has_selections` and `selection_count` to check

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
- If a step can be auto-handled (e.g., auto-masking when no selections), don't block on it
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
- Graph likely has auto_mask_and_select that can work without manual selections
- User intent is just "remove background" (no specific requirements)
- DECISION: READY (auto-mask will handle it)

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
- **Prefer allowing execution** when the graph can self-heal (e.g., auto-detection)
- **Block only when user input is strictly required** (missing uploads, required exemplars)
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
    
    # Serialize inputs for LLM
    steps_json = json.dumps([s.model_dump() for s in steps], indent=2)
    graph_json = json.dumps(graph_spec, indent=2) if graph_spec else "{}"
    step_node_map_json = json.dumps(step_node_map or {}, indent=2)
    step_contexts_json = json.dumps(step_contexts, indent=2)
    
    validation_prompt = f"""
Workflow Intent: "{workflow_intent}"

Current Workflow Steps:
{steps_json}

Execution Graph (PlanV2):
{graph_json}

Step-to-Node Mapping:
{step_node_map_json}

Step Contexts (current state):
{step_contexts_json}

Please analyze this workflow and determine if it's ready for execution.
Provide specific, actionable feedback for any blockers.
"""
    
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
