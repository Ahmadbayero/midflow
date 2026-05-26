"""
Pytest fixtures for API tests.

These fixtures provide mocked database, storage, and authentication
for testing workflow CRUD operations without external dependencies.

To run these tests:
    # Inside Docker container:
    docker exec -it selectiontool-api-1 python -m pytest tests/ -v
    
    # Or locally with dependencies installed:
    pip install -r requirements.txt
    python -m pytest tests/ -v
"""
import os
import sys
import pytest
import uuid
from typing import Dict, Any, List, Optional
from unittest.mock import MagicMock, patch
from datetime import datetime

# Add app to path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# Optional imports for integration tests
try:
    from fastapi.testclient import TestClient
    HAS_FASTAPI = True
except ImportError:
    HAS_FASTAPI = False
    TestClient = None


# ---------------------------------------------------------------------------
# In-memory database mock
# ---------------------------------------------------------------------------
class MockDatabase:
    """In-memory mock database for testing."""
    
    def __init__(self):
        self.tables: Dict[str, List[Dict[str, Any]]] = {
            "workflows": [],
            "runs": [],
            "events": [],
            "tasks": [],
            "profit_ledger": [],
            "marketplace_templates": [],
            "run_marketplace_attribution": [],
            "creator_profit_share_ledger": [],
            "workflow_previews": [],
        }
    
    def reset(self):
        """Clear all data."""
        for table in self.tables:
            self.tables[table] = []
    
    def insert(self, table: str, data: Dict[str, Any]) -> Dict[str, Any]:
        if table not in self.tables:
            self.tables[table] = []
        self.tables[table].append(data)
        return data
    
    def select_where(
        self,
        table: str,
        where: Dict[str, Any],
        order_by: Optional[str] = None,
        desc: bool = True,
    ) -> List[Dict[str, Any]]:
        if table not in self.tables:
            return []
        results = []
        for row in self.tables[table]:
            match = True
            for k, v in where.items():
                if row.get(k) != v:
                    match = False
                    break
            if match:
                results.append(row)
        if order_by and results:
            results.sort(key=lambda x: x.get(order_by, ""), reverse=desc)
        return results
    
    def update(self, table: str, id_value: str, patch: Dict[str, Any]) -> None:
        if table not in self.tables:
            return
        for row in self.tables[table]:
            if row.get("id") == id_value:
                row.update(patch)
                break
    
    def delete_where(self, table: str, where: Dict[str, Any]) -> None:
        if table not in self.tables:
            return
        self.tables[table] = [
            row for row in self.tables[table]
            if not all(row.get(k) == v for k, v in where.items())
        ]


# ---------------------------------------------------------------------------
# In-memory storage mock
# ---------------------------------------------------------------------------
class MockStorage:
    """In-memory mock for Supabase storage."""
    
    def __init__(self):
        self.objects: Dict[str, Dict[str, bytes]] = {}  # bucket -> key -> content
        self.deleted: List[Dict[str, str]] = []  # Track deleted objects
    
    def reset(self):
        self.objects = {}
        self.deleted = []
    
    def upload(
        self,
        bucket: str,
        key: str,
        content: bytes,
    ) -> Dict[str, str]:
        if bucket not in self.objects:
            self.objects[bucket] = {}
        self.objects[bucket][key] = content
        return {"bucket": bucket, "key": key}
    
    def delete(self, bucket: str, key: str) -> bool:
        self.deleted.append({"bucket": bucket, "key": key})
        if bucket in self.objects and key in self.objects[bucket]:
            del self.objects[bucket][key]
            return True
        return False

    def list_keys(self, bucket: str, prefix: str) -> List[str]:
        if bucket not in self.objects:
            return []
        normalized = str(prefix or "").strip().strip("/")
        if not normalized:
            return []
        return [
            key for key in self.objects[bucket].keys()
            if key.startswith(f"{normalized}/") or key == normalized
        ]

    def delete_prefix(self, bucket: str, prefix: str) -> List[str]:
        deleted: List[str] = []
        for key in list(self.list_keys(bucket, prefix)):
            if self.delete(bucket, key):
                deleted.append(key)
        return deleted
    
    def read_json(self, bucket: str, key: str) -> Optional[Dict[str, Any]]:
        if bucket in self.objects and key in self.objects[bucket]:
            import json
            try:
                return json.loads(self.objects[bucket][key].decode("utf-8"))
            except Exception:
                return None
        return None


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------
@pytest.fixture
def mock_db():
    """Provide a fresh mock database for each test."""
    db = MockDatabase()
    yield db
    db.reset()


