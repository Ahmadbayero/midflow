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
from shared.models.workflow_spec import WorkflowSpec, WorkflowStepSpec, WorkflowToolConfig
from ai.utils.tts_provider import get_default_tts_model_id
from .compiler_image_cases import (
    build_case_2_style_only,
    build_case_7b_generate_and_blend,
    build_case_8_upscale_only,
    build_case_9_generate_and_upscale,
)
from .compiler_video_cases import (
    build_case_7c_generate_blend_video_generate,
    build_case_7d_generate_blend_video_style,
    build_case_11a_generate_video_style_explainer,
    build_case_11b_style_video_style,
)


def _build_auto_caption_subgraph(
    auto_step: WorkflowStepSpec,
    nodes: List[Any],
    edges: List[Edge],
    dataset_key: str,
):
    scatter_id = f"scatter.{auto_step.id}.autocap"
    scatter = ScatterNode(id=scatter_id, over=dataset_key, batch=16, concurrency=4)
    nodes.append(scatter)

    tool_cfg: WorkflowToolConfig = auto_step.tool or WorkflowToolConfig(
        name="video.gen.auto_caption_batch",
        params={},
    )
    tool_params: Dict[str, Any] = dict(tool_cfg.params or {})

    if "items" not in tool_params:
        output_uri = f"static://processed/${{run.id}}/{auto_step.id}/${{iter.media_id}}/captioned.mp4"
        item: Dict[str, Any] = {
            "video_uri": "${iter.asset_uri}",
            "output_uri": output_uri,
        }
        tool_params["items"] = [item]

    tool_params["items"] = [
        {k: v for k, v in dict(it).items() if v is not None}
        for it in (tool_params.get("items") or [])
        if it
    ]

    tool_node_id = f"node.{auto_step.id}.autocap"
    autocap_node = ToolNode(
        id=tool_node_id,
        tool=tool_cfg.name or "video.gen.auto_caption_batch",
        params=tool_params,
    )
    autocap_node.metadata = {"ui_step_id": auto_step.id}
    nodes.append(autocap_node)
    edges.append(Edge(from_=scatter_id, to=tool_node_id))

    gather_id = f"gather.{auto_step.id}"
    gather = GatherNode(id=gather_id, inputs=[tool_node_id], reduce="concat")
    nodes.append(gather)
    edges.append(Edge(from_=tool_node_id, to=gather_id))

    export_id = f"export.{auto_step.id}.auto"
    export = ExportNode(
        id=export_id,
        params={
            "artifacts": f"${{select.artifacts(from='{tool_node_id}')}}",
            "to_step_id": auto_step.id,
        },
    )
    export.metadata = {"ui_step_id": auto_step.id, "auto_generated": True}
    nodes.append(export)
    edges.append(Edge(from_=gather_id, to=export_id))

    return tool_node_id, export_id


