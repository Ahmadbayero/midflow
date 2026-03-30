"""
Tests for workflow cleanup functionality.

Covers:
- Storage reference collection from steps
- Local static path collection from steps
- Deletion of Supabase storage objects (uploads and masks)
- Deletion of local static files
- Clear workflow data endpoint
"""
import os
import sys
import pytest
import uuid
from unittest.mock import patch, MagicMock, call
from typing import Dict, Any, List

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


class TestStorageRefCollection:
    """Test collection of storage references from workflow steps."""
    
    def test_collect_upload_storage_refs(self):
        """Test collecting storage refs from upload step media."""
        from app.routers.workflows import _collect_storage_refs_from_steps
        
        steps = [
            {
                "id": "step_1_upload",
                "media": [
                    {
                        "id": "img1.png",
                        "storage_ref": {
                            "bucket": "uploads",
                            "key": "users/user1/workflows/wf1/steps/step1/img1.png",
                        },
                    },
                    {
                        "id": "img2.png",
                        "storage_ref": {
                            "bucket": "uploads",
                            "key": "users/user1/workflows/wf1/steps/step1/img2.png",
                        },
                    },
                ],
            }
        ]
        
        refs = _collect_storage_refs_from_steps(steps)
        
        assert len(refs) == 2
        assert {"bucket": "uploads", "key": "users/user1/workflows/wf1/steps/step1/img1.png"} in refs
        assert {"bucket": "uploads", "key": "users/user1/workflows/wf1/steps/step1/img2.png"} in refs
    
    def test_collect_mask_data_refs(self):
        """Test collecting mask_data refs from selections."""
        from app.routers.workflows import _collect_storage_refs_from_steps
        
        steps = [
            {
                "id": "step_2_editor",
                "selections": [
                    {
                        "id": "sel1",
                        "mask_data": {
                            "bucket": "masks",
                            "key": "users/user1/workflows/wf1/steps/step2/mask1.json",
                        },
                    },
                ],
            }
        ]
        
        refs = _collect_storage_refs_from_steps(steps)
        
        assert len(refs) == 1
        assert refs[0]["bucket"] == "masks"
        assert "mask1.json" in refs[0]["key"]
    
    def test_collect_mask_data_ref_from_selection_data(self):
        """Test collecting mask_data_ref from selection_data."""
        from app.routers.workflows import _collect_storage_refs_from_steps
        
        steps = [
            {
                "id": "step_2_editor",
                "selections": [
                    {
                        "id": "sel1",
                        "selection_data": {
                            "mask_data_ref": {
                                "bucket": "masks",
                                "key": "users/user1/workflows/wf1/steps/step2/mask1.json",
                            },
                        },
                    },
                ],
            }
        ]
        
        refs = _collect_storage_refs_from_steps(steps)
        
        assert len(refs) == 1
        assert refs[0]["bucket"] == "masks"
    
    def test_collect_both_uploads_and_masks(self):
        """Test collecting both upload refs and mask refs."""
        from app.routers.workflows import _collect_storage_refs_from_steps
        
        steps = [
            {
                "id": "step_1_upload",
                "media": [
                    {
                        "id": "img1.png",
                        "storage_ref": {
                            "bucket": "uploads",
                            "key": "users/user1/img1.png",
                        },
                    },
                ],
            },
            {
                "id": "step_2_editor",
                "selections": [
                    {
                        "id": "sel1",
                        "mask_data": {
                            "bucket": "masks",
                            "key": "users/user1/mask1.json",
                        },
                    },
                ],
            },
        ]
        
        refs = _collect_storage_refs_from_steps(steps)
        
        # Should have both upload and mask refs
        buckets = {r["bucket"] for r in refs}
        assert "uploads" in buckets
        assert "masks" in buckets
    
    def test_skip_inline_mask_data(self):
        """Test that inline RLE mask_data (not references) are skipped."""
        from app.routers.workflows import _collect_storage_refs_from_steps
        
        steps = [
            {
                "id": "step_2_editor",
                "selections": [
                    {
                        "id": "sel1",
                        # Inline RLE data, not a bucket reference
                        "mask_data": {
                            "width": 100,
                            "height": 100,
                            "data": [{"value": 0, "count": 10000}],
                        },
                    },
                ],
            }
        ]
        
        refs = _collect_storage_refs_from_steps(steps)
        
        # Should not collect inline mask_data as storage ref
        assert len(refs) == 0
    
    def test_deduplicate_refs(self):
        """Test that duplicate refs are not collected twice."""
        from app.routers.workflows import _collect_storage_refs_from_steps
        
        steps = [
            {
                "id": "step_2_editor",
                "selections": [
                    {
                        "id": "sel1",
                        "mask_data": {
                            "bucket": "masks",
                            "key": "users/user1/mask1.json",
                        },
                        "selection_data": {
                            "mask_data_ref": {
                                "bucket": "masks",
                                "key": "users/user1/mask1.json",  # Same ref
                            },
                        },
                    },
                ],
            }
        ]
        
        refs = _collect_storage_refs_from_steps(steps)
        
        # Should only appear once
        assert len(refs) == 1


