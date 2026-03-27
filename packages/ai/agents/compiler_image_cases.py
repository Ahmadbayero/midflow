from __future__ import annotations

from typing import Any, Dict, List, Optional

from shared.models.plan_v2 import (
    PlanV2,
    Graph,
    Edge,
    ToolNode,
    ScatterNode,
    GatherNode,
    ExportNode,
    Budgets,
)
from shared.models.workflow_spec import WorkflowStepSpec, WorkflowToolConfig


def build_case_7b_generate_and_blend(
    *,
    generate_step: WorkflowStepSpec,
    blend_step: WorkflowStepSpec,
    download_step: Optional[WorkflowStepSpec],
) -> PlanV2:
    """Case 7b: Generate + Blend (+ optional download) workflow.

    This is the image-only branch: generate + blend without any video steps.
    """

    nodes: List[Any] = []
    edges: List[Edge] = []

    # --- Generate node (text-to-image, no scatter) ---
    gen_cfg: WorkflowToolConfig = generate_step.tool or WorkflowToolConfig(
        name="image.gen.text_to_image_batch",
        params={},
    )
    gen_params: Dict[str, Any] = dict(gen_cfg.params or {})
    gen_params.setdefault("provider_id", "replicate")
    gen_params.setdefault("model_id", "bytedance/seedream-4")
    gen_params.setdefault("prompt", "${run.intent}")
    if "items" not in gen_params:
        gen_params["items"] = [
            {
                "output_uri": f"static://processed/${{run.id}}/{generate_step.id}/${{uuid()}}/generated.png",
            }
        ]
    gen_params["items"] = [
        {k: v for k, v in dict(it).items() if v is not None}
        for it in (gen_params.get("items") or [])
        if it
    ]

    gen_node_id = f"node.{generate_step.id}.t2i"
    gen_node = ToolNode(
        id=gen_node_id,
        tool=gen_cfg.name or "image.gen.text_to_image_batch",
        params=gen_params,
    )
    gen_node.metadata = {"ui_step_id": generate_step.id}
    nodes.append(gen_node)

    gather_gen_id = f"gather.{generate_step.id}"
    nodes.append(GatherNode(id=gather_gen_id, inputs=[gen_node_id], reduce="concat"))
    edges.append(Edge(from_=gen_node_id, to=gather_gen_id))

    export_gen_id = f"export.{generate_step.id}.auto"
    export_gen = ExportNode(
        id=export_gen_id,
        params={
            "artifacts": f"${{select.artifacts(from='{gen_node_id}')}}",
            "to_step_id": generate_step.id,
        },
    )
    export_gen.metadata = {"ui_step_id": generate_step.id, "auto_generated": True}
    nodes.append(export_gen)
    edges.append(Edge(from_=gather_gen_id, to=export_gen_id))

    # --- Blend node (composite selected images) ---
    blend_cfg: WorkflowToolConfig = blend_step.tool or WorkflowToolConfig(
        name="image.gen.blend_images_batch",
        params={},
    )
    blend_params: Dict[str, Any] = dict(blend_cfg.params or {})
    blend_params.setdefault("provider_id", "replicate")
    blend_params.setdefault("model_id", "google/nano-banana-pro")
    blend_params.setdefault("prompt", "${run.intent}")

    # NOTE: We intentionally do not auto-populate `items` here. The blend
    # tool expects image_uris in items[].image_uris; these are supplied by
    # the LLM planner or by explicit step.tool params when compiled from
    # frontend steps. Here we just ensure the node exists and is gated by
    # ui_step_id so the materializer can execute it when the blend step runs.

    blend_node_id = f"node.{blend_step.id}.blend"
    blend_node = ToolNode(
        id=blend_node_id,
        tool=blend_cfg.name or "image.gen.blend_images_batch",
        params=blend_params,
    )
    blend_node.metadata = {"ui_step_id": blend_step.id}
    nodes.append(blend_node)

    gather_blend_id = f"gather.{blend_step.id}"
    gather_blend = GatherNode(id=gather_blend_id, inputs=[blend_node_id], reduce="concat")
    nodes.append(gather_blend)
    edges.append(Edge(from_=blend_node_id, to=gather_blend_id))

    export_blend_id = f"export.{blend_step.id}.auto"
    export_blend = ExportNode(
        id=export_blend_id,
        params={
            "artifacts": f"${{select.artifacts(from='{blend_node_id}')}}",
            "to_step_id": blend_step.id,
        },
    )
    export_blend.metadata = {"ui_step_id": blend_step.id, "auto_generated": True}
    nodes.append(export_blend)
    edges.append(Edge(from_=gather_blend_id, to=export_blend_id))

    # Route blend outputs to download if present
    if download_step is not None:
        export_dl_id = f"export.{download_step.id}.auto"
        export_dl = ExportNode(
            id=export_dl_id,
            params={
                "artifacts": f"${{select.artifacts(from='{blend_node_id}')}}",
                "to_step_id": download_step.id,
            },
        )
        export_dl.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
        nodes.append(export_dl)
        edges.append(Edge(from_=export_blend_id, to=export_dl_id))

    graph = Graph(nodes=nodes, edges=edges)
    budgets = Budgets(max_parallel=8, timeout_sec=1800)
    return PlanV2(graph=graph, budgets=budgets)


