"""
SAM2 Segmentation Service - Handles image segmentation with SAM2 model
"""
import os
import sys
import numpy as np
import cv2
import uuid
import logging
from typing import List, Dict, Any, Optional, Tuple
from pathlib import Path
import torch

# Setup logging
logger = logging.getLogger(__name__)

# Import centralized image loading utilities for Supabase support
try:
    from ai.utils.image_loader import load_image_cv2, ensure_local_path
    _HAS_IMAGE_LOADER = True
except ImportError:
    _HAS_IMAGE_LOADER = False
    logger.warning("ai.utils.image_loader not available, Supabase paths may not work")

# Import SAM2 modules
sam2_path = Path("/sam2")  # Direct path in container
if str(sam2_path) not in sys.path:
    sys.path.append(str(sam2_path))

import re

try:
    from sam2.build_sam import build_sam2
    from sam2.sam2_image_predictor import SAM2ImagePredictor
    from sam2.automatic_mask_generator import SAM2AutomaticMaskGenerator
except ImportError as e:
    logger.error(f"Failed to import SAM2 modules: {e}")
    raise

# Global variables for model, predictor and AMG
sam2_model = None
predictor = None
amg_generator = None
current_image_hash = None

# Model configuration
CHECKPOINT_PATH = sam2_path / "checkpoints" / "sam2.1_hiera_large.pt"
CONFIG_PATH = sam2_path / "sam2" / "configs" / "sam2.1" / "sam2.1_hiera_l.yaml"

# --- Path Helpers ---
# Resolve static paths from environment to avoid cross-service imports
# These mirror the defaults used by the API service, but do not require importing it.
STATIC_ROOT = Path(os.getenv("STATIC_ROOT", "/static"))
TEMP_DIR = Path(os.getenv("TEMP_DIR", str(STATIC_ROOT / "temp")))
AUTO_MASK_SUBDIR = "auto_mask"

def _auto_mask_dir() -> Path:
    """Ensure and return the directory for auto mask temp outputs."""
    out_dir = TEMP_DIR / AUTO_MASK_SUBDIR
    out_dir.mkdir(parents=True, exist_ok=True)
    return out_dir

def _resolve_web_path(abs_path: Path) -> str:
    """Convert an absolute path inside static dir to a web path like /static/..."""
    try:
        rel = abs_path.relative_to(STATIC_ROOT)
        return f"/static/{rel}"
    except ValueError:
        # Fallback if the path is not within STATIC_ROOT
        return f"/static/temp/{abs_path.name}"


def _load_image_bgr(image_path: str, flags: int = cv2.IMREAD_COLOR) -> np.ndarray:
    """Load an image using OpenCV, handling local files, URLs, and Supabase paths.
    
    Args:
        image_path: Path to the image (can be local, URL, or Supabase storage path)
        flags: OpenCV imread flags
        
    Returns:
        Image as BGR numpy array
        
    Raises:
        FileNotFoundError: If image cannot be loaded
    """
    if _HAS_IMAGE_LOADER:
        try:
            return load_image_cv2(image_path, flags)
        except Exception as e:
            raise FileNotFoundError(f"Could not load image {image_path}: {e}")
    else:
        # Fallback to direct cv2.imread for local paths
        img = cv2.imread(image_path, flags)
        if img is None:
            raise FileNotFoundError(f"Could not read image: {image_path}")
        return img


