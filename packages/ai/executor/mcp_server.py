from __future__ import annotations

import asyncio
import os
from typing import Any, Dict, List, Optional

from mcp.server.fastmcp import FastMCP
from celery import Celery
from ai.executor.tool_registry import get_registry
from shared.models.toolspec import ToolSpec


# URI helpers ---------------------------------------------------------------
STATIC_SCHEME = "static://"


def static_uri_to_web_path(uri: str) -> str:
    """Convert static://foo/bar.png -> /static/foo/bar.png for downstream libs."""
    if uri.startswith(STATIC_SCHEME):
        return "/static/" + uri[len(STATIC_SCHEME) :].lstrip("/")
    return uri


def web_path_to_static_uri(path: str) -> str:
    """Convert /static/foo/bar.png -> static://foo/bar.png for artifact outputs."""
    if path.startswith("/static/"):
        return STATIC_SCHEME + path[len("/static/") :]
    if path.startswith("static/"):
        return STATIC_SCHEME + path[len("static/") :]
    return path


async def await_celery(task_id: str, *, poll_interval: float = 0.5, timeout: Optional[float] = None) -> Any:
    """Await a Celery AsyncResult by polling in an async loop."""
    import time

    started = time.monotonic()
    result = celery_app.AsyncResult(task_id)
    while True:
        if result.ready():
            # Prefer .result (available without blocking) over .get()
            return result.result
        if timeout is not None and (time.monotonic() - started) > timeout:
            raise TimeoutError(f"Celery task {task_id} timed out")
        await asyncio.sleep(poll_interval)


server = FastMCP("vision-mcp-server")

# Create a Celery client bound to the same broker/backend as the worker
# so we can dispatch tasks by name without importing the worker app package.
celery_app = Celery("vision-mcp-client")
celery_app.conf.broker_url = os.getenv("CELERY_BROKER_URL", "redis://redis:6379/0")
celery_app.conf.result_backend = os.getenv("CELERY_RESULT_BACKEND", os.getenv("CELERY_BROKER_URL", "redis://redis:6379/0"))


# Tools --------------------------------------------------------------------

def _normalize_uris_inplace(kwargs: Dict[str, Any], path: str) -> None:
    """Normalize URIs in-place for common path patterns specified in ToolSpec.adapter.uri_params.

    Supported patterns:
      - "image_uri" / "output_uri"  -> direct string fields
      - "mask_uris[]"              -> list[str]
      - "items[].image_uri"        -> list[dict]
      - "items[].mask_uris[]"      -> list[dict] with mask_uris as list[str]
      - "items[].output_uri"
    """
    try:
        if path.endswith("[]") and "." not in path:
            key = path[:-2]
            arr = kwargs.get(key)
            if isinstance(arr, list):
                for i, v in enumerate(arr):
                    if isinstance(v, str):
                        arr[i] = static_uri_to_web_path(v)
            return
        if path.startswith("items[]"):
            if not isinstance(kwargs.get("items"), list):
                return
            # Extract the portion after 'items[]'
            sub = path[len("items[]"):]
            # Trim a leading dot if present (e.g., '.image_uri')
            if sub.startswith("."):
                sub = sub[1:]
            for it in kwargs.get("items", []):
                if not isinstance(it, dict):
                    continue
                if sub.endswith("[]"):
                    key = sub[:-2]
                    arr = it.get(key)
                    if isinstance(arr, list):
                        for i, v in enumerate(arr):
                            if isinstance(v, str):
                                arr[i] = static_uri_to_web_path(v)
                else:
                    if sub in it and isinstance(it[sub], str):
                        it[sub] = static_uri_to_web_path(it[sub])
            return
        # direct field
        if path in kwargs and isinstance(kwargs[path], str):
            kwargs[path] = static_uri_to_web_path(kwargs[path])
    except Exception:
        # best effort normalization; leave as-is on failure
        pass


