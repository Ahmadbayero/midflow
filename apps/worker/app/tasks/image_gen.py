from __future__ import annotations

from typing import Any, Dict, List, Optional
import os
import logging

from app.celery_app import celery_app

logger = logging.getLogger(__name__)


def _to_abs(path: str) -> str:
    """Convert /static/... or static/... into absolute path under STATIC_ROOT, else return as-is if absolute.
    """
    if not isinstance(path, str):
        return path
    static_root = os.getenv("STATIC_ROOT", "/static")
    # Handle static scheme used by orchestrator/frontend
    if path.startswith("static://"):
        rel = path[len("static://") :]
        return os.path.join(static_root, rel.lstrip("/"))
    if path.startswith("/static/"):
        rel = path[len("/static/") :]
        return os.path.join(static_root, rel)
    if path.startswith("static/"):
        rel = path[len("static/") :]
        return os.path.join(static_root, rel)
    if os.path.isabs(path):
        return path
    # default to relative to STATIC_ROOT
    return os.path.join(static_root, path)


@celery_app.task(name="tasks.image_gen_inpaint_batch")
def image_gen_inpaint_batch_task(
    *,
    provider_id: str,
    model_id: str,
    prompt: Optional[str] = None,
    options: Optional[Dict[str, Any]] = None,
    items: List[Dict[str, Any]],  # {image_path|image_uri, output_path|output_uri, mask_paths|mask_uris?}
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Run image inpainting via a provider (Replicate) for a batch of items.

    Saves generated images to the specified output paths and returns a list of output paths.
    """
    try:
        if provider_id != "replicate":
            raise RuntimeError(f"Unsupported provider: {provider_id}")

        # Block disabled models explicitly to avoid confusing 404s from provider
        base_model = str(model_id or "").split(":")[0].strip().lower()
        if base_model in {"fermatresearch/magic-image-refiner", "batouresearch/magic-image-refiner"}:
            raise RuntimeError("The selected model 'magic-image-refiner' is disabled in this app.")

        from ai.vision.providers.replicate import generate_inpaint  # lazy import

        output_paths: List[str] = []
        for it in items or []:
            # Accept both *_path and *_uri variants
            raw_img = it.get("image_path") or it.get("image_uri")
            raw_out = it.get("output_path") or it.get("output_uri")
            raw_masks = it.get("mask_paths") or it.get("mask_uris") or []

            img_path = _to_abs(raw_img)
            mask_paths = raw_masks
            out_path = _to_abs(raw_out)
            # Ensure output dir exists
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)
            # Prefer per-item prompt/options if provided
            it_prompt = it.get("prompt") or prompt
            it_options = it.get("options") or options or {}

            # Run provider
            data = generate_inpaint(
                model_id=model_id,
                image_path=img_path,
                mask_paths=[_to_abs(m) for m in mask_paths] if mask_paths else None,
                prompt=it_prompt,
                options=it_options,
            )
            # Write bytes to disk
            with open(out_path, "wb") as f:
                f.write(data)
            output_paths.append(out_path)

        return {
            "success": True,
            "output_paths": output_paths,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        logger.exception("[tasks.image_gen_inpaint_batch] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.image_gen_upscale_batch")
def image_gen_upscale_batch_task(
    *,
    provider_id: str,
    model_id: str,
    options: Optional[Dict[str, Any]] = None,
    items: List[Dict[str, Any]],  # {image_path|image_uri, output_path|output_uri}
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Run image upscaling via a provider (Replicate) for a batch of items.

    Saves generated images to the specified output paths and returns a list of output paths.
    """
    try:
        if provider_id != "replicate":
            raise RuntimeError(f"Unsupported provider: {provider_id}")

        from ai.vision.providers.replicate import generate_upscale  # lazy import

        # Block disabled models explicitly to avoid confusing 404s from provider
        base_model = str(model_id or "").split(":")[0].strip().lower()
        if base_model in {"fermatresearch/magic-image-refiner", "batouresearch/magic-image-refiner"}:
            raise RuntimeError("The selected model 'magic-image-refiner' is disabled in this app.")

        output_paths: List[str] = []
        for it in items or []:
            raw_img = it.get("image_path") or it.get("image_uri")
            raw_out = it.get("output_path") or it.get("output_uri")

            img_path = _to_abs(raw_img)
            out_path = _to_abs(raw_out)
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)

            it_options = it.get("options") or options or {}

            data = generate_upscale(
                model_id=model_id,
                image_path=img_path,
                options=it_options,
            )
            with open(out_path, "wb") as f:
                f.write(data)
            output_paths.append(out_path)

        return {
            "success": True,
            "output_paths": output_paths,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        logger.exception("[tasks.image_gen_upscale_batch] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.image_gen_text_to_image_batch")
def image_gen_text_to_image_batch_task(
    *,
    provider_id: str,
    model_id: str,
    prompts: list,
    output_uris: list,
    options: Optional[Dict[str, Any]] = None,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Generate images from text prompts (one output per prompt)."""
    try:
        if provider_id != "replicate":
            raise RuntimeError(f"Unsupported provider: {provider_id}")
        from ai.vision.providers.replicate import generate_text_to_image  # lazy import

        if not isinstance(prompts, list) or not isinstance(output_uris, list) or len(prompts) != len(output_uris):
            raise RuntimeError("prompts and output_uris must be lists of equal length")

        output_paths: List[str] = []
        for i, prompt in enumerate(prompts or []):
            out_uri = output_uris[i]
            out_path = _to_abs(str(out_uri))
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)

            data = generate_text_to_image(
                model_id=model_id,
                prompt=str(prompt or ""),
                init_image_path=None,
                options=options or {},
            )
            with open(out_path, "wb") as f:
                f.write(data)
            output_paths.append(out_path)

        return {
            "success": True,
            "output_paths": output_paths,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        logger.exception("[tasks.image_gen_text_to_image_batch] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.image_gen_text_to_image_sequential")
def image_gen_text_to_image_sequential_task(
    *,
    provider_id: str,
    model_id: str,
    prompts: list,
    output_uris: list,
    options: Optional[Dict[str, Any]] = None,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Generate a sequence of images where each subsequent image conditions on the previous output image."""
    try:
        if provider_id != "replicate":
            raise RuntimeError(f"Unsupported provider: {provider_id}")
        from ai.vision.providers.replicate import generate_text_to_image  # lazy import

        if not isinstance(prompts, list) or not isinstance(output_uris, list) or len(prompts) != len(output_uris):
            raise RuntimeError("prompts and output_uris must be lists of equal length")

        prev_out_path: Optional[str] = None
        output_paths: List[str] = []
        for i, prompt in enumerate(prompts or []):
            out_uri = output_uris[i]
            out_path = _to_abs(str(out_uri))
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)

            data = generate_text_to_image(
                model_id=model_id,
                prompt=str(prompt or ""),
                init_image_path=prev_out_path,
                options=options or {},
            )
            with open(out_path, "wb") as f:
                f.write(data)
            output_paths.append(out_path)
            prev_out_path = out_path

        return {
            "success": True,
            "output_paths": output_paths,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        logger.exception("[tasks.image_gen_text_to_image_sequential] error: %s", e)
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