def build_case_8_upscale_only(
    *,
    upscale_step: WorkflowStepSpec,
    download_step: Optional[WorkflowStepSpec],
    dataset_key: str,
) -> PlanV2:
    """Case 8: Upscale-only workflow (upload -> upscale -> download).

    Simple image upscaling without other processing steps.
    """

    nodes: List[Any] = []
    edges: List[Edge] = []

    # Scatter over dataset assets (uploaded images)
    scatter = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
    nodes.append(scatter)

    # Tool config from step or defaults
    tool_cfg: WorkflowToolConfig = upscale_step.tool or WorkflowToolConfig(
        name="image.gen.upscale_batch",
        params={},
    )
    tool_params: Dict[str, Any] = dict(tool_cfg.params or {})

    # Use ${step.<step_id>.<key>} placeholders for runtime resolution
    tool_params.setdefault("provider_id", f"${{step.{upscale_step.id}.provider_id}}")
    tool_params.setdefault("model_id", f"${{step.{upscale_step.id}.model_id}}")

    # Items: one upscaled output per input image
    if "items" not in tool_params:
        tool_params["items"] = [
            {
                "image_uri": "${iter.asset_uri}",
                "output_uri": f"static://processed/${{run.id}}/${{iter.media_id}}/upscaled.png",
            }
        ]

    # Clean up None values
    tool_params["items"] = [
        {k: v for k, v in dict(it).items() if v is not None}
        for it in (tool_params.get("items") or [])
        if it
    ]

    tool_node_id = f"node.{upscale_step.id}.upscale"
    upscale_node = ToolNode(
        id=tool_node_id,
        tool=tool_cfg.name or "image.gen.upscale_batch",
        params=tool_params,
    )
    upscale_node.metadata = {"ui_step_id": upscale_step.id}
    nodes.append(upscale_node)
    edges.append(Edge(from_="scatter", to=tool_node_id))

    gather_id = "gather"
    gather = GatherNode(id=gather_id, inputs=[tool_node_id], reduce="concat")
    nodes.append(gather)
    edges.append(Edge(from_=tool_node_id, to=gather_id))

    export_upscale = ExportNode(
        id=f"export.{upscale_step.id}.auto",
        params={
            "artifacts": f"${{select.artifacts(from='{tool_node_id}')}}",
            "to_step_id": upscale_step.id,
        },
    )
    export_upscale.metadata = {"ui_step_id": upscale_step.id, "auto_generated": True}
    nodes.append(export_upscale)
    edges.append(Edge(from_=gather_id, to=f"export.{upscale_step.id}.auto"))

    if download_step is not None:
        export_dl = ExportNode(
            id=f"export.{download_step.id}.auto",
            params={
                "artifacts": f"${{select.artifacts(from='{tool_node_id}')}}",
                "to_step_id": download_step.id,
            },
        )
        export_dl.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
        nodes.append(export_dl)
        edges.append(
            Edge(
                from_=f"export.{upscale_step.id}.auto",
                to=f"export.{download_step.id}.auto",
            )
        )

    graph = Graph(nodes=nodes, edges=edges)
    budgets = Budgets(max_parallel=8, timeout_sec=1800)
    return PlanV2(graph=graph, budgets=budgets)