# --- Model Initialization ---
def initialize_model():
    """Initialize the SAM2 model and predictor."""
    global sam2_model, predictor

    if sam2_model is not None and predictor is not None:
        logger.info("SAM2 model already initialized")
        return True

    original_dir = os.getcwd()
    try:
        # Change to sam2/sam2 directory for config loading
        sam2_configs_dir = sam2_path / "sam2"
        os.chdir(sam2_configs_dir)

        if torch.cuda.is_available():
            device = torch.device("cuda")
        elif torch.backends.mps.is_available():
            device = torch.device("cpu") # Fallback to CPU for stability
        else:
            device = torch.device("cpu")
        logger.info(f"Using device: {device}")

        if not CHECKPOINT_PATH.exists():
            logger.error(f"Checkpoint file not found: {CHECKPOINT_PATH}")
            return False

        logger.info(f"Loading SAM2 model from {CHECKPOINT_PATH}")
        relative_config_path = "configs/sam2.1/sam2.1_hiera_l.yaml"
        sam2_model = build_sam2(relative_config_path, str(CHECKPOINT_PATH), device=device)
        predictor = SAM2ImagePredictor(sam2_model)
        logger.info("SAM2 model initialized successfully")
        return True

    except Exception as e:
        logger.error(f"Error initializing SAM2 model: {str(e)}", exc_info=True)
        return False
    finally:
        os.chdir(original_dir)

def _ensure_model_and_amg():
    """Ensure that both the SAM2 model/predictor and AMG generator are initialized."""
    global predictor, amg_generator, sam2_model
    if predictor is None or sam2_model is None:
        ok = initialize_model()
        if not ok:
            raise RuntimeError("Failed to initialize SAM2 model")
    if amg_generator is None:
        try:
            amg_generator = SAM2AutomaticMaskGenerator(
                sam2_model,
                points_per_side=32,
                points_per_batch=64,
                pred_iou_thresh=0.8,
                stability_score_thresh=0.95,
                stability_score_offset=1.0,
                box_nms_thresh=0.7,
                crop_n_layers=0,
                crop_nms_thresh=0.7,
                crop_overlap_ratio=512 / 1500,
                crop_n_points_downscale_factor=1,
                min_mask_region_area=0,
                output_mode="binary_mask",
                use_m2m=False,
                multimask_output=True,
            )
        except Exception as e:
            logger.error(f"Error initializing AMG generator: {e}")
            raise

# --- Image and Mask Helpers ---
def compute_image_hash(image: np.ndarray) -> str:
    """Compute a hash of the image for caching."""
    return str(hash(image.tobytes()))

def set_current_image(image: np.ndarray):
    """Set the current image and compute its embeddings."""
    global predictor, current_image_hash
    if predictor is None:
        initialize_model()

    image_hash = compute_image_hash(image)
    if image_hash != current_image_hash:
        logger.info("New image detected, computing embeddings...")
        predictor.set_image(image)
        current_image_hash = image_hash
        logger.info("Image embeddings computed and cached")

def mask_to_bbox(mask: np.ndarray) -> List[float]:
    """Convert binary mask to bounding box coordinates [x1, y1, x2, y2]."""
    y_indices, x_indices = np.where(mask)
    if len(y_indices) == 0 or len(x_indices) == 0:
        return [0, 0, 0, 0]
    x1, x2 = float(x_indices.min()), float(x_indices.max())
    y1, y2 = float(y_indices.min()), float(y_indices.max())
    return [x1, y1, x2, y2]

def generate_rle_mask_data(binary_mask: np.ndarray, width: int, height: int) -> Dict[str, Any]:
    """Generate RLE-encoded mask data from a binary mask array."""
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


def _refine_binary_mask(binary_mask: np.ndarray) -> np.ndarray:
    """Apply a light morphological closing to fill small holes in the mask."""
    mask_u8 = ((binary_mask > 0).astype(np.uint8)) * 255
    if mask_u8.ndim != 2:
        mask_u8 = mask_u8.squeeze()

    if mask_u8.size == 0:
        return (mask_u8 > 0).astype(np.uint8)

    kernel = np.ones((3, 3), np.uint8)
    closed = cv2.morphologyEx(mask_u8, cv2.MORPH_CLOSE, kernel)
    return (closed > 0).astype(np.uint8)

