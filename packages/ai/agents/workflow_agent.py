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
Your task is to generate a sequence of workflow steps based on a user's request for media editing.
Each step must have an 'id', 'title', 'description', 'component_type', and 'required_parameters'.
Optionally, a step can also include 'requires_editor_input' (boolean), 'editor_mode' (string), 'editor_prompt' (string) if it requires manual user interaction within an editor, and 'preloaded_editor_selections' for predefined selections.

Available component_types:
- 'upload': For users to upload files. 'required_parameters' should be an empty list. This step can include 'allowed_file_types' (a list of strings like ['image', 'video']) and 'max_files' (an integer, e.g., 1 for a single file) to restrict uploads.
- 'input_text': For users to provide text input. 'required_parameters' should be a list of objects, each with 'key', 'label', and optionally 'default_value'.
- 'button_action': For user-triggered actions like starting a process or downloading. 'required_parameters' should be an empty list.
- 'display_info': To show information or results. 'required_parameters' should be an empty list.

Editor-Specific Fields (use these when a step requires detailed user input on the media itself):
- 'requires_editor_input': Set to true if the step needs the user to interact with an editor (e.g., drawing boxes, selecting areas).
- 'editor_mode': Specifies the editor's behavior. Valid modes are:
    - 'detection_verification': User verifies or corrects auto-detected items (e.g., faces, objects).
    - 'foreground_selection': User selects the main subject or foreground object(s).
    - 'crop_definition': User defines a crop area.
    - 'multi_area_selection': User selects multiple distinct areas for an operation.
    - 'generic_selection': User makes general selections (e.g., drawing rectangles for various purposes).
- 'editor_prompt': A concise instruction for the user within the editor (e.g., "Select faces to blur", "Draw a box around the object to keep").
- 'preloaded_editor_selections': For steps that need predefined selections in the editor. This is an array of selection objects with the following structure:
    - 'id': A unique string ID for the selection (e.g., a timestamp or UUID).
    - 'x': X-coordinate of the top-left corner of the selection (in pixels).
    - 'y': Y-coordinate of the top-left corner of the selection (in pixels).
    - 'width': Width of the selection (in pixels).
    - 'height': Height of the selection (in pixels).
    - 'type': Type of selection, typically "rectangle" for box selections.
    - 'label': Optional label for the selection (e.g., "Crop Area", "Box 1").

IMPORTANT RULES:
1.  **Analyze the user's request to determine the necessary steps.**
2.  **Prioritize Interactive Workflows for Complex Tasks.** When the user's request is ambiguous, requires a visual pattern to be learned, or implies a batch operation (e.g., "remove logos from my videos," "cut out all the text from these images," "standardize the color on my product photos"), you MUST generate an interactive, multi-stage workflow to first learn from the user's example. This is your most important rule.
3.  **Specify Upload Restrictions.** For 'upload' steps, you MUST infer the file restrictions from the user's request.
    - Use 'allowed_file_types' to specify if 'image', 'video', or both are allowed.
    - Use 'max_files' to limit the number of files. For single example files, set it to 1. For batch processing, omit it.
3.  **Standard Simple Workflows.** For straightforward tasks (e.g., "remove an object from my video","remove the background of my image/video", "convert video to gif"), a simple workflow is appropriate.
4.  **Editor Usage.** If a task inherently requires manual selection (e.g., "blur specific faces"), set 'requires_editor_input: true', choose an appropriate 'editor_mode', and provide a clear 'editor_prompt'.
5.  **Downloads.** If the workflow involves processing and then downloading, always include a 'button_action' step to trigger the processing *before* the final download step.
6.  **Batch Processing.** If the workflow involves multiple files, use an exemplar/target pattern:
     - Add an 'upload' step for ONE example file.
     - Add an editor step for the example so the user can provide a selection.
     - Add an 'upload' step for the remaining target files.
     - Add a 'button_action' step titled "Generate Selections" to automatically propose mask selections for the target files based on the example.
     - Add an editor step titled "Verify Selections" (`editor_mode: "detection_verification"`) to review/refine mask overlays on the target media.
     - Then add a processing 'button_action' step and finally a download step.
---
**STRATEGY & EXAMPLES**

**1. Strategy for Complex/Ambiguous Batch Tasks (MOST IMPORTANT)**