def _register_celery_tool(spec: ToolSpec) -> None:
    """Register a Celery-backed tool from ToolSpec with FastMCP."""
    if not spec.adapter or spec.adapter.kind != "celery":
        return
    task_name = spec.adapter.celery_task or ""
    if not task_name:
        return

    @server.tool(name=spec.name)
    async def _dynamic_tool(**kwargs: Any) -> Dict[str, Any]:  # type: ignore
        # Normalize URI fields per spec
        for p in (spec.adapter.uri_params or []):
            _normalize_uris_inplace(kwargs, p)
        # Build Celery kwargs with param mapping
        pm = spec.adapter.param_mapping or {}
        celery_kwargs: Dict[str, Any] = {}
        for k, v in kwargs.items():
            dest = pm.get(k, k)
            celery_kwargs[dest] = v
        # Drop unsupported top-level args broadly used by executor context but not by Celery tasks
        celery_kwargs.pop("run_id", None)
        task = celery_app.send_task(task_name, kwargs=celery_kwargs)
        res = await await_celery(task.id)
        if not isinstance(res, dict) or not res.get("success", True):
            # Some tasks don't set success=True explicitly on success; treat missing as True
            if isinstance(res, dict):
                if not res.get("success", True):
                    raise RuntimeError(str(res.get("error")))
            else:
                raise RuntimeError(str(res))

        # Heuristic artifact shaping for common patterns
        artifacts: List[Dict[str, Any]] = []
        producer = spec.name

        def _mk_img_art(path: str) -> Dict[str, Any]:
            return {
                "type": "image/png",
                "uri": web_path_to_static_uri(path),
                "producer": producer,
                "metadata": {k: kwargs.get(k) for k in ("workflow_id", "step_id", "run_id") if kwargs.get(k) is not None},
            }

        if isinstance(res, dict):
            if isinstance(res.get("output_path"), str):
                artifacts.append(_mk_img_art(res["output_path"]))
            elif isinstance(res.get("output_paths"), list):
                for p in (res.get("output_paths") or []):
                    if isinstance(p, str):
                        artifacts.append(_mk_img_art(p))
            # mask artifact path commonly returned by segmentation
            if isinstance(res.get("binary_mask_path"), str):
                artifacts.append(
                    {
                        "type": "mask/binary",
                        "uri": web_path_to_static_uri(res["binary_mask_path"]),
                        "producer": producer,
                        "metadata": {k: kwargs.get(k) for k in ("workflow_id", "step_id", "run_id") if kwargs.get(k) is not None},
                    }
                )
            # JSON summaries
            if spec.outputs and any(o.type == "application/json" for o in spec.outputs):
                payload = res.get("result") if isinstance(res.get("result"), (dict, list)) else res
                artifacts.append(
                    {
                        "type": "application/json",
                        "uri": "",
                        "producer": producer,
                        "metadata": {"result": payload, "workflow_id": kwargs.get("workflow_id"), "step_id": kwargs.get("step_id"), "run_id": kwargs.get("run_id")},
                    }
                )
        return {"artifacts": artifacts}


def _register_registry_tools() -> None:
    """Register selected tools from the registry. For now, focus on new tools only to avoid name collisions."""
    reg = get_registry()
    wanted = {
        "vision.model_edit",
        "image.gen.inpaint_batch",
        "image.gen.upscale_batch",
        "image.gen.text_to_image_batch",
        "image.gen.text_to_image_sequential",
    }
    for spec in reg.list():
        if spec.name in wanted:
            _register_celery_tool(spec)
@server.tool()
async def apply_cutout(
    image_uri: str,
    selections: List[Dict[str, Any]],
    output_uri: str,
    keep_selection: bool = False,
    *,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
    run_id: Optional[str] = None,
    idempotency_key: Optional[str] = None,
) -> Dict[str, Any]:
    """Apply cutout to an image using rectangle selections.

    Returns a single artifact with the resulting image.
    """
    task = celery_app.send_task(
        "tasks.apply_cutout",
        kwargs={
            "image_path": static_uri_to_web_path(image_uri),
            "selections": selections,
            "output_path": static_uri_to_web_path(output_uri),
            "keep_selection": keep_selection,
            "owner_id": owner_id,
            "workflow_id": workflow_id,
            "step_id": step_id,
        },
    )
    res = await await_celery(task.id)
    if not isinstance(res, dict) or not res.get("success"):
        raise RuntimeError(str(res.get("error") if isinstance(res, dict) else res))
    out_path = res.get("output_path")
    return {
        "artifacts": [
            {
                "type": "image/png",
                "uri": web_path_to_static_uri(out_path) if isinstance(out_path, str) else out_path,
                "producer": "vision.apply_cutout",
                "metadata": {"workflow_id": workflow_id, "step_id": step_id, "run_id": run_id},
            }
        ]
    }


