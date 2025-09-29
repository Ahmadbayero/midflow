"""
Shared dataclass-based dependencies for agents.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional, List, Dict, Any
import uuid


@dataclass
class WorkflowDependencies:
    """Dependencies required for workflow generation and refinement agents.

    Keeps chat history context and session id without binding to any backend app.
    """
    task: str
    session_id: Optional[str] = field(default_factory=lambda: str(uuid.uuid4()))
    chat_history: Optional[List[Dict[str, Any]]] = None

    def __post_init__(self):
        self.original_task = self.task
        if self.chat_history is None:
            self.chat_history = []

    def get_formatted_chat_history(self, max_messages: int = 5) -> str:
        if not self.chat_history:
            return "No previous chat history."
        recent = self.chat_history[-max_messages:] if len(self.chat_history) > max_messages else self.chat_history
        lines = ["Chat history summary:"]
        for m in recent:
            role = m.get("role", "unknown").capitalize()
            content = m.get("content", "")
            lines.append(f"{role}: {content}\n")
        return "\n".join(lines)
