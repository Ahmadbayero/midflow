"""
Tests for workflow CRUD operations.

Covers:
- Creating workflows
- Fetching workflows (by ID and list)
- Updating workflows
- Deleting workflows
"""
import os
import sys
import pytest
import uuid
from unittest.mock import patch, MagicMock
from typing import Dict, Any

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


class TestWorkflowCreation:
    """Test workflow creation functionality."""
    
    def test_create_workflow_basic(self, mock_db, mock_owner_id, sample_workflow_payload):
        """Test creating a basic workflow."""
        from app.routers.workflows import create_workflow
        
        # Patch auth and DB
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_insert", mock_db.insert), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            result = create_workflow(
                payload=sample_workflow_payload,
                authorization=f"Bearer test-token",
            )
            
            assert result is not None
            assert "id" in result
            assert result["name"] == "Test Workflow"
            assert len(result["steps"]) == 4
    
    def test_create_workflow_requires_auth(self, sample_workflow_payload):
        """Test that creating a workflow requires authentication."""
        from app.routers.workflows import create_workflow
        from fastapi import HTTPException
        
        with patch("app.routers.workflows.get_bearer_token", return_value=None):
            with pytest.raises(HTTPException) as exc_info:
                create_workflow(
                    payload=sample_workflow_payload,
                    authorization=None,
                )
            assert exc_info.value.status_code == 401
    
    def test_create_workflow_requires_steps(self, mock_owner_id):
        """Test that creating a workflow requires at least one step."""
        from app.routers.workflows import create_workflow
        from fastapi import HTTPException
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True):
            
            with pytest.raises(HTTPException) as exc_info:
                create_workflow(
                    payload={"name": "Empty", "steps": []},
                    authorization="Bearer test-token",
                )
            assert exc_info.value.status_code == 400
            assert "steps are required" in str(exc_info.value.detail).lower()
    
    def test_create_workflow_idempotency(self, mock_db, mock_owner_id, sample_workflow_payload):
        """Test that creating the same workflow twice returns the existing one."""
        from app.routers.workflows import create_workflow
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_insert", mock_db.insert), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            # Create first workflow
            result1 = create_workflow(
                payload=sample_workflow_payload,
                authorization="Bearer test-token",
            )
            
            # Create same workflow again - should return existing
            result2 = create_workflow(
                payload=sample_workflow_payload,
                authorization="Bearer test-token",
            )
            
            # Should be the same workflow (idempotency)
            assert result1["id"] == result2["id"]


class TestWorkflowFetch:
    """Test workflow fetching functionality."""
    
    def test_get_workflow_by_id(self, mock_db, mock_owner_id, sample_workflow_payload):
        """Test fetching a workflow by ID."""
        from app.routers.workflows import get_workflow
        
        # Insert a workflow first
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_payload,
        }
        mock_db.insert("workflows", workflow)
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            result = get_workflow(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            
            assert result["id"] == wf_id
            assert result["name"] == "Test Workflow"
    
    def test_get_workflow_not_found(self, mock_db, mock_owner_id):
        """Test fetching a non-existent workflow returns 404."""
        from app.routers.workflows import get_workflow
        from fastapi import HTTPException
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            with pytest.raises(HTTPException) as exc_info:
                get_workflow(
                    workflow_id="non-existent-id",
                    authorization="Bearer test-token",
                )
            assert exc_info.value.status_code == 404
    
    def test_get_workflow_forbidden(self, mock_db, mock_owner_id, sample_workflow_payload):
        """Test that users cannot access other users' workflows."""
        from app.routers.workflows import get_workflow
        from fastapi import HTTPException
        
        # Insert a workflow owned by someone else
        wf_id = str(uuid.uuid4())
        other_owner = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": other_owner,
            **sample_workflow_payload,
        }
        mock_db.insert("workflows", workflow)
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            with pytest.raises(HTTPException) as exc_info:
                get_workflow(
                    workflow_id=wf_id,
                    authorization="Bearer test-token",
                )
            assert exc_info.value.status_code == 403
    
    def test_list_workflows(self, mock_db, mock_owner_id, sample_workflow_payload):
        """Test listing all workflows for a user."""
        from app.routers.workflows import list_workflows
        
        # Insert multiple workflows
        for i in range(3):
            workflow = {
                "id": str(uuid.uuid4()),
                "owner_id": mock_owner_id,
                "name": f"Workflow {i}",
                "steps": sample_workflow_payload["steps"],
            }
            mock_db.insert("workflows", workflow)
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            result = list_workflows(authorization="Bearer test-token")
            
            assert len(result) == 3


