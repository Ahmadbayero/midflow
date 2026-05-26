import os
import sys
import uuid
from unittest.mock import patch

API_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO_ROOT = os.path.dirname(os.path.dirname(API_ROOT))

sys.path.insert(0, API_ROOT)
sys.path.insert(0, REPO_ROOT)
sys.path.insert(0, os.path.join(REPO_ROOT, "packages"))


def test_upsert_marketplace_template_creates_snapshot_and_creator_metadata(mock_db, mock_owner_id):
    from app.marketplace import upsert_marketplace_template

    workflow_id = str(uuid.uuid4())
    workflow = {
        "id": workflow_id,
        "owner_id": mock_owner_id,
        "name": "Product Ad Workflow",
        "request": {
            "user_request": "Turn this product photo into a premium ad",
            "refinement_requests": ["Make it more cinematic"],
        },
        "steps": [{"id": "step_1", "title": "Generate", "component_type": "button_action"}],
        "graph_spec": {"version": "2", "graph": {"nodes": [], "edges": []}},
        "timeline": {"tracks": []},
        "preview": {
            "kind": "image",
            "src": "https://cdn.example.com/preview.png",
        },
    }

    with patch("app.marketplace.db_enabled", return_value=True), \
         patch("app.marketplace.db_select_where", mock_db.select_where), \
         patch("app.marketplace.db_insert", mock_db.insert), \
         patch("app.marketplace.db_update", mock_db.update):
        result = upsert_marketplace_template(
            owner_id=mock_owner_id,
            workflow=workflow,
            payload={
                "title": "Product Ad Template",
                "description": "Premium ad workflow for ecommerce creators",
                "category": "marketing",
                "tags": ["ads", "ecommerce", "ads"],
                "preview": {
                    "kind": "video",
                    "src": "https://cdn.example.com/cover.mp4",
                },
                "previews": [
                    {
                        "kind": "video",
                        "src": "https://cdn.example.com/cover.mp4",
                    },
                    {
                        "kind": "image",
                        "src": "https://cdn.example.com/detail-1.png",
                    },
                    {
                        "kind": "image",
                        "src": "https://cdn.example.com/detail-2.png",
                    },
                ],
                "status": "published",
                "creator_profit_share_pct": 0.4,
            },
            claims={
                "sub": mock_owner_id,
                "user_metadata": {
                    "full_name": "Creator Prime",
                    "avatar_url": "https://cdn.example.com/avatar.png",
                },
            },
        )

    assert result["template_kind"] == "marketplace"
    assert result["title"] == "Product Ad Template"
    assert result["creator_display_name"] == "Creator Prime"
    assert result["creator_profit_share_pct"] == 0.4
    assert result["category"] == "marketing"
    assert result["tags"] == ["ads", "ecommerce"]
    assert result["preview"]["kind"] == "video"
    assert result["preview"]["src"] == "https://cdn.example.com/cover.mp4"
    assert [item["src"] for item in result["previews"]] == [
        "https://cdn.example.com/cover.mp4",
        "https://cdn.example.com/detail-1.png",
        "https://cdn.example.com/detail-2.png",
    ]
    assert [item["src"] for item in result["workflow"]["previews"]] == [
        "https://cdn.example.com/cover.mp4",
        "https://cdn.example.com/detail-1.png",
        "https://cdn.example.com/detail-2.png",
    ]
    assert result["workflow"]["request"]["refinement_requests"] == ["Make it more cinematic"]
    assert result["workflow"]["steps"][0]["id"] == "step_1"
    assert len(mock_db.tables["marketplace_templates"]) == 1
    assert mock_db.tables["marketplace_templates"][0]["source_workflow_id"] == workflow_id


def test_recreate_marketplace_template_for_owner_preserves_marketplace_attribution(mock_db):
    from app.marketplace import recreate_marketplace_template_for_owner

    template_id = str(uuid.uuid4())
    creator_owner_id = str(uuid.uuid4())
    recipient_owner_id = str(uuid.uuid4())
    template_row = {
        "id": template_id,
        "creator_owner_id": creator_owner_id,
        "source_workflow_id": str(uuid.uuid4()),
        "title": "UGC Ad Template",
        "description": "Creator template",
        "status": "published",
        "preview": {
            "kind": "video",
            "src": "https://cdn.example.com/demo.mp4",
        },
        "template_snapshot": {
            "name": "UGC Ad Flow",
            "request": {
                "user_request": "Create a UGC ad",
                "refinement_requests": ["Keep it mobile first"],
            },
            "steps": [{"id": "step_1", "title": "Generate", "component_type": "button_action"}],
            "graph_spec": {"version": "2", "graph": {"nodes": [], "edges": []}},
            "timeline": {"tracks": [{"id": "track_1"}]},
        },
    }

    with patch("app.marketplace.db_enabled", return_value=True), \
         patch("app.marketplace.db_insert", mock_db.insert), \
         patch("app.marketplace.db_delete_where", mock_db.delete_where):
        duplicated = recreate_marketplace_template_for_owner(
            template_row=template_row,
            recipient_owner_id=recipient_owner_id,
        )

    assert duplicated["owner_id"] == recipient_owner_id
    assert duplicated["name"].endswith("(Copy)")
    assert duplicated["request"]["marketplace_template_id"] == template_id
    assert duplicated["request"]["marketplace_creator_owner_id"] == creator_owner_id
    assert duplicated["request"]["marketplace_source_workflow_id"] == template_row["source_workflow_id"]
    assert duplicated["request"]["marketplace_origin"] == "published_template"
    assert duplicated["request"]["marketplace_template_title"] == "UGC Ad Template"
    assert duplicated["graph_spec"]["timeline"] == {"tracks": [{"id": "track_1"}]}
    assert len(mock_db.tables["workflows"]) == 1
    assert len(mock_db.tables["workflow_previews"]) == 1
    assert mock_db.tables["workflow_previews"][0]["owner_id"] == recipient_owner_id


