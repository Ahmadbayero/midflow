"""
Shared workflow models (Pydantic) for workflows and steps.
"""
from typing import List, Optional, Dict, Any
from pydantic import BaseModel, Field, model_validator
import uuid


class WorkflowParameter(BaseModel):
    """A parameter for a workflow step."""
    key: str = Field(..., description="The key or ID for the parameter, used for data handling.")
    label: str = Field(..., description="The human-readable label for the input field.")
    default_value: Optional[str] = Field(None, description="An optional default value for the input field.")


class WorkflowStep(BaseModel):
    """A single step in a media editing workflow."""
    id: str = Field(default_factory=lambda: str(uuid.uuid4()), description="Unique identifier for the step")
    title: str = Field(..., description="Title of the workflow step")
    header_title: Optional[str] = Field(None, description="Optional creator-facing header label for the step")
    description: str = Field(..., description="Brief, action-oriented description of this step")
    component_type: str = Field(..., description="UI component type (e.g., 'upload', 'input_text', 'button_action', 'display_info')")
    required_parameters: List[WorkflowParameter] = Field(default_factory=list, description="List of parameters required for this step, applicable mainly for 'input_text'.")
    origin: Optional[str] = Field(
        None,
        description="Indicates how this step was created (e.g., 'agent' for arranger-generated, 'manual' for user-added)",
    )
    requires_editor_input: Optional[bool] = Field(None, description="Indicates if this step requires manual input via the editor.")
    editor_mode: Optional[str] = Field(None, description="Specifies the mode the editor should operate in (e.g., 'detection_verification', 'foreground_selection').")
    editor_prompt: Optional[str] = Field(None, description="A prompt to display to the user in the editor interface for this step.")
    preloaded_editor_selections: Optional[List[Dict[str, Any]]] = Field(None, description="Optional preloaded selections for the editor, with coordinates, dimensions, and type.")
    media: Optional[List[Dict[str, Any]]] = Field(None, description="Media items associated with this step, typically for 'upload' steps or steps that produce media.")
    selections: Optional[List[Dict[str, Any]]] = Field(None, description="User-made selections associated with this step, typically from editor interactions.")
    media_source_step_id: Optional[str] = Field(None, description="ID of the step from which media should be sourced for this editor step (e.g., an earlier upload step).")
    allowed_file_types: Optional[List[str]] = Field(None, description="Specifies the allowed file types for an upload step (e.g., ['image', 'video']).")
    max_files: Optional[int] = Field(None, description="Specifies the maximum number of files allowed for an upload step.")
    advanced_defaults: Optional[Dict[str, Any]] = Field(None, description="Optional seeded defaults for advanced model controls and per-step toggles.")
    supports_manual_mask_creation: Optional[bool] = Field(None, description="If true, this step supports both auto-generation and manual mask creation, showing two buttons to let the user choose.")
    chat_messages: Optional[List[Dict[str, Any]]] = Field(None, description="Optional chat history for chat-agent workflow steps.")
    chat_agent_draft: Optional[Dict[str, Any]] = Field(None, description="Optional pending downstream rewrite proposal for chat-agent workflow steps.")


class Workflow(BaseModel):
    """A complete workflow for a media editing task."""
    id: str = Field(default_factory=lambda: str(uuid.uuid4()), description="Unique identifier for the workflow")
    task: str = Field(..., description="The original task description provided by the user")
    steps: List[WorkflowStep] = Field(..., description="Sequence of steps to complete the task")
    graph_spec: Optional[Dict[str, Any]] = Field(
        None,
        description="Optional DAG plan (PlanV2 JSON) derived from steps; used by the orchestrator.",
    )


# For representing details of an uploaded media file for context
class UploadedMediaContext(BaseModel):
    file_path_on_server: str = Field(..., description="The server-side path or identifier for the uploaded file.")
    original_file_name: str = Field(..., description="The original name of the uploaded file.")
    media_type: str = Field(..., description="The type of media, e.g., 'image/jpeg', 'video/mp4'.")
    width: Optional[int] = Field(None, description="Width of the media in pixels, if applicable.")
    height: Optional[int] = Field(None, description="Height of the media in pixels, if applicable.")
    source_step_id: str = Field(..., description="The ID of the workflow step that sourced this media.")
    media_source_step_id: Optional[str] = Field(None, description="ID of the step from which media should be sourced for this editor step, if different from current step.")


class WorkflowGenerationFailed(BaseModel):
    """Indicates that workflow generation failed."""
    reason: str = Field(..., description="Reason why workflow generation failed")
    original_task: str = Field(..., description="The original task from the user")
    suggestions: Optional[List[str]] = Field(None, description="Suggested alternative tasks or approaches")


class WorkflowRequest(BaseModel):
    """Request model for workflow generation."""
    task: str
    llm_model: Optional[str] = None
    session_id: Optional[str] = None
    chat_history: Optional[List[Dict[str, Any]]] = None


class WorkflowRefinementRequest(BaseModel):
    """Request model for workflow refinement."""
    original_task: str
    current_workflow_steps: List[WorkflowStep]
    media_contexts: List[UploadedMediaContext]
    llm_model: Optional[str] = None
    session_id: Optional[str] = None
    chat_history: Optional[List[Dict[str, Any]]] = None


class WorkflowResponse(BaseModel):
    """Response model for workflow generation."""
    success: bool
    message: str
    workflow_id: Optional[str] = None
    task: Optional[str] = None
    steps: Optional[List[Dict[str, Any]]] = None
    graph_spec: Optional[Dict[str, Any]] = None
    error: Optional[str] = None
    suggestions: Optional[List[str]] = None


class StepExecutionResult(BaseModel):
    """Result of a step execution."""
    step_id: str
    success: bool
    message: str
    output_media_path: Optional[str] = None
    output_media_paths: Optional[List[str]] = None
    output_data: Optional[Dict[str, Any]] = None
    error: Optional[str] = None


class WorkflowExecuteRequest(BaseModel):
    """Request model for workflow execution."""
    workflow_id: str
    workflow_data: List[Dict[str, Any]]
    llm_model: Optional[str] = None


class WorkflowExecuteResponse(BaseModel):
    """Response model for workflow execution."""
    success: bool
    message: str
    execution_results: Optional[List[Dict[str, Any]]] = None
    steps: Optional[List[Dict[str, Any]]] = None
    error: Optional[str] = None


class WorkflowExecutionDeps(BaseModel):
    """Dependencies and data for workflow execution."""
    workflow_id: str
    steps: Dict[str, WorkflowStep]
    llm_model: Optional[str] = None

    @model_validator(mode='before')
    @classmethod
    def organize_steps_by_id(cls, data: Any) -> Any:
        if isinstance(data, dict):
            raw_steps_list = data.get('steps')
            if isinstance(raw_steps_list, list):
                steps_dict: Dict[str, Dict[str, Any]] = {}
                for step_payload_dict in raw_steps_list:
                    if isinstance(step_payload_dict, dict) and 'id' in step_payload_dict:
                        steps_dict[step_payload_dict['id']] = step_payload_dict
                    else:
                        pass
                data['steps'] = steps_dict
        return data