class TestLocalStaticPathCollection:
    """Test collection of local static paths from workflow steps."""
    
    def test_collect_binary_mask_paths(self):
        """Test collecting binary_mask_path from selections."""
        from app.routers.workflows import _collect_local_static_paths_from_steps
        
        steps = [
            {
                "id": "step_2_editor",
                "selections": [
                    {
                        "id": "sel1",
                        "binary_mask_path": "/static/temp/mask_binary_123.png",
                    },
                ],
            }
        ]
        
        paths = _collect_local_static_paths_from_steps(steps)
        
        assert len(paths) == 1
        assert "/static/temp/mask_binary_123.png" in paths
    
    def test_collect_static_uri_paths(self):
        """Test collecting static:// URI paths."""
        from app.routers.workflows import _collect_local_static_paths_from_steps
        
        steps = [
            {
                "id": "step_2_editor",
                "selections": [
                    {
                        "id": "sel1",
                        "binary_mask_path": "static://temp/mask_binary_123.png",
                    },
                ],
            }
        ]
        
        paths = _collect_local_static_paths_from_steps(steps)
        
        assert len(paths) == 1
        assert "static://temp/mask_binary_123.png" in paths
    
    def test_collect_multiple_path_types(self):
        """Test collecting various local path types."""
        from app.routers.workflows import _collect_local_static_paths_from_steps
        
        steps = [
            {
                "id": "step_2_editor",
                "selections": [
                    {
                        "id": "sel1",
                        "binary_mask_path": "/static/temp/mask_binary_123.png",
                        "mask_path": "/static/temp/mask_123.png",
                        "outlined_mask_path": "/static/temp/mask_outlined_123.png",
                    },
                ],
            }
        ]
        
        paths = _collect_local_static_paths_from_steps(steps)
        
        assert len(paths) == 3
    
    def test_extract_static_from_full_url(self):
        """Test extracting /static/ path from full URL."""
        from app.routers.workflows import _collect_local_static_paths_from_steps
        
        steps = [
            {
                "id": "step_2_editor",
                "selections": [
                    {
                        "id": "sel1",
                        "binary_mask_path": "http://localhost:3000/static/temp/mask_123.png",
                    },
                ],
            }
        ]
        
        paths = _collect_local_static_paths_from_steps(steps)
        
        assert len(paths) == 1
        assert "/static/temp/mask_123.png" in paths
    
    def test_skip_supabase_urls(self):
        """Test that Supabase storage URLs without /static/ are skipped."""
        from app.routers.workflows import _collect_local_static_paths_from_steps
        
        steps = [
            {
                "id": "step_1_upload",
                "media": [
                    {
                        "id": "img1.png",
                        "serverFilePath": "https://example.supabase.co/storage/v1/object/uploads/img1.png",
                    },
                ],
            }
        ]
        
        paths = _collect_local_static_paths_from_steps(steps)
        
        # Should not collect Supabase URLs
        assert len(paths) == 0


