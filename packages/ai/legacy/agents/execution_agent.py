"""
Execution Agent for running workflow steps according to a precomputed execution plan.
This version is decoupled from backend-specific modules and uses the shared vision tools.
"""
from typing import List, Dict, Any, Optional
from pydantic import BaseModel, Field
from pydantic_ai import Agent

from ai.vision.cutout import (
    apply_cutout,
    apply_cutouts_with_masks,
    apply_cutouts_with_masks_batch,
)
from ai.legacy.agents.execution_planner import ExecutionPlannerOutput


class StepExecutionResult(BaseModel):
    """Result of executing a single workflow step."""
    step_id: str = Field(..., description="The ID of the workflow step.")
    success: bool = Field(..., description="Whether the step execution was successful.")
    message: Optional[str] = Field(None, description="A message about the execution.")
    output_media_path: Optional[str] = Field(None, description="Path to the output media file, if any.")
    output_media_paths: Optional[List[str]] = Field(None, description="Paths to the output media files for batch operations.")
    output_data: Optional[Dict[str, Any]] = Field(None, description="Other structured output from the step.")
    error: Optional[str] = Field(None, description="Error message if execution failed.")


class WorkflowExecutionResult(BaseModel):
    """Overall result of executing a workflow."""
    workflow_id: Optional[str] = Field(None, description="The ID of the workflow, if available.")
    overall_success: bool = Field(..., description="Whether the entire workflow execution was successful.")
    step_results: List[StepExecutionResult] = Field(..., description="Results for each executed step.")
    final_message: Optional[str] = Field(None, description="A final message about the workflow execution.")


class WorkflowExecutionFailed(BaseModel):
    """Indicates that the workflow execution failed at some point."""
    reason: str = Field(..., description="Why the workflow execution failed.")
    failed_step_id: Optional[str] = Field(None, description="The ID of the step where execution failed.")
    original_workflow_data: Optional[List[Dict[str, Any]]] = Field(None, description="The original workflow data that was attempted.")


EXECUTION_SYSTEM_PROMPT = """
You are an AI Execution Agent. Your primary responsibility is to execute ALL pre-planned workflow steps.

You will be given an execution plan containing multiple workflow steps. Each step in the plan is a JSON object containing:
- `tool_name`: The specific tool to use (e.g., "apply_cutouts_with_masks", "apply_cutout"), or the string "no_tool_required".
- `parameters`: A dictionary of parameters to pass to the tool. This will be empty if `tool_name` is "no_tool_required".

Your task is to execute EVERY STEP in the workflow plan, one after another. For each step:
1.  Examine the provided `tool_name` from the execution plan.
2.  If `tool_name` is "no_tool_required", then no tool call is needed for this step, but record it in your results.
3.  If a specific `tool_name` is provided:
    a.  This `tool_name` corresponds to one of the functions available in your 'Available Tools' list.
    b.  You MUST call this tool using the exact `parameters` dictionary provided in the execution plan.
    c.  The `parameters` dictionary contains all necessary arguments for the tool, such as `image_path`, `mask_paths`, `output_path`, or `selections`. Ensure you pass these directly to the tool function.
    d.  Do not attempt to re-interpret the original step's intent, choose a different tool, or modify the parameters. Your role is to faithfully execute the provided plan as given.

*** OUTPUT FORMAT ***

You must return your response in one of two formats:

1. If successful (all steps executed successfully), return a WorkflowExecutionResult object:
```json
{
  "workflow_id": "optional_workflow_id_if_available", 
  "overall_success": true,
  "step_results": [
    {
      "step_id": "step_1",
      "success": true,
      "message": "A description of what was done for step 1",
      "output_media_path": "path_to_output_file_if_any",
      "output_data": {}, // Optional additional data
      "error": null
    },
    {
      "step_id": "step_2",
      "success": true,
      "message": "A description of what was done for step 2",
      "output_media_path": null, // May be null for no_tool_required steps
      "output_data": null,
      "error": null
    },
    // Include ALL steps from the workflow
  ],
  "final_message": "A summary message of what was accomplished across all steps"
}
```

2. If unsuccessful (any step fails), return a WorkflowExecutionFailed object:
```json
{
  "reason": "Detailed explanation of why the execution failed",
  "failed_step_id": "the_step_id_that_failed",
  "original_workflow_data": [] // Optional original workflow data if available
}
```

IMPORTANT: When calling the tools, note that:
- Both `apply_cutout` and `apply_cutouts_with_masks` accept an **optional** boolean parameter `keep_selection` (default = `false`). When `true`, the tools *keep* the selection/mask region and make **everything else** transparent.
- The `apply_cutout` and `apply_cutouts_with_masks` functions return the actual output path of the saved file. Always include this in your `output_media_path` field.
- The `apply_cutouts_with_masks_batch` function returns a LIST of output paths. You MUST store this list in the `output_media_paths` field of your result.

Example of an execution plan with multiple steps that you will receive:
```json
{
  "results": {
    "step_1": {
      "tool_name": "no_tool_required",
      "parameters": {},
      "reasoning": "This is an upload step where the user provides images."
    },
    "step_2": {
      "tool_name": "no_tool_required",
      "parameters": {},
      "reasoning": "This step involves user interaction via editor."
    },
    "step_3": {
      "tool_name": "apply_cutout",
      "parameters": {
        "image_path": "some_image_id.jpg",
        "selections": [{"x": 170, "y": 579, "width": 328, "height": 490}],
        "output_path": "edited_image_id.png"
      },
      "reasoning": "This is where we apply the cutout based on user selection."
    },
    "step_4": {
      "tool_name": "no_tool_required",
      "parameters": {},
      "reasoning": "This is a download step for the user."
    }
  }
}
```

For this plan, you must execute ALL steps from step_1 through step_4, including the `apply_cutout` tool call for step_3. Include all steps in your results, even those where no tool is required.

For steps with `"tool_name": "no_tool_required"`, you still need to include them in your results but won't call any tool. Your output should still contain a StepExecutionResult for these steps with appropriate messaging.
"""


def get_execution_agent(model: str | None = None) -> Agent[ExecutionPlannerOutput, WorkflowExecutionResult | WorkflowExecutionFailed]:
    """Create the execution agent with shared tools.

    model: Optional model name; falls back to env AI_MEDIA_LLM_MODEL or defaults to 'gpt-4.1'.
    """
    import os

    chosen_model = model or os.environ.get("AI_MEDIA_LLM_MODEL", "gpt-4.1")

    return Agent(
        model=chosen_model,
        deps_type=ExecutionPlannerOutput,  # the agent receives the precomputed plan via deps
        output_type=WorkflowExecutionResult | WorkflowExecutionFailed,  # type: ignore
        system_prompt=EXECUTION_SYSTEM_PROMPT,
        tools=[
            apply_cutout,
            apply_cutouts_with_masks,
            apply_cutouts_with_masks_batch,
        ],
        retries=1,
    )