class TestWorkflowUpdate:
    """Test workflow update functionality."""
    
    def test_update_workflow_name(self, mock_db, mock_owner_id, sample_workflow_payload):
        """Test updating a workflow's name."""
        from app.routers.workflows import update_workflow
        
        # Insert a workflow
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_payload,
        }
        mock_db.insert("workflows", workflow)
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update):
            
            result = update_workflow(
                workflow_id=wf_id,
                payload={"name": "Updated Name"},
                authorization="Bearer test-token",
            )
            
            assert result["name"] == "Updated Name"
    
    def test_update_workflow_steps(self, mock_db, mock_owner_id, sample_workflow_payload):
        """Test updating a workflow's steps."""
        from app.routers.workflows import update_workflow
        
        # Insert a workflow
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_payload,
        }
        mock_db.insert("workflows", workflow)
        
        # Add a new step
        new_steps = sample_workflow_payload["steps"] + [
            {
                "id": "step_5_new",
                "title": "New Step",
                "component_type": "button_action",
            }
        ]
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update):
            
            result = update_workflow(
                workflow_id=wf_id,
                payload={"steps": new_steps},
                authorization="Bearer test-token",
            )
            
            assert len(result["steps"]) == 5
    
    def test_update_workflow_unowned_forbidden(self, mock_db, mock_owner_id, sample_workflow_payload):
        """Test that unowned workflows cannot be claimed through the public API."""
        from app.routers.workflows import update_workflow
        from fastapi import HTTPException
        
        # Insert an unowned workflow
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": None,  # Unowned
            **sample_workflow_payload,
        }
        mock_db.insert("workflows", workflow)
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update):
            
            with pytest.raises(HTTPException) as exc_info:
                update_workflow(
                    workflow_id=wf_id,
                    payload={"name": "Claimed Workflow"},
                    authorization="Bearer test-token",
                )
            
            assert exc_info.value.status_code == 403


class TestWorkflowDelete:
    """Test workflow deletion functionality."""
    
    def test_delete_workflow(self, mock_db, mock_storage, mock_owner_id, sample_workflow_payload):
        """Test deleting a workflow."""
        from app.routers.workflows import delete_workflow
        
        # Insert a workflow
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_payload,
        }
        mock_db.insert("workflows", workflow)
        mock_db.insert("workflow_previews", {
            "workflow_id": wf_id,
            "owner_id": mock_owner_id,
            "kind": "image",
            "raw": "/static/uploads/preview.png",
        })
        mock_db.insert("marketplace_templates", {
            "id": str(uuid.uuid4()),
            "creator_owner_id": mock_owner_id,
            "source_workflow_id": wf_id,
            "status": "published",
            "title": "Published Workflow",
        })
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_delete_where", mock_db.delete_where), \
             patch("app.routers.workflows.delete_from_bucket", mock_storage.delete), \
             patch("os.path.exists", return_value=False):
            
            result = delete_workflow(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            
            assert result["success"] is True
            assert result["id"] == wf_id
            
            # Verify workflow is deleted from mock DB
            remaining = mock_db.select_where("workflows", {"id": wf_id})
            assert len(remaining) == 0
            remaining_previews = mock_db.select_where("workflow_previews", {"workflow_id": wf_id, "owner_id": mock_owner_id})
            assert len(remaining_previews) == 0
            remaining_templates = mock_db.select_where("marketplace_templates", {"creator_owner_id": mock_owner_id, "source_workflow_id": wf_id})
            assert len(remaining_templates) == 0
    
    def test_delete_workflow_forbidden(self, mock_db, mock_owner_id, sample_workflow_payload):
        """Test that users cannot delete other users' workflows."""
        from app.routers.workflows import delete_workflow
        from fastapi import HTTPException
        
        # Insert a workflow owned by someone else
        wf_id = str(uuid.uuid4())
        other_owner = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": other_owner,
            **sample_workflow_payload,
        }
        mock_db.insert("workflows", workflow)
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            with pytest.raises(HTTPException) as exc_info:
                delete_workflow(
                    workflow_id=wf_id,
                    authorization="Bearer test-token",
                )
            assert exc_info.value.status_code == 403
    
    def test_delete_workflow_not_found(self, mock_db, mock_owner_id):
        """Test deleting a non-existent workflow returns 404."""
        from app.routers.workflows import delete_workflow
        from fastapi import HTTPException
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where):
            
            with pytest.raises(HTTPException) as exc_info:
                delete_workflow(
                    workflow_id="non-existent",
                    authorization="Bearer test-token",
                )
            assert exc_info.value.status_code == 404
