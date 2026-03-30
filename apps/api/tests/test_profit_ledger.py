import math
import os
import sys
import pytest
from unittest.mock import MagicMock, patch

API_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO_ROOT = os.path.dirname(os.path.dirname(API_ROOT))

sys.path.insert(0, API_ROOT)
sys.path.insert(0, REPO_ROOT)
sys.path.insert(0, os.path.join(REPO_ROOT, "packages"))


def test_write_run_profit_ledger_is_idempotent(mock_db, mock_owner_id):
    from app.profit_ledger import write_run_profit_ledger

    with patch("app.profit_ledger.db_enabled", return_value=True), \
         patch("app.profit_ledger.db_select_where", mock_db.select_where), \
         patch("app.profit_ledger.db_insert", mock_db.insert):
        first = write_run_profit_ledger(
            owner_id=mock_owner_id,
            run_id="run-ledger-1",
            workflow_id="wf-1",
            kind="plan_v2",
            credits_used=8,
            provider_id="replicate",
            model_id="google/nano-banana",
        )
        second = write_run_profit_ledger(
            owner_id=mock_owner_id,
            run_id="run-ledger-1",
            workflow_id="wf-1",
            kind="plan_v2",
            credits_used=8,
            provider_id="replicate",
            model_id="google/nano-banana",
        )

    assert first is not None
    assert second is not None
    assert len(mock_db.tables["profit_ledger"]) == 1
    assert first["id"] == second["id"]
    assert first["credits_used"] == 8


def test_admin_profit_blocks_uses_ledger_and_backfills_missing_runs(mock_db, mock_owner_id):
    pytest.importorskip("fastapi")
    from app.profit_ledger import build_profit_ledger_entry
    from app.routers.admin import ProfitBlocksRequest, admin_profit_blocks

    ledger_row = build_profit_ledger_entry(
        owner_id=mock_owner_id,
        run_id="run-ledger-1",
        workflow_id="wf-1",
        kind="plan_v2",
        credits_used=6,
        provider_id="replicate",
        model_id="google/nano-banana",
        settled_at="2026-03-29T10:00:00",
    )
    fallback_row = build_profit_ledger_entry(
        owner_id=mock_owner_id,
        run_id="run-ledger-2",
        workflow_id="wf-2",
        kind="plan_v2",
        credits_used=4,
        provider_id="atlascloud",
        model_id="black-forest-labs/flux-2-pro/text-to-image",
        settled_at="2026-03-29T11:00:00",
    )
    assert ledger_row is not None
    assert fallback_row is not None

    mock_db.tables["runs"].append(
        {
            "id": "run-ledger-2",
            "owner_id": mock_owner_id,
            "workflow_id": "wf-2",
            "kind": "plan_v2",
            "credits_used": 4,
            "provider": "atlascloud",
            "provider_model_id": "black-forest-labs/flux-2-pro/text-to-image",
            "created_at": "2026-03-29T11:00:00",
            "updated_at": "2026-03-29T11:00:00",
        }
    )

    with patch("app.routers.admin._require_admin", return_value=None), \
         patch("app.routers.admin.db_enabled", return_value=True), \
         patch("app.routers.admin.db_select_where", mock_db.select_where), \
         patch("app.routers.admin.get_profit_ledger_rows", return_value=[ledger_row]):
        result = admin_profit_blocks(
            request=MagicMock(),
            payload=ProfitBlocksRequest(sub=mock_owner_id),
            x_admin_secret="secret",
        )

    summary = result["summary"]
    expected_revenue = float(ledger_row["revenue_ngn"]) + float(fallback_row["revenue_ngn"])
    expected_cost = float(ledger_row["provider_cost_ngn"]) + float(fallback_row["provider_cost_ngn"])
    expected_profit = float(ledger_row["profit_ngn"]) + float(fallback_row["profit_ngn"])

    assert len(result["blocks"]) == 1
    assert result["blocks"][0]["credits_in_block"] == 10
    assert math.isclose(summary["revenue_ngn"], expected_revenue, rel_tol=1e-9)
    assert math.isclose(summary["provider_cost_ngn"], expected_cost, rel_tol=1e-9)
    assert math.isclose(summary["profit_ngn"], expected_profit, rel_tol=1e-9)