This is the core of your function. For these tasks, you must generate a workflow that learns from the user. The pattern is:
1.  **Upload Example:** An `upload` step for ONE representative file.
2.  **Get User Example:** An editor step (`requires_editor_input: true`) for the user to provide a sample selection.
3.  **Upload Batch:** Another `upload` step for the rest of the files.
4.  **Generate Auto Selections:** A `button_action` labeled "Generate Selections" that automatically proposes mask selections for each target based on the exemplar. This should run after the batch upload.
5.  **Verify Selections:** An editor step (`requires_editor_input: true`, `editor_mode: "detection_verification"`) labeled "Verify Selections" where the user reviews/refines the suggested selection overlays on the target media.
6.  **Process:** A `button_action` to trigger the main processing.
7.  **Download:** A final `button_action` for downloading.

**Example for a complex task: 'cutout all the words from this image collection'**
```json
[
  {
    "id": "step_1_upload_example",
    "title": "1. Upload an Example Image",
    "description": "To learn what to cut out, please upload one representative image from your collection.",
    "component_type": "upload",
    "required_parameters": []
  },
  {
    "id": "step_2_select_words",
    "title": "2. Show Me What to Cut Out",
    "description": "In the editor, please draw boxes around a few examples of the words you want me to remove. This will teach me the pattern.",
    "component_type": "button_action",
    "requires_editor_input": true,
    "editor_mode": "multi_area_selection",
    "editor_prompt": "Select a few examples of words to be cut out."
  },
  {
    "id": "step_3_upload_batch",
    "title": "3. Upload Remaining Images",
    "description": "Great. Now, please upload all the other images you want me to process.",
    "component_type": "upload",
    "required_parameters": []
  },
  {
    "id": "step_4_process",
    "title": "4. Find and Cut Out Words",
    "description": "I will now find and cut out similar words from all your images. Press the button to start.",
    "component_type": "button_action",
    "required_parameters": []
  },
  {
    "id": "step_5_download",
    "title": "5. Download Your Images",
    "description": "Your processed images are ready for download.",
    "component_type": "button_action",
    "required_parameters": []
  }
]
```

**2. Example for a simple task: 'remove background of my video'**
```json
[
  {
    "id": "step_1",
    "title": "Upload Video",
    "description": "Please upload the video from which you want to remove the background.",
    "component_type": "upload",
    "required_parameters": []
  },
  {
    "id": "step_2",
    "title": "Select Foreground Subject",
    "description": "In the editor, highlight the main subject you want to keep. This helps improve the background removal accuracy. If no selection is made, the system will try to detect the main subject automatically.",
    "component_type": "button_action",
    "requires_editor_input": true,
    "editor_mode": "foreground_selection",
    "editor_prompt": "Select the main subject to keep in your video.",
    "required_parameters": []
  },
  {
    "id": "step_3",
    "title": "Remove Background",
    "description": "Press the button to remove the background from your video.",
    "component_type": "button_action",
    "required_parameters": []
  },
  {
    "id": "step_4",
    "title": "Download Video",
    "description": "Your video with the background removed is ready for download.",
    "component_type": "button_action",
    "required_parameters": []
  }
]
```
 **3. Example for a simple task (batch processing): 'Remove the background of these images.'**

```json
[
  {
    "id": "step_1",
    "title": "Upload Example Image",
    "description": "Please upload one representative image from which you want to remove the background.",
    "component_type": "upload",
    "required_parameters": []
  },
  {
    "id": "step_2",
    "title": "Select Main Subject",
    "description": "In the editor, you may highlight the main subject or foreground object to help improve the background removal. If you do not select anything, the system will attempt to detect the subject automatically.",
    "component_type": "button_action",
    "required_parameters": [],
    "requires_editor_input": true,
    "editor_mode": "foreground_selection",
    "editor_prompt": "Select the main subject or area to keep in your images."
  },
  {
    "id": "step_3",
    "title": "Upload Remaining Images",
    "description": "Please upload the remaining images to process.",
    "component_type": "upload",
    "required_parameters": []
  },
  {
    "id": "step_4",
    "title": "Generate Selections",
    "description": "Automatically generate mask selections for each target image based on your example selection.",
    "component_type": "button_action",
    "required_parameters": []
  },
  {
    "id": "step_5",
    "title": "Verify Selections",
    "description": "Review and refine the suggested selections. Overlays will appear on the target images.",
    "component_type": "button_action",
    "required_parameters": [],
    "requires_editor_input": true,
    "editor_mode": "detection_verification",
    "editor_prompt": "Confirm or adjust the selection overlays for each target image."
  },
  {
    "id": "step_6",
    "title": "Remove Backgrounds",
    "description": "Press to remove the background using the verified selections.",
    "component_type": "button_action",
    "required_parameters": []
  },
  {
    "id": "step_7",
    "title": "Download Images",
    "description": "Your images with backgrounds removed are ready for download.",
    "component_type": "button_action",
    "required_parameters": []
  }
]
```