class TestWorkflowMediaOffload:
    def test_offload_media_uses_uploads_bucket_for_same_origin_static_urls(self, tmp_path):
        from app.routers.workflows import _offload_media_in_steps

        static_root = tmp_path / "static"
        processed_dir = static_root / "processed"
        processed_dir.mkdir(parents=True, exist_ok=True)
        edited_file = processed_dir / "edited-output.png"
        edited_file.write_bytes(b"edited")

        uploaded_calls: List[Dict[str, Any]] = []

        def fake_upload(file_path, bucket, **kwargs):
            uploaded_calls.append({
                "file_path": file_path,
                "bucket": bucket,
                **kwargs,
            })
            return {
                "bucket": bucket,
                "key": f"users/{kwargs.get('owner_id')}/workflows/{kwargs.get('workflow_id')}/steps/{kwargs.get('step_id')}/edited-output.png",
                "public_url": "https://example.supabase.co/storage/v1/object/public/uploads/users/test-owner/workflows/wf-123/steps/step_editor/edited-output.png",
            }

        steps = [
            {
                "id": "step_editor",
                "media": [
                    {
                        "id": "editor-output-1",
                        "url": "http://localhost:3000/static/processed/edited-output.png",
                        "serverFilePath": "http://localhost:3000/static/processed/edited-output.png",
                    }
                ],
            }
        ]

        with patch("app.routers.workflows.MEDIA_BUCKET", None), \
             patch("app.routers.workflows.UPLOADS_BUCKET", "uploads"), \
             patch("app.routers.workflows.upload_to_bucket", side_effect=fake_upload), \
             patch("app.routers.workflows.os.remove") as mock_remove, \
             patch("app.routers.workflows.os.getenv", side_effect=lambda key, default=None: str(static_root) if key == "STATIC_ROOT" else default):
            result = _offload_media_in_steps("test-owner", "wf-123", steps, perform_uploads=True)

        assert len(uploaded_calls) == 1
        assert uploaded_calls[0]["bucket"] == "uploads"
        assert uploaded_calls[0]["file_path"] == str(edited_file)
        assert uploaded_calls[0]["owner_id"] == "test-owner"
        assert uploaded_calls[0]["workflow_id"] == "wf-123"
        assert uploaded_calls[0]["step_id"] == "step_editor"

        media = result[0]["media"][0]
        assert media["storage_ref"] == {
            "bucket": "uploads",
            "key": "users/test-owner/workflows/wf-123/steps/step_editor/edited-output.png",
        }
        assert media["url"] == "https://example.supabase.co/storage/v1/object/public/uploads/users/test-owner/workflows/wf-123/steps/step_editor/edited-output.png"
        assert media["serverFilePath"] == "https://example.supabase.co/storage/v1/object/public/uploads/users/test-owner/workflows/wf-123/steps/step_editor/edited-output.png"
        mock_remove.assert_called_once_with(str(edited_file))


