from typing import Any, Dict, List, Optional
import os
import sys
import uuid
import numpy as np
import asyncio
import logging

from app.celery_app import celery_app
 # Supabase uploads are deferred until workflow save; worker tasks only write local files.

from ai.vision.cutout import (
    apply_cutout as _apply_cutout,
    apply_cutouts_with_masks as _apply_cutouts_with_masks,
    apply_cutouts_with_masks_batch as _apply_cutouts_with_masks_batch,
)

logger = logging.getLogger(__name__)

# Import the refactored auto-mask-and-select pipeline from the 'packages' directory.
# This replaces the old, fragile dynamic import from the 'backend' directory.
try:
    # '/packages' is on PYTHONPATH; import top-level 'ai' package directly
    from ai.pipelines.auto_mask import (
        auto_mask_and_select_core as _auto_mask_and_select_core,
    )
    logger.info("Successfully imported auto_mask_and_select_core from ai.pipelines.auto_mask")
except ImportError as e:
    logger.error(f"CRITICAL: Failed to import auto_mask_and_select_core from ai.pipelines.auto_mask: {e}")
    _auto_mask_and_select_core = None


@celery_app.task(name="tasks.apply_cutout")
def apply_cutout_task(
    image_path: str,
    selections: List[Dict[str, Any]],
    output_path: str,
    keep_selection: bool = False,
    *,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    try:
        _apply_cutout(image_path=image_path, selections=selections, output_path=output_path, keep_selection=keep_selection)
        res: Dict[str, Any] = {
            "success": True,
            "output_path": output_path,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
        # Note: No immediate upload to Supabase; upload will occur during workflow save.
        return res
    except Exception as e:
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }



@celery_app.task(name="tasks.manual_segment")
def manual_segment_task(
    filename: str,
    box: Optional[List[int]] = None,
    points: Optional[List[List[int]]] = None,
    point_labels: Optional[List[int]] = None,
    *,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Manual segmentation using SAM2 via backend's segmentation service if available.

    This task expects the image to exist under STATIC_ROOT/uploads or STATIC_ROOT/temp.
    It writes mask artifacts to STATIC_ROOT/temp and optionally uploads them to Supabase.
    """
    # Use STATIC_ROOT which is set in the worker environment to /static
    STATIC_ROOT = os.getenv("STATIC_ROOT", "/static")
    upload_dir = os.path.join(STATIC_ROOT, "uploads")
    temp_dir = os.path.join(STATIC_ROOT, "temp")

    img_path_upload = os.path.join(upload_dir, filename)
    img_path_temp = os.path.join(temp_dir, filename)
    image_path = img_path_upload if os.path.exists(img_path_upload) else (img_path_temp if os.path.exists(img_path_temp) else None)
    if not image_path:
        return {
            "success": False,
            "error": f"Image not found: {filename}",
            "workflow_id": workflow_id,
            "step_id": step_id,
        }

    mask_id = str(uuid.uuid4())

    # Import segmentation service from packages
    try:
        import cv2
        from ai.vision.segmentation import segment_with_sam as _segment_with_sam

        image_bgr = cv2.imread(image_path)
        if image_bgr is None:
            return {"success": False, "error": f"Could not read image: {filename}", "workflow_id": workflow_id, "step_id": step_id}
        image_rgb = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2RGB)

        # The new segment_with_sam returns RLE data and the raw binary mask.
        result = _segment_with_sam(
            image_rgb,
            box=box,
            points=points,
            point_labels=point_labels,
            mask_id=mask_id,
        )

        if not result.get("success"):
            # Ensure workflow/step context is present even on failure
            if isinstance(result, dict):
                result.setdefault("workflow_id", workflow_id)
                result.setdefault("step_id", step_id)
            return result

        # Save the binary mask to a temp file for upload
        binary_mask_array = result.get("binary_mask")
        if binary_mask_array is not None:
            os.makedirs(temp_dir, exist_ok=True)
            binary_mask_path = os.path.join(temp_dir, f"mask_binary_{mask_id}.png")
            # Convert from boolean to uint8 for saving
            mask_to_save = (binary_mask_array * 255).astype(np.uint8)
            cv2.imwrite(binary_mask_path, mask_to_save)
            # Expose local static path so the frontend can display it; upload happens on workflow save.
            result["binary_mask_path"] = f"/static/temp/mask_binary_{mask_id}.png"

        # The binary_mask array is not serializable, remove it before returning
        if "binary_mask" in result:
            del result["binary_mask"]

        # Attach workflow/step context so the API can update step execution status reliably
        result["workflow_id"] = workflow_id
        result["step_id"] = step_id

        return result
    except Exception as e:
        # Return actionable error guiding environment setup
        return {
            "success": False,
            "error": f"Manual segmentation not configured on worker: {e}",
            "message": (
                "Ensure worker has OpenCV+PyTorch installed, /sam2 mounted with checkpoints, "
                "and hydra/omegaconf/iopath available. The implementation uses packages/ai/vision/segmentation.py. "
                "Set HYDRA_FULL_ERROR=1 (already set in compose) and check worker logs for detailed traces."
            ),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.apply_cutouts_with_masks")
def apply_cutouts_with_masks_task(
    image_path: str,
    mask_paths: List[str],
    output_path: str,
    keep_selection: bool = False,
    *,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    try:
        _apply_cutouts_with_masks(image_path=image_path, mask_paths=mask_paths, output_path=output_path, keep_selection=keep_selection)
        # No immediate upload; return local output path only.
        return {
            "success": True,
            "output_path": output_path,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.apply_cutouts_with_masks_batch")
def apply_cutouts_with_masks_batch_task(
    batch_data: List[Dict[str, Any]],
    keep_selection: bool = False,
    *,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    try:
        outputs = _apply_cutouts_with_masks_batch(batch_data=batch_data, keep_selection=keep_selection)
        # No immediate uploads; return only local output paths.
        return {
            "success": True,
            "output_paths": outputs,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }


@celery_app.task(name="tasks.auto_mask_and_select")
def auto_mask_and_select_task(
    *,
    user_request: str,
    exemplar_image_path: str,
    exemplar_binary_mask_path: str,
    exemplar_mask_data: Optional[Dict[str, Any]] = None,
    targets: List[Dict[str, str]],
    options: Optional[Dict[str, Any]] = None,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Run the auto mask + select pipeline in the worker using the refactored pipeline from 'packages'.

    Returns a payload with success flag and includes workflow/step IDs so the API
    can reliably update step execution status from the task result.
    """
    try:
        logger.info(
            "[tasks.auto_mask_and_select] start owner=%s wf=%s step=%s",
            owner_id,
            workflow_id,
            step_id,
        )
        if _auto_mask_and_select_core is None:
            raise ImportError("auto_mask_and_select_core not available. Check worker logs for import errors.")

        # The pipeline function is synchronous and returns a dict result.
        result = _auto_mask_and_select_core(
            user_request=user_request,
            exemplar_image_path=exemplar_image_path,
            exemplar_binary_mask_path=exemplar_binary_mask_path,
            exemplar_mask_data=exemplar_mask_data,
            targets=targets,
            options=options,
        )

        success = bool(result.get("success", False))
        out = {
            "success": success,
            "result": result,
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
        logger.info(
            "[tasks.auto_mask_and_select] done wf=%s step=%s success=%s",
            workflow_id,
            step_id,
            success,
        )
        return out
    except Exception as e:
        logger.exception(
            "[tasks.auto_mask_and_select] error wf=%s step=%s: %s",
            workflow_id,
            step_id,
            e,
        )
        return {
            "success": False,
            "error": str(e),
            "workflow_id": workflow_id,
            "step_id": step_id,
        }
