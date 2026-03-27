from typing import Dict, Any, Optional
from fastapi import APIRouter, Header, HTTPException, Request

from ..celery_client import celery_app, record_task
from ..schemas import (
    CutoutRequest,
    CutoutsWithMasksRequest,
    CutoutsBatchRequest,
    VisionManualSegmentRequest,
    AutoMaskAndSelectRequest,
    AnnotateImageRequest,
    CropImageRequest,
    CompositeImageRegionRequest,
)
from ..auth import get_bearer_token
from .auth import verify_any_token
from ..redis_client import ensure_defaults, get_credits, consume_credits

from ..config import RATE_LIMIT_GLOBAL
from ..limiter import limiter

router = APIRouter(prefix="/v1/vision", tags=["vision"])


@router.post("/crop-image")
@limiter.limit(RATE_LIMIT_GLOBAL)
def vision_crop_image(request: Request, payload: CropImageRequest, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    try:
        import os
        import uuid
        from shared.models.artifacts import resolve_uri_to_path
        from ai.utils.image_loader import load_image_pil

        image_path = str(payload.image_path or "").strip()
        if not image_path:
            raise HTTPException(status_code=400, detail="Missing image_path")

        img = load_image_pil(image_path)
        width, height = img.size

        x = int(round(float(payload.x)))
        y = int(round(float(payload.y)))
        crop_width = int(round(float(payload.width)))
        crop_height = int(round(float(payload.height)))

        if crop_width <= 0 or crop_height <= 0:
            raise HTTPException(status_code=400, detail="Crop width and height must be greater than zero")
        if width <= 0 or height <= 0:
            raise HTTPException(status_code=400, detail="Source image has invalid dimensions")

        x = max(0, min(x, max(0, width - 1)))
        y = max(0, min(y, max(0, height - 1)))
        crop_width = min(crop_width, width - x)
        crop_height = min(crop_height, height - y)

        if crop_width <= 0 or crop_height <= 0:
            raise HTTPException(status_code=400, detail="Crop area is outside the source image bounds")

        static_root = os.getenv("STATIC_ROOT", "/static")
        out_uri = str(payload.output_uri or "").strip()
        if out_uri:
            out_path = resolve_uri_to_path(out_uri)
            try:
                if not os.path.abspath(out_path).startswith(os.path.abspath(static_root)):
                    out_path = os.path.join(static_root, "temp", f"crop_{uuid.uuid4().hex[:8]}.png")
            except Exception:
                out_path = os.path.join(static_root, "temp", f"crop_{uuid.uuid4().hex[:8]}.png")
        else:
            out_path = os.path.join(static_root, "temp", f"crop_{uuid.uuid4().hex[:8]}.png")

        root, ext = os.path.splitext(out_path)
        if not ext:
            out_path = root + ".png"
            ext = ".png"

        os.makedirs(os.path.dirname(out_path), exist_ok=True)

        cropped = img.crop((x, y, x + crop_width, y + crop_height))
        ext = ext.lower()
        if ext in {".jpg", ".jpeg"}:
            if cropped.mode not in {"RGB", "L"}:
                cropped = cropped.convert("RGB")
            cropped.save(out_path, format="JPEG")
        elif ext == ".webp":
            cropped.save(out_path, format="WEBP")
        else:
            if cropped.mode == "P":
                cropped = cropped.convert("RGBA")
            cropped.save(out_path, format="PNG")

        rel = out_path
        if out_path.startswith(static_root.rstrip("/") + "/"):
            rel = out_path[len(static_root.rstrip("/") + "/") :]
        rel = rel.lstrip("/")

        return {
            "success": True,
            "output_uri": f"static://{rel}",
            "output_path": f"/static/{rel}",
            "width": crop_width,
            "height": crop_height,
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/composite-image-region")
@limiter.limit(RATE_LIMIT_GLOBAL)
def vision_composite_image_region(request: Request, payload: CompositeImageRegionRequest, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    try:
        import os
        import uuid
        from PIL import Image
        from shared.models.artifacts import resolve_uri_to_path
        from ai.utils.image_loader import load_image_pil

        base_image_path = str(payload.base_image_path or "").strip()
        region_image_path = str(payload.region_image_path or "").strip()
        if not base_image_path or not region_image_path:
            raise HTTPException(status_code=400, detail="Missing base_image_path or region_image_path")

        base_img = load_image_pil(base_image_path)
        region_img = load_image_pil(region_image_path)
        base_width, base_height = base_img.size

        x = int(round(float(payload.x)))
        y = int(round(float(payload.y)))
        target_width = int(round(float(payload.width)))
        target_height = int(round(float(payload.height)))

        if target_width <= 0 or target_height <= 0:
            raise HTTPException(status_code=400, detail="Composite width and height must be greater than zero")

        x = max(0, min(x, max(0, base_width - 1)))
        y = max(0, min(y, max(0, base_height - 1)))
        target_width = min(target_width, base_width - x)
        target_height = min(target_height, base_height - y)
        if target_width <= 0 or target_height <= 0:
            raise HTTPException(status_code=400, detail="Composite area is outside the source image bounds")

        if region_img.size != (target_width, target_height):
            region_img = region_img.resize((target_width, target_height), Image.LANCZOS)

        static_root = os.getenv("STATIC_ROOT", "/static")
        out_uri = str(payload.output_uri or "").strip()
        if out_uri:
            out_path = resolve_uri_to_path(out_uri)
            try:
                if not os.path.abspath(out_path).startswith(os.path.abspath(static_root)):
                    out_path = os.path.join(static_root, "temp", f"composite_{uuid.uuid4().hex[:8]}.png")
            except Exception:
                out_path = os.path.join(static_root, "temp", f"composite_{uuid.uuid4().hex[:8]}.png")
        else:
            out_path = os.path.join(static_root, "temp", f"composite_{uuid.uuid4().hex[:8]}.png")

        root, ext = os.path.splitext(out_path)
        if not ext:
            out_path = root + ".png"
            ext = ".png"

        os.makedirs(os.path.dirname(out_path), exist_ok=True)

        composed = base_img.convert("RGBA")
        region_rgba = region_img.convert("RGBA")
        composed.alpha_composite(region_rgba, (x, y))

        ext = ext.lower()
        if ext in {".jpg", ".jpeg"}:
            composed.convert("RGB").save(out_path, format="JPEG")
        elif ext == ".webp":
            composed.save(out_path, format="WEBP")
        else:
            composed.save(out_path, format="PNG")

        rel = out_path
        if out_path.startswith(static_root.rstrip("/") + "/"):
            rel = out_path[len(static_root.rstrip("/") + "/") :]
        rel = rel.lstrip("/")

        return {
            "success": True,
            "output_uri": f"static://{rel}",
            "output_path": f"/static/{rel}",
            "width": base_width,
            "height": base_height,
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/annotate-image")
@limiter.limit(RATE_LIMIT_GLOBAL)
def vision_annotate_image(request: Request, payload: AnnotateImageRequest, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    try:
        import os
        import uuid
        from shared.models.artifacts import resolve_uri_to_path
        from ai.vision.annotate import generate_annotated_image_simple
        from PIL import Image

        image_uri = str(payload.image_uri or "").strip()
        if not image_uri:
            raise HTTPException(status_code=400, detail="Missing image_uri")
        raw_mask_uris = payload.mask_uris or []
        raw_mask_uris = [str(m).strip() for m in raw_mask_uris if isinstance(m, str) and str(m).strip()]
        mask_items = payload.mask_items or []
        raw_boxes = payload.boxes or []
        if not raw_mask_uris and not mask_items and not raw_boxes:
            raise HTTPException(status_code=400, detail="Missing mask_uris or boxes")

        static_root = os.getenv("STATIC_ROOT", "/static")

        def _write_rle_to_static_temp(md: Any) -> Optional[str]:
            try:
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
                return "static://temp/" + fname
            except Exception:
                return None

        final_mask_inputs: list[str] = []
        for it in mask_items:
            if not isinstance(it, dict):
                continue
            md = it.get("mask_data")
            mu = it.get("mask_uri")
            if isinstance(md, dict):
                local_uri = _write_rle_to_static_temp(md)
                if isinstance(local_uri, str) and local_uri:
                    final_mask_inputs.append(local_uri)
                    continue
            if isinstance(mu, str) and mu.strip():
                final_mask_inputs.append(mu.strip())

        # If mask_items include mask_data, they may be materialized into new temp URIs.
        # Appending raw_mask_uris again would duplicate masks and shift label numbering.
        has_any_mask_data = any(
            isinstance(it, dict) and isinstance(it.get("mask_data"), dict)
            for it in mask_items
        )
        if raw_mask_uris and (not mask_items or (not has_any_mask_data and not final_mask_inputs)):
            for u in raw_mask_uris:
                if u and u not in final_mask_inputs:
                    final_mask_inputs.append(u)

        boxes: list[dict] = []
        for b in raw_boxes:
            if not isinstance(b, dict):
                continue
            try:
                if "x" in b and "y" in b and "width" in b and "height" in b:
                    x = int(float(b.get("x") or 0))
                    y = int(float(b.get("y") or 0))
                    w = int(float(b.get("width") or 0))
                    h = int(float(b.get("height") or 0))
                elif "x1" in b and "y1" in b and "x2" in b and "y2" in b:
                    x1 = int(float(b.get("x1") or 0))
                    y1 = int(float(b.get("y1") or 0))
                    x2 = int(float(b.get("x2") or 0))
                    y2 = int(float(b.get("y2") or 0))
                    x = min(x1, x2)
                    y = min(y1, y2)
                    w = abs(x2 - x1)
                    h = abs(y2 - y1)
                else:
                    continue
                if w <= 0 or h <= 0:
                    continue
                label = b.get("label")
                if isinstance(label, str):
                    label = label.strip() or None
                else:
                    label = None
                boxes.append({"x": x, "y": y, "width": w, "height": h, "label": label})
            except Exception:
                continue

        if not final_mask_inputs and not boxes:
            raise HTTPException(status_code=400, detail="Missing mask_uris or boxes")

        # Decide output path under /static so frontend can load it.
        out_uri = (payload.output_uri or "").strip() if isinstance(payload.output_uri, str) else ""
        if out_uri:
            out_path = resolve_uri_to_path(out_uri)
            # Ensure path is under static root; otherwise write to /static/temp
            try:
                if not os.path.abspath(out_path).startswith(os.path.abspath(static_root)):
                    out_path = os.path.join(static_root, "temp", f"annotated_{uuid.uuid4().hex[:8]}.png")
            except Exception:
                out_path = os.path.join(static_root, "temp", f"annotated_{uuid.uuid4().hex[:8]}.png")
        else:
            out_path = os.path.join(static_root, "temp", f"annotated_{uuid.uuid4().hex[:8]}.png")

        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        annotated_path = generate_annotated_image_simple(
            image_path=image_uri,
            mask_paths=final_mask_inputs,
            output_path=out_path,
            draw_mask_overlay=bool(payload.draw_mask_overlay) if payload.draw_mask_overlay is not None else True,
            boxes=boxes or None,
        )
        if not annotated_path or not os.path.exists(annotated_path):
            raise HTTPException(status_code=500, detail="Failed to generate annotated image")

        rel = annotated_path
        if annotated_path.startswith(static_root.rstrip("/") + "/"):
            rel = annotated_path[len(static_root.rstrip("/") + "/") :]
        rel = rel.lstrip("/")
        static_uri = f"static://{rel}"
        web_path = f"/static/{rel}"
        return {"success": True, "annotated_uri": static_uri, "annotated_path": web_path}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/apply-cutout")
@limiter.limit(RATE_LIMIT_GLOBAL)
def vision_apply_cutout(request: Request, payload: CutoutRequest, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    kwargs = payload.model_dump()
    kwargs["owner_id"] = owner_id
    task = celery_app.send_task(
        "tasks.apply_cutout",
        kwargs=kwargs,
    )
    record_task(task.id, "vision.apply_cutout", payload.model_dump(), owner_id=owner_id, workflow_id=payload.workflow_id, step_id=payload.step_id)
    return {"task_id": task.id, "status": "queued"}


@router.post("/apply-cutouts-with-masks")
@limiter.limit(RATE_LIMIT_GLOBAL)
def vision_apply_cutouts_with_masks(request: Request, payload: CutoutsWithMasksRequest, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    kwargs = payload.model_dump()
    try:
        import os
        import uuid
        from PIL import Image
    except Exception:
        os = None  # type: ignore
        uuid = None  # type: ignore
        Image = None  # type: ignore

    static_root = os.getenv("STATIC_ROOT", "/static") if os else "/static"

    def _write_rle_to_static_temp(md: Any) -> Optional[str]:
        try:
            if not os or not uuid or not Image:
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

    raw_items = kwargs.get("mask_items") or []
    if isinstance(raw_items, list) and raw_items:
        materialized: list[str] = []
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
            kwargs["mask_paths"] = materialized
    kwargs["owner_id"] = owner_id
    task = celery_app.send_task(
        "tasks.apply_cutouts_with_masks",
        kwargs=kwargs,
    )
    record_task(task.id, "vision.apply_cutouts_with_masks", payload.model_dump(), owner_id=owner_id, workflow_id=payload.workflow_id, step_id=payload.step_id)
    return {"task_id": task.id, "status": "queued"}


@router.post("/apply-cutouts-with-masks-batch")
@limiter.limit(RATE_LIMIT_GLOBAL)
def vision_apply_cutouts_with_masks_batch(request: Request, payload: CutoutsBatchRequest, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    kwargs = payload.model_dump()
    try:
        import os
        import uuid
        from PIL import Image
    except Exception:
        os = None  # type: ignore
        uuid = None  # type: ignore
        Image = None  # type: ignore

    static_root = os.getenv("STATIC_ROOT", "/static") if os else "/static"

    def _write_rle_to_static_temp(md: Any) -> Optional[str]:
        try:
            if not os or not uuid or not Image:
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

    batch_data = kwargs.get("batch_data")
    if isinstance(batch_data, list) and batch_data:
        for row in batch_data:
            if not isinstance(row, dict):
                continue
            raw_items = row.get("mask_items") or []
            if not isinstance(raw_items, list) or not raw_items:
                continue
            materialized: list[str] = []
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
    kwargs["owner_id"] = owner_id
    task = celery_app.send_task(
        "tasks.apply_cutouts_with_masks_batch",
        kwargs=kwargs,
    )
    record_task(task.id, "vision.apply_cutouts_with_masks_batch", payload.model_dump(), owner_id=owner_id, workflow_id=payload.workflow_id, step_id=payload.step_id)
    return {"task_id": task.id, "status": "queued"}


@router.post("/auto-mask-and-select")
@limiter.limit(RATE_LIMIT_GLOBAL)
def vision_auto_mask_and_select(payload: AutoMaskAndSelectRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    raise HTTPException(status_code=410, detail="Disabled in MVP")


@router.post("/manual-segment")
@limiter.limit(RATE_LIMIT_GLOBAL)
def vision_manual_segment(payload: VisionManualSegmentRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    owner_id = claims.get("sub") or None
    if not owner_id:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    # Determine plan from claims and enforce 1 credit for free/anonymous
    plan = None
    try:
        plan = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan = None
    normalized_plan = (plan or "free").lower()
    if normalized_plan in {"free", "anon", "anonymous"}:
        guest_ref = request.cookies.get("guest_ref")
        ensure_defaults(owner_id, plan=normalized_plan, guest_ref=guest_ref)
        cur = get_credits(owner_id)
        if cur <= 0:
            raise HTTPException(status_code=403, detail="Insufficient credits. Upgrade to continue.")
        consume_credits(owner_id, 1)
    kwargs = payload.model_dump()
    kwargs["owner_id"] = owner_id
    # Ensure workflow/step IDs are passed
    if payload.workflow_id:
        kwargs["workflow_id"] = payload.workflow_id
    if payload.step_id:
        kwargs["step_id"] = payload.step_id

    task = celery_app.send_task(
        "tasks.manual_segment",
        kwargs=kwargs,
    )
    record_task(task.id, "vision.manual_segment", payload.model_dump(), owner_id=owner_id, workflow_id=payload.workflow_id, step_id=payload.step_id)
    return {"task_id": task.id, "status": "queued"}
