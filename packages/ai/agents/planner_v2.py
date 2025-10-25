from __future__ import annotations

from typing import Any, Dict, List
from shared.models.plan_v2 import (
    PlanV2,
    Graph,
    Edge,
    ToolNode,
    ScatterNode,
    GatherNode,
    Budgets,
    ResolverExpr,
)


def build_scatter_auto_mask_cutout_plan(*, dataset_key: str = "dataset.assets") -> PlanV2:
    """Return a minimal PlanV2 DAG: scatter -> auto_mask -> cutout -> inpaint -> gather.

    The orchestrator will resolve parameters like ${iter.asset.uri} at runtime.
    """
    scatter = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
    auto_mask = ToolNode(
        id="auto_mask",
        tool="vision.auto_mask_and_select",
        params={
            "user_request": "${run.intent}",
            "exemplar_image_uri": "${run.exemplar_image_uri}",
            "exemplar_binary_mask_uri": "${run.exemplar_binary_mask_uri}",
            "targets": "${iter.batch.targets}",
        },
        idempotency_key="auto_mask:${hash(run.intent)}:${hash(run.exemplar_image_uri)}:${hash(run.exemplar_binary_mask_uri)}",
    )
    cutout = ToolNode(
        id="cutout",
        tool="vision.apply_cutouts_with_masks",
        params={
            "image_uri": "${iter.asset.uri}",
            "mask_uris": "${select.artifacts(type='mask/binary', media_id=iter.media_id, from='auto_mask')}",
            "output_uri": "static://processed/${run.id}/${iter.media_id}/cutout.png",
            "keep_selection": "${run.keep_selection}",
        },
        idempotency_key="cutout:${iter.media_id}:${hash(prev('auto_mask').artifact_ids)}",
    )
    inpaint = ToolNode(
        id="inpaint",
        tool="image.gen.inpaint_batch",
        params={
            "provider_id": "replicate",
            "model_id": "bytedance/seededit-3.0",
        },
    )
    gather = GatherNode(id="gather", inputs=["inpaint"], reduce="noop")

    g = Graph(
        nodes=[scatter, auto_mask, cutout, inpaint, gather],
        edges=[
            Edge(from_="scatter", to="auto_mask"),
            Edge(from_="auto_mask", to="cutout"),
            Edge(from_="cutout", to="inpaint"),
            Edge(from_="inpaint", to="gather"),
        ],
    )
    return PlanV2(graph=g, budgets=Budgets(max_parallel=8, timeout_sec=1800))


def build_scatter_inpaint_plan(*, dataset_key: str = "dataset.assets") -> PlanV2:
    """Return a minimal PlanV2 DAG: scatter -> inpaint -> gather.

    Used as a safe default for background change/replace flows without auto-mask/cutout.
    The executor will construct inpaint items from dataset assets and optional verified masks.
    """
    scatter = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
    inpaint = ToolNode(
        id="inpaint",
        tool="image.gen.inpaint_batch",
        params={
            "provider_id": "replicate",
            "model_id": "bytedance/seededit-3.0",
            # output URIs are computed by the executor; template shown for clarity
            "output_uri": "static://processed/${run.id}/${iter.media_id}/filled.png",
        },
    )
    gather = GatherNode(id="gather", inputs=["inpaint"], reduce="noop")

    g = Graph(
        nodes=[scatter, inpaint, gather],
        edges=[
            Edge(from_="scatter", to="inpaint"),
            Edge(from_="inpaint", to="gather"),
        ],
    )
    return PlanV2(graph=g, budgets=Budgets(max_parallel=8, timeout_sec=1800))
