"""
Tests for workflow step management.

Covers:
- Adding steps to workflows
- Removing steps from workflows
- Updating step data (media, selections)
- Step persistence across saves
"""
import os
import sys
import pytest
import uuid
from unittest.mock import patch
from typing import Dict, Any, List

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


class TestStepAddition:
    """Test adding steps to workflows."""
    
    def test_add_step_to_workflow(self, mock_db, mock_owner_id, sample_workflow_payload):
        """Test adding a new step to an existing workflow."""
        from app.routers.workflows import update_workflow
        
        # Insert a workflow with 3 steps
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_payload,
        }
        mock_db.insert("workflows", workflow)
        
        # Add a new step
        new_step = {
            "id": "step_5_upscale",
            "title": "Upscale Images",
            "component_type": "button_action",
            "required_parameters": ["provider_id", "model_id"],
        }
        updated_steps = sample_workflow_payload["steps"] + [new_step]
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update):
            
            result = update_workflow(
                workflow_id=wf_id,
                payload={"steps": updated_steps},
                authorization="Bearer test-token",
            )
            
            assert len(result["steps"]) == 4
            assert result["steps"][-1]["id"] == "step_5_upscale"
    
    def test_add_editor_step(self, mock_db, mock_owner_id, sample_workflow_payload):
        """Test adding an editor step for selections."""
        from app.routers.workflows import update_workflow
        
        # Insert a workflow
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_payload,
        }
        mock_db.insert("workflows", workflow)
        
        # Add an editor step
        editor_step = {
            "id": "step_new_editor",
            "title": "Make Additional Selection",
            "component_type": "button_action",
            "requires_editor_input": True,
            "editor_mode": "foreground_selection",
            "editor_prompt": "Select additional objects",
            "selections": [],
        }
        
        # Insert after the first editor step (index 2)
        updated_steps = (
            sample_workflow_payload["steps"][:2] +
            [editor_step] +
            sample_workflow_payload["steps"][2:]
        )
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update):
            
            result = update_workflow(
                workflow_id=wf_id,
                payload={"steps": updated_steps},
                authorization="Bearer test-token",
            )
            
            assert len(result["steps"]) == 4
            assert result["steps"][2]["id"] == "step_new_editor"
            assert result["steps"][2]["requires_editor_input"] is True
    
    def test_add_multiple_steps(self, mock_db, mock_owner_id, sample_workflow_payload):
        """Test adding multiple steps at once."""
        from app.routers.workflows import update_workflow
        
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_payload,
        }
        mock_db.insert("workflows", workflow)
        
        # Add multiple new steps
        new_steps = [
            {
                "id": "step_5_style",
                "title": "Apply Style",
                "component_type": "button_action",
            },
            {
                "id": "step_6_upscale",
                "title": "Upscale",
                "component_type": "button_action",
            },
        ]
        updated_steps = sample_workflow_payload["steps"] + new_steps
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update):
            
            result = update_workflow(
                workflow_id=wf_id,
                payload={"steps": updated_steps},
                authorization="Bearer test-token",
            )
            
            assert len(result["steps"]) == 5


class TestStepRemoval:
    """Test removing steps from workflows."""
    
    def test_remove_step_from_workflow(self, mock_db, mock_owner_id, sample_workflow_payload):
        """Test removing a step from a workflow."""
        from app.routers.workflows import update_workflow
        
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_payload,
        }
        mock_db.insert("workflows", workflow)
        
        # Remove the editor step (index 1)
        updated_steps = [
            sample_workflow_payload["steps"][0],  # upload
            sample_workflow_payload["steps"][2],  # download
        ]
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update):
            
            result = update_workflow(
                workflow_id=wf_id,
                payload={"steps": updated_steps},
                authorization="Bearer test-token",
            )
            
            assert len(result["steps"]) == 2
            # Editor step should be gone
            step_ids = [s["id"] for s in result["steps"]]
            assert "step_2_editor" not in step_ids
    
    def test_remove_middle_step(self, mock_db, mock_owner_id, sample_workflow_payload):
        """Test removing a step from the middle of a workflow."""
        from app.routers.workflows import update_workflow
        
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_payload,
        }
        mock_db.insert("workflows", workflow)
        
        # Remove the editor step (index 1)
        updated_steps = [
            sample_workflow_payload["steps"][0],  # upload
            sample_workflow_payload["steps"][2],  # download
        ]
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update):
            
            result = update_workflow(
                workflow_id=wf_id,
                payload={"steps": updated_steps},
                authorization="Bearer test-token",
            )
            
            assert len(result["steps"]) == 2
            step_ids = [s["id"] for s in result["steps"]]
            assert "step_2_editor" not in step_ids