def build_case_9_generate_and_upscale(
    *,
    generate_step: WorkflowStepSpec,
    upscale_step: WorkflowStepSpec,
    download_step: Optional[WorkflowStepSpec],
    dataset_key: str,
) -> PlanV2:
    """Case 9: Generate + Upscale workflow (generate -> upscale -> download).

    Text-to-image followed by upscaling the generated image(s).
    """

    nodes: List[Any] = []
    edges: List[Edge] = []

    # --- Generate node (no scatter, pure text-to-image) ---
    gen_tool_cfg: WorkflowToolConfig = generate_step.tool or WorkflowToolConfig(
        name="image.gen.text_to_image_batch",
        params={},
    )
    gen_params: Dict[str, Any] = dict(gen_tool_cfg.params or {})
    gen_params.setdefault("provider_id", f"${{step.{generate_step.id}.provider_id}}")
    gen_params.setdefault("model_id", f"${{step.{generate_step.id}.model_id}}")
    gen_params.setdefault("prompt", f"${{step.{generate_step.id}.prompt}}")
    if "items" not in gen_params:
        gen_params["items"] = [
            {
                "output_uri": f"static://processed/${{run.id}}/{generate_step.id}/${{uuid()}}/generated.png",
            }
        ]
    gen_params["items"] = [
        {k: v for k, v in dict(it).items() if v is not None}
        for it in (gen_params.get("items") or [])
        if it
    ]

    gen_node_id = f"node.{generate_step.id}.t2i"
    gen_node = ToolNode(
        id=gen_node_id,
        tool=gen_tool_cfg.name or "image.gen.text_to_image_batch",
        params=gen_params,
    )
    gen_node.metadata = {"ui_step_id": generate_step.id}
    nodes.append(gen_node)

    gen_gather_id = f"gather.{generate_step.id}"
    gen_gather = GatherNode(id=gen_gather_id, inputs=[gen_node_id], reduce="concat")
    nodes.append(gen_gather)
    edges.append(Edge(from_=gen_node_id, to=gen_gather_id))

    export_gen = ExportNode(
        id=f"export.{generate_step.id}.auto",
        params={
            "artifacts": f"${{select.artifacts(from='{gen_node_id}')}}",
            "to_step_id": generate_step.id,
        },
    )
    export_gen.metadata = {"ui_step_id": generate_step.id, "auto_generated": True}
    nodes.append(export_gen)
    edges.append(Edge(from_=gen_gather_id, to=f"export.{generate_step.id}.auto"))

    # --- Upscale node (with scatter over dataset.assets from generated images) ---
    scatter = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
    nodes.append(scatter)
    edges.append(Edge(from_=f"export.{generate_step.id}.auto", to="scatter"))

    upscale_tool_cfg: WorkflowToolConfig = upscale_step.tool or WorkflowToolConfig(
        name="image.gen.upscale_batch",
        params={},
    )
    upscale_params: Dict[str, Any] = dict(upscale_tool_cfg.params or {})
    upscale_params.setdefault("provider_id", f"${{step.{upscale_step.id}.provider_id}}")
    upscale_params.setdefault("model_id", f"${{step.{upscale_step.id}.model_id}}")
    if "items" not in upscale_params:
        upscale_params["items"] = [
            {
                "image_uri": "${iter.asset_uri}",
                "output_uri": f"static://processed/${{run.id}}/${{iter.media_id}}/upscaled.png",
            }
        ]
    upscale_params["items"] = [
        {k: v for k, v in dict(it).items() if v is not None}
        for it in (upscale_params.get("items") or [])
        if it
    ]

    upscale_node_id = f"node.{upscale_step.id}.upscale"
    upscale_node = ToolNode(
        id=upscale_node_id,
        tool=upscale_tool_cfg.name or "image.gen.upscale_batch",
        params=upscale_params,
    )
    upscale_node.metadata = {"ui_step_id": upscale_step.id}
    nodes.append(upscale_node)
    edges.append(Edge(from_="scatter", to=upscale_node_id))

    upscale_gather_id = f"gather.{upscale_step.id}"
    upscale_gather = GatherNode(id=upscale_gather_id, inputs=[upscale_node_id], reduce="concat")
    nodes.append(upscale_gather)
    edges.append(Edge(from_=upscale_node_id, to=upscale_gather_id))

    export_upscale = ExportNode(
        id=f"export.{upscale_step.id}.auto",
        params={
            "artifacts": f"${{select.artifacts(from='{upscale_node_id}')}}",
            "to_step_id": upscale_step.id,
        },
    )
    export_upscale.metadata = {"ui_step_id": upscale_step.id, "auto_generated": True}
    nodes.append(export_upscale)
    edges.append(Edge(from_=upscale_gather_id, to=f"export.{upscale_step.id}.auto"))

    if download_step is not None:
        export_dl = ExportNode(
            id=f"export.{download_step.id}.auto",
            params={
                "artifacts": f"${{select.artifacts(from='{upscale_node_id}')}}",
                "to_step_id": download_step.id,
            },
        )
        export_dl.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
        nodes.append(export_dl)
        edges.append(
            Edge(
                from_=f"export.{upscale_step.id}.auto",
                to=f"export.{download_step.id}.auto",
            )
        )

    graph = Graph(nodes=nodes, edges=edges)
    budgets = Budgets(max_parallel=8, timeout_sec=1800)
    return PlanV2(graph=graph, budgets=budgets)



