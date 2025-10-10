from __future__ import annotations

from typing import Any, Dict, Iterable, List, Optional, Tuple
import logging
import os
import uuid
import re
import hashlib
from datetime import datetime, timezone

from PIL import Image
from shared.models.artifacts import resolve_uri_to_path

from shared.models.plan_v2 import PlanV2, ScatterNode, ToolNode, Node, ConditionNode, GatherNode, ExportNode
from ai.executor.orchestrator import (
    execute_auto_mask_and_cutout,
    execute_batch_cutouts_with_masks,
    CreditIface,
    call_tool,
)
from ai.executor.tool_registry import get_registry


def _chunk(lst: List[Any], n: int) -> Iterable[List[Any]]:
    if n <= 0:
        yield lst
        return
    for i in range(0, len(lst), n):
        yield lst[i : i + n]


def _resolve_param_value(val: Any, run_ctx: Dict[str, Any]) -> Any:
    def _eval_run(value: Any) -> Any:
        if isinstance(value, str) and value.startswith("${") and value.endswith("}"):
            inner = value[2:-1]
            if inner == "uuid()":
                return str(uuid.uuid4())
            if inner == "now()":
                return datetime.now(timezone.utc).isoformat()
            if inner.startswith("hash(") and inner.endswith(")"):
                arg = inner[5:-1]
                h = hashlib.sha1(str(arg).encode("utf-8")).hexdigest()
                return h[:12]
            if inner.startswith("run."):
                key = inner.split(".", 1)[1]
                return run_ctx.get(key)
        return value

    return _eval_run(val)


def _to_bool(val: Any) -> Optional[bool]:
    if isinstance(val, bool):
        return val
    if isinstance(val, str):
        v = val.strip().lower()
        if v in {"true", "1", "yes", "y"}:
            return True
        if v in {"false", "0", "no", "n"}:
            return False
    if isinstance(val, (int, float)):
        return bool(val)
    return None


def _infer_keep_selection_from_intent(intent: Optional[str]) -> bool:
    """Heuristic: if the request mentions background removal, keep the selection (subject) and remove background.
    Otherwise default to False (remove selection area).
    """
    if not intent:
        return False
    s = intent.lower()
    # positive cues to keep the subject (remove background)
    positives = [
        "remove background",
        "background removal",
        "no background",
        "transparent background",
        "cut out background",
        "isolate subject",
        "isolate object",
        "keep subject",
        "keep object",
    ]
    if any(p in s for p in positives):
        return True
    # negative cues (remove the object/selection)
    negatives = [
        "remove object",
        "erase object",
        "delete object",
        "remove subject",
        "erase subject",
        "delete subject",
    ]
    if any(n in s for n in negatives):
        return False
    # default to False to preserve legacy default
    return False

logger = logging.getLogger(__name__)


def _normalize_tool_name(tool: str) -> str:
    """Return short tool name without namespace (e.g., 'vision.apply_cutouts_with_masks' -> 'apply_cutouts_with_masks')."""
    try:
        return tool.split('.', 1)[1] if '.' in tool else tool
    except Exception:
        return tool

