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
from ai.utils.tts_provider import is_tts_tool_available


class ToolRegistry:
    """In-memory registry of ToolSpec objects discoverable by the planner, MCP, and orchestrator."""

    def __init__(self) -> None:
        self._specs: Dict[str, ToolSpec] = {}

    def register(self, spec: ToolSpec) -> None:
        self._specs[spec.name] = spec

    def get(self, name: str) -> ToolSpec | None:
        spec = self._specs.get(name)
        if spec is None:
            return None
        if not is_tts_tool_available(name):
            return None
        return spec

    def list(self) -> List[ToolSpec]:
        return [spec for name, spec in self._specs.items() if is_tts_tool_available(name)]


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

    # image.gen.text_to_image_sequential (Replicate-backed text-to-image sequential chaining)
    _registry.register(
        ToolSpec(
            name="image.gen.text_to_image_sequential",
            title="Image Generation: Text-to-Image (Sequential)",
            description="Sequential text-to-image where later items can depend on earlier outputs via init_from_prev or init_from_index.",
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "provider_id": string_param("Provider id (e.g., replicate)", required=True),
                    "model_id": string_param("Model id on provider (e.g., bytedance/seedream-4)", required=True),
                    "prompt": string_param("Global text prompt for all items (or use per-item prompt)"),
                    "options": object_param("Model-specific options", properties={}),
                    "items": array_param(
                        "Items to generate sequentially",
                        items=object_param(
                            "Sequential item",
                            properties={
                                "output_uri": {"type": "string"},
                                "prompt": {"type": "string"},
                                "init_image_uri": {"type": "string"},
                                "init_from_prev": {"type": "boolean"},
                                "init_from_index": {"type": "integer"},
                            },
                            required_keys=["output_uri"],
                        ),
                        required=True,
                    ),
                },
                "required": ["provider_id", "model_id", "items"],
            },
            outputs=[ToolOutputSpec(type="image/png", description="One artifact per item")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.image_gen_text_to_image_sequential",
                param_mapping={},
                uri_params=["items[].output_uri", "items[].init_image_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id", "run_id"],
            ),
            batchable=True,
            tags=["image-gen", "text-to-image", "sequential", "replicate"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=2),
        )
    )

    # video.gen.video_to_video_kling_motion (Replicate-backed video-to-video motion control)
    _registry.register(
        ToolSpec(
            name="video.gen.video_to_video_kling_motion",
            title="Video Generation: Video-to-Video (Kling Motion Control)",
            description=(
                "Video-to-video generation using Kling v2.6 Motion Control on Replicate. "
                "Takes a driving image, an input video, and a text prompt to produce a new video."
            ),
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "provider_id": string_param(
                        "Provider id (must be 'replicate')",
                        required=True,
                        enum=["replicate"],
                    ),
                    "model_id": string_param(
                        "Model id on provider (fixed to kwaivgi/kling-v2.6-motion-control)",
                        required=True,
                    ),
                    "prompt": string_param("Optional text prompt/instruction"),
                    "options": object_param("Model-specific options", properties={}),
                    "items": array_param(
                        "Items to process",
                        items=object_param(
                            "Batch item",
                            properties={
                                "image_uri": {"type": "string"},
                                "video_uri": {"type": "string"},
                                "output_uri": {"type": "string"},
                                "prompt": {"type": "string"},
                                "options": object_param(
                                    "Per-item options overriding global options",
                                    properties={},
                                ),
                            },
                            required_keys=["image_uri", "video_uri", "output_uri"],
                        ),
                        required=True,
                    ),
                },
                "required": ["provider_id", "model_id", "items"],
            },
            outputs=[
                ToolOutputSpec(
                    type="video/mp4",
                    description="One motion-controlled video artifact per item",
                )
            ],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.video_gen_video_to_video_batch",
                param_mapping={},
                uri_params=["items[].image_uri", "items[].video_uri", "items[].output_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=True,
            tags=["video-gen", "video-to-video", "kling", "replicate"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=8),
        )
    )

    # video.gen.video_lipsync_batch (Replicate-backed video + audio lip sync)
    _registry.register(
        ToolSpec(
            name="video.gen.video_lipsync_batch",
            title="Video Generation: Lip Sync (Batch)",
            description=(
                "Talking-head and lip sync generation over one or more items using Replicate models "
                "such as veed/fabric-1.0 and sync/lipsync-2-pro. Takes either an input image plus audio "
                "or an input video plus audio and produces a new video."
            ),
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "provider_id": string_param(
                        "Provider id (must be 'replicate')",
                        required=True,
                        enum=["replicate"],
                    ),
                    "model_id": string_param(
                        "Model id on provider (supported: veed/fabric-1.0, sync/lipsync-2-pro)",
                        required=True,
                    ),
                    "prompt": string_param("Optional text prompt/instruction"),
                    "options": object_param("Model-specific options", properties={}),
                    "items": array_param(
                        "Items to process",
                        items=object_param(
                            "Batch item",
                            properties={
                                "image_uri": {"type": "string"},
                                "video_uri": {"type": "string"},
                                "audio_uri": {"type": "string"},
                                "output_uri": {"type": "string"},
                                "prompt": {"type": "string"},
                                "options": object_param(
                                    "Per-item options overriding global options",
                                    properties={},
                                ),
                            },
                            required_keys=["audio_uri", "output_uri"],
                        ),
                        required=True,
                    ),
                },
                "required": ["provider_id", "model_id", "items"],
            },
            outputs=[
                ToolOutputSpec(
                    type="video/mp4",
                    description="One lip-synced video artifact per item",
                )
            ],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.video_gen_video_lipsync_batch",
                param_mapping={},
                uri_params=["items[].image_uri", "items[].video_uri", "items[].audio_uri", "items[].output_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=True,
            tags=["video-gen", "video-to-video", "lipsync", "replicate"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=8),
        )
    )

    # video.gen.auto_caption_batch (Replicate-backed video captioning)
    _registry.register(
        ToolSpec(
            name="video.gen.auto_caption_batch",
            title="Video Utility: Auto Caption (Batch)",
            description=(
                "Automatically add captions to one or more videos using Replicate "
                "models such as fictions-ai/autocaption."
            ),
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "provider_id": string_param("Provider id (e.g., replicate)", required=True),
                    "model_id": string_param(
                        "Model id on provider (e.g., fictions-ai/autocaption)",
                        required=True,
                    ),
                    "options": object_param("Model-specific options", properties={}),
                    "items": array_param(
                        "Items to caption",
                        items=object_param(
                            "Batch item",
                            properties={
                                "video_uri": {"type": "string"},
                                "output_uri": {"type": "string"},
                                "options": object_param(
                                    "Per-item options overriding global options",
                                    properties={},
                                ),
                            },
                            required_keys=["video_uri", "output_uri"],
                        ),
                        required=True,
                    ),
                },
                "required": ["provider_id", "model_id", "items"],
            },
            outputs=[
                ToolOutputSpec(
                    type="video/mp4",
                    description="One captioned video artifact per item",
                )
            ],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.video_gen_auto_caption_batch",
                param_mapping={},
                uri_params=["items[].video_uri", "items[].output_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=True,
            tags=["video", "captioning", "replicate"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=0),
        )
    )

    # voice.gen.text_to_speech (ElevenLabs-backed text-to-speech batch generation)
    # Credit pricing is DYNAMIC based on character count:
    #   - 1 app credit = 1000 ElevenLabs characters
    #   - +10 character margin per audio clip
    #   - Minimum 1 credit per call
    # The materializer handles this via _estimate_tts_credits_for_args().
    # Setting per_call=0, per_artifact=0 here so the registry doesn't double-charge.
    _registry.register(
        ToolSpec(
            name="voice.gen.text_to_speech",
            title="Voice Generation: Text-to-Speech (Batch)",
            description=(
                "Generate speech audio from text using TTS voices. "
                "Supports a global text/script or per-item overrides."
            ),
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "voice_id": string_param("TTS voice id to use for synthesis", required=True),
                    "model_id": string_param("TTS model id (e.g., google/gemini-3.1-flash-tts or eleven_multilingual_v2)", required=True),
                    "text": string_param("Global text/script for all items (or use per-item text)", required=False),
                    "prompt": string_param("Optional style instructions to control how the text is spoken (e.g. for google/gemini-3.1-flash-tts)", required=False),
                    "output_format": string_param(
                        "ElevenLabs output_format (e.g., mp3_44100_128). If omitted, backend default is used.",
                        required=False,
                    ),
                    "voice_settings": object_param(
                        "Optional ElevenLabs voice settings (stability, similarity_boost, style, speed, etc.)",
                        properties={},
                    ),
                    "items": array_param(
                        "Items to synthesize",
                        items=object_param(
                            "Batch item",
                            properties={
                                "output_uri": {"type": "string"},
                                "text": {"type": "string"},
                            },
                            required_keys=["output_uri"],
                        ),
                        required=True,
                    ),
                },
                "required": ["voice_id", "model_id", "items"],
            },
            outputs=[ToolOutputSpec(type="audio/mpeg", description="One artifact per item")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.voice_gen_text_to_speech",
                param_mapping={},
                uri_params=["items[].output_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=True,
            tags=["voice-gen", "tts", "elevenlabs"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=0),  # Dynamic pricing in materializer
        )
    )

    # voice.gen.speech_to_speech (ElevenLabs-backed voice changer / speech-to-speech)
    _registry.register(
        ToolSpec(
            name="voice.gen.speech_to_speech",
            title="Voice Generation: Voice Changer (Speech-to-Speech)",
            description=(
                "Change the voice of existing audio or video using ElevenLabs speech-to-speech. "
                "Each item provides an input_uri and an output_uri for the converted audio."
            ),
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "voice_id": string_param("ElevenLabs voice id to use for conversion", required=True),
                    "model_id": string_param(
                        "ElevenLabs speech-to-speech model id (e.g., eleven_multilingual_sts_v2)",
                        required=True,
                    ),
                    "output_format": string_param(
                        "ElevenLabs output_format (e.g., mp3_44100_128). If omitted, backend default is used.",
                        required=False,
                    ),
                    "voice_settings": object_param(
                        "Optional ElevenLabs voice settings (stability, similarity_boost, style, speed, etc.)",
                        properties={},
                    ),
                    "items": array_param(
                        "Items to convert",
                        items=object_param(
                            "Batch item",
                            properties={
                                "input_uri": {"type": "string"},
                                "output_uri": {"type": "string"},
                            },
                            required_keys=["input_uri", "output_uri"],
                        ),
                        required=True,
                    ),
                },
                "required": ["voice_id", "model_id", "items"],
            },
            outputs=[ToolOutputSpec(type="audio/mpeg", description="One converted audio artifact per item")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.voice_gen_speech_to_speech",
                param_mapping={},
                uri_params=["items[].input_uri", "items[].output_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=True,
            tags=["voice-gen", "voice-changer", "elevenlabs"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=0),
        )
    )

    # voice.gen.voice_clone (ElevenLabs-backed voice cloning from an audio sample)
    _registry.register(
        ToolSpec(
            name="voice.gen.voice_clone",
            title="Voice Generation: Voice Clone",
            description="Clone a voice from an input audio sample using ElevenLabs voice cloning API.",
            kind="utility",
            params_schema={
                "type": "object",
                "properties": {
                    "audio_uri": string_param("URI to the input voice sample (static://, /static/, or http(s))", required=True),
                    "name": string_param("Display name for the new voice", required=True),
                    "description": string_param("Optional description for the new voice", required=False),
                    "labels": object_param(
                        "Optional labels/metadata for the voice (mapped to ElevenLabs labels)",
                        properties={},
                    ),
                },
                "required": ["audio_uri", "name"],
            },
            outputs=[ToolOutputSpec(type="application/json", description="Voice metadata including voice_id")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.voice_gen_voice_clone",
                param_mapping={},
                uri_params=["audio_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=False,
            tags=["voice-gen", "voice-clone", "elevenlabs"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=5, per_artifact=0),
        )
    )

    # image.gen.blend_images_batch (Replicate-backed multi-image blend/composition)
    _registry.register(
        ToolSpec(
            name="image.gen.blend_images_batch",
            title="Image Generation: Blend Images (Batch)",
            description="Blend two or more reference images together into a single output using Replicate models that support multi-image conditioning (e.g., Seedream-4, Nano Banana).",
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "provider_id": string_param("Provider id (e.g., replicate)", required=True),
                    "model_id": string_param("Model id on provider (e.g., google/nano-banana)", required=True),
                    "prompt": string_param("Global text prompt for all items (or use per-item prompt)"),
                    "options": object_param("Model-specific options", properties={}),
                    "items": array_param(
                        "Items to generate",
                        items=object_param(
                            "Batch item",
                            properties={
                                "image_uris": {
                                    "type": "array",
                                    "items": {"type": "string"},
                                },
                                "output_uri": {"type": "string"},
                                "prompt": {"type": "string"},
                            },
                            required_keys=["image_uris", "output_uri"],
                        ),
                        required=True,
                    ),
                },
                "required": ["provider_id", "model_id", "items"],
            },
            outputs=[ToolOutputSpec(type="image/png", description="One artifact per item")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.image_gen_blend_images_batch",
                param_mapping={},
                uri_params=["items[].image_uris[]", "items[].output_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=True,
            tags=["image-gen", "edit", "blend", "replicate"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=2),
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



    # image.gen.text_to_image_batch (Replicate-backed text-to-image generation)
    _registry.register(
        ToolSpec(
            name="image.gen.text_to_image_batch",
            title="Image Generation: Text-to-Image (Batch)",
            description="Provider-agnostic text-to-image generation over a batch of prompts using Replicate models (e.g., Seedream, FLUX, Imagen).",
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "provider_id": string_param("Provider id (e.g., replicate)", required=True),
                    "model_id": string_param("Model id on provider (e.g., bytedance/seedream-4)", required=True),
                    "prompt": string_param("Global text prompt for all items (or use per-item prompt)"),
                    "options": object_param("Model-specific options", properties={}),
                    "items": array_param(
                        "Items to generate",
                        items=object_param(
                            "Batch item",
                            properties={
                                "output_uri": {"type": "string"},
                                "prompt": {"type": "string"},
                                "init_image_uri": {"type": "string"},
                            },
                            required_keys=["output_uri"],
                        ),
                        required=True,
                    ),
                },
                "required": ["provider_id", "model_id", "items"],
            },
            outputs=[ToolOutputSpec(type="image/png", description="One artifact per item")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.image_gen_text_to_image_batch",
                param_mapping={},
                uri_params=["items[].output_uri", "items[].init_image_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id", "run_id"],
            ),
            batchable=True,
            tags=["image-gen", "text-to-image", "replicate"],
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


    # video.gen.text_to_video_batch (Replicate-backed text-to-video generation)
    _registry.register(
        ToolSpec(
            name="video.gen.text_to_video_batch",
            title="Video Generation: Text-to-Video (Batch)",
            description="Provider-agnostic text-to-video generation over a batch of prompts using Replicate models.",
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "provider_id": string_param("Provider id (e.g., replicate)", required=True),
                    "model_id": string_param("Model id on provider (e.g., google/veo-3.1-fast)", required=True),
                    "prompt": string_param("Global text prompt for all items (or use per-item prompt)"),
                    "options": object_param("Model-specific options", properties={}),
                    "items": array_param(
                        "Items to generate",
                        items=object_param(
                            "Batch item",
                            properties={
                                "output_uri": {"type": "string"},
                                "prompt": {"type": "string"},
                            },
                            required_keys=["output_uri"],
                        ),
                        required=True,
                    ),
                },
                "required": ["provider_id", "model_id", "items"],
            },
            outputs=[ToolOutputSpec(type="video/mp4", description="One artifact per item")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.video_gen_text_to_video_batch",
                param_mapping={},
                uri_params=["items[].output_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=True,
            tags=["video-gen", "text-to-video", "replicate"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=2),
        )
    )

    # video.gen.image_to_video_batch (Replicate-backed image-to-video generation)
    _registry.register(
        ToolSpec(
            name="video.gen.image_to_video_batch",
            title="Video Generation: Image-to-Video (Batch)",
            description="Image-conditioned video generation over a batch of items using Replicate models.",
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "provider_id": string_param("Provider id (e.g., replicate)", required=True),
                    "model_id": string_param("Model id on provider (e.g., wan-video/wan-2.6-i2v)", required=True),
                    "prompt": string_param("Optional text prompt/instruction"),
                    "options": object_param("Model-specific options", properties={}),
                    "items": array_param(
                        "Items to generate",
                        items=object_param(
                            "Batch item",
                            properties={
                                "init_image_uri": {"type": "string"},
                                "end_image_uri": {"type": "string"},
                                "output_uri": {"type": "string"},
                                "ref_image_uris": {"type": "array", "items": {"type": "string"}},
                                "reference_video_uri": {"type": "string"},
                                "prompt": {"type": "string"},
                            },
                            required_keys=["output_uri"],
                        ),
                        required=True,
                    ),
                },
                "required": ["provider_id", "model_id", "items"],
            },
            outputs=[ToolOutputSpec(type="video/mp4", description="One artifact per item")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.video_gen_image_to_video_batch",
                param_mapping={},
                uri_params=[
                    "items[].init_image_uri",
                    "items[].end_image_uri",
                    "items[].output_uri",
                    "items[].ref_image_uris[]",
                    "items[].reference_video_uri",
                ],
                passthrough_params=["owner_id", "workflow_id", "step_id"],
            ),
            batchable=True,
            tags=["video-gen", "image-to-video", "replicate"],
            allow_in_planner=True,
            credits=ToolCreditSpec(per_call=0, per_artifact=2),
        )
    )

    # video.gen.image_to_video_sequential (Replicate-backed image-to-video sequential chaining)
    _registry.register(
        ToolSpec(
            name="video.gen.image_to_video_sequential",
            title="Video Generation: Image-to-Video (Sequential)",
            description=(
                "Sequential image-to-video where later clips can depend on earlier outputs "
                "via init_from_prev or init_from_index. Outputs one short clip per item."
            ),
            kind="edit",
            params_schema={
                "type": "object",
                "properties": {
                    "provider_id": string_param("Provider id (e.g., replicate)", required=True),
                    "model_id": string_param("Model id on provider (e.g., wan-video/wan-2.6-i2v)", required=True),
                    "prompt": string_param("Global text prompt for all items (or use per-item prompt)"),
                    "options": object_param("Model-specific options", properties={}),
                    "items": array_param(
                        "Items to generate sequentially",
                        items=object_param(
                            "Sequential video item",
                            properties={
                                "output_uri": {"type": "string"},
                                "prompt": {"type": "string"},
                                "init_image_uri": {"type": "string"},
                                "init_from_prev": {"type": "boolean"},
                                "init_from_index": {"type": "integer"},
                                "text_only": {"type": "boolean"},
                            },
                            required_keys=["output_uri"],
                        ),
                        required=True,
                    ),
                },
                "required": ["provider_id", "model_id", "items"],
            },
            outputs=[ToolOutputSpec(type="video/mp4", description="One artifact per item")],
            adapter=ToolAdapterSpec(
                kind="celery",
                celery_task="tasks.video_gen_image_to_video_sequential",
                param_mapping={},
                uri_params=["items[].output_uri", "items[].init_image_uri"],
                passthrough_params=["owner_id", "workflow_id", "step_id", "run_id"],
            ),
            batchable=True,
            tags=["video-gen", "image-to-video", "sequential", "replicate"],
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
            description="Batch variant of 'apply_cutouts_with_masks'. Crops outputs to selection bbox and can produce separate outputs per mask.",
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
                    "crop_to_selection": boolean_param("If true, crop output to selection bounding box", default=True),
                    "separate_outputs": boolean_param("If true, each mask produces a separate output image", default=True),
                },
                "required": ["items"],
            },
            outputs=[ToolOutputSpec(type="image/png", description="One artifact per selection (may be more than input items if separate_outputs=True)")],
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
