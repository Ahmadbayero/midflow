from __future__ import annotations

import json
import logging
import os
import uuid
from typing import Any, Dict, List, Optional

import cv2
import numpy as np

from ai.vision.providers import replicate as replicate_provider

logger = logging.getLogger(__name__)


def _require_model_ref() -> str:
    ref = (os.getenv("REPLICATE_SAM2_MODEL", "") or "").strip()
    if not ref:
        raise RuntimeError("REPLICATE_SAM2_MODEL not set in environment")
    return ref


def _run_segmentation_prediction(model_ref: str, inputs: Dict[str, Any]) -> Any:
    normalized_ref = replicate_provider._normalize_model_id(model_ref)
    try:
        return replicate_provider._replicate_run_with_retries(normalized_ref, inputs)
    except Exception as e:
        msg = str(e).lower()
        needs_version = (":" not in normalized_ref) and (
            ("404" in msg) or ("not be found" in msg) or (("resource" in msg) and ("found" in msg))
        )
        if not needs_version:
            raise
        version_id = replicate_provider._MODEL_VERSION_OVERRIDES.get(normalized_ref) or replicate_provider._fetch_latest_version_id(normalized_ref)
        if not version_id:
            raise
        logger.info("Retrying Replicate SAM2 with explicit version=%s model=%s", version_id, normalized_ref)
        return replicate_provider._replicate_run_with_retries(f"{normalized_ref}:{version_id}", inputs)


def _normalize_box(box: Optional[List[int]]) -> Optional[List[int]]:
    if not isinstance(box, list) or len(box) != 4:
        return None
    try:
        return [int(v) for v in box]
    except Exception:
        return None


def _normalize_points(points: Optional[List[List[int]]]) -> Optional[List[List[int]]]:
    if not isinstance(points, list) or not points:
        return None
    out: List[List[int]] = []
    for p in points:
        if not isinstance(p, list) or len(p) != 2:
            continue
        try:
            out.append([int(p[0]), int(p[1])])
        except Exception:
            continue
    return out or None


def _normalize_point_labels(point_labels: Optional[List[int]], points: Optional[List[List[int]]]) -> Optional[List[int]]:
    if not points:
        return None
    if not isinstance(point_labels, list) or not point_labels:
        return [1 for _ in points]
    out: List[int] = []
    for v in point_labels[: len(points)]:
        try:
            out.append(int(v))
        except Exception:
            out.append(1)
    while len(out) < len(points):
        out.append(1)
    return out


def _refine_binary_mask(binary_mask: np.ndarray) -> np.ndarray:
    mask_u8 = ((binary_mask > 0).astype(np.uint8)) * 255
    if mask_u8.ndim != 2:
        mask_u8 = mask_u8.squeeze()
    if mask_u8.size == 0:
        return (mask_u8 > 0).astype(np.uint8)
    kernel = np.ones((3, 3), np.uint8)
    closed = cv2.morphologyEx(mask_u8, cv2.MORPH_CLOSE, kernel)
    return (closed > 0).astype(np.uint8)


def _mask_to_bbox(mask: np.ndarray) -> List[float]:
    y_indices, x_indices = np.where(mask)
    if len(y_indices) == 0 or len(x_indices) == 0:
        return [0, 0, 0, 0]
    x1, x2 = float(x_indices.min()), float(x_indices.max())
    y1, y2 = float(y_indices.min()), float(y_indices.max())
    return [x1, y1, x2, y2]


def _generate_rle_mask_data(binary_mask: np.ndarray, width: int, height: int) -> Dict[str, Any]:
    binary_mask_normalized = (binary_mask > 0).astype(np.uint8)
    rle_data = []
    flat_mask = binary_mask_normalized.flatten()
    if len(flat_mask) > 0:
        current_value = flat_mask[0]
        current_count = 1
        for i in range(1, len(flat_mask)):
            if flat_mask[i] == current_value:
                current_count += 1
            else:
                rle_data.append({"value": int(current_value), "count": current_count})
                current_value = flat_mask[i]
                current_count = 1
        rle_data.append({"value": int(current_value), "count": current_count})
    return {"width": width, "height": height, "encoding": "rle", "data": rle_data}


def segment_with_replicate(
    *,
    image_path: str,
    box: Optional[List[int]] = None,
    points: Optional[List[List[int]]] = None,
    point_labels: Optional[List[int]] = None,
    mask_id: Optional[str] = None,
) -> Dict[str, Any]:
    model_ref = _require_model_ref()
    if getattr(replicate_provider, "replicate", None) is None:
        raise RuntimeError("replicate package is not available in this environment")

    norm_box = _normalize_box(box)
    norm_points = _normalize_points(points)
    norm_point_labels = _normalize_point_labels(point_labels, norm_points)
    mask_id = mask_id or str(uuid.uuid4())

    with open(image_path, "rb") as image_file:
        inputs: Dict[str, Any] = {"image": image_file}
        if norm_box is not None:
            inputs["box_json"] = json.dumps(norm_box)
        if norm_points is not None:
            inputs["points_json"] = json.dumps(norm_points)
        if norm_point_labels is not None:
            inputs["point_labels_json"] = json.dumps(norm_point_labels)
        output = _run_segmentation_prediction(model_ref, inputs)

    mask_bytes = replicate_provider._download_first_image(output)
    if not mask_bytes:
        raise RuntimeError("Replicate SAM2 output did not contain a mask image")

    mask_img = cv2.imdecode(np.frombuffer(mask_bytes, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if mask_img is None:
        raise RuntimeError("Failed to decode Replicate SAM2 mask output")

    refined_mask = _refine_binary_mask((mask_img > 127).astype(np.uint8))
    if refined_mask.size == 0 or int(refined_mask.sum()) <= 0:
        raise RuntimeError("Replicate SAM2 returned an empty mask")

    img_height, img_width = refined_mask.shape[:2]
    mask_data = _generate_rle_mask_data(refined_mask, img_width, img_height)
    x_min, y_min, x_max, y_max = _mask_to_bbox(refined_mask)
    selection_data = {
        "id": mask_id,
        "type": "object",
        "label": f"Object {mask_id[:4]}",
        "x": int(x_min),
        "y": int(y_min),
        "width": int(x_max - x_min),
        "height": int(y_max - y_min),
        "score": 1.0,
    }

    logger.info("Replicate SAM2 segmentation completed model=%s mask_id=%s", model_ref, mask_id)
    return {
        "success": True,
        "mask_data": mask_data,
        "selection_data": selection_data,
        "binary_mask": refined_mask,
        "provider": "replicate",
        "provider_model": model_ref,
        "message": "Successfully segmented object via Replicate SAM2",
    }
