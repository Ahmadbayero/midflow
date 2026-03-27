from __future__ import annotations

from typing import Any, Dict, List, Optional, Literal

from pydantic import BaseModel, Field


class WorkflowToolConfig(BaseModel):
    name: str
    params: Dict[str, Any] = Field(default_factory=dict)


class WorkflowUISpec(BaseModel):
    component_type: str
    props: Dict[str, Any] = Field(default_factory=dict)


class WorkflowStepSpec(BaseModel):
    id: str
    kind: Literal[
        "upload",
        "analyze_video",
        "generate",
        "style",
        "blend",
        "upscale",
        "video_generate",
        "video_style",
        "video_character_replace",
        "video_lipsync",
        "auto_caption",
        "tts",
        "download",
        "custom_tool",
    ]
    title: str
    description: Optional[str] = None
    input_from: List[str] = Field(default_factory=list)
    tool: Optional[WorkflowToolConfig] = None
    ui: Optional[WorkflowUISpec] = None


class WorkflowSpec(BaseModel):
    id: str
    name: str
    version: int = 1
    steps: List[WorkflowStepSpec] = Field(default_factory=list)
