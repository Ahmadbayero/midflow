from __future__ import annotations

from typing import Dict, List

from shared.models.toolspec import (
    ToolSpec,
    ToolAdapterSpec,
    ToolOutputSpec,
    ToolCreditSpec,
    string_param,
    boolean_param,
    array_param,
    object_param,
)


class ToolRegistry:
    """In-memory registry of ToolSpec objects discoverable by the planner, MCP, and orchestrator."""

    def __init__(self) -> None:
        self._specs: Dict[str, ToolSpec] = {}

    def register(self, spec: ToolSpec) -> None:
        self._specs[spec.name] = spec

    def get(self, name: str) -> ToolSpec | None:
        return self._specs.get(name)

    def list(self) -> List[ToolSpec]:
        return list(self._specs.values())


_registry = ToolRegistry()


def get_registry() -> ToolRegistry:
    return _registry


# ---------------------------------------------------------------------------
# Default tool specifications for existing vision tools
# ---------------------------------------------------------------------------

def _register_default_tools() -> None:
    # vision.apply_cutout
    _registry.register(
        ToolSpec(
            name="vision.apply_cutout",
            title="Apply Cutout (Rects)",
            description="Apply a cutout to an image using rectangle selections. Optionally keep the selection (remove background).",
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "image_uri": string_param("URI to the input image. static://, /static/, http(s) supported"),
                    "selections": array_param(
                        "Array of rectangle selections {x,y,width,height}",
                        items=object_param(
                            "Rectangle",
                            properties={
                                "x": {"type": "integer"},
                                "y": {"type": "integer"},
                                "width": {"type": "integer"},
                                "height": {"type": "integer"},
                            },
                            required_keys=["x", "y", "width", "height"],
                        ),
                        required=True,
                    ),
                    "output_uri": string_param("Output URI (static:// preferred)"),
                    "keep_selection": boolean_param("If true, keep selected area and remove background", default=False),
                },
                "required": ["image_uri", "selections", "output_uri"],
            },
            outputs=[ToolOutputSpec(type="image/png", description="The cutout image")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.apply_cutout",
                param_mapping={
                    "image_uri": "image_path",
                    "output_uri": "output_path",
                },
                uri_params=["image_uri", "output_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=False,
            tags=["cutout", "rectangles"],
            allow_in_planner=False,
            credits=ToolCreditSpec(per_call=0, per_artifact=1),
        )
    )

    # image.gen.inpaint_batch (Replicate-backed inpaint editing)
    _registry.register(
        ToolSpec(
            name="image.gen.inpaint_batch",
            title="Image Generation: Inpaint (Batch)",
            description="Provider-agnostic inpainting over a batch of images using Replicate models.",
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "provider_id": string_param("Provider id (e.g., replicate)", required=True),
                    "model_id": string_param("Model id on provider (e.g., bytedance/seededit-3.0)", required=True),
                    "prompt": string_param("Optional text instruction/prompt"),
                    "options": object_param("Model-specific options", properties={}),
                    "items": array_param(
                        "Items to process",
                        items=object_param(
                            "Batch item",
                            properties={
                                "image_uri": {"type": "string"},
                                "mask_uris": {"type": "array", "items": {"type": "string"}},
                                "output_uri": {"type": "string"},
                            },
                            required_keys=["image_uri", "output_uri"],
                        ),
                        required=True,
                    ),
                },
                "required": ["provider_id", "model_id", "items"],
            },
            outputs=[ToolOutputSpec(type="image/png", description="One artifact per item")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.image_gen_inpaint_batch",
                param_mapping={},  # items forwarded as-is; server will normalize URIs
                uri_params=["items[].image_uri", "items[].mask_uris[]", "items[].output_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=True,
            tags=["image-gen", "inpaint", "replicate"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=2),
        )
    )



    # image.gen.text_to_image_batch (Replicate-backed txt2img)
    _registry.register(
        ToolSpec(
            name="image.gen.text_to_image_batch",
            title="Image Generation: Text-to-Image (Batch)",
            description="Generate images from text prompts using Replicate models. One output per prompt.",
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "provider_id": string_param("Provider id (e.g., replicate)", required=True),
                    "model_id": string_param("Model id on provider (e.g., bytedance/seedream-4)", required=True),
                    "prompts": array_param("Text prompts (one per image)", items={"type": "string"}, required=True),
                    "options": object_param("Model-specific options", properties={}),
                    "output_uris": array_param("Output URIs (static:// preferred), one per prompt", items={"type": "string"}, required=True),
                },
                "required": ["provider_id", "model_id", "prompts", "output_uris"],
            },
            outputs=[ToolOutputSpec(type="image/png", description="One artifact per prompt")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.image_gen_text_to_image_batch",
                param_mapping={},
                uri_params=["output_uris[]"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=True,
            tags=["image-gen", "txt2img", "replicate"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=2),
        )
    )

    # image.gen.text_to_image_sequential (Replicate-backed txt2img with sequential conditioning)
    _registry.register(
        ToolSpec(
            name="image.gen.text_to_image_sequential",
            title="Image Generation: Text-to-Image (Sequential)",
            description="Generate a sequence of images where each subsequent image optionally conditions on the previous output.",
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "provider_id": string_param("Provider id (e.g., replicate)", required=True),
                    "model_id": string_param("Model id on provider (e.g., bytedance/seedream-4)", required=True),
                    "prompts": array_param("Text prompts in order (one per image)", items={"type": "string"}, required=True),
                    "options": object_param("Model-specific options", properties={}),
                    "output_uris": array_param("Output URIs (static:// preferred), one per prompt", items={"type": "string"}, required=True),
                },
                "required": ["provider_id", "model_id", "prompts", "output_uris"],
            },
            outputs=[ToolOutputSpec(type="image/png", description="One artifact per prompt (in sequence)")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.image_gen_text_to_image_sequential",
                param_mapping={},
                uri_params=["output_uris[]"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=False,
            tags=["image-gen", "txt2img", "sequential", "replicate"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=2),
        )
    )

    # image.gen.upscale_batch (Replicate-backed super-resolution)
    _registry.register(
        ToolSpec(
            name="image.gen.upscale_batch",
            title="Image Generation: Upscale (Batch)",
            description="Provider-agnostic image upscaling over a batch of images using Replicate models (e.g., Real-ESRGAN).",
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "provider_id": string_param("Provider id (e.g., replicate)", required=True),
                    "model_id": string_param("Model id on provider (e.g., nightmareai/real-esrgan)", required=True),
                    "options": object_param("Model-specific options (e.g., scale, face_enhance)", properties={}),
                    "items": array_param(
                        "Items to process",
                        items=object_param(
                            "Batch item",
                            properties={
                                "image_uri": {"type": "string"},
                                "output_uri": {"type": "string"},
                            },
                            required_keys=["image_uri", "output_uri"],
                        ),
                        required=True,
                    ),
                },
                "required": ["provider_id", "model_id", "items"],
            },
            outputs=[ToolOutputSpec(type="image/png", description="One artifact per item")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.image_gen_upscale_batch",
                param_mapping={},
                uri_params=["items[].image_uri", "items[].output_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=True,
            tags=["image-gen", "upscale", "replicate"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=2),
        )
    )

    # vision.apply_cutouts_with_masks
    _registry.register(
        ToolSpec(
            name="vision.apply_cutouts_with_masks",
            title="Apply Cutout (Masks)",
            description="Apply a cutout to an image using one or more binary masks. Optionally keep the selection (remove background).",
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "image_uri": string_param("URI to the input image"),
                    "mask_uris": array_param("URIs of binary mask images", items={"type": "string"}, required=True),
                    "output_uri": string_param("Output URI (static:// preferred)"),
                    "keep_selection": boolean_param("If true, keep masked area and remove background", default=False),
                },
                "required": ["image_uri", "mask_uris", "output_uri"],
            },
            outputs=[ToolOutputSpec(type="image/png", description="The cutout image")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.apply_cutouts_with_masks",
                param_mapping={
                    "image_uri": "image_path",
                    "mask_uris": "mask_paths",
                    "output_uri": "output_path",
                },
                uri_params=["image_uri", "mask_uris[]", "output_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=False,
            tags=["cutout", "masks"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=1),
        )
    )

    # vision.apply_cutouts_with_masks_batch
    _registry.register(
        ToolSpec(
            name="vision.apply_cutouts_with_masks_batch",
            title="Apply Cutout Batch (Masks)",
            description="Batch variant of 'apply_cutouts_with_masks'.",
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "items": array_param(
                        "List of items to process",
                        items=object_param(
                            "Batch item",
                            properties={
                                "image_uri": {"type": "string"},
                                "mask_uris": {"type": "array", "items": {"type": "string"}},
                                "output_uri": {"type": "string"},
                            },
                            required_keys=["image_uri", "output_uri"],
                        ),
                        required=True,
                    ),
                    "keep_selection": boolean_param("If true, keep masked area and remove background", default=False),
                },
                "required": ["items"],
            },
            outputs=[ToolOutputSpec(type="image/png", description="One artifact per item")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.apply_cutouts_with_masks_batch",
                param_mapping={},  # items forwarded as-is after URI normalization
                uri_params=["items[].image_uri", "items[].mask_uris[]", "items[].output_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=True,
            tags=["cutout", "masks", "batch"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=1),
        )
    )

    # vision.manual_segment
    _registry.register(
        ToolSpec(
            name="vision.manual_segment",
            title="Manual Segment (SAM2)",
            description="Run SAM2 segmentation with box/points to produce a mask and selection metadata.",
            kind="analysis",
            params_schema={
                "type": "object",
                "properties": {
                    "filename": string_param("Image filename relative to /static/uploads or /static/temp"),
                    "box": {"type": "array", "items": {"type": "integer"}, "minItems": 4, "maxItems": 4},
                    "points": {"type": "array", "items": {"type": "array", "items": {"type": "integer"}, "minItems": 2, "maxItems": 2}},
                    "point_labels": {"type": "array", "items": {"type": "integer"}},
                },
                "required": ["filename"],
            },
            outputs=[ToolOutputSpec(type="mask/binary", description="Binary mask for the segmented object")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.manual_segment",
                param_mapping={},
                uri_params=[],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=False,
            tags=["sam2", "segmentation"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=1, per_artifact=0),
        )
    )

    # vision.auto_mask_and_select
    _registry.register(
        ToolSpec(
            name="vision.auto_mask_and_select",
            title="Auto Mask and Select",
            description="Given an exemplar image+mask and a batch of target images, propose masks per target and return JSON suggestions.",
            kind="analysis",
            params_schema={
                "type": "object",
                "properties": {
                    "user_request": string_param("User request in natural language"),
                    "exemplar_image_uri": string_param("Exemplar image URI"),
                    "exemplar_binary_mask_uri": string_param("Exemplar binary mask URI"),
                    "targets": array_param(
                        "Target items",
                        items=object_param(
                            "Target",
                            properties={
                                "media_id": {"type": "string"},
                                "image_uri": {"type": "string"},
                            },
                            required_keys=["media_id", "image_uri"],
                        ),
                        required=True,
                    ),
                    "options": object_param("Additional options", properties={}),
                },
                "required": ["user_request", "exemplar_image_uri", "exemplar_binary_mask_uri", "targets"],
            },
            outputs=[ToolOutputSpec(type="application/json", description="JSON with mask suggestions per target")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.auto_mask_and_select",
                param_mapping={},
                uri_params=["exemplar_image_uri", "exemplar_binary_mask_uri", "targets[].image_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=True,
            tags=["auto-mask", "selection"],
            allow_in_planner=False,
            credits=ToolCreditSpec(per_call=1, per_artifact=0),
        )
    )


# Initialize defaults on import
_register_default_tools()
