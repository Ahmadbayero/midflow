import os
from typing import Dict, Any, List
from PIL import Image, ImageDraw, ImageOps
import requests
from io import BytesIO
from urllib.parse import urlparse

from ai.utils.image_loader import (
    get_absolute_path as _utils_get_absolute_path,
    load_image_pil,
)

# Default HTTP timeout for remote image/mask fetches (seconds) with robust parsing
_HTTP_TIMEOUT_ENV = (os.getenv("HTTP_TIMEOUT_SEC", "") or "").strip()
try:
    DEFAULT_HTTP_TIMEOUT_SEC = int(_HTTP_TIMEOUT_ENV) if _HTTP_TIMEOUT_ENV else 15
except ValueError:
    DEFAULT_HTTP_TIMEOUT_SEC = 15


def _is_supabase_storage_path(path: str) -> bool:
    """Check if the path is a Supabase storage path (relative URL)."""
    return path.startswith("/storage/v1/") or path.startswith("storage/v1/")


def _resolve_supabase_url(path: str) -> str | None:
    """Convert a Supabase storage path to a full URL using SUPABASE_URL env var.
    
    Handles paths like:
    - /storage/v1/object/sign/uploads/... (signed URLs)
    - /storage/v1/object/uploads/... (direct access)
    - /storage/v1/object/public/uploads/... (public URLs)
    """
    supabase_url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    if not supabase_url:
        return None
    # Normalize path to start with /
    p = path if path.startswith("/") else f"/{path}"
    return f"{supabase_url}{p}"


def _get_absolute_path(path: str, static_root: str | None = None) -> str:
    """Resolve a path using the shared ai.utils.image_loader helper.

    This supports:
    - Local /static and static:// paths
    - Absolute filesystem paths
    - HTTP/HTTPS URLs
    - Supabase storage paths (/storage/v1/...) with automatic signed URL generation
    """
    return _utils_get_absolute_path(path, static_root)


def _resolve_local_static_from_url(url: str, static_root: str | None = None) -> str | None:
    """If the given URL points to a /static/* resource, resolve it to a local filesystem
    path using STATIC_ROOT (shared volume). Returns the local path if it exists, else None.

    Works regardless of host (localhost, 127.0.0.1, etc.) by only inspecting the URL path.
    """
    try:
        parsed = urlparse(url)
        path = parsed.path or ""
    except Exception:
        return None

    if path.startswith("/static/") or path.startswith("static/"):
        base = static_root or os.getenv("STATIC_ROOT") or os.getcwd()
        if path.startswith("/static/"):
            rel = path[len("/static/") :]
        else:
            rel = path[len("static/") :]
        candidate = os.path.join(base, rel)
        if os.path.exists(candidate):
            return candidate
    return None


def _create_output_dir(output_path: str, static_root: str | None = None) -> str:
    abs_output_path = _get_absolute_path(output_path, static_root)
    output_dir = os.path.dirname(abs_output_path)
    if not os.path.exists(output_dir):
        os.makedirs(output_dir, exist_ok=True)
    return abs_output_path


def _load_image(image_path: str, mode: str = "RGBA") -> Image.Image:
    """Load an image from a path, delegating to the shared Supabase-aware loader."""
    return load_image_pil(image_path, mode)


def apply_cutout(image_path: str, selections: List[Dict[str, Any]], output_path: str, keep_selection: bool = False) -> str:
    """
    Applies a cutout effect to the given selections in an image.
    If keep_selection is False (default), the selected areas are made transparent.
    If keep_selection is True, the area outside the selections is made transparent.
    """
    abs_output_path = _create_output_dir(output_path)
    print("[cutout] apply_cutout.start", {"image_path": image_path, "output_path": abs_output_path, "keep_selection": keep_selection, "selections": len(selections)}, flush=True)

    try:
        # Load image (handles local files, URLs, and Supabase storage paths)
        image = _load_image(image_path, "RGBA")

        # Create a mask
        mask = Image.new("L", image.size, 0)
        draw = ImageDraw.Draw(mask)
        for sel in selections:
            x, y = int(sel.get('x', 0)), int(sel.get('y', 0))
            w, h = int(sel.get('width', 0)), int(sel.get('height', 0))
            draw.rectangle([x, y, x + w, y + h], fill=255)

        if not keep_selection:
            mask = ImageOps.invert(mask)

        image.putalpha(mask)
        image.save(abs_output_path, "PNG")
        print("[cutout] apply_cutout.saved", {"output_path": abs_output_path}, flush=True)

        return output_path
    except Exception as e:
        # Surface errors to the caller (execution agent) so it can mark the step as failed
        raise RuntimeError(f"apply_cutout failed: {e}")


def _get_mask_bbox(mask: Image.Image) -> tuple:
    """Get the bounding box of non-zero pixels in a mask image.
    Returns (left, top, right, bottom) or None if mask is empty."""
    # Get the bounding box of the non-zero region
    bbox = mask.getbbox()
    return bbox


def _load_mask_image(mask_path: str) -> Image.Image:
    """Load a mask from path (local, URL, or Supabase storage path)."""
    # Use _load_image with grayscale mode for masks
    return _load_image(mask_path, "L")