class TestStepDataPersistence:
    """Test that step data (media, selections) persists correctly."""
    
    def test_media_persists_in_upload_step(self, mock_db, mock_owner_id, sample_workflow_with_media):
        """Test that uploaded media persists in the upload step."""
        from app.routers.workflows import update_workflow, get_workflow
        
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_with_media,
        }
        mock_db.insert("workflows", workflow)
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            result = get_workflow(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            
            upload_step = next(s for s in result["steps"] if s["id"] == "step_1_upload")
            assert len(upload_step["media"]) == 1
            assert upload_step["media"][0]["id"] == "test-image-1.png"
    
    def test_selections_persist_in_editor_step(self, mock_db, mock_owner_id, sample_workflow_with_media):
        """Test that selections persist in the editor step."""
        from app.routers.workflows import get_workflow
        
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_with_media,
        }
        mock_db.insert("workflows", workflow)
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            result = get_workflow(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            
            editor_step = next(s for s in result["steps"] if s["id"] == "step_2_editor")
            assert len(editor_step["selections"]) == 1
            assert editor_step["selections"][0]["mediaId"] == "test-image-1.png"
    
    def test_update_step_media(self, mock_db, mock_owner_id, sample_workflow_with_media):
        """Test updating media in an upload step."""
        from app.routers.workflows import update_workflow
        
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_with_media,
        }
        mock_db.insert("workflows", workflow)
        
        # Add another media item to the upload step
        updated_steps = sample_workflow_with_media["steps"].copy()
        updated_steps[0] = {
            **updated_steps[0],
            "media": updated_steps[0]["media"] + [
                {
                    "id": "test-image-2.png",
                    "name": "test2.png",
                    "url": "https://example.com/test2.png",
                }
            ],
        }
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update):
            
            result = update_workflow(
                workflow_id=wf_id,
                payload={"steps": updated_steps},
                authorization="Bearer test-token",
            )
            
            upload_step = next(s for s in result["steps"] if s["id"] == "step_1_upload")
            assert len(upload_step["media"]) == 2
    
    def test_update_step_selections(self, mock_db, mock_owner_id, sample_workflow_with_media):
        """Test updating selections in an editor step."""
        from app.routers.workflows import update_workflow
        
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_with_media,
        }
        mock_db.insert("workflows", workflow)
        
        # Add another selection to the editor step
        updated_steps = sample_workflow_with_media["steps"].copy()
        new_selection = {
            "id": "sel-2",
            "mediaId": "test-image-1.png",
            "type": "object",
            "label": "Object 2",
        }
        updated_steps[1] = {
            **updated_steps[1],
            "selections": updated_steps[1]["selections"] + [new_selection],
        }
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update):
            
            result = update_workflow(
                workflow_id=wf_id,
                payload={"steps": updated_steps},
                authorization="Bearer test-token",
            )
            
            editor_step = next(s for s in result["steps"] if s["id"] == "step_2_editor")
            assert len(editor_step["selections"]) == 2


class TestStepTypes:
    """Test different step types and their configurations."""
    
    def test_upload_step_configuration(self, mock_db, mock_owner_id):
        """Test that upload steps have correct configuration."""
        from app.routers.workflows import create_workflow
        
        payload = {
            "name": "Upload Test",
            "steps": [
                {
                    "id": "step_1_upload",
                    "title": "Upload Images",
                    "component_type": "upload",
                    "max_files": 10,
                    "allowed_file_types": ["image"],
                    "media": [],
                }
            ],
        }
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_insert", mock_db.insert), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            result = create_workflow(
                payload=payload,
                authorization="Bearer test-token",
            )
            
            upload_step = result["steps"][0]
            assert upload_step["component_type"] == "upload"
            assert upload_step.get("max_files") == 10
    
    def test_editor_step_configuration(self, mock_db, mock_owner_id):
        """Test that editor steps have correct configuration."""
        from app.routers.workflows import create_workflow
        
        payload = {
            "name": "Editor Test",
            "steps": [
                {
                    "id": "step_1_editor",
                    "title": "Make Selection",
                    "component_type": "button_action",
                    "requires_editor_input": True,
                    "editor_mode": "foreground_selection",
                    "editor_prompt": "Select the subject",
                    "selections": [],
                }
            ],
        }
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_insert", mock_db.insert), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            result = create_workflow(
                payload=payload,
                authorization="Bearer test-token",
            )
            
            editor_step = result["steps"][0]
            assert editor_step["requires_editor_input"] is True
            assert editor_step["editor_mode"] == "foreground_selection"
    
    def test_button_action_step_configuration(self, mock_db, mock_owner_id):
        """Test that button_action steps have correct configuration."""
        from app.routers.workflows import create_workflow
        
        payload = {
            "name": "Action Test",
            "steps": [
                {
                    "id": "step_1_action",
                    "title": "Remove Background",
                    "component_type": "button_action",
                    "keep_selection": True,
                    "required_parameters": [],
                }
            ],
        }
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_insert", mock_db.insert), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            result = create_workflow(
                payload=payload,
                authorization="Bearer test-token",
            )
            
            action_step = result["steps"][0]
            assert action_step["component_type"] == "button_action"
            assert action_step["keep_selection"] is True
    
    def test_download_step_configuration(self, mock_db, mock_owner_id):
        """Test that download steps have correct configuration."""
        from app.routers.workflows import create_workflow
        
        payload = {
            "name": "Download Test",
            "steps": [
                {
                    "id": "step_1_download",
                    "title": "Download Results",
                    "component_type": "download",
                    "media": [],
                }
            ],
        }
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_insert", mock_db.insert), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            result = create_workflow(
                payload=payload,
                authorization="Bearer test-token",
            )
            
            download_step = result["steps"][0]
            assert download_step["component_type"] == "download"