def execute_plan_v2(
    *,
    owner_id: str,
    plan: PlanV2,
    run_ctx: Dict[str, Any],  # {id, intent, exemplar_image_uri, exemplar_binary_mask_uri, workflow_id?, step_id?}
    dataset_assets: List[Dict[str, Any]],  # [{media_id, image_uri}]
    credit_iface: CreditIface,
    run_id: str,
    on_event: Optional[callable] = None,
    should_pause: Optional[callable] = None,
) -> List[Dict[str, Any]]:
    """Plan V2 materializer for scatter → auto_mask_and_select → cutout DAG.

    Behavior:
    - If run_ctx contains verified masks (run_ctx["verified_masks_by_media"]) for some or all media_ids,
      skip the auto_mask step for those items and apply cutouts directly using the provided masks.
    - For remaining items without verified masks, call execute_auto_mask_and_cutout once per batch.
    - Events are forwarded via on_event.
    """
    logger.info("[Materializer] execute_plan_v2 start run_id=%s owner=%s dataset_assets=%d", run_id, owner_id, len(dataset_assets or []))
    # Extract nodes of interest
    scatter: Optional[ScatterNode] = None
    auto_mask: Optional[ToolNode] = None
    cutout: Optional[ToolNode] = None
    for node in plan.graph.nodes:
        if isinstance(node, ScatterNode):
            scatter = node
        elif isinstance(node, ToolNode) and node.tool.endswith("auto_mask_and_select"):
            auto_mask = node
        elif isinstance(node, ToolNode) and (node.tool.endswith("apply_cutouts_with_masks") or node.tool.endswith("apply_cutouts_with_masks_batch")):
            cutout = node

    if cutout is None:
        raise RuntimeError("Plan missing cutout ToolNode")

    # Resolve run-scoped params
    user_request = _resolve_param_value(
        (auto_mask.params.get("user_request") if auto_mask else None) or "${run.intent}", run_ctx
    )
    exemplar_image_uri = _resolve_param_value(
        (auto_mask.params.get("exemplar_image_uri") if auto_mask else None) or "${run.exemplar_image_uri}", run_ctx
    )
    exemplar_binary_mask_uri = _resolve_param_value(
        (auto_mask.params.get("exemplar_binary_mask_uri") if auto_mask else None) or "${run.exemplar_binary_mask_uri}", run_ctx
    )
    output_uri_template = str(cutout.params.get("output_uri") or "static://processed/${run.id}/${iter.media_id}/cutout.png")
    # Fill the ${run.id} placeholder here; ${iter.media_id} is resolved inside orchestrator batching
    output_uri_template = output_uri_template.replace("${run.id}", run_ctx.get("id") or run_id)
    # [Materializer] Params partially resolved; keep_selection will be logged after resolution below

    # Resolve keep_selection from plan -> run_ctx, fallback to heuristic on intent
    ks_param = (cutout.params.get("keep_selection") if cutout else None)
    ks_val = _resolve_param_value(ks_param, run_ctx) if ks_param is not None else run_ctx.get("keep_selection")
    keep_selection = _to_bool(ks_val)
    if keep_selection is None:
        keep_selection = _infer_keep_selection_from_intent(str(run_ctx.get("intent") or ""))
    logger.info("[Materializer] Params resolved: keep_selection=%s output_uri_template=%s exemplar_set=%s",
                keep_selection, output_uri_template, bool(exemplar_image_uri and exemplar_binary_mask_uri))

    # Build full target list from dataset
    targets_all: List[Dict[str, Any]] = [
        {"media_id": a.get("media_id"), "image_uri": a.get("image_uri")} for a in dataset_assets if a.get("image_uri")
    ]

    # Partition dataset by verified mask availability
    verified_by_media = run_ctx.get("verified_masks_by_media") or {}

    def _rle_to_png_static_uri(mask_data: Dict[str, Any]) -> Optional[str]:
        """Decode simple RLE mask_data and persist to STATIC_ROOT/temp, returning static:// URI."""
        try:
            w = int(mask_data.get("width"))
            h = int(mask_data.get("height"))
            runs = mask_data.get("data") or []
            total = w * h
            buf = bytearray(total)
            idx = 0
            for run in runs:
                val = 255 if int(run.get("value", 0)) != 0 else 0
                cnt = int(run.get("count", 0))
                if cnt <= 0:
                    continue
                end = idx + cnt
                if end > total:
                    end = total
                if val:
                    buf[idx:end] = b"\xff" * (end - idx)
                # if val==0, bytearray already zero-initialized
                idx = end
                if idx >= total:
                    break
            static_root = os.getenv("STATIC_ROOT", "/static")
            out_dir = os.path.join(static_root, "temp")
            os.makedirs(out_dir, exist_ok=True)
            fname = f"mask_verified_{uuid.uuid4()}.png"
            out_path = os.path.join(out_dir, fname)
            # Create grayscale image from buffer
            img = Image.frombytes("L", (w, h), bytes(buf))
            img.save(out_path, format="PNG")
            # Convert to static:// URI
            return "static://temp/" + fname
        except Exception:
            return None

    def _normalize_mask_uri(p: Any) -> Optional[str]:
        if not p:
            return None
        if isinstance(p, str):
            s = p
            # Handle absolute URLs that embed /static/ paths
            # e.g. https://example.com/static/foo/bar.png -> static://foo/bar.png
            if s.startswith("http://") or s.startswith("https://"):
                idx = s.find("/static/")
                if idx >= 0:
                    return "static://" + s[idx + len("/static/"):]
                return s
            if s.startswith("/static/"):
                return "static://" + s[len("/static/"):]
            if s.startswith("static/"):
                return "static://" + s[len("static/"):]
            return s
        if isinstance(p, dict):
            # Prefer RLE mask_data when present (manual adjustments)
            md = p.get("mask_data")
            v = p.get("binary_mask_path") or p.get("path") or p.get("uri")
            # If both RLE and a target path exist, overwrite that exact path with the decoded mask
            if isinstance(md, dict) and isinstance(v, (str,)) and v:
                # Normalize v to a static:// URI for consistent handling
                v_norm = _normalize_mask_uri(v)
                try:
                    if isinstance(v_norm, str) and v_norm.startswith("static://"):
                        rel = v_norm[len("static://"):].lstrip("/")
                        static_root = os.getenv("STATIC_ROOT", "/static")
                        out_path = os.path.join(static_root, rel)
                        out_dir = os.path.dirname(out_path)
                        if out_dir and not os.path.exists(out_dir):
                            os.makedirs(out_dir, exist_ok=True)
                        # Decode and write using Pillow (grayscale L)
                        w = int(md.get("width"))
                        h = int(md.get("height"))
                        runs = md.get("data") or []
                        total = w * h
                        buf = bytearray(total)
                        idx = 0
                        for run in runs:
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
                        img = Image.frombytes("L", (w, h), bytes(buf))
                        img.save(out_path, format="PNG")
                        return v_norm
                except Exception:
                    # Fall back to writing a new temp file if direct overwrite fails
                    uri = _rle_to_png_static_uri(md)
                    if uri:
                        return uri
            # If only RLE is present, create a temp file
            if isinstance(md, dict):
                uri = _rle_to_png_static_uri(md)
                if uri:
                    return uri
            # Otherwise, normalize any provided path/uri
            return _normalize_mask_uri(v)
        return None

    verified_rows: List[Dict[str, Any]] = []
    missing_rows: List[Dict[str, Any]] = []
    if isinstance(verified_by_media, dict) and verified_by_media:
        for row in targets_all:
            mid = str(row.get("media_id"))
            masks_raw = verified_by_media.get(mid) or verified_by_media.get(int(mid)) if mid.isdigit() else verified_by_media.get(mid)
            mask_uris: List[str] = []
            if isinstance(masks_raw, list):
                for m in masks_raw:
                    u = _normalize_mask_uri(m)
                    if isinstance(u, str) and u:
                        mask_uris.append(u)
            if mask_uris:
                verified_rows.append({"media_id": mid, "image_uri": row.get("image_uri"), "mask_uris": mask_uris})
            else:
                missing_rows.append(row)
    else:
        missing_rows = list(targets_all)

    logger.info("[Materializer] Partitioned dataset: verified=%d missing=%d", len(verified_rows), len(missing_rows))
    artifacts: List[Dict[str, Any]] = []
    batch_size = scatter.batch if scatter else len(targets_all)

    # 1) Process rows with verified masks directly (skip auto_mask)
    if verified_rows:
        if on_event:
            on_event({
                "type": "using_verified_masks",
                "run_id": run_id,
                "count": len(verified_rows),
            })
        for batch in _chunk(verified_rows, batch_size):
            mids = [r.get("media_id") for r in batch][:5]
            logger.info("[Materializer] Verified batch: size=%d sample_media_ids=%s", len(batch), mids)
            if should_pause and should_pause(run_id):
                if on_event:
                    on_event({"type": "paused", "run_id": run_id, "at": "materializer.before_verified_batch"})
                break
            arts_v = execute_batch_cutouts_with_masks(
                owner_id=owner_id,
                dataset=batch,
                output_uri_template=output_uri_template,
                credit_iface=credit_iface,
                keep_selection=keep_selection,
                workflow_id=run_ctx.get("workflow_id"),
                step_id=run_ctx.get("step_id"),
                run_id=run_id,
                batch_size=16,
                on_event=on_event,
                should_pause=should_pause,
            )
            logger.info("[Materializer] Verified batch produced artifacts=%d", len(arts_v))
            artifacts.extend(arts_v)

    # 2) Process remaining rows via auto_mask + cutout
    for batch in _chunk(missing_rows, batch_size):
        logger.info("[Materializer] Auto-mask batch: size=%d", len(batch))
        if should_pause and should_pause(run_id):
            if on_event:
                on_event({"type": "paused", "run_id": run_id, "at": "materializer.before_batch"})
            break
        # If exemplar is missing, skip auto-mask for this batch (cannot infer masks)
        if not (exemplar_image_uri and exemplar_binary_mask_uri):
            logger.warning("[Materializer] Skipping auto-mask for batch: exemplar not provided (image_uri or mask_uri missing)")
            continue
        if on_event:
            on_event({
                "type": "plan_node_start",
                "node_id": auto_mask.id if auto_mask else "auto_mask",
                "run_id": run_id,
                "batch_count": len(batch),
            })
        arts = execute_auto_mask_and_cutout(
            owner_id=owner_id,
            user_request=str(user_request or ""),
            exemplar_image_uri=str(exemplar_image_uri or ""),
            exemplar_binary_mask_uri=str(exemplar_binary_mask_uri or ""),
            targets=batch,
            output_uri_template=output_uri_template,
            credit_iface=credit_iface,
            keep_selection=keep_selection,
            workflow_id=run_ctx.get("workflow_id"),
            step_id=run_ctx.get("step_id"),
            run_id=run_id,
            batch_size=16,
            on_event=on_event,
            should_pause=should_pause,
        )
        logger.info("[Materializer] Auto-mask batch produced artifacts=%d", len(arts))
        artifacts.extend(arts)
        if on_event:
            on_event({
                "type": "plan_node_done",
                "node_id": cutout.id if cutout else "cutout",
                "run_id": run_id,
                "produced": len(arts),
            })

    # Process export nodes: produce ui/export artifacts that route outputs to UI step IDs
    for e in export_nodes or []:
        try:
            params = e.params or {}
            resolved = _resolve_params(params)
            # Expect either 'artifacts' as list of URIs or direct list
            uris: List[str] = []
            if isinstance(resolved, dict):
                arts = resolved.get("artifacts")
                if isinstance(arts, list):
                    uris = [u for u in arts if isinstance(u, str) and u]
            elif isinstance(resolved, list):
                uris = [u for u in resolved if isinstance(u, str) and u]
            target_step_id = None
            if isinstance(resolved, dict):
                tsi = resolved.get("to_step_id") or resolved.get("target_step_id")
                if isinstance(tsi, str) and tsi:
                    target_step_id = tsi
            if uris and target_step_id:
                artifacts.append({
                    "type": "ui/export",
                    "uri": "",
                    "metadata": {
                        "target_step_id": target_step_id,
                        "media": uris,
                        "from_node": e.id,
                    },
                })
        except Exception:
            # Ignore export node failures to avoid breaking core pipeline
            pass

    if on_event:
        on_event({"type": "plan_complete", "run_id": run_id, "count": len(artifacts)})
    logger.info("[Materializer] execute_plan_v2_generic complete run_id=%s total_artifacts=%d", run_id, len(artifacts))
    return artifacts


