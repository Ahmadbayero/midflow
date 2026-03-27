"""
Annotated Image Generator

Creates images with mask overlays and labels for instruction-based image editing.
When a user selects objects to remove, this generates an annotated version of the image
with colored outlines and "Object 1", "Object 2", etc. labels that AI models can understand.
"""

from __future__ import annotations

import os
import logging
from typing import Any, Dict, List, Optional, Tuple

from ai.utils.image_loader import load_image_pil, get_absolute_path

logger = logging.getLogger(__name__)

# Colors for object outlines (bright, distinct colors)
OBJECT_COLORS = [
    (255, 0, 0),      # Red
    (0, 255, 0),      # Green
    (0, 0, 255),      # Blue
    (255, 255, 0),    # Yellow
    (255, 0, 255),    # Magenta
    (0, 255, 255),    # Cyan
    (255, 128, 0),    # Orange
    (128, 0, 255),    # Purple
]


def generate_annotated_image(
    image_path: str,
    mask_paths: List[str],
    output_path: str,
    outline_width: int = 4,
    label_prefix: str = "Object",
) -> str:
    """Generate an annotated image with mask overlays and labels.
    
    Requires numpy and scipy. If not available, use generate_annotated_image_simple instead.
    
    Args:
        image_path: Path to the original image
        mask_paths: List of paths to binary mask images (white = selected area)
        output_path: Path to save the annotated image
        outline_width: Width of the outline stroke
        label_prefix: Prefix for labels (e.g., "Object" -> "Object 1", "Object 2")
    
    Returns:
        Path to the annotated image
    """
    # Lazy imports - these may not be available in all containers
    import numpy as np
    from scipy import ndimage
    from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont
    
    # Load the original image (handles local files, URLs, and Supabase storage paths)
    img = load_image_pil(image_path, "RGBA")
    draw = ImageDraw.Draw(img)
    
    def _load_font(size: int):
        try:
            return ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", size)
        except OSError:
            try:
                return ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", size)
            except OSError:
                return ImageFont.load_default()
    
    for idx, mask_path in enumerate(mask_paths):
        color = OBJECT_COLORS[idx % len(OBJECT_COLORS)]
        label = f"{label_prefix} {idx + 1}"
        
        try:
            # Load mask (handles local files, URLs, and Supabase storage paths)
            mask = load_image_pil(mask_path, "L")
            
            # Resize mask if needed to match image size
            if mask.size != img.size:
                mask = mask.resize(img.size, Image.NEAREST)
            
            mask_array = np.array(mask)
            
            # Dilate and erode to get outline
            dilated = ndimage.binary_dilation(mask_array > 127, iterations=outline_width)
            eroded = ndimage.binary_erosion(mask_array > 127, iterations=1)
            outline = dilated & ~eroded
            
            # Draw the outline on the image
            outline_mask = Image.fromarray((outline * 255).astype(np.uint8), mode="L")
            
            # Create a 50% transparent colored fill for the mask area
            # Using alpha=128 (50%) for good visibility while still showing the object underneath
            fill_overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
            fill_mask = Image.fromarray((mask_array > 127).astype(np.uint8) * 255, mode="L")
            colored_fill = Image.new("RGBA", img.size, (*color, 128))  # 50% transparent
            fill_overlay = Image.composite(colored_fill, fill_overlay, fill_mask)
            img = Image.alpha_composite(img, fill_overlay)
            
            # Create a colored overlay for the outline (solid)
            outline_overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
            overlay_pixels = outline_overlay.load()
            outline_pixels = outline_mask.load()
            
            for y in range(img.height):
                for x in range(img.width):
                    if outline_pixels[x, y] > 127:
                        overlay_pixels[x, y] = (*color, 255)
            
            # Composite the outline onto the image
            img = Image.alpha_composite(img, outline_overlay)
            draw = ImageDraw.Draw(img)
            
            y_coords, x_coords = np.where(mask_array > 127)
            if len(x_coords) > 0 and len(y_coords) > 0:
                min_x = int(x_coords.min())
                max_x = int(x_coords.max()) + 1
                min_y = int(y_coords.min())
                max_y = int(y_coords.max()) + 1
                bbox_w = max(1, max_x - min_x)
                bbox_h = max(1, max_y - min_y)

                def _measure(txt: str, fnt: ImageFont.ImageFont) -> Tuple[int, int]:
                    bb = draw.textbbox((0, 0), txt, font=fnt)
                    return int(bb[2] - bb[0]), int(bb[3] - bb[1])

                def _fit_label(max_w: int, max_h: int) -> Tuple[str, ImageFont.ImageFont, int, int, int, int]:
                    min_size = 8
                    hi = min(256, max(10, int(min(max_w, max_h) * 0.6)))
                    size = hi
                    txt = label
                    while size >= min_size:
                        fnt = _load_font(size)
                        tw, th = _measure(txt, fnt)
                        pad = max(4, int(th * 0.22))
                        bw = min(8, max(1, int(th * 0.08)))
                        if (tw + 2 * pad) <= max_w and (th + 2 * pad) <= max_h:
                            return txt, fnt, pad, bw, tw, th
                        size -= 1

                    fnt = _load_font(min_size)
                    tw, th = _measure(txt, fnt)
                    pad = max(3, int(th * 0.2))
                    bw = min(6, max(1, int(th * 0.08)))
                    max_text_w = max(1, int(max_w - 2 * pad))
                    if max_text_w <= 1 or (th + 2 * pad) > max_h:
                        return "", fnt, pad, bw, 0, 0
                    ell = "…"
                    base = txt
                    while len(base) > 1:
                        cand = base + ell
                        cw, _ch = _measure(cand, fnt)
                        if cw <= max_text_w:
                            return cand, fnt, pad, bw, cw, th
                        base = base[:-1]
                    cand = ell
                    cw, _ch = _measure(cand, fnt)
                    if cw <= max_text_w:
                        return cand, fnt, pad, bw, cw, th
                    return "", fnt, pad, bw, 0, 0

                label_fit, font, padding, border_w, text_width, text_height = _fit_label(bbox_w, bbox_h)
                if not label_fit:
                    continue

                box_w = int(text_width + 2 * padding)
                box_h = int(text_height + 2 * padding)
                bg_left = int(min_x + (bbox_w - box_w) // 2)
                bg_top = int(min_y + (bbox_h - box_h) // 2)
                bg_bbox = [bg_left, bg_top, bg_left + box_w, bg_top + box_h]

                clamp_left = int(min_x + max(0, border_w))
                clamp_top = int(min_y + max(0, border_w))
                clamp_right = int(max_x - max(0, border_w))
                clamp_bottom = int(max_y - max(0, border_w))
                if clamp_right <= clamp_left or clamp_bottom <= clamp_top:
                    clamp_left, clamp_top, clamp_right, clamp_bottom = min_x, min_y, max_x, max_y

                if bg_bbox[0] < clamp_left:
                    dx = clamp_left - bg_bbox[0]
                    bg_bbox[0] += dx
                    bg_bbox[2] += dx
                if bg_bbox[1] < clamp_top:
                    dy = clamp_top - bg_bbox[1]
                    bg_bbox[1] += dy
                    bg_bbox[3] += dy
                if bg_bbox[2] > clamp_right:
                    dx = bg_bbox[2] - clamp_right
                    bg_bbox[0] -= dx
                    bg_bbox[2] -= dx
                if bg_bbox[3] > clamp_bottom:
                    dy = bg_bbox[3] - clamp_bottom
                    bg_bbox[1] -= dy
                    bg_bbox[3] -= dy

                overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
                odraw = ImageDraw.Draw(overlay)
                odraw.rectangle(bg_bbox, fill=(0, 0, 0, 128))
                odraw.rectangle(bg_bbox, outline=(*color, 255), width=border_w)
                img = Image.alpha_composite(img, overlay)
                draw = ImageDraw.Draw(img)
                draw.text((int(bg_bbox[0] + padding), int(bg_bbox[1] + padding)), label_fit, fill=(255, 255, 255, 255), font=font)
                
        except Exception as e:
            logger.warning(f"[annotate] Failed to process mask {mask_path}: {e}")
            continue
    
    # Ensure output directory exists
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    
    # Save as PNG to preserve transparency
    img_rgb = img.convert("RGB")
    img_rgb.save(output_path, "PNG")
    
    logger.info(f"[annotate] Generated annotated image: {output_path} with {len(mask_paths)} objects")
    return output_path


def generate_annotated_image_simple(
    image_path: str,
    mask_paths: List[str],
    output_path: str,
    draw_mask_overlay: bool = True,
    boxes: Optional[List[Dict[str, Any]]] = None,
) -> str:
    """Simplified version without scipy dependency - uses PIL only.
    
    Args:
        image_path: Path to the original image
        mask_paths: List of paths to binary mask images (white = selected area)
        output_path: Path to save the annotated image
    
    Returns:
        Path to the annotated image
    """
    from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont
    
    # Load the original image (handles local files, URLs, and Supabase storage paths)
    img = load_image_pil(image_path, "RGBA")
    draw = ImageDraw.Draw(img)
    
    def _load_font(size: int):
        try:
            return ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", size)
        except OSError:
            try:
                return ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", size)
            except OSError:
                try:
                    return ImageFont.truetype("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf", size)
                except OSError:
                    try:
                        # Pillow>=10 supports size=... and returns a scalable FreeTypeFont
                        return ImageFont.load_default(size=size)
                    except TypeError:
                        return ImageFont.load_default()

    def _mask_to_binary(m: Image.Image) -> Image.Image:
        mm = m
        if mm.mode != "L":
            mm = mm.convert("L")
        return mm.point(lambda p: 255 if p > 127 else 0)

    def _draw_outline(base: Image.Image, mask_binary: Image.Image, rgb: Tuple[int, int, int], width: int) -> Image.Image:
        w = max(1, int(width))
        dil = mask_binary
        ero = mask_binary
        for _ in range(w):
            dil = dil.filter(ImageFilter.MaxFilter(3))
            ero = ero.filter(ImageFilter.MinFilter(3))
        ring = ImageChops.subtract(dil, ero)
        alpha = ring.point(lambda p: 255 if p > 0 else 0)
        layer = Image.new("RGBA", base.size, (*rgb, 255))
        layer.putalpha(alpha)
        return Image.alpha_composite(base, layer)

    def _draw_box(base: Image.Image, bx: int, by: int, bw: int, bh: int, rgb: Tuple[int, int, int], width: int) -> Image.Image:
        overlay = Image.new("RGBA", base.size, (0, 0, 0, 0))
        odraw = ImageDraw.Draw(overlay)
        odraw.rectangle([int(bx), int(by), int(bx + bw), int(by + bh)], outline=(*rgb, 255), width=max(1, int(width)))
        return Image.alpha_composite(base, overlay)

    def _draw_box_label(base: Image.Image, label: str, bx: int, by: int, bw: int, bh: int, rgb: Tuple[int, int, int]) -> Image.Image:
        if not label:
            return base
        dd = ImageDraw.Draw(base)

        def _measure(txt: str, fnt: ImageFont.ImageFont) -> Tuple[int, int]:
            bb = dd.textbbox((0, 0), txt, font=fnt)
            return int(bb[2] - bb[0]), int(bb[3] - bb[1])

        max_w = max(1, int(bw))
        max_h = max(1, int(bh))
        min_size = 8
        hi = min(128, max(10, int(min(max_w, max_h) * 0.35)))
        size = hi
        best = None
        while size >= min_size:
            fnt = _load_font(size)
            tw, th = _measure(label, fnt)
            pad = max(4, int(th * 0.22))
            if (tw + 2 * pad) <= max_w and (th + 2 * pad) <= max_h:
                best = (fnt, tw, th, pad)
                break
            size -= 1
        if not best:
            fnt = _load_font(min_size)
            tw, th = _measure(label, fnt)
            pad = max(3, int(th * 0.2))
            best = (fnt, tw, th, pad)

        font, tw, th, pad = best
        box_w = int(tw + 2 * pad)
        box_h = int(th + 2 * pad)
        bg_left = int(bx + max(0, min(bw - box_w, pad)))
        bg_top = int(by + max(0, min(bh - box_h, pad)))
        text_x = int(bg_left + pad)
        text_y = int(bg_top + pad)

        stroke_w = max(1, min(4, int(th * 0.12)))
        for dx in range(-stroke_w, stroke_w + 1):
            for dy in range(-stroke_w, stroke_w + 1):
                if dx == 0 and dy == 0:
                    continue
                dd.text((text_x + dx, text_y + dy), label, fill=(0, 0, 0, 255), font=font)
        dd.text((text_x, text_y), label, fill=(255, 255, 255, 255), font=font)
        return base

    for idx, mask_path in enumerate(mask_paths):
        color = OBJECT_COLORS[idx % len(OBJECT_COLORS)]
        # Sequential labels matching frontend editor display: "Object 1", "Object 2", etc.
        label = f"Object {idx + 1}"
        
        try:
            # Load mask (handles local files, URLs, and Supabase storage paths)
            mask = load_image_pil(mask_path, "L")
            
            # Resize mask if needed
            if mask.size != img.size:
                mask = mask.resize(img.size, Image.NEAREST)

            mask_bin = _mask_to_binary(mask)
            
            if draw_mask_overlay:
                # Create a semi-transparent colored overlay using PIL only (no numpy)
                # Using low alpha (64 = 25%) so the model can see the actual object underneath
                
                # Create a solid color image for the overlay
                color_layer = Image.new("RGBA", img.size, (*color, 255))
                
                # Scale the mask to 50% opacity (0-255 -> 0-64)
                # point() applies a lookup table to each pixel
                alpha_mask = mask.point(lambda p: 128 if p > 127 else 0)
                
                # Use the scaled mask as the alpha channel for the color layer
                color_layer.putalpha(alpha_mask)
                
                # Alpha composite the semi-transparent color overlay onto the image
                img = Image.alpha_composite(img, color_layer)
                draw = ImageDraw.Draw(img)

            try:
                outline_w = max(3, min(12, int(min(img.width, img.height) * 0.004)))
                img = _draw_outline(img, mask_bin, color, outline_w)
                draw = ImageDraw.Draw(img)
            except Exception:
                pass
            
            # Find centroid for label using PIL (no numpy)
            # Get bounding box of the mask
            mask_bbox = mask_bin.getbbox()
            if mask_bbox:
                center_x = (mask_bbox[0] + mask_bbox[2]) // 2
                center_y = (mask_bbox[1] + mask_bbox[3]) // 2

                bbox_w = max(1, int(mask_bbox[2] - mask_bbox[0]))
                bbox_h = max(1, int(mask_bbox[3] - mask_bbox[1]))
                img_area = int(img.width * img.height)
                target_area = max(64, int(0.18 * float(bbox_w * bbox_h)))
                target_area = min(target_area, max(64, int(0.012 * float(img_area))))

                lo = 10
                hi = max(10, min(img.width, img.height))
                hi = min(hi, max(10, int(min(img.width, img.height) * 0.07)))
                hi = min(hi, max(10, int(min(bbox_w, bbox_h) * 0.35)))
                best_size = lo
                best_area = 0
                for _ in range(14):
                    mid = (lo + hi) // 2
                    font_mid = _load_font(mid)
                    text_bbox_mid = draw.textbbox((0, 0), label, font=font_mid)
                    tw = int(text_bbox_mid[2] - text_bbox_mid[0])
                    th = int(text_bbox_mid[3] - text_bbox_mid[1])
                    pad_mid = max(6, int(th * 0.25))
                    box_w_mid = tw + 2 * pad_mid
                    box_h_mid = th + 2 * pad_mid
                    area_mid = box_w_mid * box_h_mid
                    fits = (box_w_mid <= bbox_w) and (box_h_mid <= bbox_h)
                    if fits and area_mid <= target_area:
                        best_size = mid
                        best_area = area_mid
                        lo = mid + 1
                    else:
                        hi = mid - 1
                    if lo > hi:
                        break

                font = _load_font(best_size)

                def _measure(txt: str, fnt: ImageFont.ImageFont) -> Tuple[int, int]:
                    bb = draw.textbbox((0, 0), txt, font=fnt)
                    return int(bb[2] - bb[0]), int(bb[3] - bb[1])

                def _fit_label(max_w: int, max_h: int) -> Tuple[str, ImageFont.ImageFont, int, int, int, int]:
                    min_size = 8
                    size = max(min_size, int(best_size))
                    txt = label
                    while size >= min_size:
                        fnt = _load_font(size)
                        tw, th = _measure(txt, fnt)
                        pad = max(4, int(th * 0.22))
                        bw = min(8, max(1, int(th * 0.08)))
                        if (tw + 2 * pad) <= max_w and (th + 2 * pad) <= max_h:
                            return txt, fnt, pad, bw, tw, th
                        size -= 1

                    fnt = _load_font(min_size)
                    tw, th = _measure(txt, fnt)
                    pad = max(3, int(th * 0.2))
                    bw = min(6, max(1, int(th * 0.08)))
                    if (tw + 2 * pad) <= max_w and (th + 2 * pad) <= max_h:
                        return txt, fnt, pad, bw, tw, th

                    max_text_w = max(1, int(max_w - 2 * pad))
                    if max_text_w <= 1 or (th + 2 * pad) > max_h:
                        return "", fnt, pad, bw, 0, 0

                    ell = "…"
                    base = txt
                    while len(base) > 1:
                        cand = base + ell
                        cw, _ch = _measure(cand, fnt)
                        if cw <= max_text_w:
                            return cand, fnt, pad, bw, cw, th
                        base = base[:-1]
                    cand = ell
                    cw, _ch = _measure(cand, fnt)
                    if cw <= max_text_w:
                        return cand, fnt, pad, bw, cw, th
                    return "", fnt, pad, bw, 0, 0

                label_fit, font, padding, border_w, text_width, text_height = _fit_label(bbox_w, bbox_h)
                if not label_fit:
                    continue

                box_w = int(text_width + 2 * padding)
                box_h = int(text_height + 2 * padding)

                # Center label box within the mask bbox
                bg_left = int(mask_bbox[0] + (bbox_w - box_w) // 2)
                bg_top = int(mask_bbox[1] + (bbox_h - box_h) // 2)
                bg_bbox = [bg_left, bg_top, bg_left + box_w, bg_top + box_h]

                # Clamp to ensure it stays inside the mask bbox (allowing for outline width)
                clamp_left = int(mask_bbox[0] + max(0, border_w))
                clamp_top = int(mask_bbox[1] + max(0, border_w))
                clamp_right = int(mask_bbox[2] - max(0, border_w))
                clamp_bottom = int(mask_bbox[3] - max(0, border_w))

                if clamp_right <= clamp_left or clamp_bottom <= clamp_top:
                    clamp_left, clamp_top, clamp_right, clamp_bottom = map(int, mask_bbox)

                if bg_bbox[0] < clamp_left:
                    dx = clamp_left - bg_bbox[0]
                    bg_bbox[0] += dx
                    bg_bbox[2] += dx
                if bg_bbox[1] < clamp_top:
                    dy = clamp_top - bg_bbox[1]
                    bg_bbox[1] += dy
                    bg_bbox[3] += dy
                if bg_bbox[2] > clamp_right:
                    dx = bg_bbox[2] - clamp_right
                    bg_bbox[0] -= dx
                    bg_bbox[2] -= dx
                if bg_bbox[3] > clamp_bottom:
                    dy = bg_bbox[3] - clamp_bottom
                    bg_bbox[1] -= dy
                    bg_bbox[3] -= dy

                text_x = int(bg_bbox[0] + padding)
                text_y = int(bg_bbox[1] + padding)
                
                overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
                odraw = ImageDraw.Draw(overlay)
                odraw.rectangle(bg_bbox, fill=(0, 0, 0, 128))
                odraw.rectangle(bg_bbox, outline=(*color, 128), width=border_w)
                img = Image.alpha_composite(img, overlay)
                draw = ImageDraw.Draw(img)
                
                # Draw white text for maximum visibility
                draw.text((text_x, text_y), label_fit, fill=(255, 255, 255, 255), font=font)
                
        except Exception as e:
            logger.warning(f"[annotate] Failed to process mask {mask_path}: {e}")
            continue

    if boxes:
        try:
            outline_w = max(3, min(12, int(min(img.width, img.height) * 0.004)))
        except Exception:
            outline_w = 4

        for idx, b in enumerate(list(boxes)):
            if not isinstance(b, dict):
                continue
            try:
                bx = int(float(b.get("x", 0)))
                by = int(float(b.get("y", 0)))
                bw = int(float(b.get("width", 0)))
                bh = int(float(b.get("height", 0)))
            except Exception:
                continue
            if bw <= 0 or bh <= 0:
                continue
            if bx < 0:
                bx = 0
            if by < 0:
                by = 0
            if bx >= img.width or by >= img.height:
                continue
            bw = min(bw, img.width - bx)
            bh = min(bh, img.height - by)

            color = OBJECT_COLORS[idx % len(OBJECT_COLORS)]
            raw_label = b.get("label")
            label = str(raw_label).strip() if isinstance(raw_label, str) and str(raw_label).strip() else f"Box {idx + 1}"
            img = _draw_box(img, bx, by, bw, bh, color, outline_w)
            img = _draw_box_label(img, label, bx, by, bw, bh, color)
    
    # Save
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    img.convert("RGB").save(output_path, "PNG")
    
    logger.info(f"[annotate] Generated annotated image: {output_path}")
    return output_path