# --- Core Segmentation Functions ---
def segment_with_sam(
    image: np.ndarray,
    box: Optional[List[int]] = None,
    points: Optional[List[List[int]]] = None,
    point_labels: Optional[List[int]] = None,
    mask_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Perform segmentation using SAM2 model for a single object."""
    try:
        if not predictor:
            if not initialize_model():
                return {"success": False, "error": "Failed to initialize SAM2 model"}

        set_current_image(image)
        mask_id = mask_id or str(uuid.uuid4())

        input_box = np.array(box) if box else None
        input_points = np.array(points) if points else None
        input_labels = np.array(point_labels) if point_labels else None

        masks, scores, _ = predictor.predict(
            point_coords=input_points, point_labels=input_labels, box=input_box
        )

        if len(masks) == 0:
            return {"success": False, "error": "No masks predicted"}

        best_mask = masks[np.argmax(scores)]
        best_score = scores[np.argmax(scores)]

        refined_mask = _refine_binary_mask(best_mask)

        img_height, img_width = image.shape[:2]
        mask_data = generate_rle_mask_data(refined_mask, img_width, img_height)

        bbox = mask_to_bbox(refined_mask)
        x_min, y_min, x_max, y_max = bbox

        selection_data = {
            "id": mask_id,
            "type": "object",
            "label": f"Object {mask_id[:4]}",
            "x": int(x_min), "y": int(y_min),
            "width": int(x_max - x_min), "height": int(y_max - y_min),
            "score": float(best_score),
        }

        return {
            "success": True,
            "mask_data": mask_data,
            "selection_data": selection_data,
            "binary_mask": refined_mask,  # Raw mask for internal use
            "message": f"Successfully segmented object with score {best_score:.3f}"
        }

    except Exception as e:
        logger.error(f"Segmentation failed: {e}", exc_info=True)
        return {"success": False, "error": str(e)}

def generate_automatic_masks(
    image_path: str,
    max_masks: int = 10,
) -> List[Dict[str, Any]]:
    """
    Generate automatic mask proposals from SAM2 for an image.
    Returns a list of candidate dicts with mask data and file paths.
    """
    _ensure_model_and_amg()

    # Load image (handles local files, URLs, and Supabase storage paths)
    image_bgr = _load_image_bgr(image_path, cv2.IMREAD_COLOR)
    image_rgb = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2RGB)

    # Dynamically downscale very large images to avoid OOM, then upscale masks back to original size
    orig_h, orig_w = image_rgb.shape[:2]
    long_side = max(orig_w, orig_h)
    try:
        max_long_side = int(os.getenv("AUTO_MASK_MAX_LONG_SIDE", "1600"))
    except Exception:
        max_long_side = 1600
    scale = 1.0
    image_rgb_small = image_rgb
    if max_long_side > 0 and long_side > max_long_side:
        scale = max_long_side / float(long_side)
        new_w = max(64, int(round(orig_w * scale)))
        new_h = max(64, int(round(orig_h * scale)))
        image_rgb_small = cv2.resize(image_rgb, (new_w, new_h), interpolation=cv2.INTER_AREA)

    logger.info(f"Generating automatic masks for {image_path} (orig={orig_w}x{orig_h}, scale={scale:.3f})")
    try:
        anns = amg_generator.generate(image_rgb_small)
    except Exception as e:
        # Fallback: if memory-related error, try more aggressive downscale to 1024 long side
        msg = str(e).lower()
        logger.error(f"AMG generate() failed on scale={scale:.3f}: {e}")
        if ("out of memory" in msg or "cuda" in msg or isinstance(e, MemoryError)) and long_side > 1024:
            try:
                scale = 1024.0 / float(long_side)
                new_w = max(64, int(round(orig_w * scale)))
                new_h = max(64, int(round(orig_h * scale)))
                image_rgb_small = cv2.resize(image_rgb, (new_w, new_h), interpolation=cv2.INTER_AREA)
                logger.info(f"Retrying AMG with stronger downscale: scale={scale:.3f} ({new_w}x{new_h})")
                anns = amg_generator.generate(image_rgb_small)
            except Exception as e2:
                logger.error(f"AMG retry failed: {e2}")
                anns = []
        else:
            anns = []
    if not isinstance(anns, list):
        anns = []

    anns_sorted = sorted(
        anns,
        key=lambda a: (float(a.get("predicted_iou", 0.0)), int(a.get("area", 0))),
        reverse=True,
    )
    top_anns = anns_sorted[:max(1, int(max_masks))]

    candidates: List[Dict[str, Any]] = []
    uid = str(uuid.uuid4())
    out_dir = _auto_mask_dir()

    for idx, ann in enumerate(top_anns, start=1):
        seg = ann.get("segmentation")
        if seg is None or not isinstance(seg, np.ndarray):
            continue

        mask_bin = (seg.astype(np.uint8) * 255) if seg.dtype != np.uint8 else seg
        # If we downscaled for generation, upscale mask to original image size for downstream compatibility
        if scale != 1.0:
            try:
                mask_bin = cv2.resize(mask_bin, (orig_w, orig_h), interpolation=cv2.INTER_NEAREST)
            except Exception:
                # If resize fails, keep original mask size; downstream overlay will handle resizing
                pass

        mask_filename = f"auto_mask_{uid}_{idx}.png"
        mask_abs_path = out_dir / mask_filename
        cv2.imwrite(str(mask_abs_path), mask_bin)

        # Adjust bbox back to original scale if needed
        bx, by, bw, bh = [float(x) for x in ann.get("bbox", [0, 0, 0, 0])]
        if scale != 1.0 and scale > 0:
            inv = 1.0 / scale
            bx, by, bw, bh = bx * inv, by * inv, bw * inv, bh * inv

        candidates.append({
            "mask_id": f"M{idx}",
            "binary_mask_path": str(mask_abs_path),
            "binary_mask_web_path": _resolve_web_path(mask_abs_path),
            "bbox": [bx, by, bw, bh],
            "area": int(ann.get("area", 0)),
            "predicted_iou": float(ann.get("predicted_iou", 0.0)),
            "stability_score": float(ann.get("stability_score", 0.0)),
        })

    return candidates

# --- Overlay Rendering ---
def _color_from_index(i: int) -> tuple:
    """Return a distinct BGR color from a 32-color Glasbey-like palette."""
    palette = [
        ( 25,  25, 230), ( 25, 230,  25), (230,  25,  25), ( 25, 230, 230),
        (230,  25, 230), (230, 230,  25), (  0, 128, 255), (255, 128,   0),
        (128,   0, 255), (255,   0, 128), (128, 255,   0), (  0, 255, 128),
        (255, 128, 128), (128, 255, 128), (128, 128, 255), ( 64, 128, 128),
        (128,  64, 128), (128, 128,  64), (192, 192, 192), ( 64,  64,  64),
        ( 64,   0,   0), (  0,  64,   0), (  0,   0,  64), (128,   0,   0),
        (  0, 128,   0), (  0,   0, 128), (192,   0,   0), (  0, 192,   0),
        (  0,   0, 192), (192, 192,   0), (  0, 192, 192), (192,   0, 192)
    ]
    return palette[i % len(palette)]

def render_mask_overlay(
    image_path: str,
    candidates: List[Dict[str, Any]],
    max_width: int = 1024,
) -> Dict[str, str]:
    """
    Render labeled overlay for mask candidates on the image.
    Returns dict with overlay_abs_path and overlay_web_path.
    """
    # Load image (handles local files, URLs, and Supabase storage paths)
    image_bgr = _load_image_bgr(image_path, cv2.IMREAD_COLOR)

    # Resize if wider than max_width while preserving aspect ratio
    img_height, img_width = image_bgr.shape[:2]
    if max_width and img_width > max_width:
        scale = max_width / float(img_width)
        new_w = int(img_width * scale)
        new_h = int(img_height * scale)
        image_bgr = cv2.resize(image_bgr, (new_w, new_h), interpolation=cv2.INTER_AREA)
        img_width, img_height = new_w, new_h

    overlay = image_bgr.copy()
    min_dimension = min(img_width, img_height)
    # Base scaling then doubled as requested
    base_font_scale = max(0.15, min(0.6, min_dimension / 1800.0))
    font_scale = base_font_scale * 2.0
    padding = max(3, int(6 * font_scale))

    labels_to_draw = []

    # First pass: draw all mask fills and contours
    for i, cand in enumerate(candidates, start=1):
        try:
            mask_img = _load_image_bgr(cand["binary_mask_path"], cv2.IMREAD_GRAYSCALE)
        except Exception:
            continue

        if mask_img.shape[:2] != (img_height, img_width):
            mask_img = cv2.resize(mask_img, (img_width, img_height), interpolation=cv2.INTER_NEAREST)

        mask_id = cand.get("mask_id", f"M{i}")
        try:
            mask_num = int(re.findall(r'\d+', mask_id)[0])
            color_index = (mask_num - 1)
        except (IndexError, ValueError):
            color_index = (i - 1)
        color = _color_from_index(color_index)

        color_layer = np.zeros_like(overlay)
        color_layer[mask_img > 0] = color
        overlay = cv2.addWeighted(overlay, 1.0, color_layer, 0.5, 0)

        contours, _ = cv2.findContours(mask_img, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        cv2.drawContours(overlay, contours, -1, color, 3)

        M = cv2.moments(mask_img)
        cx = int(M["m10"] / M["m00"]) if M["m00"] != 0 else int(cand["bbox"][0] + cand["bbox"][2] / 2)
        cy = int(M["m01"] / M["m00"]) if M["m00"] != 0 else int(cand["bbox"][1] + cand["bbox"][3] / 2)

        labels_to_draw.append({
            "label": mask_id, "color": color, "cx": cx, "cy": cy,
            "mask": (mask_img > 0).astype(np.uint8)
        })

    # Precompute union of all masks to avoid placing labels over other masks
    union_all = np.zeros((img_height, img_width), dtype=np.uint8)
    if labels_to_draw:
        for li in labels_to_draw:
            if li.get("mask") is not None:
                union_all |= li["mask"]

    # Second pass: draw all labels
    font = cv2.FONT_HERSHEY_SIMPLEX
    thickness = max(1, int(2 * font_scale))
    label_positions = []

    for label_info in labels_to_draw:
        label = label_info["label"]
        color = label_info["color"]
        cx, cy = label_info["cx"], label_info["cy"]
        (text_width, text_height), _ = cv2.getTextSize(label, font, font_scale, thickness)

        # Compute a safe placement fully inside the mask using distance transform
        mask_bool = label_info.get("mask")
        if mask_bool is not None:
            mask_u8 = (mask_bool.astype(np.uint8))
            dist = cv2.distanceTransform(mask_u8, cv2.DIST_L2, 5)
        else:
            dist = None

        # Helper: choose a border color that contrasts with the mask color
        def _contrasting_border(bgr: tuple) -> tuple:
            b, g, r = int(bgr[0]), int(bgr[1]), int(bgr[2])
            # Perceptual luminance (approx.)
            luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
            return (0, 0, 0) if luminance > 160 else (255, 255, 255)

        required_radius = int(max(np.hypot(text_width / 2, text_height / 2), padding + 2))

        # Spiral search but require the entire label rect to be within the eroded/safe region of this mask
        found_pos = False
        for r in range(0, max(img_width, img_height) // 4, max(6, int(10 * font_scale))):
            if found_pos:
                break
            for angle in range(0, 360, 30):
                if r == 0:
                    test_cx, test_cy = cx, cy
                else:
                    rad = np.deg2rad(angle)
                    test_cx = int(cx + r * np.cos(rad))
                    test_cy = int(cy + r * np.sin(rad))

                rx1 = test_cx - text_width // 2 - padding
                ry1 = test_cy - text_height // 2 - padding
                rx2 = test_cx + text_width // 2 + padding
                ry2 = test_cy + text_height // 2 + padding

                if rx1 < 0 or ry1 < 0 or rx2 >= img_width or ry2 >= img_height:
                    continue

                # Ensure label fully inside its own mask by checking distance transform at center
                if dist is not None:
                    if test_cx < 0 or test_cx >= dist.shape[1] or test_cy < 0 or test_cy >= dist.shape[0]:
                        continue
                    if dist[test_cy, test_cx] < required_radius:
                        continue

                # Check overlap with previously placed labels
                overlaps = any(not (rx2 < px1 or rx1 > px2 or ry2 < py1 or ry1 > py2) for px1, py1, px2, py2 in label_positions)
                if overlaps:
                    continue

                # Found a good spot
                cx, cy = test_cx, test_cy
                found_pos = True
                break

        # Draw label box and text with bounds checks
        rect_x1, rect_y1 = cx - text_width // 2 - padding, cy - text_height // 2 - padding
        rect_x2, rect_y2 = cx + text_width // 2 + padding, cy + text_height // 2 + padding

        # Clamp to image bounds
        rect_x1 = max(0, min(img_width - 1, rect_x1))
        rect_y1 = max(0, min(img_height - 1, rect_y1))
        rect_x2 = max(0, min(img_width - 1, rect_x2))
        rect_y2 = max(0, min(img_height - 1, rect_y2))

        # Skip if degenerate
        if rect_x2 <= rect_x1 or rect_y2 <= rect_y1:
            continue

        label_positions.append((rect_x1, rect_y1, rect_x2, rect_y2))

        # Filled background (semi-transparent black) for readability
        sub_array = overlay[rect_y1:rect_y2, rect_x1:rect_x2]
        if sub_array.size > 0:
            black_rect = np.full(sub_array.shape, (0, 0, 0), dtype=np.uint8)
            res = cv2.addWeighted(sub_array, 0.5, black_rect, 0.5, 1.0)
            if res is not None:
                overlay[rect_y1:rect_y2, rect_x1:rect_x2] = res

        # Border matches mask contour color; thickness doubled; text remains white
        border_color = tuple(int(c) for c in color)
        cv2.rectangle(overlay, (rect_x1, rect_y1), (rect_x2, rect_y2), border_color, max(2, int(4 * font_scale)))
        cv2.putText(overlay, label, (cx - text_width // 2, cy + text_height // 2), font, font_scale, (255, 255, 255), thickness, cv2.LINE_AA)

    # Save the final overlay image
    uid = str(uuid.uuid4())
    out_dir = _auto_mask_dir()
    overlay_filename = f"overlay_{uid}.jpg"
    overlay_abs_path = out_dir / overlay_filename
    cv2.imwrite(str(overlay_abs_path), overlay, [int(cv2.IMWRITE_JPEG_QUALITY), 90])

    return {
        "overlay_abs_path": str(overlay_abs_path),
        "overlay_web_path": _resolve_web_path(overlay_abs_path)
    }

# --- Exemplar Overlay Rendering ---
def render_exemplar_overlay(
    image_path: str,
    binary_mask_path: str,
    label_text: str = "EX",
    max_width: int = 1024,
) -> Dict[str, str]:
    """
    Render an overlay for the exemplar image with its binary mask and label.
    Returns dict with overlay_abs_path and overlay_web_path.
    """
    # Load images (handles local files, URLs, and Supabase storage paths)
    image_bgr = _load_image_bgr(image_path, cv2.IMREAD_COLOR)
    mask_img = _load_image_bgr(binary_mask_path, cv2.IMREAD_GRAYSCALE)

    img_h, img_w = image_bgr.shape[:2]
    if max_width and img_w > max_width:
        scale = max_width / float(img_w)
        new_w = int(img_w * scale)
        new_h = int(img_h * scale)
        image_bgr = cv2.resize(image_bgr, (new_w, new_h), interpolation=cv2.INTER_AREA)
        mask_img = cv2.resize(mask_img, (new_w, new_h), interpolation=cv2.INTER_NEAREST)
        img_w, img_h = new_w, new_h

    overlay = image_bgr.copy()

    color = (0, 165, 255)  # Orange-ish for exemplar
    color_layer = np.zeros_like(overlay)
    color_layer[mask_img > 0] = color
    overlay = cv2.addWeighted(overlay, 1.0, color_layer, 0.5, 0)

    contours, _ = cv2.findContours(mask_img, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    cv2.drawContours(overlay, contours, -1, color, 3)

    # Label at centroid or bbox center
    M = cv2.moments(mask_img)
    if M["m00"] != 0:
        cx = int(M["m10"] / M["m00"])
        cy = int(M["m01"] / M["m00"]) 
    else:
        ys, xs = np.where(mask_img > 0)
        cx = int(xs.mean()) if xs.size else img_w // 2
        cy = int(ys.mean()) if ys.size else img_h // 2

    min_dimension = min(img_w, img_h)
    base_font_scale = max(0.2, min(0.8, min_dimension / 1200.0))
    font_scale = base_font_scale * 2.0
    padding = max(3, int(6 * font_scale))
    font = cv2.FONT_HERSHEY_SIMPLEX
    thickness = max(1, int(2 * font_scale))

    (text_width, text_height), _ = cv2.getTextSize(label_text, font, font_scale, thickness)

    # Place label inside mask using distance transform
    mask_u8 = (mask_img > 0).astype(np.uint8)
    dist = cv2.distanceTransform(mask_u8, cv2.DIST_L2, 5)
    required_radius = int(max(np.hypot(text_width / 2, text_height / 2), padding + 2))

    def _contrasting_border(bgr: tuple) -> tuple:
        b, g, r = bgr
        luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
        return (0, 0, 0) if luminance > 160 else (255, 255, 255)

    found = False
    for r in range(0, max(img_w, img_h) // 4, max(6, int(10 * font_scale))):
        if found:
            break
        for angle in range(0, 360, 30):
            if r == 0:
                test_cx, test_cy = cx, cy
            else:
                rad = np.deg2rad(angle)
                test_cx = int(cx + r * np.cos(rad))
                test_cy = int(cy + r * np.sin(rad))

            rx1 = test_cx - text_width // 2 - padding
            ry1 = test_cy - text_height // 2 - padding
            rx2 = test_cx + text_width // 2 + padding
            ry2 = test_cy + text_height // 2 + padding

            if rx1 < 0 or ry1 < 0 or rx2 >= img_w or ry2 >= img_h:
                continue
            if dist[test_cy, test_cx] < required_radius:
                continue
            cx, cy = test_cx, test_cy
            found = True
            break

    rect_x1, rect_y1 = cx - text_width // 2 - padding, cy - text_height // 2 - padding
    rect_x2, rect_y2 = cx + text_width // 2 + padding, cy + text_height // 2 + padding

    # Clamp to image bounds
    rect_x1 = max(0, min(img_w - 1, rect_x1))
    rect_y1 = max(0, min(img_h - 1, rect_y1))
    rect_x2 = max(0, min(img_w - 1, rect_x2))
    rect_y2 = max(0, min(img_h - 1, rect_y2))

    # Draw background only if region is non-empty
    if rect_x2 > rect_x1 and rect_y2 > rect_y1:
        sub_array = overlay[rect_y1:rect_y2, rect_x1:rect_x2]
        if sub_array.size > 0:
            black_rect = np.full(sub_array.shape, (0, 0, 0), dtype=np.uint8)
            res = cv2.addWeighted(sub_array, 0.5, black_rect, 0.5, 1.0)
            if res is not None:
                overlay[rect_y1:rect_y2, rect_x1:rect_x2] = res

    # Border matches mask contour color; thickness doubled; text remains white
    border_color = color
    cv2.rectangle(overlay, (rect_x1, rect_y1), (rect_x2, rect_y2), border_color, max(2, int(4 * font_scale)))
    cv2.putText(overlay, label_text, (rect_x1 + padding, rect_y2 - padding), font, font_scale, (255, 255, 255), thickness, cv2.LINE_AA)

    uid = str(uuid.uuid4())
    out_dir = _auto_mask_dir()
    overlay_filename = f"overlay_exemplar_{uid}.jpg"
    overlay_abs_path = out_dir / overlay_filename
    cv2.imwrite(str(overlay_abs_path), overlay, [int(cv2.IMWRITE_JPEG_QUALITY), 90])

    return {
        "overlay_abs_path": str(overlay_abs_path),
        "overlay_web_path": _resolve_web_path(overlay_abs_path),
    }

