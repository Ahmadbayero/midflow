from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class ToolCreditSpec(BaseModel):
    """Credits/cost model for a tool.

    - per_call: credits consumed when the tool is invoked once
    - per_artifact: credits consumed per produced artifact (if applicable)
    """

    per_call: int = Field(default=0)
    per_artifact: int = Field(default=0)


class ToolOutputSpec(BaseModel):
    """Describe an output artifact produced by a tool."""

    type: str = Field(..., description="MIME-like type, e.g., image/png, mask/binary, application/json")
    description: Optional[str] = Field(default=None)


class ToolAdapterSpec(BaseModel):
    """How a tool is executed at runtime.

    kind: where the execution is delegated
      - "celery": send_task to a Celery worker
      - "local":  in-process function call (e.g., provider SDK)

    celery_task: required if kind == "celery"; name of the Celery task

    param_mapping: maps external (MCP/API) param names -> adapter-side param names
      Example: {"image_uri": "image_path", "output_uri": "output_path"}

    uri_params: list of param names that contain URIs (for normalization to paths at the boundary)
      For nested arrays/objects (e.g. batch items), use dotted paths like "items[].image_uri"

    passthrough_params: params forwarded as-is if present (e.g., owner_id, workflow_id, step_id)
    """

    kind: Literal["celery", "local"] = Field(...)
    celery_task: Optional[str] = Field(default=None)
    param_mapping: Dict[str, str] = Field(default_factory=dict)
    uri_params: List[str] = Field(default_factory=list)
    passthrough_params: List[str] = Field(default_factory=list)


class ToolSpec(BaseModel):
    """Declarative tool specification discoverable by planners and the MCP server."""

    name: str = Field(..., description="Fully qualified tool name, e.g., vision.apply_cutout")
    title: Optional[str] = Field(default=None, description="Short display name")
    description: str = Field(..., description="LLM-friendly description of what the tool does")
    kind: Literal["analysis", "edit", "utility"] = Field(..., description="Category for planning")
    params_schema: Dict[str, Any] = Field(..., description="JSONSchema for tool input parameters")
    outputs: List[ToolOutputSpec] = Field(default_factory=list)
    adapter: ToolAdapterSpec = Field(...)
    batchable: bool = Field(default=False)
    tags: List[str] = Field(default_factory=list)
    allow_in_planner: bool = Field(default=True)
    credits: ToolCreditSpec = Field(default_factory=ToolCreditSpec)


def string_param(
    description: str,
    required: bool = True,
    pattern: Optional[str] = None,
    enum: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Helper for string-typed JSONSchema parameters.

    The `required` flag is currently handled by the enclosing object schema's
    "required" list; it is accepted here for backwards compatibility but not
    used directly.
    """
    schema: Dict[str, Any] = {"type": "string", "description": description}
    if pattern:
        schema["pattern"] = pattern
    if enum is not None:
        schema["enum"] = list(enum)
    return schema


def boolean_param(description: str, required: bool = False, default: Optional[bool] = None) -> Dict[str, Any]:
    schema: Dict[str, Any] = {"type": "boolean", "description": description}
    if default is not None:
        schema["default"] = default
    return schema


def array_param(description: str, items: Dict[str, Any], required: bool = False) -> Dict[str, Any]:
    return {"type": "array", "description": description, "items": items}


def object_param(description: str, properties: Dict[str, Any], required_keys: Optional[List[str]] = None) -> Dict[str, Any]:
    schema: Dict[str, Any] = {"type": "object", "description": description, "properties": properties}
    if required_keys:
        schema["required"] = required_keys
    return schema