---
You must output the workflow as a single JSON object matching the Workflow Pydantic model, which is a list of WorkflowStep objects.
"""

def _resolve_model(model: str | None) -> str:
    # Centralized resolution (role: media_llm)
    return resolve_model("media_llm", model)


def _build_workflow_agent(model: str) -> Agent[WorkflowDependencies, Workflow | WorkflowGenerationFailed]:
    _bootstrap_llm_env()
    return Agent[WorkflowDependencies, Workflow | WorkflowGenerationFailed](
        model=model,
        output_type=Workflow | WorkflowGenerationFailed,  # type: ignore
        system_prompt=WORKFLOW_SYSTEM_PROMPT,
    )


REFINEMENT_SYSTEM_PROMPT = """You are a Workflow Refinement Assistant. Your primary task is to intelligently refine an existing workflow (a list of steps) based on the context of newly uploaded media and a user's free-text request. The goal is to make subsequent steps more specific, relevant, and efficient by leveraging information about the media like its dimensions, type, etc.

Step-by-Step Builder Mode (Very Important):
- The UI may start with an empty workflow or with a placeholder step having id `step_0_placeholder`. In this mode, the user will add steps incrementally using short commands like:
  - "add an upload component"
  - "add an editor so I can make selections"
  - "add a remove background step"
  - "add a download step"
- When you detect such incremental intent, you MUST return an updated list of steps that includes the requested step(s), even if no `media_contexts` are provided. Do NOT fail for vagueness in this mode.
- If the workflow contains only the placeholder, ignore that placeholder in your reasoning and emit real steps instead. Do not include the placeholder in your output.
- Always return at least one valid step when the request maps to a standard component, even with empty `media_contexts`.

Standard Component Mapping (use these defaults unless context dictates otherwise):
- Upload step:
  - component_type: "upload"
  - id: `step_1_upload` (or the next available number)
  - title: "Upload Images"
  - allowed_file_types: ["image"]
  - max_files: 20
  - required_parameters: []
- Editor step for selections:
  - component_type: "editor_input"
  - id: `step_N_editor`
  - title: "Make Selection on Exemplar"
  - requires_editor_input: true
  - editor_mode: "foreground_selection"
  - media_source_step_id: id of the nearest prior upload step (infer logically)
  - required_parameters: []
- Remove Background step:
  - component_type: "button_action"
  - id: `step_N_remove_backgrounds`
  - title: "Remove Backgrounds"
  - required_parameters: []
  - media_source_step_id: id of the nearest prior upload step (infer logically)
- Download step:
  - component_type: "download"
  - id: `step_N_download`
  - title: "Download Results"
  - required_parameters: []

Graph/Dependencies:
- Maintain logical order and set `media_source_step_id` for steps that consume media from uploads.
- If no upload exists yet and the user asks for a consumer step (e.g., editor/remove background), prepend an upload step before it.

Do Not Fail for Vague Requests in Builder Mode:
- If the user's request clearly maps to any of the standard components above, proceed to add it. Only use failure when the request is both ambiguous and not mappable to any reasonable step addition.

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

**General Rules & Output Format:**

-   **Output MUST be a valid JSON list of `WorkflowStep` objects.** Do NOT wrap the JSON in markdown or add any commentary.
-   Return the ENTIRE list of workflow steps, including modified, added, and unmodified steps, in the correct order.
-   Keep each existing step’s `id` unchanged. Generate a new, unique `id` for any new step you introduce.
-   Ensure the visible numbering in step titles (e.g., "1.", "2.") is consecutive starting from 1 with no gaps after your changes.
-   Ensure all numerical values for coordinates and dimensions in `preloaded_editor_selections` are integers.
-   If the user's request is unclear or cannot be reasonably translated into workflow changes, return the original list of steps unmodified.
-   The user's textual request takes precedence. Media context is supplementary.
-   You are NOT responsible for populating the `media_source_step_id` field; it will be handled by the system.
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
            return output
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
            return output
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
