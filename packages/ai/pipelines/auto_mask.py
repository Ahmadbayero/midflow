"""
Auto Mask + Select pipeline logic, refactored to be self-contained within packages.
"""
from __future__ import annotations

import os
import cv2
import uuid
import numpy as np
import asyncio
from typing import Any, Dict, List, Optional

# Direct imports from other modules within the 'packages' directory
from ai.vision.segmentation import (
    generate_automatic_masks,
    render_mask_overlay,
    render_exemplar_overlay,
    generate_rle_mask_data,
)
from ai.vision.vision_llm import select_masks_based_on_exemplar

def _abs_from_possible_web_path(path_str: str) -> str:
    """Convert a possible '/static/...' web path to an absolute path using STATIC_ROOT."""
    if not path_str:
        raise ValueError("Empty path provided")

    static_root = os.getenv("STATIC_ROOT", "/static")

    if path_str.startswith("/static/"):
        return os.path.join(static_root, path_str[len("/static/"):])
    if path_str.startswith("static/"):
        return os.path.join(static_root, path_str[len("static/"):])
    if os.path.isabs(path_str):
        return path_str
    
    # Fallback for paths that might be relative to the static root
    return os.path.join(static_root, path_str)


def auto_mask_and_select_core(
    *,
    user_request: str,
    exemplar_image_path: str,
    exemplar_binary_mask_path: str,
    exemplar_mask_data: Optional[Dict[str, Any]] = None,
    targets: List[Dict[str, str]],
    options: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Runs the end-to-end auto-mask generation and vision LLM selection pipeline."""
    opts = options or {}
    max_masks_per_image = int(opts.get("max_masks_per_image", 10))
    overlay_max_width = int(opts.get("overlay_max_width", 1024))

    exemplar_img_abs = _abs_from_possible_web_path(exemplar_image_path)
    exemplar_mask_abs = _abs_from_possible_web_path(exemplar_binary_mask_path)

    def _decode_rle_to_mask(mask_data: Dict[str, Any]) -> Optional[np.ndarray]:
        try:
            w = int(mask_data.get("width"))
            h = int(mask_data.get("height"))
            runs = mask_data.get("data") or []
            flat = np.zeros(w * h, dtype=np.uint8)
            idx = 0
            for run in runs:
                val = 255 if int(run.get("value", 0)) != 0 else 0
                cnt = int(run.get("count", 0))
                if cnt <= 0:
                    continue
                end = idx + cnt
                if end > flat.size:
                    end = flat.size
                if val:
                    flat[idx:end] = 255
                idx = end
                if idx >= flat.size:
                    break
            mask = flat.reshape((h, w))
            return mask
        except Exception:
            return None

    def _ensure_mask_path(mask_abs: str, mask_data: Optional[Dict[str, Any]]) -> str:
        # Already usable
        if os.path.exists(mask_abs):
            return mask_abs
        # Try to reconstruct from RLE
        if mask_data:
            decoded = _decode_rle_to_mask(mask_data)
            if decoded is not None and decoded.size > 0:
                static_root = os.getenv("STATIC_ROOT", "/static")
                temp_dir = os.path.join(static_root, "temp")
                os.makedirs(temp_dir, exist_ok=True)
                out_path = os.path.join(temp_dir, f"mask_reconstructed_{uuid.uuid4()}.png")
                try:
                    cv2.imwrite(out_path, decoded)
                    return out_path
                except Exception:
                    pass
        # Fallback to original (will likely error downstream)
        return mask_abs

    exemplar_mask_abs = _ensure_mask_path(exemplar_mask_abs, exemplar_mask_data)

    ex_overlay = render_exemplar_overlay(
        exemplar_img_abs,
        exemplar_mask_abs,
        label_text="EX",
        max_width=overlay_max_width,
    )
    exemplar_overlay_abs = ex_overlay["overlay_abs_path"]
    exemplar_overlay_web = ex_overlay["overlay_web_path"]

    target_mappings: Dict[str, Dict[str, Any]] = {}
    for t in targets:
        media_id = t.get("mediaId")
        img_path = t.get("serverFilePath")
        if not media_id or not img_path:
            continue
        img_abs = _abs_from_possible_web_path(img_path)
        candidates = generate_automatic_masks(img_abs, max_masks=max_masks_per_image)
        overlay = render_mask_overlay(img_abs, candidates, max_width=overlay_max_width)

        id_map = {c["mask_id"]: c for c in candidates}
        target_mappings[media_id] = {
            "candidates": candidates,
            "id_map": id_map,
            "overlay_abs_path": overlay["overlay_abs_path"],
            "overlay_web_path": overlay["overlay_web_path"],
        }

    targets_llm = [
        {"mediaId": mid, "overlay_abs_path": info["overlay_abs_path"]}
        for mid, info in target_mappings.items()
    ]

    try:
        llm_output = asyncio.run(
            select_masks_based_on_exemplar(
                user_request=user_request,
                exemplar_overlay_abs_path=exemplar_overlay_abs,
                targets=targets_llm,
            )
        )
    except Exception as e:
        # Robust fallback: if the LLM output cannot be parsed or times out, continue with empty selections
        print("[auto_mask] LLM call failed, falling back to heuristic best-candidate selection", {"error": str(e)}, flush=True)
        llm_output = {"selections": []}

    selections = llm_output.get("selections", []) if isinstance(llm_output, dict) else []

    suggestions: List[Dict[str, Any]] = []
    for sel in selections:
        media_id = sel.get("mediaId")
        mask_ids = sel.get("mask_ids", [])
        if not media_id or media_id not in target_mappings:
            continue

        id_map = target_mappings[media_id]["id_map"]
        selected_masks: List[Dict[str, Any]] = []

        for mid in mask_ids:
            if isinstance(mid, str) and "_" in mid:
                part_ids = mid.split("_")
                merged_mask, merged_bbox, first_mask_path = None, None, None
                for part_id in part_ids:
                    cand = id_map.get(part_id)
                    if not cand: continue
                    abs_mask_path = cand.get("binary_mask_path")
                    if abs_mask_path and os.path.exists(abs_mask_path):
                        binary_mask = cv2.imread(abs_mask_path, cv2.IMREAD_GRAYSCALE)
                        if binary_mask is not None:
                            if merged_mask is None:
                                merged_mask = binary_mask.copy()
                                first_mask_path = cand.get("binary_mask_web_path") or cand.get("binary_mask_path")
                                merged_bbox = cand.get("bbox", [0, 0, 0, 0])
                            else:
                                merged_mask = cv2.bitwise_or(merged_mask, binary_mask)
                                part_bbox = cand.get("bbox", [0, 0, 0, 0])
                                if part_bbox and merged_bbox:
                                    x1 = min(merged_bbox[0], part_bbox[0])
                                    y1 = min(merged_bbox[1], part_bbox[1])
                                    x2 = max(merged_bbox[0] + merged_bbox[2], part_bbox[0] + part_bbox[2])
                                    y2 = max(merged_bbox[1] + merged_bbox[3], part_bbox[1] + part_bbox[3])
                                    merged_bbox = [x1, y1, x2 - x1, y2 - y1]
                if merged_mask is not None and first_mask_path and merged_bbox:
                    h, w = merged_mask.shape
                    mask_data = generate_rle_mask_data(merged_mask, w, h)
                    x, y, box_w, box_h = merged_bbox
                    selected_masks.append({
                        "mask_id": mid, "binary_mask_path": first_mask_path, "mask_data": mask_data,
                        "x": int(x), "y": int(y), "width": int(box_w), "height": int(box_h),
                    })
            else:
                mask_id = f"M{mid}" if isinstance(mid, int) else str(mid)
                cand = id_map.get(mask_id)
                if not cand: continue
                mask_path = cand.get("binary_mask_web_path") or cand.get("binary_mask_path")
                if not mask_path: continue
                mask_data = None
                bbox = cand.get("bbox", [0, 0, 0, 0])
                x, y, box_w, box_h = bbox
                abs_mask_path = cand.get("binary_mask_path")
                if abs_mask_path and os.path.exists(abs_mask_path):
                    binary_mask = cv2.imread(abs_mask_path, cv2.IMREAD_GRAYSCALE)
                    if binary_mask is not None:
                        h, w = binary_mask.shape
                        mask_data = generate_rle_mask_data(binary_mask, w, h)
                selected_masks.append({
                    "mask_id": mask_id, "binary_mask_path": mask_path, "mask_data": mask_data,
                    "x": int(x), "y": int(y), "width": int(box_w), "height": int(box_h),
                })

        if not selected_masks: # Fallback to best candidate
            cands = target_mappings.get(media_id, {}).get("candidates", [])
            if cands:
                best = max(cands, key=lambda c: (float(c.get("predicted_iou", 0.0)), int(c.get("area", 0))))
                mask_path = best.get("binary_mask_web_path") or best.get("binary_mask_path")
                selected_masks.append({"mask_id": best.get("mask_id"), "binary_mask_path": mask_path})

        if selected_masks:
            suggestions.append({"mediaId": media_id, "masks": selected_masks})

    if not suggestions: # Global fallback
        for mid, info in target_mappings.items():
            cands = info.get("candidates", [])
            if not cands: continue
            best = max(cands, key=lambda c: (float(c.get("predicted_iou", 0.0)), int(c.get("area", 0))))
            mask_data = None
            abs_mask_path = best.get("binary_mask_path")
            if abs_mask_path and os.path.exists(abs_mask_path):
                binary_mask = cv2.imread(abs_mask_path, cv2.IMREAD_GRAYSCALE)
                if binary_mask is not None:
                    h, w = binary_mask.shape
                    mask_data = generate_rle_mask_data(binary_mask, w, h)
            suggestions.append({
                "mediaId": mid,
                "masks": [{
                    "mask_id": best.get("mask_id"),
                    "binary_mask_path": best.get("binary_mask_web_path") or best.get("binary_mask_path"),
                    "mask_data": mask_data,
                }],
            })

    target_overlays = [
        {"mediaId": tid, "overlay_path": info["overlay_web_path"]}
        for tid, info in target_mappings.items()
    ]

    return {
        "success": True,
        "suggestions": suggestions,
        "exemplar_overlay_path": exemplar_overlay_web,
        "target_overlays": target_overlays,
        "message": f"Selected masks for {len(suggestions)} targets",
    }