def apply_cutouts_with_masks(
    image_path: str,
    mask_paths: List[str],
    output_path: str,
    keep_selection: bool = False,
    crop_to_selection: bool = True,
    separate_outputs: bool = True,
) -> List[str]:
    """
    Applies a cutout effect using binary masks.
    If keep_selection is False (default), the masked areas are made transparent.
    If keep_selection is True, the area outside the masked areas is made transparent.
    
    If separate_outputs is True (default), each mask produces a separate cropped output.
    If crop_to_selection is True (default), outputs are cropped to the mask bounding box.
    
    Returns a list of output paths (one per mask if separate_outputs=True, otherwise one combined).
    """
    abs_output_path = _create_output_dir(output_path)
    print("[cutout] apply_cutouts_with_masks.start", {
        "image_path": image_path, 
        "masks": len(mask_paths), 
        "output_path": abs_output_path, 
        "keep_selection": keep_selection,
        "crop_to_selection": crop_to_selection,
        "separate_outputs": separate_outputs,
    }, flush=True)

    try:
        # Load image (handles local files, URLs, and Supabase storage paths)
        image = _load_image(image_path, "RGBA")

        if not mask_paths:
            image.save(abs_output_path, "PNG")
            print("[cutout] apply_cutouts_with_masks.saved", {"output_path": abs_output_path, "note": "no_masks"}, flush=True)
            return [output_path]

        output_paths: List[str] = []
        
        if separate_outputs and len(mask_paths) > 1:
            # Process each mask separately, producing individual cropped outputs
            base_path, ext = os.path.splitext(abs_output_path)
            for i, mask_path in enumerate(mask_paths):
                mask = _load_mask_image(mask_path)
                if mask.size != image.size:
                    mask = mask.resize(image.size, Image.LANCZOS)
                
                # Create a copy of the image for this mask
                img_copy = image.copy()
                
                # Apply the mask
                if keep_selection:
                    # Keep the masked area, make everything else transparent
                    img_copy.putalpha(mask)
                else:
                    # Remove the masked area (make transparent)
                    inverted_mask = ImageOps.invert(mask)
                    img_copy.putalpha(inverted_mask)
                
                # Crop to mask bounding box if requested
                if crop_to_selection:
                    bbox = _get_mask_bbox(mask)
                    if bbox:
                        img_copy = img_copy.crop(bbox)
                
                # Generate unique output path for each selection
                individual_output_path = f"{base_path}_sel{i+1}{ext}"
                img_copy.save(individual_output_path, "PNG")
                
                # Return the relative path format matching input
                rel_output = output_path.replace(os.path.basename(output_path), os.path.basename(individual_output_path))
                output_paths.append(rel_output)
                print("[cutout] apply_cutouts_with_masks.saved_individual", {"output_path": individual_output_path, "selection": i+1}, flush=True)
        else:
            # Combine all masks and produce a single output
            combined_mask = Image.new("L", image.size, 0)
            combined_bbox = None
            
            for mask_path in mask_paths:
                mask = _load_mask_image(mask_path)
                if mask.size != image.size:
                    mask = mask.resize(image.size, Image.LANCZOS)
                
                # Track the combined bounding box
                bbox = _get_mask_bbox(mask)
                if bbox:
                    if combined_bbox is None:
                        combined_bbox = list(bbox)
                    else:
                        combined_bbox[0] = min(combined_bbox[0], bbox[0])  # left
                        combined_bbox[1] = min(combined_bbox[1], bbox[1])  # top
                        combined_bbox[2] = max(combined_bbox[2], bbox[2])  # right
                        combined_bbox[3] = max(combined_bbox[3], bbox[3])  # bottom
                
                combined_mask.paste(mask, (0, 0), mask)

            if not keep_selection:
                combined_mask = ImageOps.invert(combined_mask)

            image.putalpha(combined_mask)
            
            # Crop to combined bounding box if requested
            if crop_to_selection and combined_bbox:
                image = image.crop(tuple(combined_bbox))
            
            image.save(abs_output_path, "PNG")
            output_paths.append(output_path)
            print("[cutout] apply_cutouts_with_masks.saved", {"output_path": abs_output_path}, flush=True)
        
        return output_paths
    except Exception as e:
        # Surface errors to the caller (execution agent) so it can mark the step as failed
        raise RuntimeError(f"apply_cutouts_with_masks failed: {e}")


def apply_cutouts_with_masks_batch(
    batch_data: List[Dict[str, Any]],
    keep_selection: bool = False,
    crop_to_selection: bool = True,
    separate_outputs: bool = True,
) -> List[str]:
    """
    Applies a cutout effect to a batch of images using corresponding binary masks.

    Args:
        batch_data (List[Dict[str, Any]]): A list of dictionaries, where each dictionary contains:
            - 'image_path': Path to the input image.
            - 'mask_paths': List of paths to the binary mask images.
            - 'output_path': Path to save the modified image.
        keep_selection (bool): If True, keeps the area defined by the masks; otherwise, removes it.
        crop_to_selection (bool): If True (default), crop outputs to the mask bounding box.
        separate_outputs (bool): If True (default), produce separate output for each mask.

    Returns:
        List[str]: A list of paths to the generated output images (may be more than batch_data
                   if separate_outputs is True and items have multiple masks).
    """
    output_paths: List[str] = []
    print("[cutout] apply_cutouts_with_masks_batch.start", {
        "items": len(batch_data), 
        "keep_selection": keep_selection,
        "crop_to_selection": crop_to_selection,
        "separate_outputs": separate_outputs,
    }, flush=True)
    for item in batch_data:
        try:
            # apply_cutouts_with_masks now returns a list of output paths
            item_outputs = apply_cutouts_with_masks(
                image_path=item['image_path'],
                mask_paths=item.get('mask_paths', []),
                output_path=item['output_path'],
                keep_selection=keep_selection,
                crop_to_selection=crop_to_selection,
                separate_outputs=separate_outputs,
            )
            output_paths.extend(item_outputs)
        except Exception as e:
            print(f"Error processing batch item {item.get('image_path')}: {e}")
    return output_paths
