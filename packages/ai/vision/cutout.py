import os
from typing import Dict, Any, List
from PIL import Image, ImageDraw, ImageOps
import requests
from io import BytesIO
from urllib.parse import urlparse

# Default HTTP timeout for remote image/mask fetches (seconds) with robust parsing
_HTTP_TIMEOUT_ENV = (os.getenv("HTTP_TIMEOUT_SEC", "") or "").strip()
try:
    DEFAULT_HTTP_TIMEOUT_SEC = int(_HTTP_TIMEOUT_ENV) if _HTTP_TIMEOUT_ENV else 15
except ValueError:
    DEFAULT_HTTP_TIMEOUT_SEC = 15


def _get_absolute_path(path: str, static_root: str | None = None) -> str:
    """Resolve a potentially web-style path to a filesystem path in a backend-agnostic way.

    - If path starts with '/static/', use provided static_root or CWD as base.
    - If path is absolute, return as-is.
    - If path looks like a URL (http/https), return as-is (handled by caller).
    - Otherwise, make it absolute relative to CWD.
    """
    if path.startswith("http://") or path.startswith("https://"):
        return path
    if path.startswith("/static/") or path.startswith("static/"):
        base = static_root or os.getenv("STATIC_ROOT") or os.getcwd()
        if path.startswith("/static/"):
            rel = path[len("/static/") :]
        else:
            rel = path[len("static/") :]
        return os.path.join(base, rel)
    if os.path.isabs(path):
        return path
    return os.path.abspath(path)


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


def apply_cutout(image_path: str, selections: List[Dict[str, Any]], output_path: str, keep_selection: bool = False) -> str:
    """
    Applies a cutout effect to the given selections in an image.
    If keep_selection is False (default), the selected areas are made transparent.
    If keep_selection is True, the area outside the selections is made transparent.
    """
    abs_output_path = _create_output_dir(output_path)
    print("[cutout] apply_cutout.start", {"image_path": image_path, "output_path": abs_output_path, "keep_selection": keep_selection, "selections": len(selections)}, flush=True)

    try:
        # Load image from URL or filesystem. For http(s) /static/*, try local STATIC_ROOT first.
        if image_path.startswith("http://") or image_path.startswith("https://"):
            local_candidate = _resolve_local_static_from_url(image_path)
            if local_candidate and os.path.exists(local_candidate):
                image = Image.open(local_candidate).convert("RGBA")
            else:
                response = requests.get(image_path, timeout=DEFAULT_HTTP_TIMEOUT_SEC)
                response.raise_for_status()
                image_data = BytesIO(response.content)
                image = Image.open(image_data).convert("RGBA")
        else:
            abs_image_path = _get_absolute_path(image_path)
            image = Image.open(abs_image_path).convert("RGBA")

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


def apply_cutouts_with_masks(image_path: str, mask_paths: List[str], output_path: str, keep_selection: bool = False) -> str:
    """
    Applies a cutout effect using binary masks.
    If keep_selection is False (default), the masked areas are made transparent.
    If keep_selection is True, the area outside the masked areas is made transparent.
    """
    abs_output_path = _create_output_dir(output_path)
    print("[cutout] apply_cutouts_with_masks.start", {"image_path": image_path, "masks": len(mask_paths), "output_path": abs_output_path, "keep_selection": keep_selection}, flush=True)

    try:
        # Load image
        if image_path.startswith("http://") or image_path.startswith("https://"):
            local_candidate = _resolve_local_static_from_url(image_path)
            if local_candidate and os.path.exists(local_candidate):
                image = Image.open(local_candidate).convert("RGBA")
            else:
                response = requests.get(image_path, timeout=DEFAULT_HTTP_TIMEOUT_SEC)
                response.raise_for_status()
                image_data = BytesIO(response.content)
                image = Image.open(image_data).convert("RGBA")
        else:
            abs_image_path = _get_absolute_path(image_path)
            image = Image.open(abs_image_path).convert("RGBA")

        if not mask_paths:
            image.save(abs_output_path, "PNG")
            print("[cutout] apply_cutouts_with_masks.saved", {"output_path": abs_output_path, "note": "no_masks"}, flush=True)
            return output_path

        combined_mask = Image.new("L", image.size, 0)

        for mask_path in mask_paths:
            if mask_path.startswith("http://") or mask_path.startswith("https://"):
                local_candidate = _resolve_local_static_from_url(mask_path)
                if local_candidate and os.path.exists(local_candidate):
                    mask = Image.open(local_candidate).convert("L")
                else:
                    response = requests.get(mask_path, timeout=DEFAULT_HTTP_TIMEOUT_SEC)
                    response.raise_for_status()
                    mask_img_data = BytesIO(response.content)
                    mask = Image.open(mask_img_data).convert("L")
            else:
                abs_mask_path = _get_absolute_path(mask_path)
                mask = Image.open(abs_mask_path).convert("L")

            if mask.size != image.size:
                mask = mask.resize(image.size, Image.LANCZOS)

            combined_mask.paste(mask, (0, 0), mask)

        if not keep_selection:
            combined_mask = ImageOps.invert(combined_mask)

        image.putalpha(combined_mask)
        image.save(abs_output_path, "PNG")
        print("[cutout] apply_cutouts_with_masks.saved", {"output_path": abs_output_path}, flush=True)
        return output_path
    except Exception as e:
        # Surface errors to the caller (execution agent) so it can mark the step as failed
        raise RuntimeError(f"apply_cutouts_with_masks failed: {e}")


def apply_cutouts_with_masks_batch(batch_data: List[Dict[str, Any]], keep_selection: bool = False) -> List[str]:
    """
    Applies a cutout effect to a batch of images using corresponding binary masks.

    Args:
        batch_data (List[Dict[str, Any]]): A list of dictionaries, where each dictionary contains:
            - 'image_path': Path to the input image.
            - 'mask_paths': List of paths to the binary mask images.
            - 'output_path': Path to save the modified image.
        keep_selection (bool): If True, keeps the area defined by the masks; otherwise, removes it.

    Returns:
        List[str]: A list of paths to the generated output images.
    """
    output_paths: List[str] = []
    print("[cutout] apply_cutouts_with_masks_batch.start", {"items": len(batch_data), "keep_selection": keep_selection}, flush=True)
    for item in batch_data:
        try:
            apply_cutouts_with_masks(
                image_path=item['image_path'],
                mask_paths=item.get('mask_paths', []),
                output_path=item['output_path'],
                keep_selection=keep_selection,
            )
            output_paths.append(item['output_path'])
        except Exception as e:
            print(f"Error processing batch item {item.get('image_path')}: {e}")
    return output_paths
