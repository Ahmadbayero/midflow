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
from ai.utils.tts_provider import get_default_tts_model_id


def build_case_7d_generate_blend_video_style(
    *,
    generate_step: WorkflowStepSpec,
    blend_step: WorkflowStepSpec,
    video_step: WorkflowStepSpec,
    download_step: Optional[WorkflowStepSpec],
    auto_step: Optional[WorkflowStepSpec],
    dataset_key: str,
) -> PlanV2:
    """Build PlanV2 for generate + blend + video_style workflows (Case 7d).

    Pattern:
      - generate_step (kind="generate")
      - blend_step    (kind="blend")
      - video_step    (kind="video_style")
      - download_step (kind="download", optional)
      - auto_step     (kind="auto_caption", optional)
    """

    nodes: List[Any] = []
    edges: List[Edge] = []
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

    # --- Blend node (composite selected images) ---
    blend_cfg: WorkflowToolConfig = blend_step.tool or WorkflowToolConfig(
        name="image.gen.blend_images_batch",
        params={},
    )
    blend_params: Dict[str, Any] = dict(blend_cfg.params or {})
    blend_params.setdefault("provider_id", "replicate")
    blend_params.setdefault("model_id", "google/nano-banana-pro")
    blend_params.setdefault("prompt", "${run.intent}")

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

    # --- Video style node (image-to-video over blended images) ---
    scatter_v = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
    nodes.append(scatter_v)

    video_cfg: WorkflowToolConfig = video_step.tool or WorkflowToolConfig(
        name="video.gen.image_to_video_batch",
        params={},
    )
    video_params: Dict[str, Any] = dict(video_cfg.params or {})
    video_params.setdefault("provider_id", f"${{step.{video_step.id}.provider_id}}")
    video_params.setdefault("model_id", f"${{step.{video_step.id}.model_id}}")
    if video_cfg.name != "video.gen.video_lipsync_batch":
        video_params.setdefault("prompt", f"${{step.{video_step.id}.prompt}}")

    video_items: List[Dict[str, Any]] = []

    if video_cfg.name == "video.gen.video_lipsync_batch":
        if "items" not in video_params:
            output_uri = f"static://processed/${{run.id}}/{video_step.id}/${{iter.media_id}}/lipsync.mp4"
            item_v: Dict[str, Any] = {
                "output_uri": output_uri,
                "video_uri": "${iter.asset_uri}",
                "audio_uri": f"${{step.{video_step.id}.audio_uri}}",
            }
            video_params["items"] = [item_v]

        for it in video_params.get("items", []) or []:
            cleaned = {k: v for k, v in dict(it).items() if v is not None}
            if "video_uri" not in cleaned:
                cleaned["video_uri"] = "${iter.asset_uri}"
            if "audio_uri" not in cleaned:
                cleaned["audio_uri"] = f"${{step.{video_step.id}.audio_uri}}"
            video_items.append(cleaned)

    elif video_cfg.name == "video.gen.video_to_video_kling_motion":
        if "items" not in video_params:
            output_uri = f"static://processed/${{run.id}}/{video_step.id}/${{iter.media_id}}/motion.mp4"
            item_v: Dict[str, Any] = {
                "output_uri": output_uri,
                "image_uri": "${iter.asset_uri}",
                "video_uri": f"${{step.{video_step.id}.video_uri}}",
            }
            video_params["items"] = [item_v]

        for it in video_params.get("items", []) or []:
            cleaned = {k: v for k, v in dict(it).items() if v is not None}
            if "image_uri" not in cleaned:
                cleaned["image_uri"] = "${iter.asset_uri}"
            if "video_uri" not in cleaned:
                cleaned["video_uri"] = f"${{step.{video_step.id}.video_uri}}"
            video_items.append(cleaned)

    else:
        if "items" not in video_params:
            output_uri = f"static://processed/${{run.id}}/{video_step.id}/${{iter.media_id}}/generated.mp4"
            item_v: Dict[str, Any] = {
                "output_uri": output_uri,
                "init_image_uri": "${iter.asset_uri}",
            }
            video_params["items"] = [item_v]

        for it in video_params.get("items", []) or []:
            cleaned = {k: v for k, v in dict(it).items() if v is not None}
            if cleaned:
                video_items.append(cleaned)

    video_params["items"] = video_items

    video_node_id = f"node.{video_step.id}.i2v"
    v2v = ToolNode(
        id=video_node_id,
        tool=video_cfg.name or "video.gen.image_to_video_batch",
        params=video_params,
    )
    v2v.metadata = {"ui_step_id": video_step.id}
    nodes.append(v2v)
    edges.append(Edge(from_="scatter", to=video_node_id))

    gather_video_id = f"gather.{video_step.id}"
    gather_video = GatherNode(id=gather_video_id, inputs=[video_node_id], reduce="concat")
    nodes.append(gather_video)
    edges.append(Edge(from_=video_node_id, to=gather_video_id))

    export_video_id = f"export.{video_step.id}.auto"
    export_video = ExportNode(
        id=export_video_id,
        params={
            "artifacts": f"${{select.artifacts(from='{video_node_id}')}}",
            "to_step_id": video_step.id,
        },
    )
    export_video.metadata = {"ui_step_id": video_step.id, "auto_generated": True}
    nodes.append(export_video)
    edges.append(Edge(from_=gather_video_id, to=export_video_id))

    if auto_step is not None:
        auto_node_id, auto_export_id = _build_auto_caption_subgraph_wrapper(
            auto_step,
            nodes,
            edges,
            dataset_key,
        )

    # Route blend, video, and optional auto-caption outputs to download if present
    if download_step is not None:
        export_dl_blend_id = f"export.{download_step.id}.blend"
        export_dl_blend = ExportNode(
            id=export_dl_blend_id,
            params={
                "artifacts": f"${{select.artifacts(from='{blend_node_id}')}}",
                "to_step_id": download_step.id,
            },
        )
        export_dl_blend.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
        nodes.append(export_dl_blend)
        edges.append(Edge(from_=export_blend_id, to=export_dl_blend_id))

        export_dl_video_id = f"export.{download_step.id}.i2v"
        export_dl_video = ExportNode(
            id=export_dl_video_id,
            params={
                "artifacts": f"${{select.artifacts(from='{video_node_id}')}}",
                "to_step_id": download_step.id,
            },
        )
        export_dl_video.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
        nodes.append(export_dl_video)
        edges.append(Edge(from_=export_video_id, to=export_dl_video_id))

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