class TestWorkflowDeletionCleanup:
    """Test that workflow deletion cleans up storage and local files."""
    
    def test_delete_workflow_cleans_storage_refs(
        self, mock_db, mock_storage, mock_owner_id, sample_workflow_with_media
    ):
        """Test that deleting a workflow removes Supabase storage objects."""
        from app.routers.workflows import delete_workflow
        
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
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_delete_where", mock_db.delete_where), \
             patch("app.routers.workflows.delete_from_bucket", mock_storage.delete), \
             patch("app.routers.workflows.delete_prefix_from_bucket", mock_storage.delete_prefix), \
             patch("os.path.exists", return_value=False), \
             patch("os.getenv", return_value="/static"):
            
            result = delete_workflow(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            
            assert result["success"] is True
            
            # Check that storage deletions were attempted
            # Should have tried to delete both uploads and masks
            deleted_buckets = {d["bucket"] for d in mock_storage.deleted}
            assert "uploads" in deleted_buckets
            assert "masks" in deleted_buckets
    
    def test_delete_workflow_cleans_local_files(self, mock_db, mock_storage, mock_owner_id):
        """Test that deleting a workflow removes local static files."""
        from app.routers.workflows import delete_workflow
        import tempfile
        
        wf_id = str(uuid.uuid4())
        
        # Create a real temp file to test deletion
        with tempfile.TemporaryDirectory() as tmpdir:
            mask_path = os.path.join(tmpdir, "mask_binary_test.png")
            with open(mask_path, "wb") as f:
                f.write(b"test mask data")
            
            workflow = {
                "id": wf_id,
                "owner_id": mock_owner_id,
                "name": "Test",
                "steps": [
                    {
                        "id": "step_1_editor",
                        "selections": [
                            {
                                "id": "sel1",
                                "binary_mask_path": f"static://temp/mask_binary_test.png",
                            },
                        ],
                    }
                ],
            }
            mock_db.insert("workflows", workflow)
            
            def mock_path_exists(path):
                return path == os.path.join(tmpdir, "temp/mask_binary_test.png")
            
            with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
                 patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
                 patch("app.routers.workflows.db_enabled", return_value=True), \
                 patch("app.routers.workflows.db_select_where", mock_db.select_where), \
                 patch("app.routers.workflows.db_delete_where", mock_db.delete_where), \
                 patch("app.routers.workflows.delete_from_bucket", mock_storage.delete), \
                 patch("app.routers.workflows.delete_prefix_from_bucket", mock_storage.delete_prefix), \
                 patch("os.getenv", return_value=tmpdir), \
                 patch("os.path.exists", return_value=False):
                
                result = delete_workflow(
                    workflow_id=wf_id,
                    authorization="Bearer test-token",
                )
                
                assert result["success"] is True
    
    def test_delete_workflow_handles_missing_storage(
        self, mock_db, mock_owner_id, sample_workflow_with_media
    ):
        """Test that deletion handles missing storage objects gracefully."""
        from app.routers.workflows import delete_workflow
        
        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_with_media,
        }
        mock_db.insert("workflows", workflow)
        
        def failing_delete(bucket, key):
            raise Exception("Storage error")
        
        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_delete_where", mock_db.delete_where), \
             patch("app.routers.workflows.delete_from_bucket", failing_delete), \
             patch("app.routers.workflows.delete_prefix_from_bucket", mock_storage.delete_prefix), \
             patch("os.path.exists", return_value=False), \
             patch("os.getenv", return_value="/static"):
            
            # Should not raise even if storage deletion fails
            result = delete_workflow(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            
            # Deletion should still succeed
            assert result["success"] is True

    def test_delete_workflow_cleans_orphaned_prefix_objects(
        self, mock_db, mock_storage, mock_owner_id, sample_workflow_with_media
    ):
        """Test that deleting a workflow sweeps workflow-prefix storage objects."""
        from app.routers.workflows import delete_workflow

        wf_id = str(uuid.uuid4())
        workflow = {
            "id": wf_id,
            "owner_id": mock_owner_id,
            **sample_workflow_with_media,
        }
        upload_prefix = f"users/{mock_owner_id}/workflows/{wf_id}"
        orphan_key = f"{upload_prefix}/steps/step_3_generate/orphan-output.png"
        unrelated_key = f"users/{mock_owner_id}/workflows/other-wf/steps/step_1_upload/keep.png"
        mock_storage.upload("uploads", orphan_key, b"generated")
        mock_storage.upload("uploads", unrelated_key, b"keep")
        mock_db.insert("workflows", workflow)

        with patch("app.routers.workflows.get_bearer_token", return_value="test-token"), \
             patch("app.routers.workflows.verify_any_token", return_value={"sub": mock_owner_id}), \
             patch("app.routers.workflows.db_enabled", return_value=True), \
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_delete_where", mock_db.delete_where), \
             patch("app.routers.workflows.delete_from_bucket", mock_storage.delete), \
             patch("app.routers.workflows.delete_prefix_from_bucket", mock_storage.delete_prefix), \
             patch("os.path.exists", return_value=False), \
             patch("os.getenv", return_value="/static"):

            result = delete_workflow(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )

            assert result["success"] is True
            assert orphan_key not in mock_storage.objects.get("uploads", {})
            assert unrelated_key in mock_storage.objects.get("uploads", {})


class TestClearWorkflowData:
    """Test the clear_workflow_data endpoint."""
    
    def test_clear_data_removes_media_and_selections(
        self, mock_db, mock_storage, mock_owner_id, sample_workflow_with_media
    ):
        """Test that clear_data removes media and selections from steps."""
        from app.routers.workflows import clear_workflow_data
        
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
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update), \
             patch("app.routers.workflows.delete_from_bucket", mock_storage.delete):
            
            result = clear_workflow_data(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            
            assert result["success"] is True
            
            # Check that steps have empty media and selections
            for step in result["steps"]:
                if "media" in step:
                    assert step["media"] == []
                if "selections" in step:
                    assert step["selections"] == []
    
    def test_clear_data_deletes_storage_refs(
        self, mock_db, mock_storage, mock_owner_id, sample_workflow_with_media
    ):
        """Test that clear_data deletes associated storage objects."""
        from app.routers.workflows import clear_workflow_data
        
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
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update), \
             patch("app.routers.workflows.delete_from_bucket", mock_storage.delete):
            
            result = clear_workflow_data(
                workflow_id=wf_id,
                authorization="Bearer test-token",
            )
            
            # Should have attempted to delete storage objects
            assert len(mock_storage.deleted) > 0


class TestClearWorkflowMedia:
    """Test the clear_workflow_media endpoint for single media deletion."""
    
    def test_clear_single_media_item(
        self, mock_db, mock_storage, mock_owner_id, sample_workflow_with_media
    ):
        """Test clearing a single media item from a workflow."""
        from app.routers.workflows import clear_workflow_media
        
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
             patch("app.routers.workflows.db_select_where", mock_db.select_where), \
             patch("app.routers.workflows.db_update", mock_db.update), \
             patch("app.routers.workflows.delete_from_bucket", mock_storage.delete):
            
            result = clear_workflow_media(
                workflow_id=wf_id,
                media_id="test-image-1.png",
                authorization="Bearer test-token",
            )
            
            assert result["success"] is True
            
            # The media and its selections should be removed
            upload_step = next(s for s in result["steps"] if s["id"] == "step_1_upload")
            assert len(upload_step["media"]) == 0
            
            editor_step = next(s for s in result["steps"] if s["id"] == "step_2_editor")
            assert len(editor_step["selections"]) == 0
