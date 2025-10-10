"""
Validation models for workflow execution readiness checks.
"""
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any


class ValidationBlocker(BaseModel):
    """A specific blocker preventing workflow execution."""
    step_id: str = Field(..., description="ID of the step with the issue")
    step_title: str = Field(..., description="Human-readable step title")
    issue: str = Field(..., description="Description of what's blocking execution")
    suggestion: str = Field(..., description="Actionable suggestion to resolve the blocker")


class ValidationResult(BaseModel):
    """Result of workflow execution validation."""
    ready: bool = Field(..., description="Whether workflow is ready to execute")
    blockers: List[ValidationBlocker] = Field(default_factory=list, description="List of issues preventing execution")
    warnings: List[str] = Field(default_factory=list, description="Non-blocking warnings")
    suggestions: List[str] = Field(default_factory=list, description="General suggestions to improve the workflow")
    summary: str = Field(..., description="Human-readable summary of validation status")


class ValidationFailed(BaseModel):
    """Validation agent failed to analyze the workflow."""
    reason: str = Field(..., description="Why validation failed")
    fallback_ready: bool = Field(default=False, description="Fallback basic validation result")