def build_plan_v2_from_spec(spec: WorkflowSpec, *, dataset_key: str = "dataset.assets") -> PlanV2:
    """Deterministically compile a WorkflowSpec into a PlanV2 graph.

    Supported patterns (MVP) include image/video generation, styling, blending,
    upscaling, captioning, TTS, and download routing.

    The caller is responsible for providing dataset_assets and run_ctx at
    execution time.
    """

    steps: List[WorkflowStepSpec] = list(spec.steps or [])

    upload_steps = [s for s in steps if s.kind == "upload"]
    analyze_video_steps = [s for s in steps if s.kind == "analyze_video"]
    generate_steps = [s for s in steps if s.kind == "generate"]
    style_steps = [s for s in steps if s.kind == "style"]
    blend_steps = [s for s in steps if s.kind == "blend"]
    upscale_steps = [s for s in steps if s.kind == "upscale"]
    video_generate_steps = [s for s in steps if s.kind == "video_generate"]
    # Treat video_lipsync as a video_style-like step in the compiler so that
    # lipsync workflows reuse the existing video_style cases and wiring.
    video_style_steps = [s for s in steps if s.kind in ("video_style", "video_lipsync")]
    auto_caption_steps = [s for s in steps if s.kind == "auto_caption"]
    tts_steps = [s for s in steps if s.kind == "tts"]
    download_steps = [s for s in steps if s.kind == "download"]

    has_upload = bool(upload_steps)
    has_analyze_video = bool(analyze_video_steps)
    has_generate = bool(generate_steps)
    has_style = bool(style_steps)
    has_blend = bool(blend_steps)
    has_upscale = bool(upscale_steps)
    has_video_generate = bool(video_generate_steps)
    has_video_style = bool(video_style_steps)
    has_auto_caption = bool(auto_caption_steps)
    has_tts = bool(tts_steps)

    # Debug: log step detection
    try:
        all_kinds = [(s.id, s.kind) for s in steps]
        print(
            f"[Compiler] build_plan_v2_from_spec: steps={all_kinds} "
            f"has_analyze_video={has_analyze_video} "
            f"has_generate={has_generate} has_style={has_style} "
            f"has_blend={has_blend} "
            f"has_upscale={has_upscale} has_video_generate={has_video_generate} has_video_style={has_video_style} "
            f"has_auto_caption={has_auto_caption} has_tts={has_tts}"
        )
    except Exception:
        pass

    if (
        has_analyze_video
        and not has_generate
        and not has_style
        and not has_blend
        and not has_upscale
        and not has_video_generate
        and not has_video_style
        and not has_auto_caption
        and not has_tts
    ):
        return PlanV2(graph=Graph(nodes=[], edges=[]), budgets=Budgets(max_parallel=8, timeout_sec=1800))

    if (
        has_analyze_video
        and has_generate
        and not has_style
        and not has_blend
        and not has_upscale
        and not has_video_generate
        and not has_video_style
        and not has_auto_caption
        and not has_tts
    ):
        print("[Compiler] CASE ANALYZE+GENERATE TRIGGERED: analyze_video + generate")

        generate_step = generate_steps[0]
        download_step: Optional[WorkflowStepSpec] = download_steps[0] if download_steps else None

        nodes: List[Any] = []
        edges: List[Edge] = []

        gen_cfg: WorkflowToolConfig = generate_step.tool or WorkflowToolConfig(
            name="image.gen.text_to_image_batch",
            params={},
        )
        gen_params: Dict[str, Any] = dict(gen_cfg.params or {})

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
            tool=gen_cfg.name or "image.gen.text_to_image_batch",
            params=gen_params,
        )
        gen_node.metadata = {"ui_step_id": generate_step.id}
        nodes.append(gen_node)

        gather_id = f"gather.{generate_step.id}"
        gather = GatherNode(id=gather_id, inputs=[gen_node_id], reduce="concat")
        nodes.append(gather)
        edges.append(Edge(from_=gen_node_id, to=gather_id))

        export_id = f"export.{generate_step.id}.auto"
        export = ExportNode(
            id=export_id,
            params={
                "artifacts": f"${{select.artifacts(from='{gen_node_id}')}}",
                "to_step_id": generate_step.id,
            },
        )
        export.metadata = {"ui_step_id": generate_step.id, "auto_generated": True}
        nodes.append(export)
        edges.append(Edge(from_=gather_id, to=export_id))

        if download_step is not None:
            export_dl_id = f"export.{download_step.id}.auto"
            export_dl = ExportNode(
                id=export_dl_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{gen_node_id}')}}",
                    "to_step_id": download_step.id,
                },
            )
            export_dl.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
            nodes.append(export_dl)
            edges.append(Edge(from_=export_id, to=export_dl_id))

        graph = Graph(nodes=nodes, edges=edges)
        budgets = Budgets(max_parallel=8, timeout_sec=1800)
        return PlanV2(graph=graph, budgets=budgets)

    # Case 0: Generate + Style (mixed image workflow, optional upload, no video tools)
    #
    # Example: "Generate an image of a cat on a couch, then I want to add a hat to the cat"
    #
    # Steps:
    #   - step_1_generate (kind="generate")
    #   - step_2_style    (kind="style")
    #   - step_3_download (kind="download")
    #
    # In this pattern we may or may not have an upload step, but there are no
    # retired removal steps and no video/audio tool cores.
    # The correct behavior is:
    #   - Clicking the Generate step should run ONLY the generate node with its prompt
    #   - Clicking the Style step should run ONLY the style node with its prompt
    #
    # We therefore build two independent text-to-image nodes (no scatter): one for the
    # generate step and one for the style step. Each has its own gather/export pair
    # keyed by metadata.ui_step_id so the materializer can gate execution per UI step.
    if (
        has_generate
        and has_style
        and not has_blend
        and not has_upscale
        and not has_video_generate
        and not has_video_style
        and not has_auto_caption
        and not has_tts
    ):
        print("[Compiler] CASE 0 TRIGGERED: generate + style (mixed image workflow, optional upload)")

        generate_step = generate_steps[0]
        style_step = style_steps[0]
        download_step: Optional[WorkflowStepSpec] = download_steps[0] if download_steps else None

        nodes: List[Any] = []
        edges: List[Edge] = []

        def _build_t2i_subgraph(step: WorkflowStepSpec) -> tuple[str, str]:
            """Build a standalone text-to-image subgraph for a single step.

            Returns the tool node id and export node id so downstream branches can
            chain from the generated artifacts when needed.
            """
            tool_cfg: WorkflowToolConfig = step.tool or WorkflowToolConfig(
                name="image.gen.text_to_image_batch",
                params={},
            )
            params: Dict[str, Any] = dict(tool_cfg.params or {})

            # Ensure provider / model / prompt are bound to this step's inputs.
            params.setdefault("provider_id", f"${{step.{step.id}.provider_id}}")
            params.setdefault("model_id", f"${{step.{step.id}.model_id}}")
            params.setdefault("prompt", f"${{step.{step.id}.prompt}}")

            # Default to a single item with a deterministic per-step output path
            # when the plan did not already specify items.
            if "items" not in params:
                params["items"] = [{
                    "output_uri": f"static://processed/${{run.id}}/{step.id}/${{uuid()}}/generated.png",
                }]

            # Strip any explicit None values from items.
            items_clean: List[Dict[str, Any]] = []
            for it in params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if cleaned:
                    items_clean.append(cleaned)
            params["items"] = items_clean

            node_id = f"node.{step.id}.t2i"
            t2i_node = ToolNode(
                id=node_id,
                tool=tool_cfg.name or "image.gen.text_to_image_batch",
                params=params,
            )
            t2i_node.metadata = {"ui_step_id": step.id}
            nodes.append(t2i_node)

            gather_id = f"gather.{step.id}"
            gather = GatherNode(id=gather_id, inputs=[node_id], reduce="concat")
            nodes.append(gather)
            edges.append(Edge(from_=node_id, to=gather_id))

            export_id = f"export.{step.id}.auto"
            export = ExportNode(
                id=export_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{node_id}')}}",
                    "to_step_id": step.id,
                },
            )
            export.metadata = {"ui_step_id": step.id, "auto_generated": True}
            nodes.append(export)
            edges.append(Edge(from_=gather_id, to=export_id))

            return node_id, export_id

        # Build independent T2I subgraph for the Generate step (no scatter).
        gen_node_id, gen_export_id = _build_t2i_subgraph(generate_step)

        # Build a scatter-driven, image-conditioned style node that uses
        # dataset.assets. During step execution the frontend supplies either the
        # previous step's outputs or, if the style step is run independently, the
        # available input images. We still connect the Generate export to the
        # scatter node so full workflow execution preserves the intended order.
        scatter = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
        nodes.append(scatter)
        edges.append(Edge(from_=gen_export_id, to="scatter"))

        style_tool_cfg: WorkflowToolConfig = style_step.tool or WorkflowToolConfig(
            name="image.gen.text_to_image_batch",
            params={},
        )
        style_params: Dict[str, Any] = dict(style_tool_cfg.params or {})

        # If the UI has set a per-step blend_images_* flag in required_parameters
        # (e.g. key="blend_images_<step_id>" with value "true"), normalize this
        # into an explicit blend_images_batch tool so the materializer can treat
        # the step as an aggregation over multiple input images instead of a
        # per-image text_to_image_batch with init_image_uri.
        try:
            blend_flag_found = False
            # Check top-level params
            for k, v in list(style_params.items()):
                if isinstance(k, str) and k.startswith("blend_images_"):
                    if str(v).strip().lower() in {"true", "1", "yes", "y"}:
                        blend_flag_found = True
                        style_params.pop(k, None)
                    break
            
            # Check options dict (often where frontend puts it)
            if not blend_flag_found and "options" in style_params:
                opts = style_params["options"]
                if isinstance(opts, dict):
                    for k, v in list(opts.items()):
                        if isinstance(k, str) and k.startswith("blend_images_"):
                            if str(v).strip().lower() in {"true", "1", "yes", "y"}:
                                blend_flag_found = True
                                opts.pop(k, None)
                            break

            if blend_flag_found:
                style_tool_cfg = WorkflowToolConfig(
                    name="image.gen.blend_images_batch",
                    params={},
                )
        except Exception:
            # best-effort only; fall back to default behavior on failure
            pass

        # Ensure provider / model / prompt are bound to this style step's inputs.
        style_params.setdefault("provider_id", f"${{step.{style_step.id}.provider_id}}")
        style_params.setdefault("model_id", f"${{step.{style_step.id}.model_id}}")
        style_params.setdefault("prompt", f"${{step.{style_step.id}.prompt}}")

        style_node_id = f"node.{style_step.id}.t2i"


            # Force single item for blend (aggregation) and use first prompt


        _items = style_params.get("items", [])


        if _items and len(_items) > 1:


            # Keep only the first item if multiple exist


            style_params["items"] = [_items[0]]

        if style_tool_cfg.name == "image.gen.blend_images_batch":
            if "items" not in style_params:
                output_uri = f"static://processed/${{run.id}}/{style_step.id}/${{uuid()}}/blend.png"
                item: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "image_uris": "${run.dataset_image_uris}",
                }
                style_params["items"] = [item]
            
            # Ensure items have image_uris
            for it in style_params.get("items", []):
                if "image_uris" not in it:
                    it["image_uris"] = "${run.dataset_image_uris}"

            style_t2i = ToolNode(
                id=style_node_id,
                tool="image.gen.blend_images_batch",
                params=style_params,
            )
            style_t2i.metadata = {"ui_step_id": style_step.id}
            nodes.append(style_t2i)
            # NO SCATTER EDGE for blend
        else:
            # Default items: one output per dataset asset, conditioned on the
            # asset's image via init_image_uri = "${iter.asset_uri}".
            if "items" not in style_params:
                output_uri = f"static://processed/${{run.id}}/{style_step.id}/${{iter.media_id}}/generated.png"
                item: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "init_image_uri": "${iter.asset_uri}",
                }
                style_params["items"] = [item]

            style_items: List[Dict[str, Any]] = []
            for it in style_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if cleaned:
                    style_items.append(cleaned)
            style_params["items"] = style_items

            style_t2i = ToolNode(
                id=style_node_id,
                tool=style_tool_cfg.name or "image.gen.text_to_image_batch",
                params=style_params,
            )
            style_t2i.metadata = {"ui_step_id": style_step.id}
            nodes.append(style_t2i)
            edges.append(Edge(from_="scatter", to=style_node_id))

        gather_style_id = f"gather.{style_step.id}"
        gather_style = GatherNode(id=gather_style_id, inputs=[style_node_id], reduce="concat")
        nodes.append(gather_style)
        edges.append(Edge(from_=style_node_id, to=gather_style_id))

        export_style_id = f"export.{style_step.id}.auto"
        export_style = ExportNode(
            id=export_style_id,
            params={
                "artifacts": f"${{select.artifacts(from='{style_node_id}')}}",
                "to_step_id": style_step.id,
            },
        )
        export_style.metadata = {"ui_step_id": style_step.id, "auto_generated": True}
        nodes.append(export_style)
        edges.append(Edge(from_=gather_style_id, to=export_style_id))

        # Route final artifacts to the Download step from the style node so users
        # get the "after" images (with hat) when downloading the whole workflow.
        if download_step is not None:
            export_dl_id = f"export.{download_step.id}.auto"
            export_dl = ExportNode(
                id=export_dl_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{style_node_id}')}}",
                    "to_step_id": download_step.id,
                },
            )
            export_dl.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
            nodes.append(export_dl)
            edges.append(Edge(from_=export_style_id, to=export_dl_id))

        graph = Graph(nodes=nodes, edges=edges)
        budgets = Budgets(max_parallel=8, timeout_sec=1800)
        return PlanV2(graph=graph, budgets=budgets)

    # Case 0b: Generate + Style + Video generate (image-to-video stylization)
    #
    # Example manual workflow (no uploads):
    #   - step_generate        (kind="generate")
    #   - step_style           (kind="style")
    #   - step_video_stylize   (kind="video_generate")
    #   - step_download        (kind="download")
    #
    # Behavior:
    #   - Generate: pure text-to-image, no scatter (one ToolNode with gather/export)
    #   - Style: scatter over dataset.assets (selected images from Generate outputs)
    #   - Video: image-conditioned video over dataset.assets (styled images), using
    #            video.gen.image_to_video_batch with init_image_uri = "${iter.asset_uri}".
    #   - Download: aggregates both style images and stylized videos.
    if (
        has_generate
        and has_video_generate
        and has_style
        and not has_blend
        and not has_upscale
    ):
        print(
            "[Compiler] CASE 0b TRIGGERED: generate + style + video_generate (+ optional video_style) (image-to-video)",
        )

        generate_step = generate_steps[0]
        style_step = style_steps[0]
        video_step = video_generate_steps[0]
        extra_video_style_steps = video_style_steps[:]
        auto_step = auto_caption_steps[0] if auto_caption_steps else None
        download_step: Optional[WorkflowStepSpec] = download_steps[0] if download_steps else None

        nodes = []  # type: ignore[assignment]
        edges: List[Edge] = []
        auto_node_id: Optional[str] = None
        auto_export_id: Optional[str] = None

        # --- Generate subgraph (text-to-image, no scatter) ---
        def _build_t2i_subgraph_for_step(step: WorkflowStepSpec) -> str:
            tool_cfg: WorkflowToolConfig = step.tool or WorkflowToolConfig(
                name="image.gen.text_to_image_batch",
                params={},
            )
            params: Dict[str, Any] = dict(tool_cfg.params or {})

            # Bind provider/model/prompt to this step's UI inputs.
            params.setdefault("provider_id", f"${{step.{step.id}.provider_id}}")
            params.setdefault("model_id", f"${{step.{step.id}.model_id}}")
            params.setdefault("prompt", f"${{step.{step.id}.prompt}}")

            if "items" not in params:
                params["items"] = [
                    {
                        "output_uri": f"static://processed/${{run.id}}/{step.id}/${{uuid()}}/generated.png",
                    }
                ]

            items_clean: List[Dict[str, Any]] = []
            for it in params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if cleaned:
                    items_clean.append(cleaned)
            params["items"] = items_clean

            node_id = f"node.{step.id}.t2i"
            t2i_node = ToolNode(
                id=node_id,
                tool=tool_cfg.name or "image.gen.text_to_image_batch",
                params=params,
            )
            t2i_node.metadata = {"ui_step_id": step.id}
            nodes.append(t2i_node)

            gather_id = f"gather.{step.id}"
            gather = GatherNode(id=gather_id, inputs=[node_id], reduce="concat")
            nodes.append(gather)
            edges.append(Edge(from_=node_id, to=gather_id))

            export_id = f"export.{step.id}.auto"
            export = ExportNode(
                id=export_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{node_id}')}}",
                    "to_step_id": step.id,
                },
            )
            export.metadata = {"ui_step_id": step.id, "auto_generated": True}
            nodes.append(export)
            edges.append(Edge(from_=gather_id, to=export_id))

            return node_id

        _ = _build_t2i_subgraph_for_step(generate_step)

        # --- Shared scatter over dataset.assets for style + video ---
        scatter = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
        nodes.append(scatter)

        # --- Style subgraph (scatter over dataset.assets, typically styled images) ---
        style_tool_cfg: WorkflowToolConfig = style_step.tool or WorkflowToolConfig(
            name="image.gen.text_to_image_batch",
            params={},
        )
        style_params: Dict[str, Any] = dict(style_tool_cfg.params or {})

        # If the UI has set a per-step blend_images_* flag in required_parameters
        # (e.g. key="blend_images_<step_id>" with value "true"), normalize this
        # into an explicit blend_images_batch tool.
        try:
            blend_flag_found = False
            # Check top-level params
            for k, v in list(style_params.items()):
                if isinstance(k, str) and k.startswith("blend_images_"):
                    if str(v).strip().lower() in {"true", "1", "yes", "y"}:
                        blend_flag_found = True
                        style_params.pop(k, None)
                    break
            
            # Check options dict (often where frontend puts it)
            if not blend_flag_found and "options" in style_params:
                opts = style_params["options"]
                if isinstance(opts, dict):
                    for k, v in list(opts.items()):
                        if isinstance(k, str) and k.startswith("blend_images_"):
                            if str(v).strip().lower() in {"true", "1", "yes", "y"}:
                                blend_flag_found = True
                                opts.pop(k, None)
                            break

            if blend_flag_found:
                style_tool_cfg = WorkflowToolConfig(
                    name="image.gen.blend_images_batch",
                    params={},
                )
        except Exception:
            pass

        style_params.setdefault("provider_id", f"${{step.{style_step.id}.provider_id}}")
        style_params.setdefault("model_id", f"${{step.{style_step.id}.model_id}}")
        style_params.setdefault("prompt", f"${{step.{style_step.id}.prompt}}")

        style_node_id = f"node.{style_step.id}.t2i"
        
        # Check if this is a blend operation (aggregation)

            # Force single item for blend (aggregation) and use first prompt

        _items = style_params.get("items", [])

        if _items and len(_items) > 1:

            # Keep only the first item if multiple exist

            style_params["items"] = [_items[0]]
        if style_tool_cfg.name == "image.gen.blend_images_batch":
            if "items" not in style_params:
                output_uri = f"static://processed/${{run.id}}/{style_step.id}/${{uuid()}}/blend.png"
                item: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "image_uris": "${run.dataset_image_uris}",
                }
                style_params["items"] = [item]
            
            # Ensure items have image_uris
            for it in style_params.get("items", []):
                if "image_uris" not in it:
                    it["image_uris"] = "${run.dataset_image_uris}"

            style_t2i = ToolNode(
                id=style_node_id,
                tool="image.gen.blend_images_batch",
                params=style_params,
            )
            style_t2i.metadata = {"ui_step_id": style_step.id}
            nodes.append(style_t2i)
            # NO SCATTER EDGE for blend
        else:
            if "items" not in style_params:
                output_uri = f"static://processed/${{run.id}}/{style_step.id}/${{iter.media_id}}/generated.png"
                item: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "init_image_uri": "${iter.asset_uri}",
                }
                style_params["items"] = [item]

            style_items: List[Dict[str, Any]] = []
            for it in style_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if cleaned:
                    style_items.append(cleaned)
            style_params["items"] = style_items

            style_t2i = ToolNode(
                id=style_node_id,
                tool=style_tool_cfg.name or "image.gen.text_to_image_batch",
                params=style_params,
            )
            style_t2i.metadata = {"ui_step_id": style_step.id}
            nodes.append(style_t2i)
            edges.append(Edge(from_="scatter", to=style_node_id))

        gather_style_id = f"gather.{style_step.id}"
        gather_style = GatherNode(id=gather_style_id, inputs=[style_node_id], reduce="concat")
        nodes.append(gather_style)
        edges.append(Edge(from_=style_node_id, to=gather_style_id))

        export_style_id = f"export.{style_step.id}.auto"
        export_style = ExportNode(
            id=export_style_id,
            params={
                "artifacts": f"${{select.artifacts(from='{style_node_id}')}}",
                "to_step_id": style_step.id,
            },
        )
        export_style.metadata = {"ui_step_id": style_step.id, "auto_generated": True}
        nodes.append(export_style)
        edges.append(Edge(from_=gather_style_id, to=export_style_id))

        # --- Video subgraph (image-to-video over styled outputs) ---
        vg_tool_cfg: WorkflowToolConfig = video_step.tool or WorkflowToolConfig(
            name="video.gen.image_to_video_batch",
            params={},
        )
        vg_params: Dict[str, Any] = dict(vg_tool_cfg.params or {})

        vg_params.setdefault("provider_id", f"${{step.{video_step.id}.provider_id}}")
        vg_params.setdefault("model_id", f"${{step.{video_step.id}.model_id}}")
        if vg_tool_cfg.name != "video.gen.video_lipsync_batch":
            vg_params.setdefault("prompt", f"${{step.{video_step.id}.prompt}}")

        vg_items: List[Dict[str, Any]] = []

        if vg_tool_cfg.name == "video.gen.video_lipsync_batch":
            if "items" not in vg_params:
                output_uri = f"static://processed/${{run.id}}/{video_step.id}/${{iter.media_id}}/lipsync.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "video_uri": "${iter.asset_uri}",
                    "audio_uri": f"${{step.{video_step.id}.audio_uri}}",
                }
                vg_params["items"] = [item_v]
            
            for it in vg_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if "video_uri" not in cleaned:
                    cleaned["video_uri"] = "${iter.asset_uri}"
                if "audio_uri" not in cleaned:
                    cleaned["audio_uri"] = f"${{step.{video_step.id}.audio_uri}}"
                vg_items.append(cleaned)
        
        elif vg_tool_cfg.name == "video.gen.video_to_video_kling_motion":
            if "items" not in vg_params:
                output_uri = f"static://processed/${{run.id}}/{video_step.id}/${{iter.media_id}}/motion.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "image_uri": "${iter.asset_uri}",
                    "video_uri": f"${{step.{video_step.id}.video_uri}}",
                }
                vg_params["items"] = [item_v]

            for it in vg_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if "image_uri" not in cleaned:
                    cleaned["image_uri"] = "${iter.asset_uri}"
                if "video_uri" not in cleaned:
                    cleaned["video_uri"] = f"${{step.{video_step.id}.video_uri}}"
                vg_items.append(cleaned)

        else:
            if "items" not in vg_params:
                output_uri = f"static://processed/${{run.id}}/{video_step.id}/${{iter.media_id}}/generated.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "init_image_uri": "${iter.asset_uri}",
                }
                vg_params["items"] = [item_v]

            for it in vg_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if cleaned:
                    vg_items.append(cleaned)
        
        vg_params["items"] = vg_items

        vg_node_id = f"node.{video_step.id}.i2v"
        i2v_node = ToolNode(
            id=vg_node_id,
            tool=vg_tool_cfg.name or "video.gen.image_to_video_batch",
            params=vg_params,
        )
        i2v_node.metadata = {"ui_step_id": video_step.id}
        nodes.append(i2v_node)
        edges.append(Edge(from_="scatter", to=vg_node_id))

        vg_gather_id = f"gather.{video_step.id}"
        vg_gather = GatherNode(id=vg_gather_id, inputs=[vg_node_id], reduce="concat")
        nodes.append(vg_gather)
        edges.append(Edge(from_=vg_node_id, to=vg_gather_id))

        export_vg_id = f"export.{video_step.id}.auto"
        export_vg = ExportNode(
            id=export_vg_id,
            params={
                "artifacts": f"${{select.artifacts(from='{vg_node_id}')}}",
                "to_step_id": video_step.id,
            },
        )
        export_vg.metadata = {"ui_step_id": video_step.id, "auto_generated": True}
        nodes.append(export_vg)
        edges.append(Edge(from_=vg_gather_id, to=export_vg_id))

        for extra_video_style_step in extra_video_style_steps:
            extra_vs_tool_cfg: WorkflowToolConfig = extra_video_style_step.tool or WorkflowToolConfig(
                name="video.gen.image_to_video_batch",
                params={},
            )
            extra_vs_params: Dict[str, Any] = dict(extra_vs_tool_cfg.params or {})

            extra_vs_params.setdefault("provider_id", f"${{step.{extra_video_style_step.id}.provider_id}}")
            extra_vs_params.setdefault("model_id", f"${{step.{extra_video_style_step.id}.model_id}}")
            extra_vs_params.setdefault("prompt", f"${{step.{extra_video_style_step.id}.prompt}}")

            extra_vs_items: List[Dict[str, Any]] = []

            if extra_vs_tool_cfg.name == "video.gen.video_lipsync_batch":
                if "items" not in extra_vs_params:
                    output_uri = f"static://processed/${{run.id}}/{extra_video_style_step.id}/${{iter.media_id}}/lipsync.mp4"
                    item_v: Dict[str, Any] = {
                        "output_uri": output_uri,
                        "video_uri": "${iter.asset_uri}",
                        "audio_uri": f"${{step.{extra_video_style_step.id}.audio_uri}}",
                    }
                    extra_vs_params["items"] = [item_v]

                for it in extra_vs_params.get("items", []) or []:
                    cleaned = {k: v for k, v in dict(it).items() if v is not None}
                    if "video_uri" not in cleaned:
                        cleaned["video_uri"] = "${iter.asset_uri}"
                    if "audio_uri" not in cleaned:
                        cleaned["audio_uri"] = f"${{step.{extra_video_style_step.id}.audio_uri}}"
                    extra_vs_items.append(cleaned)

            elif extra_vs_tool_cfg.name == "video.gen.video_to_video_kling_motion":
                if "items" not in extra_vs_params:
                    output_uri = f"static://processed/${{run.id}}/{extra_video_style_step.id}/${{iter.media_id}}/motion.mp4"
                    item_v: Dict[str, Any] = {
                        "output_uri": output_uri,
                        "image_uri": "${iter.asset_uri}",
                        "video_uri": f"${{step.{extra_video_style_step.id}.video_uri}}",
                    }
                    extra_vs_params["items"] = [item_v]

                for it in extra_vs_params.get("items", []) or []:
                    cleaned = {k: v for k, v in dict(it).items() if v is not None}
                    if "image_uri" not in cleaned:
                        cleaned["image_uri"] = "${iter.asset_uri}"
                    if "video_uri" not in cleaned:
                        cleaned["video_uri"] = f"${{step.{extra_video_style_step.id}.video_uri}}"
                    extra_vs_items.append(cleaned)

            else:
                if "items" not in extra_vs_params:
                    output_uri = f"static://processed/${{run.id}}/{extra_video_style_step.id}/${{iter.media_id}}/generated.mp4"
                    item_v: Dict[str, Any] = {
                        "output_uri": output_uri,
                        "init_image_uri": "${iter.asset_uri}",
                    }
                    extra_vs_params["items"] = [item_v]

                for it in extra_vs_params.get("items", []) or []:
                    cleaned = {k: v for k, v in dict(it).items() if v is not None}
                    if cleaned:
                        extra_vs_items.append(cleaned)

            extra_vs_params["items"] = extra_vs_items

            extra_vs_node_id = f"node.{extra_video_style_step.id}.i2v"
            extra_i2v_node = ToolNode(
                id=extra_vs_node_id,
                tool=extra_vs_tool_cfg.name or "video.gen.image_to_video_batch",
                params=extra_vs_params,
            )
            extra_i2v_node.metadata = {"ui_step_id": extra_video_style_step.id}
            nodes.append(extra_i2v_node)
            edges.append(Edge(from_="scatter", to=extra_vs_node_id))

            extra_vs_gather_id = f"gather.{extra_video_style_step.id}"
            extra_vs_gather = GatherNode(id=extra_vs_gather_id, inputs=[extra_vs_node_id], reduce="concat")
            nodes.append(extra_vs_gather)
            edges.append(Edge(from_=extra_vs_node_id, to=extra_vs_gather_id))

            extra_export_vs_id = f"export.{extra_video_style_step.id}.auto"
            extra_export_vs = ExportNode(
                id=extra_export_vs_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{extra_vs_node_id}')}}",
                    "to_step_id": extra_video_style_step.id,
                },
            )
            extra_export_vs.metadata = {"ui_step_id": extra_video_style_step.id, "auto_generated": True}
            nodes.append(extra_export_vs)
            edges.append(Edge(from_=extra_vs_gather_id, to=extra_export_vs_id))

        if auto_step is not None:
            auto_node_id, auto_export_id = _build_auto_caption_subgraph(
                auto_step,
                nodes,
                edges,
                dataset_key,
            )

        # Route both styled images and stylized videos (and optional auto-caption) to the Download step when present
        if download_step is not None:
            export_dl_style_id = f"export.{download_step.id}.style"
            export_dl_style = ExportNode(
                id=export_dl_style_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{style_node_id}')}}",
                    "to_step_id": download_step.id,
                },
            )
            export_dl_style.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
            nodes.append(export_dl_style)
            edges.append(Edge(from_=export_style_id, to=export_dl_style_id))

            export_dl_vg_id = f"export.{download_step.id}.i2v"
            export_dl_vg = ExportNode(
                id=export_dl_vg_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{vg_node_id}')}}",
                    "to_step_id": download_step.id,
                },
            )
            export_dl_vg.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
            nodes.append(export_dl_vg)
            edges.append(Edge(from_=export_vg_id, to=export_dl_vg_id))

            for extra_video_style_step in extra_video_style_steps:
                extra_export_dl_vs_id = f"export.{download_step.id}.{extra_video_style_step.id}.i2v"
                extra_export_dl_vs = ExportNode(
                    id=extra_export_dl_vs_id,
                    params={
                        "artifacts": f"${{select.artifacts(from='node.{extra_video_style_step.id}.i2v')}}",
                        "to_step_id": download_step.id,
                    },
                )
                extra_export_dl_vs.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
                nodes.append(extra_export_dl_vs)
                edges.append(Edge(from_=f"export.{extra_video_style_step.id}.auto", to=extra_export_dl_vs_id))

            if auto_step is not None and auto_node_id is not None and auto_export_id is not None:
                export_dl_autocap_id = f"export.{download_step.id}.autocap"
                export_dl_autocap = ExportNode(
                    id=export_dl_autocap_id,
                    params={
                        "artifacts": f"${{select.artifacts(from='{auto_node_id}')}}",
                        "to_step_id": download_step.id,
                    },
                )
                export_dl_autocap.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
                nodes.append(export_dl_autocap)
                edges.append(Edge(from_=auto_export_id, to=export_dl_autocap_id))

            if auto_step is not None and auto_node_id is not None and auto_export_id is not None:
                export_dl_autocap_id = f"export.{download_step.id}.autocap"
                export_dl_autocap = ExportNode(
                    id=export_dl_autocap_id,
                    params={
                        "artifacts": f"${{select.artifacts(from='{auto_node_id}')}}",
                        "to_step_id": download_step.id,
                    },
                )
                export_dl_autocap.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
                nodes.append(export_dl_autocap)
                edges.append(Edge(from_=auto_export_id, to=export_dl_autocap_id))

        graph = Graph(nodes=nodes, edges=edges)
        budgets = Budgets(max_parallel=8, timeout_sec=1800)
        return PlanV2(graph=graph, budgets=budgets)

    # Case 0c: Generate + Style + Video Style (+ optional TTS)
    # Matches the "UGC Ads" workflow:
    #   Generate (images) -> Style (images) -> TTS -> Video Style (images->video) -> Download
    #
    # In some arranger-produced UGC workflows, both the "Generate Creator Images" and
    # "Apply Styles" steps may be labeled kind="style" (no explicit kind="generate").
    # When we detect this pattern (multiple style steps plus a video_style step and
    # TTS/auto-caption), we still want to build the full generate+style+video_style
    # graph and wire the style node to the later "Apply Styles" step, not the
    # earlier generate-like one.
    if (
        has_style
        and has_video_style
        and has_generate
        and not has_video_generate
        and not has_blend  # explicit blend step
        and not has_upscale
    ):
        print(
            "[Compiler] CASE 0c TRIGGERED: generate + style + video_style (+ optional tts)",
        )

        # Choose generate/style steps. Prefer an explicit generate step when present;
        # otherwise, for UGC-style patterns with two style steps, treat the earlier
        # generate-like style step as the pseudo-generate and the later style-labeled
        # step as the style_step.
        if has_generate:
            generate_step = generate_steps[0]
            style_step = style_steps[0]
        else:
            # UGC-style fallback: infer generate/style from the ordered style steps.
            ordered_indices: Dict[str, int] = {s.id: i for i, s in enumerate(steps)}
            sorted_styles: List[WorkflowStepSpec] = sorted(
                style_steps,
                key=lambda s: ordered_indices.get(s.id, 10**9),
            )

            primary_style: Optional[WorkflowStepSpec] = None
            pseudo_generate: Optional[WorkflowStepSpec] = None
            for s in sorted_styles:
                title = str(getattr(s, "title", "") or "").lower()
                desc = str(getattr(s, "description", "") or "").lower()
                sid = str(getattr(s, "id", "") or "").lower()
                looks_like_style = ("style" in title) or ("style" in desc) or ("style" in sid)
                looks_like_generate = ("generate" in title) or ("generate" in desc) or ("generate" in sid)
                if looks_like_style and primary_style is None:
                    primary_style = s
                elif looks_like_generate and pseudo_generate is None:
                    pseudo_generate = s

            if primary_style is None:
                # Fallback: treat the last style step as the visual style step.
                primary_style = sorted_styles[-1]
            if pseudo_generate is None:
                # Prefer a style step that appears before the primary_style in the
                # workflow order; otherwise fall back to the first style step.
                idx_style = ordered_indices.get(primary_style.id, 10**9)
                best: Optional[WorkflowStepSpec] = None
                best_idx = -1
                for s in sorted_styles:
                    idx = ordered_indices.get(s.id, -1)
                    if idx < idx_style and idx > best_idx:
                        best = s
                        best_idx = idx
                pseudo_generate = best or sorted_styles[0]

            generate_step = pseudo_generate
            style_step = primary_style

        video_style_step = video_style_steps[0]
        extra_video_style_steps = video_style_steps[1:]
        tts_step = tts_steps[0] if tts_steps else None
        auto_step = auto_caption_steps[0] if auto_caption_steps else None
        download_step = download_steps[0] if download_steps else None

        nodes = []  # type: ignore[assignment]
        edges: List[Edge] = []
        auto_node_id: Optional[str] = None
        auto_export_id: Optional[str] = None

        # --- Generate subgraph (text-to-image, no scatter) ---
        gen_tool_cfg: WorkflowToolConfig = generate_step.tool or WorkflowToolConfig(
            name="image.gen.text_to_image_batch",
            params={},
        )
        gen_params: Dict[str, Any] = dict(gen_tool_cfg.params or {})

        # Bind provider/model/prompt to this step's UI inputs.
        gen_params.setdefault("provider_id", f"${{step.{generate_step.id}.provider_id}}")
        gen_params.setdefault("model_id", f"${{step.{generate_step.id}.model_id}}")
        gen_params.setdefault("prompt", f"${{step.{generate_step.id}.prompt}}")

        if "items" not in gen_params:
            gen_params["items"] = [
                {
                    "output_uri": f"static://processed/${{run.id}}/{generate_step.id}/${{uuid()}}/generated.png",
                }
            ]

        items_clean: List[Dict[str, Any]] = []
        for it in gen_params.get("items", []) or []:
            cleaned = {k: v for k, v in dict(it).items() if v is not None}
            if cleaned:
                items_clean.append(cleaned)
        gen_params["items"] = items_clean

        gen_node_id = f"node.{generate_step.id}.t2i"
        t2i_node = ToolNode(
            id=gen_node_id,
            tool=gen_tool_cfg.name or "image.gen.text_to_image_batch",
            params=gen_params,
        )
        t2i_node.metadata = {"ui_step_id": generate_step.id}
        nodes.append(t2i_node)

        gather_gen_id = f"gather.{generate_step.id}"
        gather_gen = GatherNode(id=gather_gen_id, inputs=[gen_node_id], reduce="concat")
        nodes.append(gather_gen)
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

        # --- Shared scatter over dataset.assets for style + video ---
        scatter = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
        nodes.append(scatter)

        # --- Style subgraph (scatter over dataset.assets, typically styled images) ---
        style_tool_cfg: WorkflowToolConfig = style_step.tool or WorkflowToolConfig(
            name="image.gen.text_to_image_batch",
            params={},
        )
        style_params: Dict[str, Any] = dict(style_tool_cfg.params or {})

        # If the UI has set a per-step blend_images_* flag in required_parameters
        # (e.g. key="blend_images_<step_id>" with value "true"), normalize this
        # into an explicit blend_images_batch tool.
        try:
            blend_flag_found = False
            # Check top-level params
            for k, v in list(style_params.items()):
                if isinstance(k, str) and k.startswith("blend_images_"):
                    if str(v).strip().lower() in {"true", "1", "yes", "y"}:
                        blend_flag_found = True
                        style_params.pop(k, None)
                    break
            
            # Check options dict (often where frontend puts it)
            if not blend_flag_found and "options" in style_params:
                opts = style_params["options"]
                if isinstance(opts, dict):
                    for k, v in list(opts.items()):
                        if isinstance(k, str) and k.startswith("blend_images_"):
                            if str(v).strip().lower() in {"true", "1", "yes", "y"}:
                                blend_flag_found = True
                                opts.pop(k, None)
                            break

            if blend_flag_found:
                style_tool_cfg = WorkflowToolConfig(
                    name="image.gen.blend_images_batch",
                    params={},
                )
        except Exception:
            pass

        style_params.setdefault("provider_id", f"${{step.{style_step.id}.provider_id}}")
        style_params.setdefault("model_id", f"${{step.{style_step.id}.model_id}}")
        style_params.setdefault("prompt", f"${{step.{style_step.id}.prompt}}")

        style_node_id = f"node.{style_step.id}.t2i"
        
        # Check if this is a blend operation (aggregation)

            # Force single item for blend (aggregation) and use first prompt

        _items = style_params.get("items", [])

        if _items and len(_items) > 1:

            # Keep only the first item if multiple exist

            style_params["items"] = [_items[0]]
        if style_tool_cfg.name == "image.gen.blend_images_batch":
            if "items" not in style_params:
                output_uri = f"static://processed/${{run.id}}/{style_step.id}/${{uuid()}}/blend.png"
                item: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "image_uris": "${run.dataset_image_uris}",
                }
                style_params["items"] = [item]
            
            # Ensure items have image_uris
            for it in style_params.get("items", []):
                if "image_uris" not in it:
                    it["image_uris"] = "${run.dataset_image_uris}"

            style_t2i = ToolNode(
                id=style_node_id,
                tool="image.gen.blend_images_batch",
                params=style_params,
            )
            style_t2i.metadata = {"ui_step_id": style_step.id}
            nodes.append(style_t2i)
            # NO SCATTER EDGE for blend
        else:
            if "items" not in style_params:
                output_uri = f"static://processed/${{run.id}}/{style_step.id}/${{iter.media_id}}/generated.png"
                item: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "init_image_uri": "${iter.asset_uri}",
                }
                style_params["items"] = [item]

            style_items: List[Dict[str, Any]] = []
            for it in style_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if cleaned:
                    style_items.append(cleaned)
            style_params["items"] = style_items

            style_t2i = ToolNode(
                id=style_node_id,
                tool=style_tool_cfg.name or "image.gen.text_to_image_batch",
                params=style_params,
            )
            style_t2i.metadata = {"ui_step_id": style_step.id}
            nodes.append(style_t2i)
            edges.append(Edge(from_="scatter", to=style_node_id))

        gather_style_id = f"gather.{style_step.id}"
        gather_style = GatherNode(id=gather_style_id, inputs=[style_node_id], reduce="concat")
        nodes.append(gather_style)
        edges.append(Edge(from_=style_node_id, to=gather_style_id))

        export_style_id = f"export.{style_step.id}.auto"
        export_style = ExportNode(
            id=export_style_id,
            params={
                "artifacts": f"${{select.artifacts(from='{style_node_id}')}}",
                "to_step_id": style_step.id,
            },
        )
        export_style.metadata = {"ui_step_id": style_step.id, "auto_generated": True}
        nodes.append(export_style)
        edges.append(Edge(from_=gather_style_id, to=export_style_id))

        # --- TTS Node (if present) ---
        if tts_step:
            tts_cfg: WorkflowToolConfig = tts_step.tool or WorkflowToolConfig(
                name="voice.gen.text_to_speech",
                params={},
            )
            tts_params: Dict[str, Any] = dict(tts_cfg.params or {})
            tts_params.setdefault("voice_id", "")
            tts_params.setdefault("model_id", get_default_tts_model_id())
            if tts_cfg.name != "voice.gen.speech_to_speech":
                tts_params.setdefault("text", f"${{step.{tts_step.id}.text}}")
                tts_params.setdefault("prompt", f"${{step.{tts_step.id}.prompt}}")

            if tts_cfg.name == "voice.gen.speech_to_speech":
                if "items" not in tts_params:
                    tts_params["items"] = [{
                        "input_uri": "${iter.asset_uri}",
                        "output_uri": f"static://processed/${{run.id}}/{tts_step.id}/${{iter.media_id}}/converted.mp3"
                    }]
                # Ensure existing items have input_uri
                for it in tts_params.get("items", []):
                    if "input_uri" not in it:
                        it["input_uri"] = "${iter.asset_uri}"
            else:
                if "items" not in tts_params:
                    tts_params["items"] = [
                        {"output_uri": f"static://processed/${{run.id}}/{tts_step.id}/${{uuid()}}/voiceover.mp3"}
                    ]

            tts_node_id = f"node.{tts_step.id}.tts"
            tts_node = ToolNode(
                id=tts_node_id,
                tool=tts_cfg.name or "voice.gen.text_to_speech",
                params=tts_params,
            )
            tts_node.metadata = {"ui_step_id": tts_step.id}
            nodes.append(tts_node)
            # Run TTS after generate to keep order, or independent
            edges.append(Edge(from_=export_gen_id, to=tts_node_id))

            gather_tts_id = f"gather.{tts_step.id}"
            nodes.append(GatherNode(id=gather_tts_id, inputs=[tts_node_id], reduce="concat"))
            edges.append(Edge(from_=tts_node_id, to=gather_tts_id))

            export_tts_id = f"export.{tts_step.id}.auto"
            export_tts = ExportNode(
                id=export_tts_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{tts_node_id}')}}",
                    "to_step_id": tts_step.id,
                },
            )
            export_tts.metadata = {"ui_step_id": tts_step.id, "auto_generated": True}
            nodes.append(export_tts)
            edges.append(Edge(from_=gather_tts_id, to=export_tts_id))

        # --- Video Style subgraph (image-to-video over styled outputs) ---
        vs_tool_cfg: WorkflowToolConfig = video_style_step.tool or WorkflowToolConfig(
            name="video.gen.image_to_video_batch",
            params={},
        )
        vs_params: Dict[str, Any] = dict(vs_tool_cfg.params or {})

        vs_params.setdefault("provider_id", f"${{step.{video_style_step.id}.provider_id}}")
        vs_params.setdefault("model_id", f"${{step.{video_style_step.id}.model_id}}")
        if vs_tool_cfg.name != "video.gen.video_lipsync_batch":
            vs_params.setdefault("prompt", f"${{step.{video_style_step.id}.prompt}}")

        vs_items: List[Dict[str, Any]] = []

        if vs_tool_cfg.name == "video.gen.video_lipsync_batch":
            if "items" not in vs_params:
                output_uri = f"static://processed/${{run.id}}/{video_style_step.id}/${{iter.media_id}}/lipsync.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "video_uri": "${iter.asset_uri}",
                    "audio_uri": f"${{step.{video_style_step.id}.audio_uri}}",
                }
                vs_params["items"] = [item_v]
            
            for it in vs_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if "video_uri" not in cleaned:
                    cleaned["video_uri"] = "${iter.asset_uri}"
                if "audio_uri" not in cleaned:
                    cleaned["audio_uri"] = f"${{step.{video_style_step.id}.audio_uri}}"
                vs_items.append(cleaned)
        
        elif vs_tool_cfg.name == "video.gen.video_to_video_kling_motion":
            if "items" not in vs_params:
                output_uri = f"static://processed/${{run.id}}/{video_style_step.id}/${{iter.media_id}}/motion.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "image_uri": "${iter.asset_uri}",
                    "video_uri": f"${{step.{video_style_step.id}.video_uri}}",
                }
                vs_params["items"] = [item_v]
            
            for it in vs_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if "image_uri" not in cleaned:
                    cleaned["image_uri"] = "${iter.asset_uri}"
                if "video_uri" not in cleaned:
                    cleaned["video_uri"] = f"${{step.{video_style_step.id}.video_uri}}"
                vs_items.append(cleaned)
        
        else:
            if "items" not in vs_params:
                output_uri = f"static://processed/${{run.id}}/{video_style_step.id}/${{iter.media_id}}/generated.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "init_image_uri": "${iter.asset_uri}",
                }
                vs_params["items"] = [item_v]

            for it in vs_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if cleaned:
                    vs_items.append(cleaned)
        
        vs_params["items"] = vs_items

        vs_node_id = f"node.{video_style_step.id}.i2v"
        i2v_node = ToolNode(
            id=vs_node_id,
            tool=vs_tool_cfg.name or "video.gen.image_to_video_batch",
            params=vs_params,
        )
        i2v_node.metadata = {"ui_step_id": video_style_step.id}
        nodes.append(i2v_node)
        edges.append(Edge(from_="scatter", to=vs_node_id))

        vs_gather_id = f"gather.{video_style_step.id}"
        vs_gather = GatherNode(id=vs_gather_id, inputs=[vs_node_id], reduce="concat")
        nodes.append(vs_gather)
        edges.append(Edge(from_=vs_node_id, to=vs_gather_id))

        export_vs_id = f"export.{video_style_step.id}.auto"
        export_vs = ExportNode(
            id=export_vs_id,
            params={
                "artifacts": f"${{select.artifacts(from='{vs_node_id}')}}",
                "to_step_id": video_style_step.id,
            },
        )
        export_vs.metadata = {"ui_step_id": video_style_step.id, "auto_generated": True}
        nodes.append(export_vs)
        edges.append(Edge(from_=vs_gather_id, to=export_vs_id))

        for extra_video_style_step in extra_video_style_steps:
            extra_vs_tool_cfg: WorkflowToolConfig = extra_video_style_step.tool or WorkflowToolConfig(
                name="video.gen.image_to_video_batch",
                params={},
            )
            extra_vs_params: Dict[str, Any] = dict(extra_vs_tool_cfg.params or {})

            extra_vs_params.setdefault("provider_id", f"${{step.{extra_video_style_step.id}.provider_id}}")
            extra_vs_params.setdefault("model_id", f"${{step.{extra_video_style_step.id}.model_id}}")
            extra_vs_params.setdefault("prompt", f"${{step.{extra_video_style_step.id}.prompt}}")

            extra_vs_items: List[Dict[str, Any]] = []

            if extra_vs_tool_cfg.name == "video.gen.video_lipsync_batch":
                if "items" not in extra_vs_params:
                    output_uri = f"static://processed/${{run.id}}/{extra_video_style_step.id}/${{iter.media_id}}/lipsync.mp4"
                    item_v: Dict[str, Any] = {
                        "output_uri": output_uri,
                        "video_uri": "${iter.asset_uri}",
                        "audio_uri": f"${{step.{extra_video_style_step.id}.audio_uri}}",
                    }
                    extra_vs_params["items"] = [item_v]

                for it in extra_vs_params.get("items", []) or []:
                    cleaned = {k: v for k, v in dict(it).items() if v is not None}
                    if "video_uri" not in cleaned:
                        cleaned["video_uri"] = "${iter.asset_uri}"
                    if "audio_uri" not in cleaned:
                        cleaned["audio_uri"] = f"${{step.{extra_video_style_step.id}.audio_uri}}"
                    extra_vs_items.append(cleaned)

            elif extra_vs_tool_cfg.name == "video.gen.video_to_video_kling_motion":
                if "items" not in extra_vs_params:
                    output_uri = f"static://processed/${{run.id}}/{extra_video_style_step.id}/${{iter.media_id}}/motion.mp4"
                    item_v: Dict[str, Any] = {
                        "output_uri": output_uri,
                        "image_uri": "${iter.asset_uri}",
                        "video_uri": f"${{step.{extra_video_style_step.id}.video_uri}}",
                    }
                    extra_vs_params["items"] = [item_v]

                for it in extra_vs_params.get("items", []) or []:
                    cleaned = {k: v for k, v in dict(it).items() if v is not None}
                    if "image_uri" not in cleaned:
                        cleaned["image_uri"] = "${iter.asset_uri}"
                    if "video_uri" not in cleaned:
                        cleaned["video_uri"] = f"${{step.{extra_video_style_step.id}.video_uri}}"
                    extra_vs_items.append(cleaned)

            else:
                if "items" not in extra_vs_params:
                    output_uri = f"static://processed/${{run.id}}/{extra_video_style_step.id}/${{iter.media_id}}/generated.mp4"
                    item_v: Dict[str, Any] = {
                        "output_uri": output_uri,
                        "init_image_uri": "${iter.asset_uri}",
                    }
                    extra_vs_params["items"] = [item_v]

                for it in extra_vs_params.get("items", []) or []:
                    cleaned = {k: v for k, v in dict(it).items() if v is not None}
                    if cleaned:
                        extra_vs_items.append(cleaned)

            extra_vs_params["items"] = extra_vs_items

            extra_vs_node_id = f"node.{extra_video_style_step.id}.i2v"
            extra_i2v_node = ToolNode(
                id=extra_vs_node_id,
                tool=extra_vs_tool_cfg.name or "video.gen.image_to_video_batch",
                params=extra_vs_params,
            )
            extra_i2v_node.metadata = {"ui_step_id": extra_video_style_step.id}
            nodes.append(extra_i2v_node)
            edges.append(Edge(from_="scatter", to=extra_vs_node_id))

            extra_vs_gather_id = f"gather.{extra_video_style_step.id}"
            extra_vs_gather = GatherNode(id=extra_vs_gather_id, inputs=[extra_vs_node_id], reduce="concat")
            nodes.append(extra_vs_gather)
            edges.append(Edge(from_=extra_vs_node_id, to=extra_vs_gather_id))

            extra_export_vs_id = f"export.{extra_video_style_step.id}.auto"
            extra_export_vs = ExportNode(
                id=extra_export_vs_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{extra_vs_node_id}')}}",
                    "to_step_id": extra_video_style_step.id,
                },
            )
            extra_export_vs.metadata = {"ui_step_id": extra_video_style_step.id, "auto_generated": True}
            nodes.append(extra_export_vs)
            edges.append(Edge(from_=extra_vs_gather_id, to=extra_export_vs_id))

            if download_step is not None:
                extra_export_dl_vs_id = f"export.{download_step.id}.{extra_video_style_step.id}.i2v"
                extra_export_dl_vs = ExportNode(
                    id=extra_export_dl_vs_id,
                    params={
                        "artifacts": f"${{select.artifacts(from='{extra_vs_node_id}')}}",
                        "to_step_id": download_step.id,
                    },
                )
                extra_export_dl_vs.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
                nodes.append(extra_export_dl_vs)
                edges.append(Edge(from_=extra_export_vs_id, to=extra_export_dl_vs_id))

        if auto_step is not None:
            auto_node_id, auto_export_id = _build_auto_caption_subgraph(
                auto_step,
                nodes,
                edges,
                dataset_key,
            )

        # Route both styled images and stylized videos (and optional auto-caption, TTS) to the Download step when present
        if download_step is not None:
            # Export styled images
            export_dl_style_id = f"export.{download_step.id}.style"
            export_dl_style = ExportNode(
                id=export_dl_style_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{style_node_id}')}}",
                    "to_step_id": download_step.id,
                },
            )
            export_dl_style.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
            nodes.append(export_dl_style)
            edges.append(Edge(from_=export_style_id, to=export_dl_style_id))

            # Export video
            export_dl_vs_id = f"export.{download_step.id}.i2v"
            export_dl_vs = ExportNode(
                id=export_dl_vs_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{vs_node_id}')}}",
                    "to_step_id": download_step.id,
                },
            )
            export_dl_vs.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
            nodes.append(export_dl_vs)
            edges.append(Edge(from_=export_vs_id, to=export_dl_vs_id))
            
            # Export TTS if present
            if tts_step:
                export_dl_tts_id = f"export.{download_step.id}.tts"
                export_dl_tts = ExportNode(
                    id=export_dl_tts_id,
                    params={
                        "artifacts": f"${{select.artifacts(from='{tts_node_id}')}}",
                        "to_step_id": download_step.id,
                    },
                )
                export_dl_tts.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
                nodes.append(export_dl_tts)
                edges.append(Edge(from_=export_tts_id, to=export_dl_tts_id))

            if auto_step is not None and auto_node_id is not None and auto_export_id is not None:
                export_dl_autocap_id = f"export.{download_step.id}.autocap"
                export_dl_autocap = ExportNode(
                    id=export_dl_autocap_id,
                    params={
                        "artifacts": f"${{select.artifacts(from='{auto_node_id}')}}",
                        "to_step_id": download_step.id,
                    },
                )
                export_dl_autocap.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
                nodes.append(export_dl_autocap)
                edges.append(Edge(from_=auto_export_id, to=export_dl_autocap_id))

        graph = Graph(nodes=nodes, edges=edges)
        budgets = Budgets(max_parallel=8, timeout_sec=1800)
        return PlanV2(graph=graph, budgets=budgets)

    # Case 2b: Mixed Style (images) + Video generate workflow
    #
    # Example manual workflow:
    #   - Upload Images          (kind="upload")
    #   - Apply Styles (AI)     (kind="style")
    #   - Generate Video (AI)   (kind="video_generate")
    #   - Download              (kind="download")
    #
    # In this pattern we want:
    #   - Clicking the Style step to run ONLY the image style tool over dataset.assets
    #   - Clicking the Video step to run ONLY an image-conditioned video tool
    #     (video.gen.image_to_video_batch) over the selected images for that step.
    #
    # Both steps share the same PlanV2 graph but are gated by metadata.ui_step_id so
    # the materializer can execute the appropriate subgraph per UI step.
    if (
        has_style
        and has_video_generate
        and not has_generate
        and not has_blend
        and not has_upscale
        and not has_video_style
        and not has_auto_caption
        and not has_tts
    ):
        print(
            "[Compiler] CASE 2b TRIGGERED: style (images) + video_generate (text-to-video)",
        )

        style_step = style_steps[0]
        video_generate_step = video_generate_steps[0]
        upload_step: Optional[WorkflowStepSpec] = upload_steps[0] if upload_steps else None
        download_step: Optional[WorkflowStepSpec] = download_steps[0] if download_steps else None

        nodes: List[Any] = []
        edges: List[Edge] = []
        auto_step = auto_caption_steps[0] if auto_caption_steps else None
        auto_node_id: Optional[str] = None
        auto_export_id: Optional[str] = None

        # --- Image style subgraph (scatter over dataset.assets) ---
        scatter = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
        nodes.append(scatter)

        style_tool_cfg: WorkflowToolConfig = style_step.tool or WorkflowToolConfig(
            name="image.gen.text_to_image_batch",
            params={},
        )

        style_params: Dict[str, Any] = dict(style_tool_cfg.params or {})

        # If the UI has set a per-step blend_images_* flag in required_parameters
        # (e.g. key="blend_images_<step_id>" with value "true"), normalize this
        # into an explicit blend_images_batch tool.
        try:
            blend_flag_found = False
            # Check top-level params
            for k, v in list(style_params.items()):
                if isinstance(k, str) and k.startswith("blend_images_"):
                    if str(v).strip().lower() in {"true", "1", "yes", "y"}:
                        blend_flag_found = True
                        style_params.pop(k, None)
                    break
            
            # Check options dict (often where frontend puts it)
            if not blend_flag_found and "options" in style_params:
                opts = style_params["options"]
                if isinstance(opts, dict):
                    for k, v in list(opts.items()):
                        if isinstance(k, str) and k.startswith("blend_images_"):
                            if str(v).strip().lower() in {"true", "1", "yes", "y"}:
                                blend_flag_found = True
                                opts.pop(k, None)
                            break

            if blend_flag_found:
                style_tool_cfg = WorkflowToolConfig(
                    name="image.gen.blend_images_batch",
                    params={},
                )
        except Exception:
            pass

        if "provider_id" not in style_params:
            style_params["provider_id"] = "replicate"
        if "model_id" not in style_params:
            style_params["model_id"] = "bytedance/seedream-4"
        if "prompt" not in style_params:
            style_params["prompt"] = "${run.intent}"

        style_node_id = f"node.{style_step.id}.t2i"


            # Force single item for blend (aggregation) and use first prompt


        _items = style_params.get("items", [])


        if _items and len(_items) > 1:


            # Keep only the first item if multiple exist


            style_params["items"] = [_items[0]]

        if style_tool_cfg.name == "image.gen.blend_images_batch":
            if "items" not in style_params:
                output_uri = f"static://processed/${{run.id}}/{style_step.id}/${{uuid()}}/blend.png"
                item: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "image_uris": "${run.dataset_image_uris}",
                }
                style_params["items"] = [item]
            
            for it in style_params.get("items", []):
                if "image_uris" not in it:
                    it["image_uris"] = "${run.dataset_image_uris}"

            style_t2i = ToolNode(
                id=style_node_id,
                tool="image.gen.blend_images_batch",
                params=style_params,
            )
            style_t2i.metadata = {"ui_step_id": style_step.id}
            nodes.append(style_t2i)
            # No scatter edge for blend
        else:
            if "items" not in style_params:
                output_uri = f"static://processed/${{run.id}}/{style_step.id}/${{iter.media_id}}/generated.png"
                init_uri = "${iter.asset_uri}" if upload_step is not None else None
                item: Dict[str, Any] = {"output_uri": output_uri}
                if init_uri is not None:
                    item["init_image_uri"] = init_uri
                style_params["items"] = [item]

            style_items: List[Dict[str, Any]] = []
            for it in style_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if cleaned:
                    style_items.append(cleaned)
            style_params["items"] = style_items

            style_t2i = ToolNode(
                id=style_node_id,
                tool=style_tool_cfg.name or "image.gen.text_to_image_batch",
                params=style_params,
            )
            style_t2i.metadata = {"ui_step_id": style_step.id}
            nodes.append(style_t2i)
            edges.append(Edge(from_="scatter", to=style_node_id))

        gather_style_id = f"gather.{style_step.id}"
        gather_style = GatherNode(id=gather_style_id, inputs=[style_node_id], reduce="concat")
        nodes.append(gather_style)
        edges.append(Edge(from_=style_node_id, to=gather_style_id))

        export_style_id = f"export.{style_step.id}.auto"
        export_style = ExportNode(
            id=export_style_id,
            params={
                "artifacts": f"${{select.artifacts(from='{style_node_id}')}}",
                "to_step_id": style_step.id,
            },
        )
        export_style.metadata = {"ui_step_id": style_step.id, "auto_generated": True}
        nodes.append(export_style)
        edges.append(Edge(from_=gather_style_id, to=export_style_id))

        # --- Video generate subgraph (image-to-video over selected images) ---
        # Reuse the same ScatterNode "scatter" over dataset_assets; when the
        # user runs the Video step, dataset_assets will contain the selected
        # styled images for this step.

        vg_tool_cfg: WorkflowToolConfig = video_generate_step.tool or WorkflowToolConfig(
            name="video.gen.image_to_video_batch",
            params={},
        )
        vg_params: Dict[str, Any] = dict(vg_tool_cfg.params or {})

        # Bind provider/model/prompt to this step's UI inputs via placeholders.
        vg_params.setdefault("provider_id", f"${{step.{video_generate_step.id}.provider_id}}")
        vg_params.setdefault("model_id", f"${{step.{video_generate_step.id}.model_id}}")
        vg_params.setdefault("prompt", f"${{step.{video_generate_step.id}.prompt}}")

        vg_items: List[Dict[str, Any]] = []

        if vg_tool_cfg.name == "video.gen.video_lipsync_batch":
            if "items" not in vg_params:
                output_uri = f"static://processed/${{run.id}}/{video_generate_step.id}/${{iter.media_id}}/lipsync.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "video_uri": "${iter.asset_uri}",
                    "audio_uri": f"${{step.{video_generate_step.id}.audio_uri}}",
                }
                vg_params["items"] = [item_v]
            
            for it in vg_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if "video_uri" not in cleaned:
                    cleaned["video_uri"] = "${iter.asset_uri}"
                if "audio_uri" not in cleaned:
                    cleaned["audio_uri"] = f"${{step.{video_generate_step.id}.audio_uri}}"
                vg_items.append(cleaned)

        elif vg_tool_cfg.name == "video.gen.video_to_video_kling_motion":
            if "items" not in vg_params:
                output_uri = f"static://processed/${{run.id}}/{video_generate_step.id}/${{iter.media_id}}/motion.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "image_uri": "${iter.asset_uri}",
                    "video_uri": f"${{step.{video_generate_step.id}.video_uri}}",
                }
                vg_params["items"] = [item_v]
            
            for it in vg_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if "image_uri" not in cleaned:
                    cleaned["image_uri"] = "${iter.asset_uri}"
                if "video_uri" not in cleaned:
                    cleaned["video_uri"] = f"${{step.{video_generate_step.id}.video_uri}}"
                vg_items.append(cleaned)
        
        else:
            if "items" not in vg_params:
                output_uri = f"static://processed/${{run.id}}/{video_generate_step.id}/${{iter.media_id}}/generated.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "init_image_uri": "${iter.asset_uri}",
                }
                vg_params["items"] = [item_v]

            for it in vg_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if cleaned:
                    vg_items.append(cleaned)
        
        vg_params["items"] = vg_items

        vg_node_id = f"node.{video_generate_step.id}.i2v"
        i2v_node = ToolNode(
            id=vg_node_id,
            tool=vg_tool_cfg.name or "video.gen.image_to_video_batch",
            params=vg_params,
        )
        i2v_node.metadata = {"ui_step_id": video_generate_step.id}
        nodes.append(i2v_node)
        edges.append(Edge(from_="scatter", to=vg_node_id))

        vg_gather_id = f"gather.{video_generate_step.id}"
        vg_gather = GatherNode(id=vg_gather_id, inputs=[vg_node_id], reduce="concat")
        nodes.append(vg_gather)
        edges.append(Edge(from_=vg_node_id, to=vg_gather_id))

        export_vg_id = f"export.{video_generate_step.id}.auto"
        export_vg = ExportNode(
            id=export_vg_id,
            params={
                "artifacts": f"${{select.artifacts(from='{vg_node_id}')}}",
                "to_step_id": video_generate_step.id,
            },
        )
        export_vg.metadata = {"ui_step_id": video_generate_step.id, "auto_generated": True}
        nodes.append(export_vg)
        edges.append(Edge(from_=vg_gather_id, to=export_vg_id))

        if auto_step is not None:
            auto_node_id, auto_export_id = _build_auto_caption_subgraph(
                auto_step,
                nodes,
                edges,
                dataset_key,
            )

        # Route both image and video artifacts to the Download step when present
        if download_step is not None:
            export_dl_style_id = f"export.{download_step.id}.style"
            export_dl_style = ExportNode(
                id=export_dl_style_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{style_node_id}')}}",
                    "to_step_id": download_step.id,
                },
            )
            export_dl_style.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
            nodes.append(export_dl_style)
            edges.append(Edge(from_=export_style_id, to=export_dl_style_id))

            export_dl_vg_id = f"export.{download_step.id}.t2v"
            export_dl_vg = ExportNode(
                id=export_dl_vg_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{vg_node_id}')}}",
                    "to_step_id": download_step.id,
                },
            )
            export_dl_vg.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
            nodes.append(export_dl_vg)
            edges.append(Edge(from_=export_vg_id, to=export_dl_vg_id))

        graph = Graph(nodes=nodes, edges=edges)
        budgets = Budgets(max_parallel=8, timeout_sec=1800)
        return PlanV2(graph=graph, budgets=budgets)

    # Case 2: Style/text-to-image workflow (no retired removal steps, no video tools)
    # Pure image style pipeline, optionally with upload, but WITHOUT
    # any video generation or video style steps.
    if has_style and not has_video_generate and not has_video_style:
        style_step = style_steps[0]
        upload_step = upload_steps[0] if upload_steps else None
        download_step = download_steps[0] if download_steps else None

        return build_case_2_style_only(
            style_step=style_step,
            upload_step=upload_step,
            download_step=download_step,
            dataset_key=dataset_key,
        )

    # Generate-only workflow (pure text-to-image, optional editor/download, no uploads/removals/video)
    if (
        has_generate
        and not has_style
        and not has_blend
        and not has_upscale
        and not has_video_generate
        and not has_video_style
        and not has_auto_caption
        and not has_tts
        and not has_upload
    ):
        print("[Compiler] CASE 5 TRIGGERED: generate-only (pure text-to-image)")

        generate_step = generate_steps[0]
        download_step: Optional[WorkflowStepSpec] = download_steps[0] if download_steps else None

        nodes: List[Any] = []
        edges: List[Edge] = []

        gen_cfg: WorkflowToolConfig = generate_step.tool or WorkflowToolConfig(
            name="image.gen.text_to_image_batch",
            params={},
        )
        gen_params: Dict[str, Any] = dict(gen_cfg.params or {})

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
            tool=gen_cfg.name or "image.gen.text_to_image_batch",
            params=gen_params,
        )
        gen_node.metadata = {"ui_step_id": generate_step.id}
        nodes.append(gen_node)

        gather_id = f"gather.{generate_step.id}"
        gather = GatherNode(id=gather_id, inputs=[gen_node_id], reduce="concat")
        nodes.append(gather)
        edges.append(Edge(from_=gen_node_id, to=gather_id))

        export_id = f"export.{generate_step.id}.auto"
        export = ExportNode(
            id=export_id,
            params={
                "artifacts": f"${{select.artifacts(from='{gen_node_id}')}}",
                "to_step_id": generate_step.id,
            },
        )
        export.metadata = {"ui_step_id": generate_step.id, "auto_generated": True}
        nodes.append(export)
        edges.append(Edge(from_=gather_id, to=export_id))

        if download_step is not None:
            export_dl_id = f"export.{download_step.id}.auto"
            export_dl = ExportNode(
                id=export_dl_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{gen_node_id}')}}",
                    "to_step_id": download_step.id,
                },
            )
            export_dl.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
            nodes.append(export_dl)
            edges.append(Edge(from_=export_id, to=export_dl_id))

        graph = Graph(nodes=nodes, edges=edges)
        budgets = Budgets(max_parallel=8, timeout_sec=1800)
        return PlanV2(graph=graph, budgets=budgets)

    # Case 7c: Generate + Blend + Video generate workflow (image-to-video from blend output)
    #
    # Example arranged by WorkflowArranger:
    #   - step_1_generate       (kind="generate")
    #   - step_2_blend          (kind="blend")
    #   - step_3_video_generate (kind="video_generate")
    #   - step_4_download       (kind="download")
    #
    # The plan should:
    #   - Run generate as pure text-to-image (no scatter)
    #   - Run blend as image.gen.blend_images_batch gated by ui_step_id
    #   - Run video_generate as video.gen.image_to_video_batch over dataset.assets,
    #     which the frontend builds from the selected blend outputs for that step.
    if has_generate and has_blend and has_video_generate and not has_style and not has_upscale and not has_video_style:
        print("[Compiler] CASE 7c TRIGGERED: generate + blend + video_generate (image-to-video)")

        generate_step = generate_steps[0]
        blend_step = blend_steps[0]
        video_step = video_generate_steps[0]
        download_step = download_steps[0] if download_steps else None
        auto_step = auto_caption_steps[0] if auto_caption_steps else None

        return build_case_7c_generate_blend_video_generate(
            generate_step=generate_step,
            blend_step=blend_step,
            video_step=video_step,
            download_step=download_step,
            auto_step=auto_step,
            dataset_key=dataset_key,
        )

    # Case 7b: Generate + Blend (+ optional video_style) workflow
    # Image-only branch: generate + blend without any video steps.
    if (
        has_generate
        and has_blend
        and not has_style
        and not has_upscale
        and not has_video_generate
        and not has_video_style
    ):
        generate_step = generate_steps[0]
        blend_step = blend_steps[0]
        download_step = download_steps[0] if download_steps else None

        return build_case_7b_generate_and_blend(
            generate_step=generate_step,
            blend_step=blend_step,
            download_step=download_step,
        )

    # Case 7d: Generate + Blend + Video style workflow (image-to-video from blend output)
    # Example arranged by WorkflowArranger:
    #   - step_1_generate       (kind="generate")
    #   - step_2_blend          (kind="blend")
    #   - step_3_video_style    (kind="video_style")
    #   - step_4_download       (kind="download") [optional]
    #
    # The plan should:
    #   - Run generate as pure text-to-image (no scatter)
    #   - Run blend as image.gen.blend_images_batch gated by ui_step_id
    #   - Run video_style as video.gen.image_to_video_batch over dataset.assets,
    #     which the frontend builds from the selected blend outputs for that step.
    if (
        has_generate
        and has_blend
        and has_video_style
        and not has_style
        and not has_upscale
        and not has_video_generate
    ):
        print("[Compiler] CASE 7d TRIGGERED: generate + blend + video_style (image-to-video)")

        generate_step = generate_steps[0]
        blend_step = blend_steps[0]
        video_style_step = video_style_steps[0]
        download_step = download_steps[0] if download_steps else None
        auto_step = auto_caption_steps[0] if auto_caption_steps else None

        return build_case_7d_generate_blend_video_style(
            generate_step=generate_step,
            blend_step=blend_step,
            video_step=video_style_step,
            download_step=download_step,
            auto_step=auto_step,
            dataset_key=dataset_key,
        )

    # Case 7d-ANALYSIS: Generate + Blend + Video style workflow with analysis-only style step
    if (
        has_generate
        and has_blend
        and has_video_style
        and has_style
        and not has_upscale
        and not has_video_generate
    ):
        analysis_style_steps = []
        for s in style_steps:
            title = (s.title or "").lower()
            desc = (s.description or "").lower()
            if "analyze video" in title or "analyze video" in desc or "analyze reference" in title or "analyze reference" in desc:
                analysis_style_steps.append(s)
        if analysis_style_steps and len(analysis_style_steps) == len(style_steps):
            print("[Compiler] CASE 7d-ANALYSIS TRIGGERED: generate + blend + video_style with analysis-only style step(s)")

            generate_step = generate_steps[0]
            blend_step = blend_steps[0]
            video_style_step = video_style_steps[0]
            download_step = download_steps[0] if download_steps else None
            auto_step = auto_caption_steps[0] if auto_caption_steps else None

            return build_case_7d_generate_blend_video_style(
                generate_step=generate_step,
                blend_step=blend_step,
                video_step=video_style_step,
                download_step=download_step,
                auto_step=auto_step,
                dataset_key=dataset_key,
            )

    # Case 8: Upscale-only workflow (upload -> upscale -> download)
    # Simple image upscaling without other processing steps.
    if has_upscale and not has_style and not has_generate and not has_blend:
        print("[Compiler] CASE 8 TRIGGERED: upscale (image super-resolution)")
        upscale_step = upscale_steps[0]
        download_step = download_steps[0] if download_steps else None

        return build_case_8_upscale_only(
            upscale_step=upscale_step,
            download_step=download_step,
            dataset_key=dataset_key,
        )

    # Case 9: Generate + Upscale workflow (generate -> upscale -> download)
    # Text-to-image followed by upscaling the generated image(s).
    if has_generate and has_upscale and not has_style and not has_blend:
        print("[Compiler] CASE 9 TRIGGERED: generate + upscale")
        generate_step = generate_steps[0]
        upscale_step = upscale_steps[0]
        download_step = download_steps[0] if download_steps else None

        return build_case_9_generate_and_upscale(
            generate_step=generate_step,
            upscale_step=upscale_step,
            download_step=download_step,
            dataset_key=dataset_key,
        )

    # Case 9: Generate + Video generate workflow (text-to-image + text-to-video)
    #
    # Example arranged workflow:
    #   - step_1_generate       (kind="generate")
    #   - step_2_video_generate (kind="video_generate")
    #   - step_3_download       (kind="download")
    #
    # Behavior:
    #   - Clicking the Generate step should run ONLY image.gen.text_to_image_batch
    #   - Clicking the Video step should run ONLY an image-conditioned video tool
    #     (video.gen.image_to_video_batch) using the selected images for this step
    #     as init frames. The frontend passes those images via dataset_assets.
    #
    # We therefore build two subgraphs:
    #   - A pure text-to-image path for the generate step (no scatter)
    #   - A ScatterNode over dataset_assets feeding an image-to-video node for the
    #     video_generate step, gated by metadata.ui_step_id for per-step execution.
    # IMPORTANT: Do *not* trigger this case when we also have a video_style step
    # and/or a TTS step. Explainer/storyboard patterns like:
    #   generate -> tts -> video_style -> editor -> download
    # are handled by CASE 11a / CASE 0c, which explicitly build a TTS node and
    # wire it into the graph. If we let this Case 9 branch claim those
    # workflows, the compiled plan will only contain text-to-image and
    # text-to-video nodes and the voiceover step will never execute.
    if (
        has_generate
        and has_video_generate
        and not has_style
        and not has_blend
        and not has_upscale
        and not has_video_style
        and not has_tts
    ):
        print("[Compiler] CASE 9 TRIGGERED: generate + video_generate (text-to-image + text-to-video)")

        generate_step = generate_steps[0]
        video_generate_step = video_generate_steps[0]
        download_step = download_steps[0] if download_steps else None

        nodes: List[Any] = []
        edges: List[Edge] = []
        auto_step = auto_caption_steps[0] if auto_caption_steps else None
        auto_node_id: Optional[str] = None
        auto_export_id: Optional[str] = None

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

        # --- Video generate node (image-to-video over selected images) ---
        # The frontend will build dataset_assets for the video step from the
        # selected outputs of the generate step. We scatter over dataset_assets
        # and run video.gen.image_to_video_batch with init_image_uri bound to
        # each asset's URI.

        scatter_v = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
        nodes.append(scatter_v)

        vg_cfg: WorkflowToolConfig = video_generate_step.tool or WorkflowToolConfig(
            name="video.gen.image_to_video_batch",
            params={},
        )
        vg_params: Dict[str, Any] = dict(vg_cfg.params or {})

        # Bind provider/model/prompt to this step's UI inputs.
        vg_params.setdefault("provider_id", f"${{step.{video_generate_step.id}.provider_id}}")
        vg_params.setdefault("model_id", f"${{step.{video_generate_step.id}.model_id}}")
        vg_params.setdefault("prompt", f"${{step.{video_generate_step.id}.prompt}}")

        vg_items: List[Dict[str, Any]] = []

        if vg_cfg.name == "video.gen.video_lipsync_batch":
            if "items" not in vg_params:
                output_uri = f"static://processed/${{run.id}}/{video_generate_step.id}/${{iter.media_id}}/lipsync.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "video_uri": "${iter.asset_uri}",
                    "audio_uri": f"${{step.{video_generate_step.id}.audio_uri}}",
                }
                vg_params["items"] = [item_v]
            
            for it in vg_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if "video_uri" not in cleaned:
                    cleaned["video_uri"] = "${iter.asset_uri}"
                if "audio_uri" not in cleaned:
                    cleaned["audio_uri"] = f"${{step.{video_generate_step.id}.audio_uri}}"
                vg_items.append(cleaned)

        elif vg_cfg.name == "video.gen.video_to_video_kling_motion":
            if "items" not in vg_params:
                output_uri = f"static://processed/${{run.id}}/{video_generate_step.id}/${{iter.media_id}}/motion.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "image_uri": "${iter.asset_uri}",
                    "video_uri": f"${{step.{video_generate_step.id}.video_uri}}",
                }
                vg_params["items"] = [item_v]
            
            for it in vg_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if "image_uri" not in cleaned:
                    cleaned["image_uri"] = "${iter.asset_uri}"
                if "video_uri" not in cleaned:
                    cleaned["video_uri"] = f"${{step.{video_generate_step.id}.video_uri}}"
                vg_items.append(cleaned)
        
        else:
            if "items" not in vg_params:
                output_uri = f"static://processed/${{run.id}}/{video_generate_step.id}/${{iter.media_id}}/generated.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "init_image_uri": "${iter.asset_uri}",
                }
                vg_params["items"] = [item_v]

            for it in vg_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if cleaned:
                    vg_items.append(cleaned)
        
        vg_params["items"] = vg_items

        vg_node_id = f"node.{video_generate_step.id}.i2v"
        i2v_node = ToolNode(
            id=vg_node_id,
            tool=vg_cfg.name or "video.gen.image_to_video_batch",
            params=vg_params,
        )
        i2v_node.metadata = {"ui_step_id": video_generate_step.id}
        nodes.append(i2v_node)
        edges.append(Edge(from_="scatter", to=vg_node_id))

        gather_vg_id = f"gather.{video_generate_step.id}"
        nodes.append(GatherNode(id=gather_vg_id, inputs=[vg_node_id], reduce="concat"))
        edges.append(Edge(from_=vg_node_id, to=gather_vg_id))

        export_vg_id = f"export.{video_generate_step.id}.auto"
        export_vg = ExportNode(
            id=export_vg_id,
            params={
                "artifacts": f"${{select.artifacts(from='{vg_node_id}')}}",
                "to_step_id": video_generate_step.id,
            },
        )
        export_vg.metadata = {"ui_step_id": video_generate_step.id, "auto_generated": True}
        nodes.append(export_vg)
        edges.append(Edge(from_=gather_vg_id, to=export_vg_id))

        if auto_step is not None:
            auto_node_id, auto_export_id = _build_auto_caption_subgraph(
                auto_step,
                nodes,
                edges,
                dataset_key,
            )

        # Route both image and video artifacts to the Download step when present
        if download_step is not None:
            export_dl_img_id = f"export.{download_step.id}.images"
            export_dl_img = ExportNode(
                id=export_dl_img_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{gen_node_id}')}}",
                    "to_step_id": download_step.id,
                },
            )
            export_dl_img.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
            nodes.append(export_dl_img)
            edges.append(Edge(from_=export_gen_id, to=export_dl_img_id))

            export_dl_vg_id = f"export.{download_step.id}.video"
            export_dl_vg = ExportNode(
                id=export_dl_vg_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{vg_node_id}')}}",
                    "to_step_id": download_step.id,
                },
            )
            export_dl_vg.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
            nodes.append(export_dl_vg)
            edges.append(Edge(from_=export_vg_id, to=export_dl_vg_id))

        graph = Graph(nodes=nodes, edges=edges)
        budgets = Budgets(max_parallel=8, timeout_sec=1800)
        return PlanV2(graph=graph, budgets=budgets)

    # Case 10: Video generate-only workflow (pure text-to-video, no input images required)
    if has_video_generate and not has_generate and not has_style and not has_blend and not has_upscale and not has_video_style:
        video_generate_step = video_generate_steps[0]
        download_step = download_steps[0] if download_steps else None

        nodes: List[Any] = []
        edges: List[Edge] = []
        auto_step = auto_caption_steps[0] if auto_caption_steps else None
        auto_node_id: Optional[str] = None
        auto_export_id: Optional[str] = None

        tool_cfg: WorkflowToolConfig = video_generate_step.tool or WorkflowToolConfig(
            name="video.gen.text_to_video_batch",
            params={},
        )
        tool_params: Dict[str, Any] = dict(tool_cfg.params or {})
        tool_params.setdefault("provider_id", "replicate")
        tool_params.setdefault("model_id", "google/veo-3.1-fast")
        tool_params.setdefault("prompt", "${run.intent}")

        if "items" not in tool_params:
            tool_params["items"] = [{
                "output_uri": f"static://processed/${{run.id}}/{video_generate_step.id}/${{uuid()}}/generated.mp4",
            }]
        tool_node_id = f"node.{video_generate_step.id}.t2v"
        t2v = ToolNode(
            id=tool_node_id,
            tool=tool_cfg.name or "video.gen.text_to_video_batch",
            params=tool_params,
        )
        t2v.metadata = {"ui_step_id": video_generate_step.id}
        nodes.append(t2v)

        gather_id = f"gather.{video_generate_step.id}"
        nodes.append(GatherNode(id=gather_id, inputs=[tool_node_id], reduce="concat"))
        edges.append(Edge(from_=tool_node_id, to=gather_id))

        export_gen = ExportNode(
            id=f"export.{video_generate_step.id}.auto",
            params={
                "artifacts": f"${{select.artifacts(from='{tool_node_id}')}}",
                "to_step_id": video_generate_step.id,
            },
        )
        export_gen.metadata = {"ui_step_id": video_generate_step.id, "auto_generated": True}
        nodes.append(export_gen)
        edges.append(Edge(from_=gather_id, to=f"export.{video_generate_step.id}.auto"))

        if auto_step is not None:
            auto_node_id, auto_export_id = _build_auto_caption_subgraph(
                auto_step,
                nodes,
                edges,
                dataset_key,
            )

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
            edges.append(Edge(from_=f"export.{video_generate_step.id}.auto", to=f"export.{download_step.id}.auto"))

            if auto_step is not None and auto_node_id is not None and auto_export_id is not None:
                export_dl_autocap_id = f"export.{download_step.id}.autocap"
                export_dl_autocap = ExportNode(
                    id=export_dl_autocap_id,
                    params={
                        "artifacts": f"${{select.artifacts(from='{auto_node_id}')}}",
                        "to_step_id": download_step.id,
                    },
                )
                export_dl_autocap.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
                nodes.append(export_dl_autocap)
                edges.append(Edge(from_=auto_export_id, to=export_dl_autocap_id))

        return PlanV2(graph=Graph(nodes=nodes, edges=edges), budgets=Budgets(max_parallel=8, timeout_sec=1800))

    # Case 11a: Generate + Video style workflow (explainer video pattern)
    # generate -> (tts) -> video_style -> (editor) -> download
    # This is for explainer/storyboard videos where images are generated from text,
    # then animated into video clips. No upload step needed.
    if (
        has_generate
        and has_video_style
        and not has_style
        and not has_blend
        and not has_upscale
        and not has_video_generate
    ):
        print("[Compiler] CASE 11a TRIGGERED: generate + video_style (explainer video pattern)")
        generate_step = generate_steps[0]
        video_style_step = video_style_steps[0]
        tts_step = tts_steps[0] if tts_steps else None
        download_step = download_steps[0] if download_steps else None
        auto_step = auto_caption_steps[0] if auto_caption_steps else None

        return build_case_11a_generate_video_style_explainer(
            generate_step=generate_step,
            video_style_step=video_style_step,
            tts_step=tts_step,
            download_step=download_step,
            auto_step=auto_step,
            dataset_key=dataset_key,
        )

    # Case 11b: Style + Video style workflow (upload -> style -> video_style -> download)
    if (
        has_style
        and has_video_style
        and not has_generate
        and not has_blend
        and not has_upscale
        and not has_video_generate
    ):
        style_step = style_steps[0]
        video_style_step = video_style_steps[0]
        upload_step = upload_steps[0] if upload_steps else None
        download_step = download_steps[0] if download_steps else None

        return build_case_11b_style_video_style(
            style_step=style_step,
            video_style_step=video_style_step,
            upload_step=upload_step,
            download_step=download_step,
            dataset_key=dataset_key,
        )

    # Case 11: Video style workflow (upload -> video_style -> download)
    if has_video_style and not has_video_generate and not has_style and not has_blend and not has_upscale:
        video_style_step = video_style_steps[0]
        upload_step = upload_steps[0] if upload_steps else None
        download_step = download_steps[0] if download_steps else None

        nodes: List[Any] = []
        edges: List[Edge] = []
        auto_step = auto_caption_steps[0] if auto_caption_steps else None
        auto_node_id: Optional[str] = None
        auto_export_id: Optional[str] = None

        scatter = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
        nodes.append(scatter)

        tool_cfg: WorkflowToolConfig = video_style_step.tool or WorkflowToolConfig(
            name="video.gen.image_to_video_batch",
            params={},
        )
        tool_params: Dict[str, Any] = dict(tool_cfg.params or {})
        tool_params.setdefault("provider_id", "replicate")
        tool_params.setdefault("model_id", "wan-video/wan-2.6-i2v")
        tool_params.setdefault("prompt", "${run.intent}")

        # Resolve the concrete video style tool name. By default we use the
        # image-to-video batch tool, but when the step is configured with the
        # Kling motion-control Replicate model we must upgrade to the dedicated
        # video-to-video Kling tool so that downstream logic can correctly wire
        # image+video pairs instead of treating it as a generic i2v step.
        model_id_str = str(tool_params.get("model_id") or "")
        tool_name = str(tool_cfg.name or "").strip() or "video.gen.image_to_video_batch"
        if (
            tool_name == "video.gen.image_to_video_batch"
            and "kwaivgi/kling-v2.6-motion-control" in model_id_str
        ):
            tool_name = "video.gen.video_to_video_kling_motion"

        tool_items: List[Dict[str, Any]] = []

        if tool_name == "video.gen.video_lipsync_batch":
            if "items" not in tool_params:
                output_uri = f"static://processed/${{run.id}}/{video_style_step.id}/${{iter.media_id}}/lipsync.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "video_uri": "${iter.asset_uri}",
                    "audio_uri": f"${{step.{video_style_step.id}.audio_uri}}",
                }
                tool_params["items"] = [item_v]
            
            for it in tool_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if "video_uri" not in cleaned:
                    cleaned["video_uri"] = "${iter.asset_uri}"
                if "audio_uri" not in cleaned:
                    cleaned["audio_uri"] = f"${{step.{video_style_step.id}.audio_uri}}"
                tool_items.append(cleaned)

        elif tool_name == "video.gen.video_to_video_kling_motion":
            if "items" not in tool_params:
                output_uri = f"static://processed/${{run.id}}/{video_style_step.id}/${{iter.media_id}}/motion.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "video_uri": "${iter.asset_uri}",
                    "image_uri": f"${{step.{video_style_step.id}.image_uri}}",
                }
                tool_params["items"] = [item_v]
            
            for it in tool_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if "video_uri" not in cleaned:
                    cleaned["video_uri"] = "${iter.asset_uri}"
                if "image_uri" not in cleaned:
                    cleaned["image_uri"] = f"${{step.{video_style_step.id}.image_uri}}"
                tool_items.append(cleaned)

        else:
            if "items" not in tool_params:
                output_uri = f"static://processed/${{run.id}}/{video_style_step.id}/${{iter.media_id}}/generated.mp4"
                init_uri = "${iter.asset_uri}" if upload_step is not None else None
                item_v: Dict[str, Any] = {"output_uri": output_uri}
                if init_uri is not None:
                    item_v["init_image_uri"] = init_uri
                tool_params["items"] = [item_v]

            for it in tool_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if cleaned:
                    tool_items.append(cleaned)

        tool_params["items"] = tool_items

        tool_node_id = f"node.{video_style_step.id}.i2v"
        v2v = ToolNode(
            id=tool_node_id,
            tool=tool_name,
            params=tool_params,
        )
        v2v.metadata = {"ui_step_id": video_style_step.id}
        nodes.append(v2v)
        edges.append(Edge(from_="scatter", to=tool_node_id))

        gather_id = f"gather.{video_style_step.id}"
        gather = GatherNode(id=gather_id, inputs=[tool_node_id], reduce="concat")
        nodes.append(gather)
        edges.append(Edge(from_=tool_node_id, to=gather_id))

        export_style = ExportNode(
            id=f"export.{video_style_step.id}.auto",
            params={
                "artifacts": f"${{select.artifacts(from='{tool_node_id}')}}",
                "to_step_id": video_style_step.id,
            },
        )
        export_style.metadata = {"ui_step_id": video_style_step.id, "auto_generated": True}
        nodes.append(export_style)
        edges.append(Edge(from_=gather_id, to=f"export.{video_style_step.id}.auto"))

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
            edges.append(Edge(from_=f"export.{video_style_step.id}.auto", to=f"export.{download_step.id}.auto"))

        if auto_step is not None:
            auto_node_id, auto_export_id = _build_auto_caption_subgraph(
                auto_step,
                nodes,
                edges,
                dataset_key,
            )

            if download_step is not None and auto_node_id is not None and auto_export_id is not None:
                export_dl_autocap_id = f"export.{download_step.id}.autocap"
                export_dl_autocap = ExportNode(
                    id=export_dl_autocap_id,
                    params={
                        "artifacts": f"${{select.artifacts(from='{auto_node_id}')}}",
                        "to_step_id": download_step.id,
                    },
                )
                export_dl_autocap.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
                nodes.append(export_dl_autocap)
                edges.append(Edge(from_=auto_export_id, to=export_dl_autocap_id))

        return PlanV2(graph=Graph(nodes=nodes, edges=edges), budgets=Budgets(max_parallel=8, timeout_sec=1800))

    # Case 13: Auto caption-only workflow (video-to-video captions over existing clips)
    # Example: upload (video) -> auto_caption -> download
    if (
        has_auto_caption
        and not has_generate
        and not has_style
        and not has_blend
        and not has_upscale
        and not has_video_generate
        and not has_video_style
        and not has_tts
    ):
        print("[Compiler] CASE 13 TRIGGERED: auto_caption (video-to-video captions)")
        auto_step = auto_caption_steps[0]
        download_step = download_steps[0] if download_steps else None

        nodes: List[Any] = []
        edges: List[Edge] = []

        # Scatter over dataset assets containing the input videos for this step.
        scatter = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
        nodes.append(scatter)

        tool_cfg: WorkflowToolConfig = auto_step.tool or WorkflowToolConfig(
            name="video.gen.auto_caption_batch",
            params={},
        )
        tool_params: Dict[str, Any] = dict(tool_cfg.params or {})

        # Default items: one captioned output per input video.
        if "items" not in tool_params:
            output_uri = f"static://processed/${{run.id}}/{auto_step.id}/${{iter.media_id}}/captioned.mp4"
            item: Dict[str, Any] = {
                "video_uri": "${iter.asset_uri}",
                "output_uri": output_uri,
            }
            tool_params["items"] = [item]

        # Clean up None values from items.
        tool_params["items"] = [
            {k: v for k, v in dict(it).items() if v is not None}
            for it in (tool_params.get("items") or [])
            if it
        ]

        tool_node_id = f"node.{auto_step.id}.autocap"
        autocap_node = ToolNode(
            id=tool_node_id,
            tool=tool_cfg.name or "video.gen.auto_caption_batch",
            params=tool_params,
        )
        autocap_node.metadata = {"ui_step_id": auto_step.id}
        nodes.append(autocap_node)
        edges.append(Edge(from_="scatter", to=tool_node_id))

        gather_id = f"gather.{auto_step.id}"
        gather = GatherNode(id=gather_id, inputs=[tool_node_id], reduce="concat")
        nodes.append(gather)
        edges.append(Edge(from_=tool_node_id, to=gather_id))

        export_id = f"export.{auto_step.id}.auto"
        export = ExportNode(
            id=export_id,
            params={
                "artifacts": f"${{select.artifacts(from='{tool_node_id}')}}",
                "to_step_id": auto_step.id,
            },
        )
        export.metadata = {"ui_step_id": auto_step.id, "auto_generated": True}
        nodes.append(export)
        edges.append(Edge(from_=gather_id, to=export_id))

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
            edges.append(Edge(from_=export_id, to=export_dl_id))

        return PlanV2(graph=Graph(nodes=nodes, edges=edges), budgets=Budgets(max_parallel=8, timeout_sec=1800))

    # Case 11b: Explainer Video workflow (generate + tts + video_generate)
    #
    # Example arranged workflow for "create an explainer video about X":
    #   - step_1_generate     (kind="generate") - creates storyboard images from text
    #   - step_2_tts          (kind="tts") - generates voiceover narration
    #   - step_3_video_style  (kind="video_style") - animates images into video
    #   - step_4_editor       (kind="editor") - user arranges/trims
    #   - step_5_download     (kind="download")
    #
    # Each step is executed independently by clicking its action button.
    # The graph has three independent subgraphs:
    #   1. Generate: text_to_image -> gather -> export
    #   2. TTS: text_to_speech -> gather -> export
    #   3. Video Style: scatter -> image_to_video -> gather -> export
    if (
        has_generate
        and has_tts
        and has_video_generate
        and not has_upload
        and not has_style
        and not has_blend
        and not has_upscale
        and not has_video_style
        and not has_auto_caption
    ):
        print("[Compiler] CASE 11b TRIGGERED: generate + tts + video_generate (explainer video)")
        generate_step = generate_steps[0]
        tts_step = tts_steps[0]
        video_style_step = video_generate_steps[0]
        download_step = download_steps[0] if download_steps else None

        nodes: List[Any] = []
        edges: List[Edge] = []

        # --- Generate (text-to-image) subgraph ---
        gen_tool_cfg: WorkflowToolConfig = generate_step.tool or WorkflowToolConfig(
            name="image.gen.text_to_image_sequential",
            params={},
        )
        gen_params: Dict[str, Any] = dict(gen_tool_cfg.params or {})
        gen_params.setdefault("provider_id", f"${{step.{generate_step.id}.provider_id}}")
        gen_params.setdefault("model_id", f"${{step.{generate_step.id}.model_id}}")
        gen_params.setdefault("prompt", f"${{step.{generate_step.id}.prompt}}")

        if "items" not in gen_params:
            gen_params["items"] = [{
                "output_uri": f"static://processed/${{run.id}}/{generate_step.id}/${{uuid()}}/generated.png",
            }]

        gen_params["items"] = [
            {k: v for k, v in dict(it).items() if v is not None}
            for it in (gen_params.get("items") or [])
            if it
        ]

        gen_node_id = f"node.{generate_step.id}.t2i"
        gen_node = ToolNode(
            id=gen_node_id,
            tool=gen_tool_cfg.name or "image.gen.text_to_image_sequential",
            params=gen_params,
        )
        gen_node.metadata = {"ui_step_id": generate_step.id}
        nodes.append(gen_node)

        gather_gen_id = f"gather.{generate_step.id}"
        gather_gen = GatherNode(id=gather_gen_id, inputs=[gen_node_id], reduce="concat")
        nodes.append(gather_gen)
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

        # --- TTS (text-to-speech) subgraph ---
        tts_tool_cfg: WorkflowToolConfig = tts_step.tool or WorkflowToolConfig(
            name="voice.gen.text_to_speech",
            params={},
        )
        tts_params: Dict[str, Any] = dict(tts_tool_cfg.params or {})
        tts_params.setdefault("voice_id", f"${{step.{tts_step.id}.voice_id}}")
        tts_params.setdefault("model_id", f"${{step.{tts_step.id}.model_id}}")
        tts_params.setdefault("text", f"${{step.{tts_step.id}.text}}")

        if "items" not in tts_params:
            tts_params["items"] = [{
                "output_uri": f"static://processed/${{run.id}}/{tts_step.id}/${{uuid()}}/tts.mp3",
            }]

        tts_params["items"] = [
            {k: v for k, v in dict(it).items() if v is not None}
            for it in (tts_params.get("items") or [])
            if it
        ]

        tts_node_id = f"node.{tts_step.id}.tts"
        tts_node = ToolNode(
            id=tts_node_id,
            tool=tts_tool_cfg.name or "voice.gen.text_to_speech",
            params=tts_params,
        )
        tts_node.metadata = {"ui_step_id": tts_step.id}
        nodes.append(tts_node)

        gather_tts_id = f"gather.{tts_step.id}"
        gather_tts = GatherNode(id=gather_tts_id, inputs=[tts_node_id], reduce="concat")
        nodes.append(gather_tts)
        edges.append(Edge(from_=tts_node_id, to=gather_tts_id))

        export_tts_id = f"export.{tts_step.id}.auto"
        export_tts = ExportNode(
            id=export_tts_id,
            params={
                "artifacts": f"${{select.artifacts(from='{tts_node_id}')}}",
                "to_step_id": tts_step.id,
            },
        )
        export_tts.metadata = {"ui_step_id": tts_step.id, "auto_generated": True}
        nodes.append(export_tts)
        edges.append(Edge(from_=gather_tts_id, to=export_tts_id))

        # --- Video Style (image-to-video) subgraph ---
        # This uses scatter over dataset.assets (generated images) to animate them
        scatter = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
        nodes.append(scatter)

        video_tool_cfg: WorkflowToolConfig = video_style_step.tool or WorkflowToolConfig(
            name="video.gen.image_to_video_batch",
            params={},
        )
        video_params: Dict[str, Any] = dict(video_tool_cfg.params or {})
        video_params.setdefault("provider_id", f"${{step.{video_style_step.id}.provider_id}}")
        video_params.setdefault("model_id", f"${{step.{video_style_step.id}.model_id}}")
        if video_tool_cfg.name != "video.gen.video_lipsync_batch":
            video_params.setdefault("prompt", f"${{step.{video_style_step.id}.prompt}}")

        video_items: List[Dict[str, Any]] = []

        if video_tool_cfg.name == "video.gen.video_lipsync_batch":
            if "items" not in video_params:
                output_uri = f"static://processed/${{run.id}}/{video_style_step.id}/${{iter.media_id}}/lipsync.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "video_uri": "${iter.asset_uri}",
                    "audio_uri": f"${{step.{video_style_step.id}.audio_uri}}",
                }
                video_params["items"] = [item_v]
            
            for it in video_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if "video_uri" not in cleaned:
                    cleaned["video_uri"] = "${iter.asset_uri}"
                if "audio_uri" not in cleaned:
                    cleaned["audio_uri"] = f"${{step.{video_style_step.id}.audio_uri}}"
                video_items.append(cleaned)

        elif video_tool_cfg.name == "video.gen.video_to_video_kling_motion":
            if "items" not in video_params:
                output_uri = f"static://processed/${{run.id}}/{video_style_step.id}/${{iter.media_id}}/motion.mp4"
                item_v: Dict[str, Any] = {
                    "output_uri": output_uri,
                    "image_uri": "${iter.asset_uri}",
                    "video_uri": f"${{step.{video_style_step.id}.video_uri}}",
                }
                video_params["items"] = [item_v]
            
            for it in video_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if "image_uri" not in cleaned:
                    cleaned["image_uri"] = "${iter.asset_uri}"
                if "video_uri" not in cleaned:
                    cleaned["video_uri"] = f"${{step.{video_style_step.id}.video_uri}}"
                video_items.append(cleaned)
        
        else:
            if "items" not in video_params:
                video_params["items"] = [{
                    "output_uri": f"static://processed/${{run.id}}/{video_style_step.id}/${{iter.media_id}}/generated.mp4",
                    "init_image_uri": "${iter.asset_uri}",
                }]

            for it in video_params.get("items", []) or []:
                cleaned = {k: v for k, v in dict(it).items() if v is not None}
                if cleaned:
                    video_items.append(cleaned)
        
        video_params["items"] = video_items

        video_node_id = f"node.{video_style_step.id}.i2v"
        video_node = ToolNode(
            id=video_node_id,
            tool=video_tool_cfg.name or "video.gen.image_to_video_batch",
            params=video_params,
        )
        video_node.metadata = {"ui_step_id": video_style_step.id}
        nodes.append(video_node)
        edges.append(Edge(from_="scatter", to=video_node_id))

        gather_video_id = f"gather.{video_style_step.id}"
        gather_video = GatherNode(id=gather_video_id, inputs=[video_node_id], reduce="concat")
        nodes.append(gather_video)
        edges.append(Edge(from_=video_node_id, to=gather_video_id))

        export_video_id = f"export.{video_style_step.id}.auto"
        export_video = ExportNode(
            id=export_video_id,
            params={
                "artifacts": f"${{select.artifacts(from='{video_node_id}')}}",
                "to_step_id": video_style_step.id,
            },
        )
        export_video.metadata = {"ui_step_id": video_style_step.id, "auto_generated": True}
        nodes.append(export_video)
        edges.append(Edge(from_=gather_video_id, to=export_video_id))

        # Download step gets artifacts from all three steps
        if download_step is not None:
            export_dl_id = f"export.{download_step.id}.auto"
            export_dl = ExportNode(
                id=export_dl_id,
                params={
                    "artifacts": f"${{select.artifacts(from='{video_node_id}')}}",
                    "to_step_id": download_step.id,
                },
            )
            export_dl.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
            nodes.append(export_dl)
            edges.append(Edge(from_=export_video_id, to=export_dl_id))

        return PlanV2(graph=Graph(nodes=nodes, edges=edges), budgets=Budgets(max_parallel=8, timeout_sec=1800))

    # Case 12: Voice TTS-only workflow (pure text-to-speech, no image/video tools)
    if has_tts and not (has_generate or has_style or has_blend or has_upscale or has_video_generate or has_video_style or has_auto_caption):
        print("[Compiler] CASE 12 TRIGGERED: tts (voice text-to-speech)")
        tts_step = tts_steps[0]
        download_step = download_steps[0] if download_steps else None

        nodes: List[Any] = []
        edges: List[Edge] = []

        tool_cfg: WorkflowToolConfig = tts_step.tool or WorkflowToolConfig(
            name="voice.gen.text_to_speech",
            params={},
        )
        tool_params: Dict[str, Any] = dict(tool_cfg.params or {})

        # Bind voice/model/text to this step's UI inputs via placeholders.
        tool_params.setdefault("voice_id", f"${{step.{tts_step.id}.voice_id}}")
        tool_params.setdefault("model_id", f"${{step.{tts_step.id}.model_id}}")
        if tool_cfg.name != "voice.gen.speech_to_speech":
            tool_params.setdefault("text", f"${{step.{tts_step.id}.text}}")

        # Default to a single output item when items not provided.
        if "items" not in tool_params:
            if tool_cfg.name == "voice.gen.speech_to_speech":
                tool_params["items"] = [
                    {
                        "input_uri": "${iter.asset_uri}",
                        "output_uri": f"static://processed/${{run.id}}/{tts_step.id}/${{iter.media_id}}/converted.mp3",
                    }
                ]
            else:
                tool_params["items"] = [
                    {
                        "output_uri": f"static://processed/${{run.id}}/{tts_step.id}/${{uuid()}}/tts.mp3",
                    }
                ]

        if tool_cfg.name == "voice.gen.speech_to_speech":
            for it in tool_params.get("items", []):
                if "input_uri" not in it:
                    it["input_uri"] = "${iter.asset_uri}"

        # Clean up any explicit None values.
        tool_params["items"] = [
            {k: v for k, v in dict(it).items() if v is not None}
            for it in (tool_params.get("items") or [])
            if it
        ]

        tool_node_id = f"node.{tts_step.id}.tts"
        tts_node = ToolNode(
            id=tool_node_id,
            tool=tool_cfg.name or "voice.gen.text_to_speech",
            params=tool_params,
        )
        tts_node.metadata = {"ui_step_id": tts_step.id}
        nodes.append(tts_node)

        gather_id = f"gather.{tts_step.id}"
        gather = GatherNode(id=gather_id, inputs=[tool_node_id], reduce="concat")
        nodes.append(gather)
        edges.append(Edge(from_=tool_node_id, to=gather_id))

        export_id = f"export.{tts_step.id}.auto"
        export = ExportNode(
            id=export_id,
            params={
                "artifacts": f"${{select.artifacts(from='{tool_node_id}')}}",
                "to_step_id": tts_step.id,
            },
        )
        export.metadata = {"ui_step_id": tts_step.id, "auto_generated": True}
        nodes.append(export)
        edges.append(Edge(from_=gather_id, to=export_id))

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
            edges.append(Edge(from_=export_id, to=export_dl_id))

        return PlanV2(graph=Graph(nodes=nodes, edges=edges), budgets=Budgets(max_parallel=8, timeout_sec=1800))

    # Fallback: unsupported spec
    raise ValueError(
        "Unsupported WorkflowSpec pattern for this compiler; "
        "no matching case for the combination of step kinds in this workflow"
    )
