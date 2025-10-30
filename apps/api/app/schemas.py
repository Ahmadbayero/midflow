from __future__ import annotations
from typing import Optional, Any, Dict, List
from pydantic import BaseModel


class ChatMessage(BaseModel):
    role: str
    content: str


class CreateWorkflowRequest(BaseModel):
    task: str
    chat_history: Optional[List[Dict[str, Any]]] = None
    llm_model: Optional[str] = None


class RefineWorkflowRequest(BaseModel):
    original_task: str
    # Optional free-form refinement text from the user (e.g., "insert a verification step after step 6")
    refinement_request: Optional[str] = None
    current_steps: List[Dict[str, Any]]
    media_contexts: Optional[List[Dict[str, Any]]] = None
    chat_history: Optional[List[Dict[str, Any]]] = None
    llm_model: Optional[str] = None
    # Optional: pass the previous plan (graph_spec) so backend can refine instead of rebuild
    previous_graph_spec: Optional[Dict[str, Any]] = None


class PlanExecutionRequest(BaseModel):
    steps: List[Dict[str, Any]]


class ExecuteWorkflowRequest(BaseModel):
    # Legacy execution (Celery) accepts a plan blob
    plan: Optional[Dict[str, Any]] = None
    # New step-first orchestration path when graph_spec is present
    graph_spec: Optional[Dict[str, Any]] = None
    steps: Optional[List[Dict[str, Any]]] = None
    dataset_assets: Optional[List["DatasetAsset"]] = None
    run_ctx: Optional[Dict[str, Any]] = None
    run_id: Optional[str] = None
    # Shared
    workflow_id: Optional[str] = None
    llm_model: Optional[str] = None


class CutoutRequest(BaseModel):
    image_path: str
    selections: List[Dict[str, Any]]
    output_path: str
    keep_selection: Optional[bool] = False
    # Context
    workflow_id: Optional[str] = None
    step_id: Optional[str] = None


class CutoutsWithMasksRequest(BaseModel):
    image_path: str
    mask_paths: List[str]
    output_path: str
    keep_selection: Optional[bool] = False
    # Context
    workflow_id: Optional[str] = None
    step_id: Optional[str] = None


class CutoutsBatchRequest(BaseModel):
    batch_data: List[Dict[str, Any]]
    keep_selection: Optional[bool] = False
    # Context
    workflow_id: Optional[str] = None
    step_id: Optional[str] = None


class VisionSelectMasksRequest(BaseModel):
    exemplar_overlay_abs_path: str
    targets: List[Dict[str, str]]
    user_request: Optional[str] = None
    batch_size: Optional[int] = 5
    # Context
    workflow_id: Optional[str] = None
    step_id: Optional[str] = None


class AutoMaskAndSelectRequest(BaseModel):
    user_request: str
    exemplar_image_path: str
    exemplar_binary_mask_path: str
    exemplar_mask_data: Optional[Dict[str, Any]] = None
    targets: List[Dict[str, str]]
    options: Optional[Dict[str, Any]] = None
    # Context
    workflow_id: Optional[str] = None
    step_id: Optional[str] = None


class SaveWorkflowPayload(BaseModel):
    name: str
    # Support legacy string or new structured JSON
    request: Optional[Any] = None
    steps: Optional[List[Dict[str, Any]]] = None
    graph_spec: Optional[Dict[str, Any]] = None


class VisionManualSegmentRequest(BaseModel):
    filename: str
    box: Optional[List[int]] = None
    points: Optional[List[List[int]]] = None
    point_labels: Optional[List[int]] = None
    # Context
    workflow_id: Optional[str] = None
    step_id: Optional[str] = None


class OrchestrateBatchCutoutsItem(BaseModel):
    media_id: Optional[str] = None
    image_uri: str
    mask_uris: List[str] = []


class OrchestrateBatchCutoutsRequest(BaseModel):
    items: List[OrchestrateBatchCutoutsItem]
    output_uri_template: str
    workflow_id: Optional[str] = None
    step_id: Optional[str] = None
    run_id: Optional[str] = None


class BuildAutoMaskCutoutPlanRequest(BaseModel):
    dataset_key: Optional[str] = "dataset.assets"


class DatasetAsset(BaseModel):
    media_id: str
    image_uri: str


class ExecutePlanV2Request(BaseModel):
    plan: Dict[str, Any]
    run_ctx: Dict[str, Any]
    dataset_assets: List[DatasetAsset]
    run_id: Optional[str] = None


class BuildPlanV2LLMRequest(BaseModel):
    request_text: str
    dataset_key: Optional[str] = "dataset.assets"
    allowed_tools: Optional[List[str]] = None
    dataset_summary: Optional[str] = None
    llm_model: Optional[str] = None


class BuildPlanFromStepsRequest(BaseModel):
    steps: List[Dict[str, Any]]
    dataset_key: Optional[str] = "dataset.assets"
    allowed_tools: Optional[List[str]] = None
    dataset_summary: Optional[str] = None
    # Optional refinement text to guide the planner how to modify the plan/steps
    refinement_request: Optional[str] = None
    previous_plan: Optional[Dict[str, Any]] = None
    llm_model: Optional[str] = None


class OrchestrateAutoMaskAndCutoutTarget(BaseModel):
    media_id: str
    image_uri: str


class OrchestrateAutoMaskAndCutoutRequest(BaseModel):
    user_request: str
    exemplar_image_uri: str
    exemplar_binary_mask_uri: str
    targets: List[OrchestrateAutoMaskAndCutoutTarget]
    output_uri_template: str
    workflow_id: Optional[str] = None
    step_id: Optional[str] = None
    run_id: Optional[str] = None


class ValidateWorkflowExecutionRequest(BaseModel):
    workflow_intent: str
    steps: List[Dict[str, Any]]
    graph_spec: Optional[Dict[str, Any]] = None
    step_node_map: Optional[Dict[str, List[str]]] = None
    step_contexts: Dict[str, Dict[str, Any]]
    llm_model: Optional[str] = None


class ImageGenItem(BaseModel):
    media_id: Optional[str] = None
    image_path: str
    mask_paths: Optional[List[str]] = None
    output_path: str
    # Optional per-item prompt to support different prompts per image
    prompt: Optional[str] = None
    # Reserved for future per-item options
    options: Optional[Dict[str, Any]] = None


class ImageGenerateRequest(BaseModel):
    mode: str  # e.g., "inpaint"
    provider_id: str  # e.g., "replicate"
    model_id: str  # e.g., "bytedance/seededit-3.0"
    prompt: Optional[str] = None
    options: Optional[Dict[str, Any]] = None
    items: List[ImageGenItem]
    # Context
    workflow_id: Optional[str] = None
    step_id: Optional[str] = None


class ImageUpscaleItem(BaseModel):
    media_id: Optional[str] = None
    image_path: str
    output_path: str
    options: Optional[Dict[str, Any]] = None


class ImageUpscaleRequest(BaseModel):
    provider_id: str
    model_id: str
    options: Optional[Dict[str, Any]] = None
    items: List[ImageUpscaleItem]
    # Context
    workflow_id: Optional[str] = None
    step_id: Optional[str] = None
