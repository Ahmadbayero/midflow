from __future__ import annotations

import asyncio
import json
import os
from dataclasses import dataclass
import logging
from typing import Any, Callable, Dict, Iterable, List, Optional

# Low-level MCP client (python-sdk)
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

try:
    # Optional SSE client (if available in mcp package)
    from mcp import SseServerParameters
    from mcp.client.sse import sse_client  # type: ignore
    _MCP_SSE_AVAILABLE = True
except Exception:
    _MCP_SSE_AVAILABLE = False

from shared.models.artifacts import resolve_uri_to_path

logger = logging.getLogger(__name__)


def _build_mcp_env(env: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    """Ensure PYTHONPATH contains the project 'packages' root so ai.executor.mcp_server is importable.

    This helps avoid stdio transport EOFs caused by the tool server failing to start due to import errors.
    """
    e = (env or os.environ).copy()
    try:
        here = os.path.abspath(os.path.dirname(__file__))  # .../packages/ai/executor
        ai_dir = os.path.dirname(here)                     # .../packages/ai
        packages_root = os.path.dirname(ai_dir)            # .../packages
        cur = e.get("PYTHONPATH", "")
        # Prepend packages_root if not already present
        paths = [p for p in cur.split(os.pathsep) if p]
        if packages_root not in paths:
            e["PYTHONPATH"] = packages_root + (os.pathsep + cur if cur else "")
    except Exception:
        # Best effort; leave env unchanged on failure
        pass
    return e

@dataclass
class CreditIface:
    """A simple credits interface injected by the API layer.

    Provide callables to get/consume credits for a user.
    """

    get_credits: Callable[[str], int]
    consume_credits: Callable[[str, int], None]


def _result_to_dict(result: Any) -> Dict[str, Any]:
    """Convert an MCP tool result to a Python dict.

    The MCP python-sdk returns an object with `.content` which may contain text
    or JSON; we try to decode accordingly.
    """
    # Best effort parsing based on examples:
    try:
        content = getattr(result, "content", None)
        if isinstance(content, list) and content:
            item = content[0]
            # Prefer structured JSON payloads when available (FastMCP tools often
            # populate the `json` field with the return dict).
            js = getattr(item, "json", None)
            if js is not None and not callable(js):
                # Some MCP implementations wrap the actual JSON dict under a
                # `.data` attribute on the json object; unwrap that when present.
                try:
                    inner = getattr(js, "data", None)
                except Exception:
                    inner = None
                if isinstance(inner, dict):
                    return inner
                if isinstance(js, dict):
                    return js
                return {"data": js}

            # Fall back to text content, which may itself be JSON-encoded.
            text = getattr(item, "text", None)
            if isinstance(text, str):
                try:
                    return json.loads(text)
                except Exception:
                    return {"text": text}

        # Fallback: try to cast to dict directly
        if isinstance(result, dict):
            return result
    except Exception:
        pass
    return {}


async def call_apply_cutouts_with_masks_batch(
    *,
    items: List[Dict[str, Any]],
    keep_selection: bool,
    owner_id: str,
    workflow_id: Optional[str],
    step_id: Optional[str],
    run_id: Optional[str],
    mcp_command: str = "python",
    mcp_args: Optional[List[str]] = None,
    env: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """Call the MCP server batch tool via stdio and return artifacts.

    items: list of {image_uri, mask_uris, output_uri}
    """
    mcp_transport = os.getenv("MCP_TRANSPORT", "stdio").lower()
    logger.info("[Orchestrator] call_apply_cutouts_with_masks_batch start items=%d keep_selection=%s transport=%s",
                len(items or []), keep_selection, mcp_transport)
    if mcp_transport == "sse" and _MCP_SSE_AVAILABLE and os.getenv("MCP_SSE_URL"):
        url = os.getenv("MCP_SSE_URL")
        async with sse_client(url) as (read, write):  # type: ignore
            async with ClientSession(read, write) as session:
                await session.initialize()
                args = {
                    "items": items,
                    "keep_selection": keep_selection,
                    "owner_id": owner_id,
                    "workflow_id": workflow_id,
                    "step_id": step_id,
                    "run_id": run_id,
                }
                result = await session.call_tool("apply_cutouts_with_masks_batch", args)
                payload = _result_to_dict(result)
                logger.info("[Orchestrator] apply_cutouts_with_masks_batch artifacts=%d (sse)", len(payload.get("artifacts", []) or []))
                return payload
    # default to stdio
    params = StdioServerParameters(
        command=mcp_command,
        args=mcp_args or ["-m", "ai.executor.mcp_server"],
        env=_build_mcp_env(env),
    )
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            args = {
                "items": items,
                "keep_selection": keep_selection,
                "owner_id": owner_id,
                "workflow_id": workflow_id,
                "step_id": step_id,
                "run_id": run_id,
            }
            result = await session.call_tool("apply_cutouts_with_masks_batch", args)
            payload = _result_to_dict(result)
            logger.info("[Orchestrator] apply_cutouts_with_masks_batch artifacts=%d (stdio)", len(payload.get("artifacts", []) or []))
            return payload


async def call_auto_mask_and_select(
    *,
    user_request: str,
    exemplar_image_uri: str,
    exemplar_binary_mask_uri: str,
    targets: List[Dict[str, Any]],
    owner_id: str,
    workflow_id: Optional[str],
    step_id: Optional[str],
    run_id: Optional[str],
    mcp_command: str = "python",
    mcp_args: Optional[List[str]] = None,
    env: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    mcp_transport = os.getenv("MCP_TRANSPORT", "stdio").lower()
    tool_args = {
        "user_request": user_request,
        "exemplar_image_uri": exemplar_image_uri,
        "exemplar_binary_mask_uri": exemplar_binary_mask_uri,
        "targets": targets,
        "owner_id": owner_id,
        "workflow_id": workflow_id,
        "step_id": step_id,
        "run_id": run_id,
    }
    if mcp_transport == "sse" and _MCP_SSE_AVAILABLE and os.getenv("MCP_SSE_URL"):
        url = os.getenv("MCP_SSE_URL")
        async with sse_client(url) as (read, write):  # type: ignore
            async with ClientSession(read, write) as session:
                await session.initialize()
                result = await session.call_tool("auto_mask_and_select", tool_args)
                payload = _result_to_dict(result)
                logger.info("[Orchestrator] auto_mask_and_select returned (sse) artifacts=%d",
                            len(payload.get("artifacts", []) or []))
                return payload
    # default to stdio
    params = StdioServerParameters(
        command=mcp_command,
        args=mcp_args or ["-m", "ai.executor.mcp_server"],
        env=_build_mcp_env(env),
    )
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            result = await session.call_tool("auto_mask_and_select", tool_args)
            payload = _result_to_dict(result)
            logger.info("[Orchestrator] auto_mask_and_select returned (stdio) artifacts=%d",
                        len(payload.get("artifacts", []) or []))
            return payload


async def call_mcp_tool(
    tool_name: str,
    args: Dict[str, Any],
    *,
    mcp_command: str = "python",
    mcp_args: Optional[List[str]] = None,
    env: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """Call an arbitrary MCP tool by name and return a dict payload.

    Uses the same SSE/stdio transport selection and payload normalization as the
    specialized orchestrator functions.
    """
    mcp_transport = os.getenv("MCP_TRANSPORT", "stdio").lower()
    logger.info(
        "[Orchestrator] call_mcp_tool start tool=%s transport=%s",
        tool_name,
        mcp_transport,
    )
    # SSE path (if available and configured)
    if mcp_transport == "sse" and _MCP_SSE_AVAILABLE and os.getenv("MCP_SSE_URL"):
        url = os.getenv("MCP_SSE_URL")
        async with sse_client(url) as (read, write):  # type: ignore
            async with ClientSession(read, write) as session:
                await session.initialize()
                call_args = args
                # Dynamic registry-backed tools are exposed as _dynamic_tool(**kwargs)
                # in the MCP server, so FastMCP expects a single "kwargs" field.
                # Include both the canonical registry names (voice.gen.*) and the
                # legacy short alias gen.text_to_speech so both resolve correctly.
                try:
                    if (
                        tool_name.startswith("image.gen.")
                        or tool_name.startswith("video.gen.")
                        or tool_name.startswith("voice.gen.")
                        or tool_name == "gen.text_to_speech"
                        or tool_name == "vision.model_edit"
                    ):
                        call_args = {"kwargs": args}
                except Exception:
                    call_args = args
                result = await session.call_tool(tool_name, call_args)
                payload = _result_to_dict(result)
                # Flatten common "data" wrapper if the actual payload (including
                # artifacts) is nested under it.
                try:
                    data = payload.get("data") if isinstance(payload, dict) else None
                    if isinstance(data, dict) and "artifacts" in data:
                        payload = data
                    elif data is not None and not isinstance(data, dict):
                        arts = getattr(data, "artifacts", None)
                        if isinstance(arts, list):
                            payload = {"artifacts": arts}
                except Exception:
                    pass
                logger.info(
                    "[Orchestrator] call_mcp_tool done tool=%s artifacts=%d (sse)",
                    tool_name,
                    len(payload.get("artifacts", []) or []),
                )
                return payload
    # stdio path (default)
    params = StdioServerParameters(
        command=mcp_command,
        args=mcp_args or ["-m", "ai.executor.mcp_server"],
        env=_build_mcp_env(env),
    )
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            call_args = args
            # Dynamic registry-backed tools are exposed as _dynamic_tool(**kwargs)
            # in the MCP server, so FastMCP expects a single "kwargs" field.
            # Include the legacy short alias gen.text_to_speech alongside the
            # canonical voice.gen.* names so both calling conventions work.
            try:
                if (
                    tool_name.startswith("image.gen.")
                    or tool_name.startswith("video.gen.")
                    or tool_name.startswith("voice.gen.")
                    or tool_name == "gen.text_to_speech"
                    or tool_name == "vision.model_edit"
                ):
                    call_args = {"kwargs": args}
            except Exception:
                call_args = args
            # Debug call-args for the upscaler path
            try:
                if tool_name == "image.gen.upscale_batch":
                    print("[Orchestrator] UPSCALE_DEBUG: call_args=", call_args)
            except Exception:
                pass
            result = await session.call_tool(tool_name, call_args)
            payload = _result_to_dict(result)
            # Debug: inspect raw payload for the upscaler tool
            try:
                if tool_name == "image.gen.upscale_batch":
                    print("[Orchestrator] UPSCALE_DEBUG: raw payload=", payload)
            except Exception:
                pass
            # Flatten common "data" wrapper if the actual payload (including
            # artifacts) is nested under it.
            try:
                data = payload.get("data") if isinstance(payload, dict) else None
                if isinstance(data, dict) and "artifacts" in data:
                    payload = data
                elif data is not None and not isinstance(data, dict):
                    arts = getattr(data, "artifacts", None)
                    if isinstance(arts, list):
                        payload = {"artifacts": arts}
            except Exception:
                pass
            logger.info(
                "[Orchestrator] call_mcp_tool done tool=%s artifacts=%d (stdio)",
                tool_name,
                len(payload.get("artifacts", []) or []),
            )
            return payload


def call_tool(
    tool_name: str,
    args: Dict[str, Any],
    *,
    mcp_command: str = "python",
    mcp_args: Optional[List[str]] = None,
    env: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """Synchronous convenience wrapper for call_mcp_tool using asyncio.run()."""
    return asyncio.run(
        call_mcp_tool(
            tool_name,
            args,
            mcp_command=mcp_command,
            mcp_args=mcp_args,
            env=env,
        )
    )


def execute_batch_cutouts_with_masks(
    *,
    owner_id: str,
    dataset: Iterable[Dict[str, Any]],
    output_uri_template: str,
    credit_iface: CreditIface,
    keep_selection: bool = False,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
    run_id: Optional[str] = None,
    batch_size: int = 16,
    on_event: Optional[Callable[[Dict[str, Any]], None]] = None,
    should_pause: Optional[Callable[[Optional[str]], bool]] = None,
) -> List[Dict[str, Any]]:
    """Execute batch cutouts with masks via the MCP server, consuming 1 credit per output image.

    dataset items must provide: {media_id, image_uri, mask_uris: [..]}
    Returns list of artifact dicts.
    """
    # Chunk the dataset
    logger.info("[Orchestrator] execute_batch_cutouts_with_masks start dataset=%d batch_size=%d keep_selection=%s",
                len(list(dataset) if isinstance(dataset, list) else list(dataset) if dataset else []), batch_size, keep_selection)
    # Note: if dataset is an iterator, converting to list above would consume it; avoid double consumption.
    # Rebuild local list for controlled iteration below.
    items: List[Dict[str, Any]] = []
    all_artifacts: List[Dict[str, Any]] = []

    def format_output_uri(media_id: str) -> str:
        # Replace placeholders in template
        return (
            output_uri_template
            .replace("${run_id}", run_id or "run")
            .replace("${media_id}", media_id)
            .replace("${iter.media_id}", media_id)
            .replace("${iter.asset.media_id}", media_id)
            .replace("${iter.asset.mediaId}", media_id)
            .replace("${iter.asset.id}", media_id)
            .replace("${asset.media_id}", media_id)
            .replace("${asset.mediaId}", media_id)
            .replace("${scatter.asset.media_id}", media_id)
            .replace("${scatter.asset.id}", media_id)
        )

    async def process_batch(batch: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        payload_items = [
            {
                "image_uri": row["image_uri"],
                "mask_uris": row.get("mask_uris", []),
                "output_uri": format_output_uri(row.get("media_id", "item")),
            }
            for row in batch
        ]
        # Preflight: ensure enough credits to process this batch. Each item -> 1 credit.
        available = credit_iface.get_credits(owner_id)
        logger.info("[Orchestrator] process_batch count=%d credits_available=%d", len(payload_items), available)
        if available <= 0:
            raise RuntimeError("Insufficient credits to continue execution.")
        # Allow partial batch if not enough credits for full batch
        if available < len(payload_items):
            payload_items = payload_items[:available]
        if on_event:
            on_event({
                "type": "batch_start",
                "run_id": run_id,
                "step_id": step_id,
                "count": len(payload_items),
            })
        if should_pause and should_pause(run_id):
            if on_event:
                on_event({"type": "paused", "run_id": run_id, "step_id": step_id})
            return []
        res = await call_apply_cutouts_with_masks_batch(
            items=payload_items,
            keep_selection=keep_selection,
            owner_id=owner_id,
            workflow_id=workflow_id,
            step_id=step_id,
            run_id=run_id,
        )
        artifacts = res.get("artifacts", [])
        # Consume credits AFTER success: 1 per artifact (image edit)
        n = len(artifacts)
        if n:
            credit_iface.consume_credits(owner_id, n)
        logger.info("[Orchestrator] process_batch produced artifacts=%d credits_consumed=%d", n, n)
        if on_event:
            on_event({
                "type": "batch_done",
                "run_id": run_id,
                "step_id": step_id,
                "produced": n,
            })
        return artifacts

    async def run_all() -> List[Dict[str, Any]]:
        tmp: List[Dict[str, Any]] = []
        for row in dataset:
            if should_pause and should_pause(run_id):
                if on_event:
                    on_event({"type": "paused", "run_id": run_id, "step_id": step_id})
                break
            items.append(row)
            if len(items) >= batch_size:
                tmp.extend(await process_batch(items))
                items.clear()
        if items:
            tmp.extend(await process_batch(items))
            items.clear()
        return tmp

    artifacts = asyncio.run(run_all())
    logger.info("[Orchestrator] execute_batch_cutouts_with_masks complete total_artifacts=%d", len(artifacts))
    all_artifacts.extend(artifacts)
    if on_event:
        on_event({"type": "cutouts_complete", "run_id": run_id, "count": len(all_artifacts), "step_id": step_id})
    return all_artifacts


def execute_auto_mask_and_cutout(
    *,
    owner_id: str,
    user_request: str,
    exemplar_image_uri: str,
    exemplar_binary_mask_uri: str,
    targets: Iterable[Dict[str, Any]],  # {media_id, image_uri}
    output_uri_template: str,
    credit_iface: CreditIface,
    keep_selection: bool = False,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
    run_id: Optional[str] = None,
    batch_size: int = 16,
    on_event: Optional[Callable[[Dict[str, Any]], None]] = None,
    should_pause: Optional[Callable[[Optional[str]], bool]] = None,
) -> List[Dict[str, Any]]:
    """Run auto_mask_and_select once (1 credit), then cutouts per image (1 credit each).

    Idempotency: skip items whose output already exists.
    """

    # Preflight for 1 LLM credit
    available = credit_iface.get_credits(owner_id)
    logger.info("[Orchestrator] execute_auto_mask_and_cutout start targets=%d credits=%d keep_selection=%s",
                len(list(targets) if isinstance(targets, list) else list(targets) if targets else []), available, keep_selection)
    if available <= 0:
        raise RuntimeError("Insufficient credits to start auto mask selection.")

    # Prepare targets payload
    targets_list = [
        {"media_id": t.get("media_id") or t.get("mediaId"), "image_uri": t.get("image_uri") or t.get("serverFilePath")}
        for t in targets
    ]

    # Call auto_mask_and_select via MCP
    def _run_auto() -> Dict[str, Any]:
        return asyncio.run(
            call_auto_mask_and_select(
                user_request=user_request,
                exemplar_image_uri=exemplar_image_uri,
                exemplar_binary_mask_uri=exemplar_binary_mask_uri,
                targets=targets_list,
                owner_id=owner_id,
                workflow_id=workflow_id,
                step_id=step_id,
                run_id=run_id,
            )
        )

    if on_event:
        on_event({"type": "auto_mask_start", "run_id": run_id, "step_id": step_id})
    if should_pause and should_pause(run_id):
        if on_event:
            on_event({"type": "paused", "run_id": run_id, "step_id": step_id})
        return []
    result = _run_auto()
    # Consume 1 credit for the LLM call
    credit_iface.consume_credits(owner_id, 1)
    logger.info("[Orchestrator] auto_mask_and_select returned; consumed 1 credit for LLM")
    if on_event:
        on_event({"type": "auto_mask_done", "run_id": run_id, "step_id": step_id})

    # Extract suggestions -> build dataset with mask_uris
    suggestions: List[Dict[str, Any]] = []
    # The response may carry artifacts -> metadata.result
    arts = result.get("artifacts", [])
    if arts:
        meta = arts[0].get("metadata", {}) if isinstance(arts[0], dict) else {}
        inner = meta.get("result") if isinstance(meta, dict) else None
        if isinstance(inner, dict):
            suggestions = inner.get("suggestions", []) or []
    if not suggestions and isinstance(result, dict):
        suggestions = result.get("suggestions", []) or []

    # Map to dataset rows for cutout
    dataset_rows: List[Dict[str, Any]] = []
    for sel in suggestions:
        mid = str(sel.get("mediaId"))
        masks = sel.get("masks", []) or []
        mask_uris: List[str] = []
        for m in masks:
            p = m.get("binary_mask_path")
            if isinstance(p, str) and p.startswith("/static/"):
                mask_uris.append("static://" + p[len("/static/"):])
            elif isinstance(p, str) and p.startswith("static/"):
                mask_uris.append("static://" + p[len("static/"):])
            elif isinstance(p, str):
                mask_uris.append(p)
        # Find image_uri from targets
        img_uri = next((t["image_uri"] for t in targets_list if str(t.get("media_id")) == mid), None)
        if not img_uri:
            continue
        dataset_rows.append({"media_id": mid, "image_uri": img_uri, "mask_uris": mask_uris})

    logger.info("[Orchestrator] auto_mask suggestions=%d -> dataset_rows=%d", len(suggestions), len(dataset_rows))
    # Idempotency: drop rows with existing outputs
    filtered: List[Dict[str, Any]] = []
    for row in dataset_rows:
        out_uri = (
            output_uri_template
            .replace("${run_id}", run_id or "run")
            .replace("${media_id}", row["media_id"])
            .replace("${iter.media_id}", row["media_id"])
            .replace("${iter.asset.media_id}", row["media_id"])  # support additional template variants
            .replace("${iter.asset.mediaId}", row["media_id"])   # camelCase variant
            .replace("${iter.asset.id}", row["media_id"])        # backward-compat for older plans
            .replace("${asset.media_id}", row["media_id"])       # short asset prefix
            .replace("${asset.mediaId}", row["media_id"])        # camelCase short
        )
        out_path = resolve_uri_to_path(out_uri)
        if isinstance(out_path, str) and out_path.startswith("http"):
            # Can't check existence, include it
            filtered.append(row)
        else:
            # Create directory and check
            out_dir = os.path.dirname(out_path)
            if out_dir and not os.path.exists(out_dir):
                os.makedirs(out_dir, exist_ok=True)
            if os.path.exists(out_path):
                # already exists, skip
                continue
            filtered.append(row)

    if not filtered:
        logger.info("[Orchestrator] idempotency filtered all rows; no work to do")
        return []

    res = execute_batch_cutouts_with_masks(
        owner_id=owner_id,
        dataset=filtered,
        output_uri_template=output_uri_template,
        credit_iface=credit_iface,
        keep_selection=keep_selection,
        workflow_id=workflow_id,
        step_id=step_id,
        run_id=run_id,
        batch_size=batch_size,
        on_event=on_event,
        should_pause=should_pause,
    )
    logger.info("[Orchestrator] execute_auto_mask_and_cutout complete artifacts=%d", len(res))
    return res