def test_write_analysis_profit_ledger_uses_task_snapshot(mock_owner_id):
    pytest.importorskip("celery")
    from app.celery_client import _write_analysis_profit_ledger

    task_rec = {
        "id": "analysis-run-1",
        "owner_id": mock_owner_id,
        "workflow_id": "wf-analysis",
        "kind": "image_clone_analyze",
        "payload": {
            "workflow_id": "wf-analysis",
            "llm_model": "gpt-4.1",
        },
        "result": {
            "_billing": {
                "settled_at": "2026-03-29T12:00:00",
            }
        },
        "updated_at": "2026-03-29T12:00:00",
    }
    billing_meta = {
        "run_id": "analysis-run-1",
        "run_kind": "image_clone_analyze",
        "workflow_id": "wf-analysis",
    }

    with patch("app.celery_client.db_enabled", return_value=True), \
         patch("app.celery_client.write_run_profit_ledger") as mock_write:
        _write_analysis_profit_ledger(task_rec, billing_meta, 5)

    mock_write.assert_called_once_with(
        owner_id=mock_owner_id,
        run_id="analysis-run-1",
        workflow_id="wf-analysis",
        kind="image_clone_analyze",
        credits_used=5,
        model_id="gpt-4.1",
        settled_at="2026-03-29T12:00:00",
    )


def test_ai_orchestrate_batch_cutouts_tracks_credits_and_writes_ledger(mock_db, mock_owner_id):
    pytest.importorskip("fastapi")
    pytest.importorskip("celery")
    from app.routers.ai import ai_orchestrate_batch_cutouts
    from app.schemas import OrchestrateBatchCutoutsItem, OrchestrateBatchCutoutsRequest

    payload = OrchestrateBatchCutoutsRequest(
        items=[OrchestrateBatchCutoutsItem(media_id="m1", image_uri="https://example.com/a.png", mask_uris=[])],
        output_uri_template="/tmp/{media_id}.png",
        workflow_id="7d5dd79e-6f5d-465f-a3ab-5ebefb39c001",
        step_id="step_1",
        run_id="batch-run-1",
    )
    request = MagicMock()
    request.cookies.get.return_value = None

    def fake_execute_batch_cutouts_with_masks(*, owner_id, credit_iface, **kwargs):
        credit_iface.consume_credits(owner_id, 3)
        return [{"type": "image", "uri": "https://example.com/out.png"}]

    with patch("app.routers.ai.get_bearer_token", return_value="token"), \
         patch("app.routers.ai.verify_any_token", return_value={"sub": mock_owner_id, "user_metadata": {"plan": "free"}}), \
         patch("app.routers.ai.ensure_defaults", return_value=(10, 0)), \
         patch("app.routers.ai.get_credits", return_value=10), \
         patch("app.routers.ai.db_enabled", return_value=True), \
         patch("app.routers.ai.db_insert", mock_db.insert), \
         patch("app.routers.ai.db_update", mock_db.update), \
         patch("app.routers.ai.execute_batch_cutouts_with_masks", side_effect=fake_execute_batch_cutouts_with_masks), \
         patch("app.routers.ai.write_run_profit_ledger") as mock_write:
        result = ai_orchestrate_batch_cutouts(payload, request, authorization="Bearer token")

    assert result["success"] is True
    assert mock_db.tables["runs"][0]["credits_used"] == 3
    mock_write.assert_called_once_with(
        owner_id=mock_owner_id,
        run_id="batch-run-1",
        workflow_id="7d5dd79e-6f5d-465f-a3ab-5ebefb39c001",
        kind="batch_cutouts",
        credits_used=3,
    )