def build_case_7c_generate_blend_video_generate(
    *,
    generate_step: WorkflowStepSpec,
    blend_step: WorkflowStepSpec,
    video_step: WorkflowStepSpec,
    download_step: Optional[WorkflowStepSpec],
    auto_step: Optional[WorkflowStepSpec],
    dataset_key: str,
) -> PlanV2:
    """Build PlanV2 for generate + blend + video_generate workflows (Case 7c).

    Mirrors the inline implementation that wires:
      - generate (t2i, no scatter)
      - blend   (image.gen.blend_images_batch)
      - video   (video.gen.image_to_video_batch over dataset.assets)
    """

    nodes: List[Any] = []
    edges: List[Edge] = []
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

    # --- Blend node (composite selected images) ---
    blend_cfg: WorkflowToolConfig = blend_step.tool or WorkflowToolConfig(
        name="image.gen.blend_images_batch",
        params={},
    )
    blend_params: Dict[str, Any] = dict(blend_cfg.params or {})
    blend_params.setdefault("provider_id", "replicate")
    blend_params.setdefault("model_id", "google/nano-banana-pro")
    blend_params.setdefault("prompt", "${run.intent}")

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

    # --- Video generate node (image-to-video over blended images) ---
    scatter_v = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
    nodes.append(scatter_v)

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

    # Route blend and video outputs to download if present
    if download_step is not None:
        export_dl_blend_id = f"export.{download_step.id}.blend"
        export_dl_blend = ExportNode(
            id=export_dl_blend_id,
            params={
                "artifacts": f"${{select.artifacts(from='{blend_node_id}')}}",
                "to_step_id": download_step.id,
            },
        )
        export_dl_blend.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
        nodes.append(export_dl_blend)
        edges.append(Edge(from_=export_blend_id, to=export_dl_blend_id))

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

    if auto_step is not None:
        auto_node_id, auto_export_id = _build_auto_caption_subgraph_wrapper(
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


def build_case_11a_generate_video_style_explainer(
    *,
    generate_step: WorkflowStepSpec,
    video_style_step: WorkflowStepSpec,
    tts_step: Optional[WorkflowStepSpec],
    download_step: Optional[WorkflowStepSpec],
    auto_step: Optional[WorkflowStepSpec],
    dataset_key: str,
) -> PlanV2:
    """Build PlanV2 for generate + video_style explainer workflows (Case 11a).

    Pattern:
      - generate_step   (kind="generate")
      - video_style_step(kind="video_style")
      - tts_step        (kind="tts", optional)
      - download_step   (kind="download", optional)
      - auto_step       (kind="auto_caption", optional)
    """

    nodes: List[Any] = []
    edges: List[Edge] = []
    auto_node_id: Optional[str] = None
    auto_export_id: Optional[str] = None

    # --- Generate node (text-to-image, sequential for storyboard scenes) ---
    gen_cfg: WorkflowToolConfig = generate_step.tool or WorkflowToolConfig(
        name="image.gen.text_to_image_sequential",
        params={},
    )
    gen_params: Dict[str, Any] = dict(gen_cfg.params or {})
    gen_params.setdefault("provider_id", "replicate")
    gen_params.setdefault("model_id", "bytedance/seedream-4")
    gen_params.setdefault("prompt", "${run.intent}")
    if "items" not in gen_params:
        gen_params["items"] = [
            {"output_uri": f"static://processed/${{run.id}}/{generate_step.id}/${{uuid()}}/generated.png"}
        ]
    gen_params["items"] = [
        {k: v for k, v in dict(it).items() if v is not None}
        for it in (gen_params.get("items") or [])
        if it
    ]

    gen_node_id = f"node.{generate_step.id}.t2i"
    gen_node = ToolNode(
        id=gen_node_id,
        tool=gen_cfg.name or "image.gen.text_to_image_sequential",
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

    # --- TTS node (if present) ---
    last_node_before_video = export_gen_id
    if tts_step is not None:
        tts_cfg: WorkflowToolConfig = tts_step.tool or WorkflowToolConfig(
            name="voice.gen.text_to_speech",
            params={},
        )
        tts_params: Dict[str, Any] = dict(tts_cfg.params or {})
        tts_params.setdefault("voice_id", "")
        tts_params.setdefault("model_id", get_default_tts_model_id())
        tts_params.setdefault("text", f"${{step.{tts_step.id}.text}}")
        tts_params.setdefault("prompt", f"${{step.{tts_step.id}.prompt}}")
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
        last_node_before_video = export_tts_id

    # --- Video style (image-to-video) node ---
    # Uses scatter over dataset.assets which frontend populates with generated images
    scatter = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
    nodes.append(scatter)

    video_cfg: WorkflowToolConfig = video_style_step.tool or WorkflowToolConfig(
        name="video.gen.image_to_video_batch",
        params={},
    )
    video_params: Dict[str, Any] = dict(video_cfg.params or {})
    video_params.setdefault("provider_id", "replicate")
    video_params.setdefault("model_id", "wan-video/wan-2.6-i2v")
    video_params.setdefault("prompt", "${run.intent}")

    video_items: List[Dict[str, Any]] = []

    if video_cfg.name == "video.gen.video_lipsync_batch":
        if "items" not in video_params:
            output_uri = f"static://processed/${{run.id}}/{video_style_step.id}/${{iter.media_id}}/lipsync.mp4"
            item_vs: Dict[str, Any] = {
                "output_uri": output_uri,
                "video_uri": "${iter.asset_uri}",
                "audio_uri": f"${{step.{video_style_step.id}.audio_uri}}",
            }
            video_params["items"] = [item_vs]

        for it in video_params.get("items", []) or []:
            cleaned = {k: v for k, v in dict(it).items() if v is not None}
            if "video_uri" not in cleaned:
                cleaned["video_uri"] = "${iter.asset_uri}"
            if "audio_uri" not in cleaned:
                cleaned["audio_uri"] = f"${{step.{video_style_step.id}.audio_uri}}"
            video_items.append(cleaned)

    elif video_cfg.name == "video.gen.video_to_video_kling_motion":
        if "items" not in video_params:
            output_uri = f"static://processed/${{run.id}}/{video_style_step.id}/${{iter.media_id}}/motion.mp4"
            item_vs: Dict[str, Any] = {
                "output_uri": output_uri,
                "image_uri": "${iter.asset_uri}",
                "video_uri": f"${{step.{video_style_step.id}.video_uri}}",
            }
            video_params["items"] = [item_vs]

        for it in video_params.get("items", []) or []:
            cleaned = {k: v for k, v in dict(it).items() if v is not None}
            if "image_uri" not in cleaned:
                cleaned["image_uri"] = "${iter.asset_uri}"
            if "video_uri" not in cleaned:
                cleaned["video_uri"] = f"${{step.{video_style_step.id}.video_uri}}"
            video_items.append(cleaned)

    else:
        if "items" not in video_params:
            output_uri = f"static://processed/${{run.id}}/{video_style_step.id}/${{iter.media_id}}/generated.mp4"
            item_vs: Dict[str, Any] = {
                "output_uri": output_uri,
                "init_image_uri": "${iter.asset_uri}",
            }
            video_params["items"] = [item_vs]

        for it in video_params.get("items", []) or []:
            cleaned = {k: v for k, v in dict(it).items() if v is not None}
            if cleaned:
                video_items.append(cleaned)

    video_params["items"] = video_items

    video_node_id = f"node.{video_style_step.id}.i2v"
    v2v = ToolNode(
        id=video_node_id,
        tool=video_cfg.name or "video.gen.image_to_video_batch",
        params=video_params,
    )
    v2v.metadata = {"ui_step_id": video_style_step.id}
    nodes.append(v2v)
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

    if download_step is not None:
        export_dl = ExportNode(
            id=f"export.{download_step.id}.auto",
            params={
                "artifacts": f"${{select.artifacts(from='{video_node_id}')}}",
                "to_step_id": download_step.id,
            },
        )
        export_dl.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
        nodes.append(export_dl)
        edges.append(Edge(from_=export_video_id, to=f"export.{download_step.id}.auto"))

    if auto_step is not None:
        auto_node_id, auto_export_id = _build_auto_caption_subgraph_wrapper(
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


def build_case_11b_style_video_style(
    *,
    style_step: WorkflowStepSpec,
    video_style_step: WorkflowStepSpec,
    upload_step: Optional[WorkflowStepSpec],
    download_step: Optional[WorkflowStepSpec],
    dataset_key: str,
) -> PlanV2:
    """Build PlanV2 for style + video_style workflows (Case 11b).

    Pattern:
      - style_step       (kind="style")
      - video_style_step (kind="video_style")
      - upload_step      (kind="upload", optional)
      - download_step    (kind="download", optional)
    """

    nodes: List[Any] = []
    edges: List[Edge] = []

    # Shared scatter over dataset.assets
    scatter = ScatterNode(id="scatter", over=dataset_key, batch=16, concurrency=4)
    nodes.append(scatter)

    # --- Style (image-to-image) subgraph ---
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
        # No scatter edge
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

    # --- Video style (image-to-video) subgraph ---
    video_tool_cfg: WorkflowToolConfig = video_style_step.tool or WorkflowToolConfig(
        name="video.gen.image_to_video_batch",
        params={},
    )
    video_params: Dict[str, Any] = dict(video_tool_cfg.params or {})
    video_params.setdefault("provider_id", "replicate")
    video_params.setdefault("model_id", "wan-video/wan-2.6-i2v")
    video_params.setdefault("prompt", "${run.intent}")

    video_items: List[Dict[str, Any]] = []

    if video_tool_cfg.name == "video.gen.video_lipsync_batch":
        if "items" not in video_params:
            output_uri = f"static://processed/${{run.id}}/{video_style_step.id}/${{iter.media_id}}/lipsync.mp4"
            item_vs: Dict[str, Any] = {
                "output_uri": output_uri,
                "video_uri": "${iter.asset_uri}",
                "audio_uri": f"${{step.{video_style_step.id}.audio_uri}}",
            }
            video_params["items"] = [item_vs]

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
            item_vs: Dict[str, Any] = {
                "output_uri": output_uri,
                "image_uri": "${iter.asset_uri}",
                "video_uri": f"${{step.{video_style_step.id}.video_uri}}",
            }
            video_params["items"] = [item_vs]

        for it in video_params.get("items", []) or []:
            cleaned = {k: v for k, v in dict(it).items() if v is not None}
            if "image_uri" not in cleaned:
                cleaned["image_uri"] = "${iter.asset_uri}"
            if "video_uri" not in cleaned:
                cleaned["video_uri"] = f"${{step.{video_style_step.id}.video_uri}}"
            video_items.append(cleaned)

    else:
        if "items" not in video_params:
            output_uri = f"static://processed/${{run.id}}/{video_style_step.id}/${{iter.media_id}}/generated.mp4"
            item_vs: Dict[str, Any] = {
                "output_uri": output_uri,
                "init_image_uri": "${iter.asset_uri}",
            }
            video_params["items"] = [item_vs]

        for it in video_params.get("items", []) or []:
            cleaned = {k: v for k, v in dict(it).items() if v is not None}
            if cleaned:
                video_items.append(cleaned)

    video_params["items"] = video_items

    video_node_id = f"node.{video_style_step.id}.i2v"
    v2v = ToolNode(
        id=video_node_id,
        tool=video_tool_cfg.name or "video.gen.image_to_video_batch",
        params=video_params,
    )
    v2v.metadata = {"ui_step_id": video_style_step.id}
    nodes.append(v2v)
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

    if download_step is not None:
        export_dl = ExportNode(
            id=f"export.{download_step.id}.auto",
            params={
                "artifacts": f"${{select.artifacts(from='{video_node_id}')}}",
                "to_step_id": download_step.id,
            },
        )
        export_dl.metadata = {"ui_step_id": download_step.id, "auto_generated": True}
        nodes.append(export_dl)
        edges.append(Edge(from_=export_video_id, to=f"export.{download_step.id}.auto"))

    return PlanV2(graph=Graph(nodes=nodes, edges=edges), budgets=Budgets(max_parallel=8, timeout_sec=1800))


def _build_auto_caption_subgraph_wrapper(
    auto_step: WorkflowStepSpec,
    nodes: List[Any],
    edges: List[Edge],
    dataset_key: str,
) -> tuple[Optional[str], Optional[str]]:
    """Lightweight wrapper so compiler_video_cases can reuse the compiler's
    auto-caption subgraph logic without importing private internals.

    This is intentionally duplicated from workflow_spec_compiler._build_auto_caption_subgraph
    to keep cross-module coupling minimal for now.
    """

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
