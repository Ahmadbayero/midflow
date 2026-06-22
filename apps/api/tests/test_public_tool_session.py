"""
Regression tests for public-tool-session analyze-reference-media flow.

Verifies that:
- Anonymous requests with public-tool-session workflow IDs bypass auth/credits.
- No _billing metadata is attached to the task payload.
- No runs table insertion or marketplace attribution occurs.
- Task status polling works without auth for ownerless (public-tool) tasks.
"""
import os
import sys
import uuid
from unittest.mock import patch, MagicMock, AsyncMock
from typing import Dict, Any

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# Mock ai.* modules if the package isn't importable in the test env
try:
    import ai.agents.errors_agent  # noqa: F401
except ImportError:
    import types
    def _make_mod(name, attrs=None):
        m = types.ModuleType(name)
        if attrs:
            for k, v in attrs.items():
                setattr(m, k, v)
        sys.modules[name] = m
        return m

    _make_mod("ai")
    _make_mod("ai.agents")
    _make_mod("ai.utils")
    _make_mod("ai.agents.errors_agent", {"rewrite_workflow_error_for_user": lambda *a, **k: str(a[0] if a else "error")})
    _make_mod("ai.utils.image_loader", {"is_supabase_storage_path": lambda *a, **k: False, "resolve_supabase_url": lambda *a, **k: None})
    _make_mod("ai.utils.tts_provider", {"is_tts_tool_available": lambda *a, **k: True})
    _make_mod("ai.agents.workflow_spec_compiler", {"build_plan_v2_from_spec": lambda *a, **k: {}})
    _make_mod("ai.agents.planner_v2", {"plan_workflow_v2": lambda *a, **k: {}})


class TestPublicToolSessionAnalyze:
    """Tests for public-tool-session bypass of billing and auth."""

    def test_public_tool_session_analyze_bypasses_auth_and_credits(self, mock_db):
        """Analyze with public-tool-session workflow_id should not require auth or credits."""
        from app.routers.ai import ai_video_clone_analyze
        from app.schemas import VideoCloneAnalyzeRequest

        payload = VideoCloneAnalyzeRequest(
            image_uris=["/static/uploads/test1.jpg"],
            workflow_id="public-tool-session:analyze-reference-media:abc123",
            step_id="step_1",
        )

        mock_task = MagicMock()
        mock_task.id = str(uuid.uuid4())

        with patch("app.routers.ai.celery_app") as mock_celery, \
             patch("app.routers.ai.db_enabled", return_value=True), \
             patch("app.routers.ai.db_insert", mock_db.insert), \
             patch("app.routers.ai.consume_credits") as mock_consume, \
             patch("app.routers.ai.get_credits") as mock_get_credits, \
             patch("app.routers.ai.ensure_defaults") as mock_ensure, \
             patch("app.routers.ai.get_or_create_run_marketplace_attribution") as mock_attr, \
             patch("app.routers.ai.record_task") as mock_record:

            mock_celery.send_task.return_value = mock_task

            result = ai_video_clone_analyze(
                payload=payload,
                request=MagicMock(),
                authorization=None,
            )

            assert result["status"] == "queued"
            assert result["task_id"] == mock_task.id

            # Auth/credit functions should NOT have been called
            mock_consume.assert_not_called()
            mock_get_credits.assert_not_called()
            mock_ensure.assert_not_called()

            # No runs insertion or marketplace attribution
            runs = mock_db.select_where("runs", {})
            assert len(runs) == 0
            mock_attr.assert_not_called()

            # record_task should have been called (for task polling to work)
            assert mock_record.called
            call_kwargs = mock_record.call_args
            task_payload = call_kwargs.kwargs.get("payload") or call_kwargs.args[2]
            assert "_billing" not in task_payload

    def test_public_tool_session_analyze_no_billing_in_task_payload(self, mock_db):
        """The task payload for public-tool sessions should not contain _billing."""
        from app.routers.ai import ai_video_clone_analyze
        from app.schemas import VideoCloneAnalyzeRequest

        payload = VideoCloneAnalyzeRequest(
            image_uris=["/static/uploads/test1.jpg", "/static/uploads/test2.jpg"],
            workflow_id="public-tool-session:analyze-reference-media:xyz789",
            step_id="step_1",
        )

        mock_task = MagicMock()
        mock_task.id = str(uuid.uuid4())

        captured_payload = {}

        def capture_record(task_id, task_type, task_payload, **kwargs):
            captured_payload.update(task_payload)

        with patch("app.routers.ai.celery_app") as mock_celery, \
             patch("app.routers.ai.db_enabled", return_value=True), \
             patch("app.routers.ai.db_insert", mock_db.insert), \
             patch("app.routers.ai.consume_credits"), \
             patch("app.routers.ai.record_task", side_effect=capture_record):

            mock_celery.send_task.return_value = mock_task

            ai_video_clone_analyze(
                payload=payload,
                request=MagicMock(),
                authorization=None,
            )

            assert "_billing" not in captured_payload
            assert captured_payload.get("workflow_id") == "public-tool-session:analyze-reference-media:xyz789"

    def test_non_public_analyze_still_requires_auth(self):
        """Non-public-tool analyze requests should still require auth."""
        from app.routers.ai import ai_video_clone_analyze
        from app.schemas import VideoCloneAnalyzeRequest
        from fastapi import HTTPException

        payload = VideoCloneAnalyzeRequest(
            image_uris=["/static/uploads/test1.jpg"],
            workflow_id=str(uuid.uuid4()),
            step_id="step_1",
        )

        with pytest.raises(HTTPException) as exc_info:
            ai_video_clone_analyze(
                payload=payload,
                request=MagicMock(),
                authorization=None,
            )
        assert exc_info.value.status_code == 401

    def test_task_status_allows_anonymous_for_ownerless_task(self, mock_db):
        """Task status endpoint should allow anonymous polling for tasks without owner_id."""
        from app.routers.core import get_task_status

        task_id = str(uuid.uuid4())
        mock_db.insert("tasks", {
            "id": task_id,
            "type": "ai.video_clone_analyze",
            "payload": {"workflow_id": "public-tool-session:analyze-reference-media:abc"},
            "status": "queued",
            "owner_id": None,
        })

        with patch("app.routers.core._get_task_record", return_value={
            "id": task_id,
            "type": "ai.video_clone_analyze",
            "payload": {"workflow_id": "public-tool-session:analyze-reference-media:abc"},
            "owner_id": None,
        }), patch("app.routers.core.get_task_status_payload", return_value={
            "task_id": task_id,
            "state": "PENDING",
        }):
            result = get_task_status(
                request=MagicMock(),
                task_id=task_id,
                authorization=None,
                api_token=None,
            )
            assert result["task_id"] == task_id
            assert result["state"] == "PENDING"

    def test_task_status_still_requires_auth_for_owned_task(self, mock_db):
        """Task status endpoint should still require auth for tasks with owner_id."""
        from app.routers.core import get_task_status
        from fastapi import HTTPException

        task_id = str(uuid.uuid4())
        owner_id = str(uuid.uuid4())

        with patch("app.routers.core._get_task_record", return_value={
            "id": task_id,
            "type": "ai.video_clone_analyze",
            "payload": {},
            "owner_id": owner_id,
        }):
            with pytest.raises(HTTPException) as exc_info:
                get_task_status(
                    request=MagicMock(),
                    task_id=task_id,
                    authorization=None,
                    api_token=None,
                )
            assert exc_info.value.status_code == 401