# Backward-compat: older code imports execute_plan_v2_generic
execute_plan_v2_generic = execute_plan_v2


def execute_plan_v2_dag(
    *,
    owner_id: str,
    plan: PlanV2,
    run_ctx: Dict[str, Any],
    dataset_assets: List[Dict[str, Any]],  # [{media_id, image_uri}]
    credit_iface: CreditIface,
    run_id: str,
    on_event: Optional[callable] = None,
    should_pause: Optional[callable] = None,
) -> List[Dict[str, Any]]:
    """Execute a Plan V2 DAG in topological order or delegate to the canonical executor.

    This implementation keeps backward-compatible behavior with the current
    auto-mask-and-select + cutout pipeline while using the generic MCP tool
    client for tool invocation and enforcing credits per-call/per-artifact.
    """
    logger.info("[Materializer] execute_plan_v2_dag start run_id=%s owner=%s dataset=%d", run_id, owner_id, len(dataset_assets or []))

    # Identify scatter and tool nodes of interest
    scatter: Optional[ScatterNode] = None
    auto_mask_node: Optional[ToolNode] = None
    cutout_node: Optional[ToolNode] = None
    export_nodes: List[ExportNode] = []
    for node in plan.graph.nodes:
        if isinstance(node, ScatterNode):
            scatter = node
        elif isinstance(node, ToolNode) and node.tool.endswith("auto_mask_and_select"):
            auto_mask_node = node
        elif isinstance(node, ToolNode) and (node.tool.endswith("apply_cutouts_with_masks") or node.tool.endswith("apply_cutouts_with_masks_batch")):
            cutout_node = node
        elif isinstance(node, ExportNode):
            export_nodes.append(node)

    if cutout_node is None:
        raise RuntimeError("Plan missing a cutout ToolNode (vision.apply_cutouts_with_masks)")

    # Resolve key run-scoped parameters
    user_request = _resolve_param_value(
        (auto_mask_node.params.get("user_request") if auto_mask_node else None) or "${run.intent}", run_ctx
    )
    exemplar_image_uri = _resolve_param_value(
        (auto_mask_node.params.get("exemplar_image_uri") if auto_mask_node else None) or "${run.exemplar_image_uri}", run_ctx
    )
    exemplar_binary_mask_uri = _resolve_param_value(
        (auto_mask_node.params.get("exemplar_binary_mask_uri") if auto_mask_node else None) or "${run.exemplar_binary_mask_uri}", run_ctx
    )
    output_uri_template = str(cutout_node.params.get("output_uri") or "static://processed/${run.id}/${iter.media_id}/cutout.png")
    output_uri_template = output_uri_template.replace("${run.id}", run_ctx.get("id") or run_id)

    ks_param = (cutout_node.params.get("keep_selection") if cutout_node else None)
    ks_val = _resolve_param_value(ks_param, run_ctx) if ks_param is not None else run_ctx.get("keep_selection")
    keep_selection = _to_bool(ks_val)
    if keep_selection is None:
        keep_selection = _infer_keep_selection_from_intent(str(run_ctx.get("intent") or ""))
    logger.info("[Materializer] (generic) Params resolved: keep_selection=%s output_uri_template=%s exemplar_set=%s",
                keep_selection, output_uri_template, bool(exemplar_image_uri and exemplar_binary_mask_uri))

    # Helpers
    def _eval_run_expr(value: Any) -> Any:
        return _resolve_param_value(value, run_ctx)

    def _format_output_uri(media_id: str) -> str:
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

    batch_size = scatter.batch if scatter else len(dataset_assets)

    # Node outputs cache for simple selection resolver
    node_outputs: Dict[str, List[Dict[str, Any]]] = {}
    if cutout_node:
        node_outputs[cutout_node.id] = []

    def _eval_simple(value: Any, iter_ctx: Dict[str, Any]) -> Any:
        """Resolve ${run.*}, ${iter.*}, ${uuid()}, ${now()}, ${hash(...)} inside a string."""
        if not isinstance(value, str):
            return value
        s = value
        if s.startswith("${") and s.endswith("}"):
            inner = s[2:-1]
            # func calls
            if inner == "uuid()":
                return str(uuid.uuid4())
            if inner == "now()":
                return datetime.now(timezone.utc).isoformat()
            if inner.startswith("hash(") and inner.endswith(")"):
                arg = inner[5:-1]
                # allow run./iter.* inside hash
                arg_val = _eval_simple(arg, iter_ctx) if isinstance(arg, str) else arg
                h = hashlib.sha1(str(arg_val).encode("utf-8")).hexdigest()
                return h[:12]
            if inner.startswith("run."):
                key = inner.split(".", 1)[1]
                return run_ctx.get(key)
            if inner.startswith("iter."):
                key = inner.split(".", 1)[1]
                # Support nested like asset.id and asset.uri
                if key == "media_id":
                    return iter_ctx.get("media_id")
                if key == "asset.id":
                    return iter_ctx.get("asset_id")
                if key == "asset.uri":
                    return iter_ctx.get("asset_uri")
        return value

    _SELECT_RE = re.compile(r"^\$\{select\.artifacts\((.*)\)\}$")

    def _resolve_select(expr: str, iter_ctx: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Very small parser for select.artifacts(type='...', media_id=..., from='node')."""
        m = _SELECT_RE.match(expr)
        if not m:
            return []
        args_str = m.group(1)
        # tokenize by comma not inside quotes
        parts: List[str] = []
        buf = []
        q = None
        for ch in args_str:
            if ch in ('"', "'"):
                if q is None:
                    q = ch
                elif q == ch:
                    q = None
                buf.append(ch)
            elif ch == ',' and q is None:
                parts.append(''.join(buf).strip())
                buf = []
            else:
                buf.append(ch)
        if buf:
            parts.append(''.join(buf).strip())
        kwargs: Dict[str, Any] = {}
        for p in parts:
            if '=' in p:
                k, v = p.split('=', 1)
                k = k.strip()
                v = v.strip()
                # strip quotes
                if (v.startswith("'") and v.endswith("'")) or (v.startswith('"') and v.endswith('"')):
                    v = v[1:-1]
                # allow iter.* here
                v = _eval_simple(v, iter_ctx) if isinstance(v, str) else v
                kwargs[k] = v
        type_filter = kwargs.get('type')
        media_id_filter = kwargs.get('media_id')
        from_node = kwargs.get('from') or kwargs.get('source')
        arts = node_outputs.get(str(from_node)) or []
        out: List[Dict[str, Any]] = []
        for a in arts:
            if type_filter and a.get('type') != type_filter:
                continue
            md = a.get('metadata') or {}
            if media_id_filter is not None and str(md.get('media_id')) != str(media_id_filter):
                continue
            out.append(a)
        return out

    def _resolve_value(value: Any, iter_ctx: Dict[str, Any]) -> Any:
        if isinstance(value, str):
            if _SELECT_RE.match(value):
                arts = _resolve_select(value, iter_ctx)
                # Return URIs list
                return [a.get('uri') for a in arts if isinstance(a, dict) and a.get('uri')]
            return _eval_simple(value, iter_ctx)
        if isinstance(value, list):
            return [_resolve_value(v, iter_ctx) for v in value]
        if isinstance(value, dict):
            return {k: _resolve_value(v, iter_ctx) for k, v in value.items()}
        return value

    def _resolve_params(obj: Any) -> Any:
        if isinstance(obj, str):
            if _SELECT_RE.match(obj):
                arts = _resolve_select(obj, {})
                return [a.get('uri') for a in arts if isinstance(a, dict) and a.get('uri')]
            return _eval_run_expr(obj)
        if isinstance(obj, list):
            return [_resolve_params(x) for x in obj]
        if isinstance(obj, dict):
            return {k: _resolve_params(v) for k, v in obj.items()}
        return obj

    # Partition initial dataset by verified masks availability
    verified_by_media = run_ctx.get("verified_masks_by_media") or {}
    masks_by_media: Dict[str, List[str]] = {}

    def _normalize_mid(mid: Any) -> str:
        try:
            return str(int(mid))
        except Exception:
            return str(mid)

    def _to_static_uri(s: str) -> str:
        if s.startswith("http://") or s.startswith("https://"):
            idx = s.find("/static/")
            if idx >= 0:
                return "static://" + s[idx + len("/static/"):]
            return s
        if s.startswith("/static/"):
            return "static://" + s[len("/static/"):]
        if s.startswith("static/"):
            return "static://" + s[len("static/"):]
        return s

    def _rle_to_png_static_uri(mask_data: Dict[str, Any]) -> Optional[str]:
        try:
            w = int(mask_data.get("width"))
            h = int(mask_data.get("height"))
            runs = mask_data.get("data") or []
            total = w * h
            buf = bytearray(total)
            idx = 0
            for run in runs:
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
            static_root = os.getenv("STATIC_ROOT", "/static")
            out_dir = os.path.join(static_root, "temp")
            os.makedirs(out_dir, exist_ok=True)
            fname = f"mask_verified_{uuid.uuid4()}.png"
            out_path = os.path.join(out_dir, fname)
            img = Image.frombytes("L", (w, h), bytes(buf))
            img.save(out_path, format="PNG")
            return "static://temp/" + fname
        except Exception:
            return None

    if isinstance(verified_by_media, dict):
        for k, v in verified_by_media.items():
            mid = _normalize_mid(k)
            lst: List[str] = []
            if isinstance(v, list):
                for m in v:
                    if isinstance(m, str):
                        lst.append(_to_static_uri(m))
                    elif isinstance(m, dict):
                        md = m.get("mask_data") or (m.get("selection_data") or {}).get("mask_data")
                        path = m.get("binary_mask_path") or m.get("uri") or m.get("path")
                        # Prefer decoding RLE when available to ensure a stable static mask
                        if isinstance(md, dict):
                            uri = _rle_to_png_static_uri(md)
                            if uri:
                                lst.append(uri)
                                continue
                        if isinstance(path, str) and path:
                            lst.append(_to_static_uri(path))
            if lst:
                masks_by_media[mid] = lst

    artifacts: List[Dict[str, Any]] = []

    def _chunk_list(items: List[Any], n: int) -> List[List[Any]]:
        return [items[i:i + n] for i in range(0, len(items), n)] if n > 0 else [items]

    # Tool credits (default fallbacks if registry missing)
    reg = get_registry()
    auto_mask_credits_per_call = (reg.get("vision.auto_mask_and_select").credits.per_call if reg.get("vision.auto_mask_and_select") else 1)
    cutout_credits_per_call = (reg.get("vision.apply_cutouts_with_masks_batch").credits.per_call if reg.get("vision.apply_cutouts_with_masks_batch") else 0)
    cutout_credits_per_artifact = (reg.get("vision.apply_cutouts_with_masks_batch").credits.per_artifact if reg.get("vision.apply_cutouts_with_masks_batch") else 1)

    # Process the dataset in batches
    for batch in _chunk_list(dataset_assets, batch_size):
        if should_pause and should_pause(run_id):
            if on_event:
                on_event({"type": "paused", "run_id": run_id, "step_id": run_ctx.get("step_id")})
            break

        # Split this batch into verified vs missing masks
        verified_rows: List[Dict[str, Any]] = []
        missing_rows: List[Dict[str, Any]] = []
        for row in batch:
            mid = _normalize_mid(row.get("media_id"))
            if masks_by_media.get(mid):
                verified_rows.append({"media_id": mid, "image_uri": row.get("image_uri"), "mask_uris": masks_by_media[mid]})
            else:
                missing_rows.append(row)

        # First, apply cutouts for verified items directly
        if verified_rows:
            def _sanitize_uris(lst: Any) -> List[str]:
                out: List[str] = []
                if isinstance(lst, list):
                    for u in lst:
                        if isinstance(u, str) and "${" not in u:
                            out.append(u)
                return out

            payload_items = [
                {
                    "image_uri": r["image_uri"],
                    "mask_uris": _sanitize_uris(r.get("mask_uris", [])),
                    "output_uri": _format_output_uri(r["media_id"]),
                }
                for r in verified_rows
            ]
            if on_event:
                on_event({"type": "batch_start", "run_id": run_id, "step_id": run_ctx.get("step_id"), "count": len(payload_items)})
            res = call_tool(
                "apply_cutouts_with_masks_batch",
                {
                    "items": payload_items,
                    "keep_selection": bool(keep_selection),
                    "owner_id": owner_id,
                    "workflow_id": run_ctx.get("workflow_id"),
                    "step_id": run_ctx.get("step_id"),
                    "run_id": run_id,
                },
            )
            arts = res.get("artifacts", []) if isinstance(res, dict) else []
            # Attach media_id metadata in-order to help downstream sync
            try:
                for i, art in enumerate(arts):
                    if isinstance(art, dict):
                        mid = verified_rows[i].get("media_id") if i < len(verified_rows) else None
                        if mid is not None:
                            meta = art.get("metadata") or {}
                            if not isinstance(meta, dict):
                                meta = {}
                            meta.setdefault("media_id", str(mid))
                            art["metadata"] = meta
                            # Ensure a generic type for downstream selects
                            art.setdefault("type", "cutout")
            except Exception:
                pass
            n = len(arts)
            # per_call + per_artifact*n
            total_credits = int(cutout_credits_per_call or 0) + int(cutout_credits_per_artifact or 0) * n
            if total_credits:
                credit_iface.consume_credits(owner_id, total_credits)
            artifacts.extend(arts)
            if cutout_node and isinstance(node_outputs.get(cutout_node.id), list):
                try:
                    node_outputs[cutout_node.id].extend([a for a in arts if isinstance(a, dict)])
                except Exception:
                    pass
            if on_event:
                on_event({"type": "batch_done", "run_id": run_id, "step_id": run_ctx.get("step_id"), "produced": n})

        # For remaining items, run auto_mask_and_select once, then cutouts.
        # Allow fallback even if the plan lacks an explicit auto_mask node, as long as an exemplar exists.
        if missing_rows and exemplar_image_uri and exemplar_binary_mask_uri:
            if on_event:
                on_event({"type": "auto_mask_start", "run_id": run_id, "step_id": run_ctx.get("step_id")})
            targets_list = [
                {"media_id": r.get("media_id"), "image_uri": r.get("image_uri")}
                for r in missing_rows if r.get("image_uri")
            ]
            auto_res = call_tool(
                "auto_mask_and_select",
                {
                    "user_request": str(user_request or ""),
                    "exemplar_image_uri": str(exemplar_image_uri or ""),
                    "exemplar_binary_mask_uri": str(exemplar_binary_mask_uri or ""),
                    "exemplar_mask_data": run_ctx.get("exemplar_mask_data"),
                    "targets": targets_list,
                    "owner_id": owner_id,
                    "workflow_id": run_ctx.get("workflow_id"),
                    "step_id": run_ctx.get("step_id"),
                    "run_id": run_id,
                },
            )
            # Consume registry-defined credits for the LLM call
            if auto_mask_credits_per_call:
                credit_iface.consume_credits(owner_id, int(auto_mask_credits_per_call))
            if on_event:
                on_event({"type": "auto_mask_done", "run_id": run_id, "step_id": run_ctx.get("step_id")})
        elif missing_rows and not (exemplar_image_uri and exemplar_binary_mask_uri):
            logger.warning("[Materializer] Skipping auto-mask for %d items: exemplar not provided", len(missing_rows))
            continue

            # The following suggestion extraction and cutout application must only run
            # when auto_mask has been executed. It has been moved under the IF branch above.
            # (left here as reference, no-op due to continue)
            
        # Extract suggestions -> build dataset rows with masks (only when auto_mask ran)
        if missing_rows and exemplar_image_uri and exemplar_binary_mask_uri:
            suggestions: List[Dict[str, Any]] = []
            arts_auto = auto_res.get("artifacts", []) if isinstance(auto_res, dict) else []
            if arts_auto:
                meta = arts_auto[0].get("metadata", {}) if isinstance(arts_auto[0], dict) else {}
                inner = meta.get("result") if isinstance(meta, dict) else None
                if isinstance(inner, dict):
                    suggestions = inner.get("suggestions", []) or []
            if not suggestions and isinstance(auto_res, dict):
                suggestions = auto_res.get("suggestions", []) or []

            dataset_rows: List[Dict[str, Any]] = []
            virt_arts: List[Dict[str, Any]] = []
            for sel in suggestions:
                mid = _normalize_mid(sel.get("mediaId"))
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
                    # Emit virtual mask artifacts to enable ${select.artifacts(...)}
                    if isinstance(p, str):
                        uri = p
                        if uri.startswith("/static/"):
                            uri = "static://" + uri[len("/static/"):]
                        elif uri.startswith("static/"):
                            uri = "static://" + uri[len("static/"):]
                        virt_arts.append({
                            "type": "mask/binary",
                            "uri": uri,
                            "producer": "vision.auto_mask_and_select",
                            "metadata": {"media_id": str(mid)},
                        })
                img_uri = next((t["image_uri"] for t in targets_list if _normalize_mid(t.get("media_id")) == mid), None)
                if not img_uri:
                    continue
                masks_by_media[mid] = mask_uris
                dataset_rows.append({"media_id": mid, "image_uri": img_uri, "mask_uris": mask_uris})

            if auto_mask_node and virt_arts:
                node_outputs[auto_mask_node.id] = virt_arts

            # Idempotency: drop rows with existing outputs
            filtered: List[Dict[str, Any]] = []
            for row in dataset_rows:
                out_uri = _format_output_uri(row["media_id"])
                out_path = resolve_uri_to_path(out_uri)
                if isinstance(out_path, str) and out_path.startswith("http"):
                    filtered.append(row)
                else:
                    out_dir = os.path.dirname(out_path)
                    if out_dir and not os.path.exists(out_dir):
                        os.makedirs(out_dir, exist_ok=True)
                    if os.path.exists(out_path):
                        continue
                    filtered.append(row)

            if filtered:
                mask_uris_param = (cutout_node.params.get("mask_uris") if cutout_node else None)
                payload_items: List[Dict[str, Any]] = []
                for r in filtered:
                    iter_ctx = {"media_id": r["media_id"], "asset_id": r["media_id"], "asset_uri": r["image_uri"]}
                    if isinstance(mask_uris_param, str) and _SELECT_RE.match(mask_uris_param):
                        mus = _resolve_value(mask_uris_param, iter_ctx)
                        if not isinstance(mus, list):
                            mus = []
                    else:
                        mus = r.get("mask_uris", [])
                    # Drop unresolved placeholders like '${auto_mask...}'
                    if isinstance(mus, list):
                        mus = [m for m in mus if isinstance(m, str) and "${" not in m]
                    else:
                        mus = []
                    payload_items.append({
                        "image_uri": r["image_uri"],
                        "mask_uris": mus,
                        "output_uri": _format_output_uri(r["media_id"]),
                    })
                if on_event:
                    on_event({"type": "batch_start", "run_id": run_id, "step_id": run_ctx.get("step_id"), "count": len(payload_items)})
                res2 = call_tool(
                    "apply_cutouts_with_masks_batch",
                    {
                        "items": payload_items,
                        "keep_selection": bool(keep_selection),
                        "owner_id": owner_id,
                        "workflow_id": run_ctx.get("workflow_id"),
                        "step_id": run_ctx.get("step_id"),
                        "run_id": run_id,
                    },
                )
                arts2 = res2.get("artifacts", []) if isinstance(res2, dict) else []
                # Annotate artifacts with media_id in-order
                try:
                    for i, art in enumerate(arts2):
                        if isinstance(art, dict):
                            mid = filtered[i].get("media_id") if i < len(filtered) else None
                            if mid is not None:
                                meta = art.get("metadata") or {}
                                if not isinstance(meta, dict):
                                    meta = {}
                                meta.setdefault("media_id", str(mid))
                                art["metadata"] = meta
                                art.setdefault("type", "cutout")
                except Exception:
                    pass
                n2 = len(arts2)
                total_credits2 = int(cutout_credits_per_call or 0) + int(cutout_credits_per_artifact or 0) * n2
                if total_credits2:
                    credit_iface.consume_credits(owner_id, total_credits2)
                artifacts.extend(arts2)
                if cutout_node and isinstance(node_outputs.get(cutout_node.id), list):
                    try:
                        node_outputs[cutout_node.id].extend([a for a in arts2 if isinstance(a, dict)])
                    except Exception:
                        pass
                if on_event:
                    on_event({"type": "batch_done", "run_id": run_id, "step_id": run_ctx.get("step_id"), "produced": n2})

    # If the optimized canonical path produced artifacts, return them now.
    if artifacts:
        if on_event:
            on_event({"type": "plan_complete", "run_id": run_id, "count": len(artifacts)})
        return artifacts

    # Default: execute nodes in topological order with basic scatter semantics
    # Recompute topo with condition filtering
    cond_choice: Dict[str, Optional[str]] = {}
    for n in plan.graph.nodes:
        if isinstance(n, ConditionNode):
            try:
                expr = str(n.predicate.expr or "")
                chosen = n.on_true if bool(_eval_run_expr(expr)) else (n.on_false or None)
            except Exception:
                chosen = n.on_true
            cond_choice[n.id] = chosen
    id_to_node: Dict[str, Node] = {n.id: n for n in plan.graph.nodes}
    outgoing: Dict[str, List[str]] = {n.id: [] for n in plan.graph.nodes}
    incoming: Dict[str, List[str]] = {n.id: [] for n in plan.graph.nodes}
    indeg: Dict[str, int] = {n.id: 0 for n in plan.graph.nodes}
    for e in (plan.graph.edges or []):
        if e.from_ in outgoing and e.to in indeg:
            src = id_to_node.get(e.from_)
            if isinstance(src, ConditionNode):
                chosen = cond_choice.get(src.id)
                if chosen and e.to != chosen:
                    continue
            outgoing[e.from_].append(e.to)
            incoming[e.to].append(e.from_)
            indeg[e.to] += 1
    q: List[str] = [nid for nid, d in indeg.items() if d == 0]
    topo: List[str] = []
    while q:
        nid = q.pop(0)
        topo.append(nid)
        for v in outgoing.get(nid, []):
            indeg[v] -= 1
            if indeg[v] == 0:
                q.append(v)

    artifacts_total: List[Dict[str, Any]] = []
    iter_ctxs_by_node: Dict[str, List[Dict[str, Any]]] = {}
    for nid in topo:
        node = id_to_node.get(nid)
        if node is None:
            continue
        if isinstance(node, ConditionNode):
            # Already applied via edge filtering
            continue
        if isinstance(node, ScatterNode):
            # Build per-item iteration contexts from dataset_assets
            items: List[Dict[str, Any]] = []
            for row in (dataset_assets or []):
                if not isinstance(row, dict):
                    continue
                mid = str(row.get("media_id"))
                items.append({"media_id": mid, "asset_id": mid, "asset_uri": row.get("image_uri")})
            iter_ctxs_by_node[node.id] = items
            continue
        if isinstance(node, GatherNode):
            combined: List[Dict[str, Any]] = []
            for inp in (node.inputs or []):
                combined.extend(node_outputs.get(inp) or [])
            node_outputs[node.id] = combined
            artifacts_total.extend(combined)
            if on_event:
                on_event({"type": "plan_node_done", "node_id": node.id, "run_id": run_id, "produced": len(combined)})
            continue
        if isinstance(node, ToolNode):
            tool_name = _normalize_tool_name(node.tool)
            # Determine iteration contexts from parents (if any)
            parent_ids = incoming.get(nid, [])
            parent_iters = None
            for pid in parent_ids:
                lst = iter_ctxs_by_node.get(pid)
                if lst:
                    parent_iters = lst
                    break

            reg2 = get_registry()
            spec = reg2.get(node.tool) or reg2.get(tool_name)
            per_call = int(spec.credits.per_call or 0) if spec else 0
            per_art = int(spec.credits.per_artifact or 0) if spec else 0

            if parent_iters:
                # Per-item execution with ${iter.*} support
                collected: List[Dict[str, Any]] = []
                if on_event:
                    on_event({"type": "plan_node_start", "node_id": node.id, "tool": tool_name, "run_id": run_id, "mode": "per_item", "items": len(parent_iters)})
                for iter_ctx in parent_iters:
                    args_i = _resolve_value(node.params or {}, iter_ctx)
                    if isinstance(args_i, dict):
                        args_i.update({
                            "owner_id": owner_id,
                            "workflow_id": run_ctx.get("workflow_id"),
                            "step_id": run_ctx.get("step_id"),
                            "run_id": run_id,
                        })
                    # Idempotency per item
                    outs: List[str] = []
                    if isinstance(args_i, dict) and isinstance(args_i.get("output_uri"), str):
                        outs.append(args_i["output_uri"])
                    if isinstance(args_i, dict) and isinstance(args_i.get("items"), list):
                        for it in args_i["items"]:
                            if isinstance(it, dict) and isinstance(it.get("output_uri"), str):
                                outs.append(it["output_uri"])
                    exist_ok = True if outs else False
                    for u in outs:
                        p = resolve_uri_to_path(u)
                        if isinstance(p, str) and not p.startswith("http"):
                            d = os.path.dirname(p)
                            if d and not os.path.exists(d):
                                os.makedirs(d, exist_ok=True)
                            if not os.path.exists(p):
                                exist_ok = False
                        else:
                            exist_ok = False
                    if exist_ok and node.idempotency_key:
                        if on_event:
                            on_event({"type": "plan_node_skip", "node_id": node.id, "run_id": run_id, "reason": "idempotent_item"})
                        continue
                    res = call_tool(tool_name, args_i if isinstance(args_i, dict) else {})
                    arts = res.get("artifacts", []) if isinstance(res, dict) else []
                    # Credits per item
                    tot = per_call + per_art * len(arts)
                    if tot:
                        credit_iface.consume_credits(owner_id, tot)
                    # Annotate media_id on artifacts
                    try:
                        for a in arts:
                            if isinstance(a, dict):
                                md = a.get("metadata") or {}
                                if not isinstance(md, dict):
                                    md = {}
                                md.setdefault("media_id", str(iter_ctx.get("media_id")))
                                a["metadata"] = md
                    except Exception:
                        pass
                    collected.extend(arts)
                node_outputs[node.id] = collected
                artifacts_total.extend(collected)
                iter_ctxs_by_node[node.id] = parent_iters
                if on_event:
                    on_event({"type": "plan_node_done", "node_id": node.id, "run_id": run_id, "produced": len(collected)})
            else:
                # Single execution (no scatter)
                def _resolve_params_no_iter(obj: Any) -> Any:
                    if isinstance(obj, str):
                        if _SELECT_RE.match(obj):
                            arts = _resolve_select(obj, {})
                            return [a.get('uri') for a in arts if isinstance(a, dict) and a.get('uri')]
                        return _eval_simple(obj, {})
                    if isinstance(obj, list):
                        return [_resolve_params_no_iter(x) for x in obj]
                    if isinstance(obj, dict):
                        return {k: _resolve_params_no_iter(v) for k, v in obj.items()}
                    return obj

                args_base = _resolve_params_no_iter(node.params or {})
                if isinstance(args_base, dict):
                    args_base.update({
                        "owner_id": owner_id,
                        "workflow_id": run_ctx.get("workflow_id"),
                        "step_id": run_ctx.get("step_id"),
                        "run_id": run_id,
                    })
                # Idempotency on declared outputs
                uris: List[str] = []
                if isinstance(args_base, dict) and isinstance(args_base.get("output_uri"), str):
                    uris.append(args_base["output_uri"])
                if isinstance(args_base, dict) and isinstance(args_base.get("items"), list):
                    for it in args_base["items"]:
                        if isinstance(it, dict) and isinstance(it.get("output_uri"), str):
                            uris.append(it["output_uri"])
                all_exist = bool(uris)
                for u in uris:
                    p = resolve_uri_to_path(u)
                    if isinstance(p, str) and not p.startswith("http"):
                        d = os.path.dirname(p)
                        if d and not os.path.exists(d):
                            os.makedirs(d, exist_ok=True)
                        if not os.path.exists(p):
                            all_exist = False
                    else:
                        all_exist = False
                if all_exist and node.idempotency_key:
                    if on_event:
                        on_event({"type": "plan_node_skip", "node_id": node.id, "run_id": run_id, "reason": "idempotent"})
                    continue
                if on_event:
                    on_event({"type": "plan_node_start", "node_id": node.id, "tool": tool_name, "run_id": run_id})
                res = call_tool(tool_name, args_base if isinstance(args_base, dict) else {})
                arts = res.get("artifacts", []) if isinstance(res, dict) else []
                total = per_call + per_art * len(arts)
                if total:
                    credit_iface.consume_credits(owner_id, total)
                node_outputs[node.id] = arts
                artifacts_total.extend(arts)
                if on_event:
                    on_event({"type": "plan_node_done", "node_id": node.id, "run_id": run_id, "produced": len(arts)})

    if on_event:
        on_event({"type": "plan_complete", "run_id": run_id, "count": len(artifacts_total)})
    return artifacts_total