def test_publish_recreated_workflow_is_blocked(mock_db):
    from fastapi.testclient import TestClient
    from fastapi import FastAPI
    from unittest.mock import patch as _patch
    import json

    creator_id = str(uuid.uuid4())
    recipient_id = str(uuid.uuid4())
    workflow_id = str(uuid.uuid4())

    recreated_workflow = {
        "id": workflow_id,
        "owner_id": recipient_id,
        "name": "UGC Ad Flow (Copy)",
        "request": {
            "user_request": "Create a UGC ad",
            "refinement_requests": [],
            "marketplace_template_id": str(uuid.uuid4()),
            "marketplace_creator_owner_id": creator_id,
            "marketplace_source_workflow_id": str(uuid.uuid4()),
            "marketplace_origin": "published_template",
            "marketplace_template_title": "UGC Ad Template",
        },
        "steps": [],
    }

    mock_db.insert("workflows", recreated_workflow)

    with _patch("app.routers.marketplace.db_enabled", return_value=True), \
         _patch("app.routers.marketplace.db_select_where", mock_db.select_where), \
         _patch("app.routers.marketplace.verify_any_token", return_value={"sub": recipient_id}):
        from app.routers.marketplace import router as marketplace_router
        app = FastAPI()
        app.include_router(marketplace_router, prefix="/v1/marketplace")
        client = TestClient(app)
        resp = client.post(
            "/v1/marketplace/templates",
            json={"workflow_id": workflow_id, "title": "Stolen Template", "status": "published"},
            headers={"Authorization": "Bearer fake-token"},
        )

    assert resp.status_code == 403
    assert "recreated" in resp.json()["detail"].lower()


def test_settle_creator_profit_share_is_idempotent_for_marketplace_run(mock_db):
    from app.marketplace import get_or_create_run_marketplace_attribution, settle_creator_profit_share

    creator_owner_id = str(uuid.uuid4())
    runner_owner_id = str(uuid.uuid4())
    workflow_id = str(uuid.uuid4())
    template_id = str(uuid.uuid4())

    mock_db.insert(
        "workflows",
        {
            "id": workflow_id,
            "owner_id": runner_owner_id,
            "name": "Copied Marketplace Workflow",
            "request": {
                "user_request": "Run the template",
                "refinement_requests": [],
                "marketplace_template_id": template_id,
                "marketplace_creator_owner_id": creator_owner_id,
                "marketplace_source_workflow_id": str(uuid.uuid4()),
                "marketplace_origin": "published_template",
                "marketplace_template_title": "Cinematic Product Template",
            },
            "steps": [{"id": "step_1", "title": "Generate", "component_type": "button_action"}],
        },
    )
    mock_db.insert(
        "marketplace_templates",
        {
            "id": template_id,
            "creator_owner_id": creator_owner_id,
            "source_workflow_id": str(uuid.uuid4()),
            "title": "Cinematic Product Template",
            "status": "published",
            "creator_display_name": "Creator Prime",
            "creator_profit_share_pct": 0.7,
            "template_snapshot": {"name": "Cinematic Product Template", "request": {}, "steps": [], "graph_spec": {}},
        },
    )

    ledger_entry = {
        "id": str(uuid.uuid4()),
        "owner_id": runner_owner_id,
        "run_id": "run-marketplace-1",
        "workflow_id": workflow_id,
        "credits_used": 10,
        "revenue_ngn": 500.0,
        "provider_cost_ngn": 200.0,
        "profit_ngn": 300.0,
        "settled_at": "2026-05-20T22:30:00",
    }

    with patch("app.marketplace.db_enabled", return_value=True), \
         patch("app.marketplace.db_select_where", mock_db.select_where), \
         patch("app.marketplace.db_insert", mock_db.insert):
        attribution = get_or_create_run_marketplace_attribution(
            run_id="run-marketplace-1",
            owner_id=runner_owner_id,
            workflow_id=workflow_id,
        )
        first = settle_creator_profit_share(ledger_entry)
        second = settle_creator_profit_share(ledger_entry)

    assert attribution is not None
    assert attribution["marketplace_template_id"] == template_id
    assert first is not None
    assert second is not None
    assert first["id"] == second["id"]
    assert first["creator_owner_id"] == creator_owner_id
    assert first["payer_owner_id"] == runner_owner_id
    assert first["creator_earnings_ngn"] == 210.0
    assert first["platform_retained_ngn"] == 90.0
    assert len(mock_db.tables["run_marketplace_attribution"]) == 1
    assert len(mock_db.tables["creator_profit_share_ledger"]) == 1