@server.tool()
async def apply_cutouts_with_masks(
    image_uri: str,
    mask_uris: List[str],
    output_uri: str,
    keep_selection: bool = False,
    *,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
    run_id: Optional[str] = None,
    idempotency_key: Optional[str] = None,
) -> Dict[str, Any]:
    """Apply cutouts using binary masks.

    Returns a single image artifact.
    """
    # Convert URIs
    image_path = static_uri_to_web_path(image_uri)
    mask_paths = [static_uri_to_web_path(m) for m in (mask_uris or [])]
    task = celery_app.send_task(
        "tasks.apply_cutouts_with_masks",
        kwargs={
            "image_path": image_path,
            "mask_paths": mask_paths,
            "output_path": static_uri_to_web_path(output_uri),
            "keep_selection": keep_selection,
            "owner_id": owner_id,
            "workflow_id": workflow_id,
            "step_id": step_id,
        },
    )
    res = await await_celery(task.id)
    if not isinstance(res, dict) or not res.get("success"):
        raise RuntimeError(str(res.get("error") if isinstance(res, dict) else res))
    out_path = res.get("output_path")
    return {
        "artifacts": [
            {
                "type": "image/png",
                "uri": web_path_to_static_uri(out_path) if isinstance(out_path, str) else out_path,
                "producer": "vision.apply_cutouts_with_masks",
                "metadata": {"workflow_id": workflow_id, "step_id": step_id, "run_id": run_id},
            }
        ]
    }


@server.tool()
async def apply_cutouts_with_masks_batch(
    items: List[Dict[str, Any]],
    keep_selection: bool = False,
    *,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
    run_id: Optional[str] = None,
    idempotency_key: Optional[str] = None,
) -> Dict[str, Any]:
    """Batch variant of apply_cutouts_with_masks.

    items = [{"image_uri", "mask_uris", "output_uri"}, ...]
    Returns a list of artifacts (one per item) in order.
    """
    import hashlib
    from urllib.parse import urlparse

    def _fallback_output_path(img_path: str, run: Optional[str]) -> str:
        # Try to use media basename if it looks like /static/uploads/<media_id>.ext
        try:
            p = urlparse(img_path).path if isinstance(img_path, str) else ""
        except Exception:
            p = img_path or ""
        if isinstance(p, str) and p:
            base = p.strip("/").split("/")[-1] or "item"
            base_no_ext = base.rsplit(".", 1)[0]
        else:
            base_no_ext = "item"
        rid = run or "run"
        return f"/static/processed/{rid}/{base_no_ext}/cutout.png"

    batch_data: List[Dict[str, Any]] = []
    for it in items:
        img_path = static_uri_to_web_path(it["image_uri"])
        mask_paths = [static_uri_to_web_path(m) for m in (it.get("mask_uris", []) or [])]
        out_path = static_uri_to_web_path(it["output_uri"])
        # Safety: if templating wasn't resolved upstream and ${...} remains, build a deterministic fallback
        if isinstance(out_path, str) and "${" in out_path:
            out_path = _fallback_output_path(img_path, run_id)
        batch_data.append(
            {
                "image_path": img_path,
                "mask_paths": mask_paths,
                "output_path": out_path,
            }
        )
    task = celery_app.send_task(
        "tasks.apply_cutouts_with_masks_batch",
        kwargs={
            "batch_data": batch_data,
            "keep_selection": keep_selection,
            "owner_id": owner_id,
            "workflow_id": workflow_id,
            "step_id": step_id,
        },
    )
    res = await await_celery(task.id)
    if not isinstance(res, dict) or not res.get("success"):
        raise RuntimeError(str(res.get("error") if isinstance(res, dict) else res))
    out_paths = res.get("output_paths", []) or []
    artifacts = [
        {
            "type": "image/png",
            "uri": web_path_to_static_uri(p) if isinstance(p, str) else p,
            "producer": "vision.apply_cutouts_with_masks_batch",
            "metadata": {"workflow_id": workflow_id, "step_id": step_id, "run_id": run_id},
        }
        for p in out_paths
    ]
    return {"artifacts": artifacts}


