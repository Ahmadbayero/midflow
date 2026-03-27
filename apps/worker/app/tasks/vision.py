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
from ai.utils.image_loader import (
    get_absolute_path as _get_absolute_path,
    ensure_local_path as _ensure_local_path,
    load_image_cv2 as _load_image_cv2,
    is_supabase_storage_path,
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


def _to_abs(path: str) -> str:
    """Convert /static/... or static/... into absolute path under STATIC_ROOT.
    
    Also handles Supabase storage paths by downloading to a temp file.
    """
    if not isinstance(path, str):
        return path
    
    # Use centralized path resolution which handles Supabase paths
    # For Supabase paths, this will download to a temp file
    return _ensure_local_path(path)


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

    This task handles images from:
    - Local STATIC_ROOT/uploads or STATIC_ROOT/temp
    - static:// URIs
    - Supabase storage paths (downloaded to temp automatically)
    
    It writes mask artifacts to STATIC_ROOT/temp and optionally uploads them to Supabase.
    """
    # Use STATIC_ROOT which is set in the worker environment to /static
    STATIC_ROOT = os.getenv("STATIC_ROOT", "/static")
    upload_dir = os.path.join(STATIC_ROOT, "uploads")
    temp_dir = os.path.join(STATIC_ROOT, "temp")

    image_path = None
    downloaded_temp = False
    
    # Check if it's a Supabase storage path - these need to be downloaded
    if is_supabase_storage_path(filename):
        try:
            # _to_abs will download Supabase paths to a temp file
            image_path = _to_abs(filename)
            downloaded_temp = True
        except Exception as e:
            return {
                "success": False,
                "error": f"Failed to download Supabase image: {e}",
                "workflow_id": workflow_id,
                "step_id": step_id,
            }
    else:
        # Try local paths: _to_abs handles static://, /static/, etc.
        abs_path = _to_abs(filename)
        img_path_upload = os.path.join(upload_dir, filename)
        img_path_temp = os.path.join(temp_dir, filename)
        
        if os.path.exists(abs_path):
            image_path = abs_path
        elif os.path.exists(img_path_upload):
            image_path = img_path_upload
        elif os.path.exists(img_path_temp):
            image_path = img_path_temp
    
    if not image_path:
        return {
            "success": False,
            "error": f"Image not found: {filename}",
            "workflow_id": workflow_id,
            "step_id": step_id,
        }

    mask_id = str(uuid.uuid4())

    try:
        import cv2
        use_replicate_sam2 = bool((os.getenv("REPLICATE_SAM2_MODEL", "") or "").strip())

        image_bgr = cv2.imread(image_path)
        if image_bgr is None:
            return {"success": False, "error": f"Could not read image: {filename}", "workflow_id": workflow_id, "step_id": step_id}

        if use_replicate_sam2:
            from ai.vision.replicate_manual_segment import segment_with_replicate as _segment_with_replicate

            result = _segment_with_replicate(
                image_path=image_path,
                box=box,
                points=points,
                point_labels=point_labels,
                mask_id=mask_id,
            )
        else:
            from ai.vision.segmentation import segment_with_sam as _segment_with_sam

            image_rgb = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2RGB)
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
        return {
            "success": False,
            "error": f"Manual segmentation not configured on worker: {e}",
            "message": (
                "Ensure REPLICATE_SAM2_MODEL is set for hosted SAM2 segmentation or keep the local /sam2 runtime available "
                "with OpenCV, PyTorch, hydra, omegaconf, and iopath installed. "
                "Set HYDRA_FULL_ERROR=1 and check worker logs for detailed traces."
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
    crop_to_selection: bool = True,
    separate_outputs: bool = True,
    *,
    mask_items: Optional[List[Dict[str, Any]]] = None,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    try:
        try:
            from PIL import Image
        except Exception:
            Image = None  # type: ignore

        static_root = os.getenv("STATIC_ROOT", "/static")

        def _write_rle_to_static_temp(md: Any) -> Optional[str]:
            try:
                if Image is None:
                    return None
                if not isinstance(md, dict):
                    return None
                w = int(md.get("width") or 0)
                h = int(md.get("height") or 0)
                runs = md.get("data") or []
                if w <= 0 or h <= 0 or not isinstance(runs, list):
                    return None
                total = w * h
                buf = bytearray(total)
                idx = 0
                for run in runs:
                    if not isinstance(run, dict):
                        continue
                    val = 255 if int(run.get("value", 0)) != 0 else 0
                    cnt = int(run.get("count", 0))
                    if cnt <= 0:
                        continue
                    end = idx + cnt
                    if end > total:
                        end = total
                    if val:
                        buf[idx:end] = b"\xff" * (end - idx)
                    idx = end
                    if idx >= total:
                        break
                out_dir = os.path.join(static_root, "temp")
                os.makedirs(out_dir, exist_ok=True)
                fname = f"mask_rle_{uuid.uuid4().hex[:10]}.png"
                out_path = os.path.join(out_dir, fname)
                img = Image.frombytes("L", (w, h), bytes(buf))
                img.save(out_path, format="PNG")
                return f"/static/temp/{fname}"
            except Exception:
                return None

        final_mask_paths: List[str] = []
        if isinstance(mask_items, list) and mask_items:
            for it in mask_items:
                if not isinstance(it, dict):
                    continue
                md = it.get("mask_data")
                mu = it.get("mask_uri")
                if isinstance(md, dict):
                    out = _write_rle_to_static_temp(md)
                    if isinstance(out, str) and out:
                        final_mask_paths.append(out)
                        continue
                if isinstance(mu, str) and mu.strip():
                    final_mask_paths.append(mu.strip())
        if not final_mask_paths:
            final_mask_paths = mask_paths or []

        # Now returns a list of output paths (may be multiple if separate_outputs=True)
        output_paths = _apply_cutouts_with_masks(
            image_path=image_path, 
            mask_paths=final_mask_paths, 
            output_path=output_path, 
            keep_selection=keep_selection,
            crop_to_selection=crop_to_selection,
            separate_outputs=separate_outputs,
        )
        return {
            "success": True,
            "output_path": output_paths[0] if len(output_paths) == 1 else output_path,
            "output_paths": output_paths,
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
    crop_to_selection: bool = True,
    separate_outputs: bool = True,
    *,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> Dict[str, Any]:
    try:
        try:
            from PIL import Image
        except Exception:
            Image = None  # type: ignore

        static_root = os.getenv("STATIC_ROOT", "/static")

        def _write_rle_to_static_temp(md: Any) -> Optional[str]:
            try:
                if Image is None:
                    return None
                if not isinstance(md, dict):
                    return None
                w = int(md.get("width") or 0)
                h = int(md.get("height") or 0)
                runs = md.get("data") or []
                if w <= 0 or h <= 0 or not isinstance(runs, list):
                    return None
                total = w * h
                buf = bytearray(total)
                idx = 0
                for run in runs:
                    if not isinstance(run, dict):
                        continue
                    val = 255 if int(run.get("value", 0)) != 0 else 0
                    cnt = int(run.get("count", 0))
                    if cnt <= 0:
                        continue
                    end = idx + cnt
                    if end > total:
                        end = total
                    if val:
                        buf[idx:end] = b"\xff" * (end - idx)
                    idx = end
                    if idx >= total:
                        break
                out_dir = os.path.join(static_root, "temp")
                os.makedirs(out_dir, exist_ok=True)
                fname = f"mask_rle_{uuid.uuid4().hex[:10]}.png"
                out_path = os.path.join(out_dir, fname)
                img = Image.frombytes("L", (w, h), bytes(buf))
                img.save(out_path, format="PNG")
                return f"/static/temp/{fname}"
            except Exception:
                return None

        if isinstance(batch_data, list) and batch_data:
            for row in batch_data:
                if not isinstance(row, dict):
                    continue
                raw_items = row.get("mask_items")
                if not isinstance(raw_items, list) or not raw_items:
                    continue
                materialized: List[str] = []
                for it in raw_items:
                    if not isinstance(it, dict):
                        continue
                    md = it.get("mask_data")
                    mu = it.get("mask_uri")
                    if isinstance(md, dict):
                        out = _write_rle_to_static_temp(md)
                        if isinstance(out, str) and out:
                            materialized.append(out)
                            continue
                    if isinstance(mu, str) and mu.strip():
                        materialized.append(mu.strip())
                if materialized:
                    row["mask_paths"] = materialized

        outputs = _apply_cutouts_with_masks_batch(
            batch_data=batch_data, 
            keep_selection=keep_selection,
            crop_to_selection=crop_to_selection,
            separate_outputs=separate_outputs,
        )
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
