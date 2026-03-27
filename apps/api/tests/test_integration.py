"""
Integration tests for full workflow lifecycle.

These tests verify the complete workflow experience:
- Create → Save → Load → Update → Delete
- Multi-step workflows with media and selections
- Workflow persistence across operations
"""
import os
import sys
import pytest
import uuid
from unittest.mock import patch, MagicMock
from typing import Dict, Any, List

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


class TestWorkflowLifecycle:
    """Test complete workflow lifecycle."""
    
    def test_full_workflow_lifecycle(self, mock_db, mock_storage, mock_owner_id):
        """Test create → update → fetch → delete workflow lifecycle."""
        from app.routers.workflows import (
            create_workflow,
            get_workflow,
            update_workflow,
            delete_workflow,
        )
        
        # Step 1: Create a workflow
        create_payload = {
            "name": "Lifecycle Test Workflow",
            "request": {"user_request": "test lifecycle"},
            "steps": [
                {
                    "id": "step_1_upload",
                    "title": "Upload",
                    "component_type": "upload",
                    "media": [],
                },
                {
                    "id": "step_2_process",
                    "title": "Process",
                    "component_type": "button_action",
                },
            ],
        }
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_insert", mock_db.insert), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update), \
             patch("app.routers.workflows.db_delete_where", mock_db.delete_where), \
             patch("app.routers.workflows.delete_from_bucket", mock_storage.delete), \
             patch("os.path.exists", return_value=False), \
             patch("os.getenv", return_value="/static"):
            
            # Create
            created = create_workflow(
                payload=create_payload,
                authorization="Bearer test-token",
            )
            wf_id = created["id"]
            assert created["name"] == "Lifecycle Test Workflow"
            assert len(created["steps"]) == 2
            
            # Fetch
            fetched = get_workflow(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            assert fetched["id"] == wf_id
            assert fetched["name"] == "Lifecycle Test Workflow"
            
            # Update
            updated = update_workflow(
                workflow_id=wf_id,
                payload={"name": "Updated Lifecycle Workflow"},
                authorization="Bearer test-token",
            )
            assert updated["name"] == "Updated Lifecycle Workflow"
            
            # Delete
            deleted = delete_workflow(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            assert deleted["success"] is True
            
            # Verify deletion
            remaining = mock_db.select_where("workflows", {"id": wf_id})
            assert len(remaining) == 0
    
    def test_workflow_with_media_and_selections_lifecycle(
        self, mock_db, mock_storage, mock_owner_id
    ):
        """Test workflow lifecycle with media uploads and selections."""
        from app.routers.workflows import (
            create_workflow,
            update_workflow,
            get_workflow,
            delete_workflow,
        )
        
        # Step 1: Create empty workflow
        create_payload = {
            "name": "Media Test Workflow",
            "steps": [
                {
                    "id": "step_1_upload",
                    "title": "Upload",
                    "component_type": "upload",
                    "media": [],
                },
                {
                    "id": "step_2_editor",
                    "title": "Edit",
                    "component_type": "button_action",
                    "requires_editor_input": True,
                    "selections": [],
                },
                {
                    "id": "step_3_download",
                    "title": "Download",
                    "component_type": "download",
                },
            ],
        }
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_insert", mock_db.insert), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update), \
             patch("app.routers.workflows.db_delete_where", mock_db.delete_where), \
             patch("app.routers.workflows.delete_from_bucket", mock_storage.delete), \
             patch("os.path.exists", return_value=False), \
             patch("os.getenv", return_value="/static"):
            
            # Create
            created = create_workflow(
                payload=create_payload,
                authorization="Bearer test-token",
            )
            wf_id = created["id"]
            
            # Step 2: Add media to upload step
            steps_with_media = created["steps"].copy()
            steps_with_media[0]["media"] = [
                {
                    "id": "image1.png",
                    "name": "Image 1",
                    "url": "https://example.com/image1.png",
                    "storage_ref": {
                        "bucket": "uploads",
                        "key": f"users/{mock_owner_id}/workflows/{wf_id}/image1.png",
                    },
                },
            ]
            
            updated_with_media = update_workflow(
                workflow_id=wf_id,
                payload={"steps": steps_with_media},
                authorization="Bearer test-token",
            )
            
            upload_step = next(s for s in updated_with_media["steps"] if s["id"] == "step_1_upload")
            assert len(upload_step["media"]) == 1
            
            # Step 3: Add selections to editor step
            steps_with_selections = updated_with_media["steps"].copy()
            steps_with_selections[1]["selections"] = [
                {
                    "id": "sel1",
                    "mediaId": "image1.png",
                    "type": "object",
                    "label": "Object 1",
                    "binary_mask_path": "/static/temp/mask_123.png",
                    "mask_data": {
                        "bucket": "masks",
                        "key": f"users/{mock_owner_id}/workflows/{wf_id}/mask1.json",
                    },
                },
            ]
            
            updated_with_selections = update_workflow(
                workflow_id=wf_id,
                payload={"steps": steps_with_selections},
                authorization="Bearer test-token",
            )
            
            editor_step = next(s for s in updated_with_selections["steps"] if s["id"] == "step_2_editor")
            assert len(editor_step["selections"]) == 1
            
            # Step 4: Verify persistence
            fetched = get_workflow(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            
            fetched_upload = next(s for s in fetched["steps"] if s["id"] == "step_1_upload")
            fetched_editor = next(s for s in fetched["steps"] if s["id"] == "step_2_editor")
            
            assert len(fetched_upload["media"]) == 1
            assert len(fetched_editor["selections"]) == 1
            
            # Step 5: Delete and verify cleanup
            deleted = delete_workflow(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            
            assert deleted["success"] is True
            # Storage deletions should have been attempted
            deleted_buckets = {d["bucket"] for d in mock_storage.deleted}
            assert "uploads" in deleted_buckets
            assert "masks" in deleted_buckets


class TestStepPersistence:
    """Test that manually added/removed steps persist correctly."""
    
    def test_added_steps_persist(self, mock_db, mock_owner_id):
        """Test that manually added steps are saved and persist."""
        from app.routers.workflows import create_workflow, update_workflow, get_workflow
        
        # Create initial workflow
        initial_payload = {
            "name": "Step Persistence Test",
            "steps": [
                {"id": "step_1", "title": "Step 1", "component_type": "upload"},
                {"id": "step_2", "title": "Step 2", "component_type": "download"},
            ],
        }
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_insert", mock_db.insert), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update):
            
            # Create
            created = create_workflow(
                payload=initial_payload,
                authorization="Bearer test-token",
            )
            wf_id = created["id"]
            assert len(created["steps"]) == 2
            
            # Add a new step
            updated_steps = created["steps"][:1] + [
                {"id": "step_new", "title": "New Step", "component_type": "button_action"},
            ] + created["steps"][1:]
            
            updated = update_workflow(
                workflow_id=wf_id,
                payload={"steps": updated_steps},
                authorization="Bearer test-token",
            )
            assert len(updated["steps"]) == 3
            
            # Fetch and verify persistence
            fetched = get_workflow(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            assert len(fetched["steps"]) == 3
            step_ids = [s["id"] for s in fetched["steps"]]
            assert "step_new" in step_ids
    
    def test_removed_steps_persist(self, mock_db, mock_owner_id):
        """Test that removed steps stay removed after reload."""
        from app.routers.workflows import create_workflow, update_workflow, get_workflow
        
        # Create initial workflow with 4 steps
        initial_payload = {
            "name": "Step Removal Test",
            "steps": [
                {"id": "step_1", "title": "Step 1", "component_type": "upload"},
                {"id": "step_2", "title": "Step 2", "component_type": "button_action"},
                {"id": "step_3", "title": "Step 3", "component_type": "button_action"},
                {"id": "step_4", "title": "Step 4", "component_type": "download"},
            ],
        }
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_insert", mock_db.insert), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update):
            
            # Create
            created = create_workflow(
                payload=initial_payload,
                authorization="Bearer test-token",
            )
            wf_id = created["id"]
            assert len(created["steps"]) == 4
            
            # Remove step_2
            updated_steps = [s for s in created["steps"] if s["id"] != "step_2"]
            
            updated = update_workflow(
                workflow_id=wf_id,
                payload={"steps": updated_steps},
                authorization="Bearer test-token",
            )
            assert len(updated["steps"]) == 3
            
            # Fetch and verify step is gone
            fetched = get_workflow(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            assert len(fetched["steps"]) == 3
            step_ids = [s["id"] for s in fetched["steps"]]
            assert "step_2" not in step_ids
    
    def test_step_order_persists(self, mock_db, mock_owner_id):
        """Test that step order is preserved after reordering."""
        from app.routers.workflows import create_workflow, update_workflow, get_workflow
        
        initial_payload = {
            "name": "Step Order Test",
            "steps": [
                {"id": "step_a", "title": "A", "component_type": "upload"},
                {"id": "step_b", "title": "B", "component_type": "button_action"},
                {"id": "step_c", "title": "C", "component_type": "button_action"},
                {"id": "step_d", "title": "D", "component_type": "download"},
            ],
        }
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_insert", mock_db.insert), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update):
            
            # Create
            created = create_workflow(
                payload=initial_payload,
                authorization="Bearer test-token",
            )
            wf_id = created["id"]
            
            # Reorder steps: A, C, B, D
            reordered_steps = [
                created["steps"][0],  # A
                created["steps"][2],  # C
                created["steps"][1],  # B
                created["steps"][3],  # D
            ]
            
            updated = update_workflow(
                workflow_id=wf_id,
                payload={"steps": reordered_steps},
                authorization="Bearer test-token",
            )
            
            # Verify order
            updated_ids = [s["id"] for s in updated["steps"]]
            assert updated_ids == ["step_a", "step_c", "step_b", "step_d"]
            
            # Fetch and verify order persists
            fetched = get_workflow(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            fetched_ids = [s["id"] for s in fetched["steps"]]
            assert fetched_ids == ["step_a", "step_c", "step_b", "step_d"]


class TestMultiUserScenarios:
    """Test multi-user workflow scenarios."""
    
    def test_user_cannot_access_other_users_workflows(self, mock_db):
        """Test that users cannot access workflows owned by others."""
        from app.routers.workflows import get_workflow, list_workflows
        from fastapi import HTTPException
        
        user1_id = str(uuid.uuid4())
        user2_id = str(uuid.uuid4())
        
        # Create a workflow for user1
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": user1_id,
            "name": "User1 Workflow",
            "steps": [{"id": "step_1", "component_type": "upload"}],
        }
        mock_db.insert("workflows", workflow)
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            # User2 tries to access user1's workflow
            with patch("app.routers.workflows.verify_any_token", return_value={"sub": user2_id}):
                with pytest.raises(HTTPException) as exc_info:
                    get_workflow(
                        workflow_id=wf_id,
                        authorization="Bearer test-token",
                    )
                assert exc_info.value.status_code == 403
    
    def test_users_see_only_their_workflows(self, mock_db):
        """Test that users only see their own workflows in the list."""
        from app.routers.workflows import list_workflows
        
        user1_id = str(uuid.uuid4())
        user2_id = str(uuid.uuid4())
        
        # Create workflows for both users
        for i in range(2):
            mock_db.insert("workflows", {
                "id": str(uuid.uuid4()),
                "owner_id": user1_id,
                "name": f"User1 Workflow {i}",
                "steps": [],
            })
        
        for i in range(3):
            mock_db.insert("workflows", {
                "id": str(uuid.uuid4()),
                "owner_id": user2_id,
                "name": f"User2 Workflow {i}",
                "steps": [],
            })
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            # User1 should see only their 2 workflows
            with patch("app.routers.workflows.verify_any_token", return_value={"sub": user1_id}):
                user1_workflows = list_workflows(authorization="Bearer test-token")
                assert len(user1_workflows) == 2
                for wf in user1_workflows:
                    assert wf["owner_id"] == user1_id
            
            # User2 should see only their 3 workflows
            with patch("app.routers.workflows.verify_any_token", return_value={"sub": user2_id}):
                user2_workflows = list_workflows(authorization="Bearer test-token")
                assert len(user2_workflows) == 3
                for wf in user2_workflows:
                    assert wf["owner_id"] == user2_id