@server.tool()
async def manual_segment(
    filename: str,
    box: Optional[List[int]] = None,
    points: Optional[List[List[int]]] = None,
    point_labels: Optional[List[int]] = None,
    *,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
    run_id: Optional[str] = None,
    idempotency_key: Optional[str] = None,
) -> Dict[str, Any]:
    """Manual segmentation using SAM2 via the worker's segmentation service.

    Returns RLE mask and optional saved binary mask path as artifact metadata.
    """
    task = celery_app.send_task(
        "tasks.manual_segment",
        kwargs={
            "filename": filename,
            "box": box,
            "points": points,
            "point_labels": point_labels,
            "owner_id": owner_id,
            "workflow_id": workflow_id,
            "step_id": step_id,
        },
    )
    res = await await_celery(task.id)
    if not isinstance(res, dict) or not res.get("success"):
        raise RuntimeError(str(res.get("error") if isinstance(res, dict) else res))
    art_meta: Dict[str, Any] = {k: v for k, v in res.items() if k not in {"success", "workflow_id", "step_id"}}
    # ex: art_meta may include rle, binary_mask_path (/static/...)
    artifacts: List[Dict[str, Any]] = []
    bin_path = art_meta.get("binary_mask_path")
    if isinstance(bin_path, str):
        artifacts.append(
            {
                "type": "mask/binary",
                "uri": web_path_to_static_uri(bin_path),
                "producer": "vision.manual_segment",
                "metadata": art_meta,
            }
        )
    return {"artifacts": artifacts or [{"type": "json", "uri": "", "metadata": art_meta}]}


@server.tool()
async def auto_mask_and_select(
    user_request: str,
    exemplar_image_uri: str,
    exemplar_binary_mask_uri: str,
    targets: List[Dict[str, str]],
    options: Optional[Dict[str, Any]] = None,
    exemplar_mask_data: Optional[Dict[str, Any]] = None,
    *,
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
    run_id: Optional[str] = None,
    idempotency_key: Optional[str] = None,
) -> Dict[str, Any]:
    """Run auto mask + select pipeline on worker.

    Returns a JSON summary and any mask artifacts produced per target.
    """
    # Convert exemplar URIs to web paths understood by the worker pipeline
    exemplar_image_path = static_uri_to_web_path(exemplar_image_uri)
    exemplar_mask_path = static_uri_to_web_path(exemplar_binary_mask_uri)

    # Convert targets to expected keys used by auto_mask_and_select_core
    # Expect input items to contain 'media_id' and 'image_uri'
    targets_norm: List[Dict[str, str]] = []
    for t in targets:
        media_id = t.get("media_id") or t.get("mediaId")
        img_uri = t.get("image_uri") or t.get("serverFilePath") or t.get("image_path")
        if not media_id or not img_uri:
            continue
        targets_norm.append({
            "mediaId": str(media_id),
            "serverFilePath": static_uri_to_web_path(img_uri),
        })
    task = celery_app.send_task(
        "tasks.auto_mask_and_select",
        kwargs={
            "user_request": user_request,
            "exemplar_image_path": exemplar_image_path,
            "exemplar_binary_mask_path": exemplar_mask_path,
            "exemplar_mask_data": exemplar_mask_data or {},
            "targets": targets_norm,
            "options": options or {},
            "owner_id": owner_id,
            "workflow_id": workflow_id,
            "step_id": step_id,
        },
    )
    res = await await_celery(task.id)
    if not isinstance(res, dict) or not res.get("success"):
        raise RuntimeError(str(res.get("error") if isinstance(res, dict) else res))
    # The pipeline returns a complex JSON; pass it through in metadata
    result_json = res.get("result")
    return {
        "artifacts": [
            {
                "type": "application/json",
                "uri": "",  # not a file artifact
                "producer": "vision.auto_mask_and_select",
                "metadata": {"result": result_json, "workflow_id": workflow_id, "step_id": step_id, "run_id": run_id},
            }
        ]
    }


if __name__ == "__main__":
    # Register registry-driven tools (new ones only)
    try:
        _register_registry_tools()
    except Exception:
        pass
    # Bind address or stdio is controlled by FastMCP; for dev we use stdio by default
    server.run()