@pytest.fixture
def mock_storage():
    """Provide a fresh mock storage for each test."""
    storage = MockStorage()
    yield storage
    storage.reset()


@pytest.fixture
def mock_owner_id():
    """Generate a test owner ID."""
    return str(uuid.uuid4())


@pytest.fixture
def mock_auth_token(mock_owner_id):
    """Create a mock JWT token claims dict."""
    return {"sub": mock_owner_id}


@pytest.fixture
def sample_workflow_payload():
    """Sample workflow creation payload."""
    return {
        "name": "Test Workflow",
        "request": {"user_request": "select objects in my images"},
        "steps": [
            {
                "id": "step_1_upload",
                "title": "Upload images",
                "component_type": "upload",
                "media": [],
            },
            {
                "id": "step_2_editor",
                "title": "Make Selection",
                "component_type": "button_action",
                "selections": [],
            },
            {
                "id": "step_4_download",
                "title": "Download",
                "component_type": "download",
            },
        ],
        "graph_spec": {
            "version": "2",
            "graph": {"nodes": [], "edges": []},
        },
    }


@pytest.fixture
def sample_workflow_with_media(sample_workflow_payload, mock_owner_id):
    """Sample workflow with uploaded media and selections."""
    payload = sample_workflow_payload.copy()
    payload["steps"] = [
        {
            "id": "step_1_upload",
            "title": "Upload images",
            "component_type": "upload",
            "media": [
                {
                    "id": "test-image-1.png",
                    "name": "test.png",
                    "url": "https://example.com/test.png",
                    "storage_ref": {
                        "bucket": "uploads",
                        "key": f"users/{mock_owner_id}/workflows/test-wf/steps/step_1_upload/test-image-1.png",
                    },
                }
            ],
        },
        {
            "id": "step_2_editor",
            "title": "Make Selection",
            "component_type": "button_action",
            "selections": [
                {
                    "id": "sel-1",
                    "mediaId": "test-image-1.png",
                    "type": "object",
                    "binary_mask_path": "/static/temp/mask_binary_test.png",
                    "mask_data": {
                        "bucket": "masks",
                        "key": f"users/{mock_owner_id}/workflows/test-wf/steps/step_2_editor/mask_test.json",
                    },
                    "selection_data": {
                        "mask_data_ref": {
                            "bucket": "masks",
                            "key": f"users/{mock_owner_id}/workflows/test-wf/steps/step_2_editor/mask_test.json",
                        }
                    },
                }
            ],
        },
        {
            "id": "step_4_download",
            "title": "Download",
            "component_type": "download",
        },
    ]
    return payload


@pytest.fixture
def patched_db_and_storage(mock_db, mock_storage):
    """
    Patch the database and storage modules to use mocks.
    Returns a context manager that yields (mock_db, mock_storage).
    """
    with patch("app.routers.workflows.db_enabled", return_value=True), \
         patch("app.routers.workflows.db_select_where", mock_db.select_where), \
         patch("app.routers.workflows.db_insert", mock_db.insert), \
         patch("app.routers.workflows.db_update", mock_db.update), \
         patch("app.routers.workflows.db_delete_where", mock_db.delete_where), \
         patch("app.routers.workflows.delete_from_bucket", mock_storage.delete), \
         patch("app.routers.workflows.delete_prefix_from_bucket", mock_storage.delete_prefix), \
         patch("app.routers.workflows.read_json_from_bucket", mock_storage.read_json):
        yield mock_db, mock_storage


@pytest.fixture
def client():
    """Create a FastAPI test client."""
    if not HAS_FASTAPI:
        pytest.skip("FastAPI not installed - run tests in Docker container")
    from server import app
    return TestClient(app)


@pytest.fixture
def auth_headers(mock_auth_token):
    """Create authorization headers with a mock token."""
    # In real tests, you'd create a proper JWT. For unit tests,
    # we'll patch the auth verification.
    return {"Authorization": "Bearer test-token"}