def build_case_2_style_only(
    *,
    style_step: WorkflowStepSpec,
    upload_step: Optional[WorkflowStepSpec],
    download_step: Optional[WorkflowStepSpec],
    dataset_key: str,
) -> PlanV2:
    """Build PlanV2 for a style/text-to-image workflow."""

    nodes: List[Any] = []  # type: ignore[assignment]
    edges: List[Edge] = []

    scatter = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
    nodes.append(scatter)

    tool_cfg: WorkflowToolConfig = style_step.tool or WorkflowToolConfig(
        name="image.gen.text_to_image_batch",
        params={},
    )

    tool_params: Dict[str, Any] = dict(tool_cfg.params or {})

    # Check for blend_images_* flag in params or options to switch tool
    try:
        blend_flag_found = False
        # Check top-level params
        for k, v in list(tool_params.items()):
            if isinstance(k, str) and k.startswith("blend_images_"):
                if str(v).strip().lower() in {"true", "1", "yes", "y"}:
                    blend_flag_found = True
                    tool_params.pop(k, None)
                break

        # Check options dict
        if not blend_flag_found and "options" in tool_params:
            opts = tool_params["options"]
            if isinstance(opts, dict):
                for k, v in list(opts.items()):
                    if isinstance(k, str) and k.startswith("blend_images_"):
                        if str(v).strip().lower() in {"true", "1", "yes", "y"}:
                            blend_flag_found = True
                            opts.pop(k, None)
                        break

        if blend_flag_found:
            tool_cfg = WorkflowToolConfig(
                name="image.gen.blend_images_batch",
                params={},
            )
    except Exception:
        pass

    if "provider_id" not in tool_params:
        tool_params["provider_id"] = "replicate"
    if "model_id" not in tool_params:
        tool_params["model_id"] = "bytedance/seedream-4"
    if "prompt" not in tool_params:
        tool_params["prompt"] = "${run.intent}"

    tool_node_id = f"node.{style_step.id}.t2i"

    _items = tool_params.get("items", [])
    if _items and len(_items) > 1:
        # Keep only the first item if multiple exist
        tool_params["items"] = [_items[0]]

    if tool_cfg.name == "image.gen.blend_images_batch":
        if "items" not in tool_params:
            output_uri = f"static://processed/${{run.id}}/{style_step.id}/${{uuid()}}/blend.png"
            item: Dict[str, Any] = {
                "output_uri": output_uri,
                "image_uris": "${run.dataset_image_uris}",
            }
            tool_params["items"] = [item]

        for it in tool_params.get("items", []):
            if "image_uris" not in it:
                it["image_uris"] = "${run.dataset_image_uris}"

        t2i = ToolNode(
            id=tool_node_id,
            tool="image.gen.blend_images_batch",
            params=tool_params,
        )
        t2i.metadata = {"ui_step_id": style_step.id}
        nodes.append(t2i)
        # No scatter edge
    else:
        if "items" not in tool_params:
            output_uri = f"static://processed/${{run.id}}/{style_step.id}/${{iter.media_id}}/generated.png"
            init_uri = "${iter.asset_uri}" if upload_step is not None else None
            item: Dict[str, Any] = {"output_uri": output_uri}
            if init_uri is not None:
                item["init_image_uri"] = init_uri
            tool_params["items"] = [item]

        items: List[Dict[str, Any]] = []
        for it in tool_params.get("items", []) or []:
            cleaned = {k: v for k, v in dict(it).items() if v is not None}
            if cleaned:
                items.append(cleaned)
        tool_params["items"] = items

        t2i = ToolNode(
            id=tool_node_id,
            tool=tool_cfg.name or "image.gen.text_to_image_batch",
            params=tool_params,
        )
        t2i.metadata = {"ui_step_id": style_step.id}
        nodes.append(t2i)
        edges.append(Edge(from_="scatter", to=tool_node_id))

    gather_id = "gather"
    gather = GatherNode(id=gather_id, inputs=[tool_node_id], reduce="concat")
    nodes.append(gather)
    edges.append(Edge(from_=tool_node_id, to=gather_id))

    export_style_id = f"export.{style_step.id}.auto"
    export_style = ExportNode(
        id=export_style_id,
        params={
            "artifacts": f"${{select.artifacts(from='{tool_node_id}')}}",
            "to_step_id": style_step.id,
        },
    )
    export_style.metadata = {"ui_step_id": style_step.id, "auto_generated": True}
    nodes.append(export_style)
    edges.append(Edge(from_=gather_id, to=export_style_id))

    if download_step is not None:
        export_dl_id = f"export.{download_step.id}.auto"
        export_dl = ExportNode(
            id=export_dl_id,
            params={
                "artifacts": f"${{select.artifacts(from='{tool_node_id}')}}",
                "to_step_id": download_step.id,
            },
        )
        export_dl.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
        nodes.append(export_dl)
        edges.append(Edge(from_=export_style_id, to=export_dl_id))

    graph = Graph(nodes=nodes, edges=edges)
    budgets = Budgets(max_parallel=8, timeout_sec=1800)
    return PlanV2(graph=graph, budgets=budgets)

