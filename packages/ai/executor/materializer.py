from __future__ import annotations

from typing import Any, Dict, Iterable, List, Optional, Tuple, Set
import logging
import os
import uuid
import re
import hashlib
import math
import subprocess
from datetime import datetime, timezone

from PIL import Image
from shared.models.artifacts import resolve_uri_to_path
from shared.models.video_model_advanced_params import get_video_model_advanced_params
from shared.models.provider_model_equivalents import get_atlascloud_equivalent, get_regenerate_model_equivalent
from shared.models.provider_pricing import get_credits_per_unit
from ai.utils.image_loader import load_image_pil, is_supabase_storage_path, ensure_local_path
from ai.executor.materializer_video import (
    plan_video_style_if_applicable,
    build_video_style_items_agg,
    detect_two_frame_video_batch,
    detect_kling_pair,
    detect_lipsync_pair,
)
from ai.agents.errors_agent import rewrite_workflow_error_for_user

print("!!! MATERIALIZER MODULE LOADED - WITH UPLOAD ERROR REWRITE FIX !!!")

from shared.models.plan_v2 import PlanV2, ScatterNode, ToolNode, Node, ConditionNode, GatherNode, ExportNode
from ai.executor.orchestrator import (
    execute_batch_cutouts_with_masks,
    CreditIface,
    call_tool,
)
from ai.executor.tool_registry import get_registry


def _is_public_tool_session(workflow_id: Optional[str]) -> bool:
    return str(workflow_id or "").startswith("public-tool-session:")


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
            # Resolve step-specific inputs: ${step.<step_id>.<key>}
            if inner.startswith("step."):
                parts = inner.split(".", 2)  # ["step", "<step_id>", "<key>"]
                if len(parts) == 3:
                    step_id = parts[1]
                    key = parts[2]
                    step_input_values = run_ctx.get("step_input_values") or {}
                    step_inputs = step_input_values.get(step_id) or {}
                    resolved = step_inputs.get(key)
                    if resolved is not None:
                        return resolved
                    # Fallback: check if there's a default in run_ctx
                    # e.g., run_ctx.intent as fallback for prompt
                    if key == "prompt" and run_ctx.get("intent"):
                        return run_ctx.get("intent")
                return value  # Return placeholder if not resolved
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
    """Heuristic to infer whether to keep the selected subject when applying a mask.

    This is primarily used to decide whether to invert masks (e.g., for background
    change/fill workflows). Default is False unless intent strongly implies
    preserving the selected subject.
    """
    if not intent:
        return False
    s = intent.lower()
    # Positive cues to keep the subject (edit/fill the background instead).
    positives = [
        "change background",
        "replace background",
        "background replacement",
        "fill background",
        "edit background",
        "isolate subject",
        "isolate object",
        "keep subject",
        "keep object",
    ]
    if any(p in s for p in positives):
        return True
    # Negative cues (apply changes to the selection itself).
    negatives = [
        "remove selection",
        "erase selection",
        "delete selection",
    ]
    if any(n in s for n in negatives):
        return False
    # default to False to preserve legacy default
    return False


def _rewrite_error_message_for_uploads(raw_msg: str, default_msg: str) -> str:
    """Detect missing local static or storage-backed uploads and rewrite message.

    When a low-level FileNotFoundError or similar occurs for paths under STATIC_ROOT
    (e.g. /static/processed/...), we do *not* want to surface raw filesystem errors
    to the user. Instead, we return a higher-level hint that uploads are not ready
    or the page is out of date so the frontend can show a simple reload alert.
    """
    try:
        return rewrite_workflow_error_for_user(
            raw_msg,
            current_message=default_msg,
        )
    except Exception:
        return default_msg
    return default_msg


logger = logging.getLogger(__name__)


def _apply_regenerate_model_override(args_obj: Dict[str, Any]) -> Dict[str, Any]:
    try:
        if not isinstance(args_obj, dict):
            return args_obj
        provider_id = str(args_obj.get("provider_id") or "").strip()
        model_id = str(args_obj.get("model_id") or "").strip()
        mapped = get_regenerate_model_equivalent(provider_id, model_id)
        if mapped is None:
            return args_obj
        prov_next, model_next = mapped
        args_obj["provider_id"] = prov_next
        args_obj["model_id"] = model_next
    except Exception:
        pass
    return args_obj


def _get_video_credits_per_second(args_obj: Dict[str, Any]) -> int:
    try:
        credits_per_second = get_credits_per_unit(args_obj.get("provider_id"), args_obj.get("model_id"))
        if credits_per_second <= 2:
            return 8
        return int(credits_per_second)
    except Exception:
        return 8


# Development-only flag to force Replicate→AtlasCloud fallback for image
# generation tools. When set (e.g., FORCE_ATLASCLOUD_FALLBACK=1) the
# materializer will exercise the AtlasCloud fallback path even if the
# primary Replicate call does not return a transient 5xx. This is useful
# for verifying the fallback behaviour end-to-end without depending on
# real provider outages.
FORCE_ATLASCLOUD_FALLBACK: bool = (
    str(os.getenv("FORCE_ATLASCLOUD_FALLBACK") or "").strip()
    not in {"", "0", "false", "False"}
)


def _normalize_tool_name(tool: str) -> str:
    """Return short tool name without namespace (e.g., 'vision.apply_cutouts_with_masks' -> 'apply_cutouts_with_masks')."""
    try:
        return tool.split('.', 1)[1] if '.' in tool else tool
    except Exception:
        return tool


# Helpers for resolving inpaint params from plan placeholders or run_ctx
def _extract_step_param(expr: Any) -> Optional[tuple[str, str]]:
    """Parse step-scoped expressions and return (step_id, param).

    Supported patterns:
    - "${steps[step_id].param}"  (legacy)
    - "${step.step_id.param}"    (newer shorthand)

    Returns None if the expression doesn't match a supported pattern or is not a string.
    """
    try:
        if not isinstance(expr, str):
            return None
        s = expr.strip()
        if not (s.startswith("${") and s.endswith("}")):
            return None
        inner = s[2:-1]

        # Pattern A: steps[<id>].<key>
        if inner.startswith("steps["):
            right_br = inner.find("]")
            if right_br == -1:
                return None
            step_id = inner[len("steps["):right_br]
            dot_idx = inner.find(".", right_br + 1)
            if dot_idx == -1:
                return None
            key = inner[dot_idx + 1 :].strip()
            if not step_id or not key:
                return None
            return (step_id, key)

        # Pattern B: step.<id>.<key>
        if inner.startswith("step."):
            parts = inner.split(".", 2)  # ["step", "<id>", "<key>"]
            if len(parts) == 3:
                step_id = parts[1].strip()
                key = parts[2].strip()
                if step_id and key:
                    return (step_id, key)
        return None
    except Exception:
        return None


def _lookup_step_input(run_ctx: Dict[str, Any], step_id: str, key: str) -> Optional[Any]:
    """Try multiple common shapes to find a step input value in run_ctx.

    Supported containers in run_ctx:
    - step_input_values: { step_id: { key: value } }
    - inputs_by_step:    { step_id: { key: value } }
    - step_params:       { step_id: { key: value } }
    - step_inputs:       { step_id: { key: value } }
    - steps:             list/dict of steps where each may have required_parameters defaults; not used here
    Also fall back to top-level run_ctx[key] when step scoping is not provided.
    """
    try:
        for container_key in ("step_input_values", "inputs_by_step", "step_params", "step_inputs"):
            d = run_ctx.get(container_key)
            if isinstance(d, dict):
                inner = d.get(step_id)
                if isinstance(inner, dict) and key in inner:
                    return inner.get(key)
        # Fallback to top-level
        if key in run_ctx:
            return run_ctx.get(key)
    except Exception:
        return None
    return None


def _resolve_inpaint_params_from_node(node: Optional[ToolNode], run_ctx: Dict[str, Any]) -> tuple[str, str, str, Dict[str, Any]]:
    """Resolve provider_id, model_id, prompt, options for inpaint.

    Handles ${run.*} and ${steps[...].param} placeholders. Applies safe defaults when unresolved:
    - provider_id: 'replicate'
    - model_id: 'bytedance/seededit-3.0'
    - prompt: run_ctx['inpaint_prompt'] or run_ctx['intent'] or 'Fill or replace background'
    """
    params = (getattr(node, "params", None) or {}) if node is not None else {}
    prov_raw = _resolve_param_value(params.get("provider_id"), run_ctx)
    model_raw = _resolve_param_value(params.get("model_id"), run_ctx)
    prompt_raw = _resolve_param_value(params.get("prompt"), run_ctx)
    options_raw = _resolve_param_value(params.get("options"), run_ctx)

    # Resolve step-scoped placeholders when present
    try:
        p_ref = _extract_step_param(prov_raw)
        if p_ref:
            v = _lookup_step_input(run_ctx, p_ref[0], p_ref[1])
            if isinstance(v, str) and v.strip():
                prov_raw = v.strip()
        m_ref = _extract_step_param(model_raw)
        if m_ref:
            v = _lookup_step_input(run_ctx, m_ref[0], m_ref[1])
            if isinstance(v, str) and v.strip():
                model_raw = v.strip()
        pr_ref = _extract_step_param(prompt_raw)
        if pr_ref:
            v = _lookup_step_input(run_ctx, pr_ref[0], pr_ref[1])
            if isinstance(v, str):
                prompt_raw = v
    except Exception:
        pass

    # Coerce values with defaults
    prov_eff = str(prov_raw).strip().lower() if isinstance(prov_raw, str) else ""
    if not prov_eff or prov_eff.startswith("${"):
        prov_eff = "replicate"
    model_eff = str(model_raw).strip() if isinstance(model_raw, str) else ""
    if not model_eff or model_eff.startswith("${"):
        model_eff = "bytedance/seededit-3.0"
    # Prompt fallback
    eff_prompt = ""
    try:
        if isinstance(prompt_raw, str):
            eff_prompt = prompt_raw.strip()
        elif prompt_raw is not None:
            eff_prompt = str(prompt_raw).strip()
    except Exception:
        eff_prompt = ""
    if not eff_prompt or eff_prompt.startswith("${"):
        try:
            fallback = run_ctx.get("inpaint_prompt") or run_ctx.get("intent") or "Fill or replace background"
            eff_prompt = str(fallback).strip() or "Fill or replace background"
        except Exception:
            eff_prompt = "Fill or replace background"

    opts_eff = options_raw if isinstance(options_raw, dict) else {}
    return prov_eff, model_eff, eff_prompt, opts_eff


# Text-to-Image helper and execution removed per deprecation request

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
    return execute_plan_v2_dag(
        owner_id=owner_id,
        plan=plan,
        run_ctx=run_ctx,
        dataset_assets=dataset_assets,
        credit_iface=credit_iface,
        run_id=run_id,
        on_event=on_event,
        should_pause=should_pause,
    )
    logger.info("[Materializer] execute_plan_v2 start run_id=%s owner=%s dataset_assets=%d", run_id, owner_id, len(dataset_assets or []))
    # Extract nodes of interest
    scredit_iface: Optional[CreditInterface] = None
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

    def _invert_mask_uri(u: str) -> str:
        try:
            s = str(u)
            if not s:
                return s
            
            static_root = os.getenv("STATIC_ROOT", "/static")
            
            # Handle Supabase storage paths by downloading first
            if is_supabase_storage_path(s):
                try:
                    local_path = ensure_local_path(s)
                    img = Image.open(local_path).convert("L")
                except Exception:
                    return u
            elif s.startswith("http://") or s.startswith("https://"):
                # For other URLs, load via centralized loader
                try:
                    img = load_image_pil(s, "L")
                except Exception:
                    return s
            else:
                # Local static paths
                rel = s
                if s.startswith("static://"):
                    rel = s[len("static://"):].lstrip("/")
                elif s.startswith("/static/"):
                    rel = s[len("/static/"):]
                elif s.startswith("static/"):
                    rel = s[len("static/"):]
                src = os.path.join(static_root, rel)
                if not os.path.exists(src):
                    return u
                img = Image.open(src).convert("L")
            
            inv = Image.eval(img, lambda p: 255 - p)
            out_dir = os.path.join(static_root, "temp")
            os.makedirs(out_dir, exist_ok=True)
            fname = f"mask_inverted_{uuid.uuid4()}.png"
            dest = os.path.join(out_dir, fname)
            inv.save(dest, format="PNG")
            return "static://temp/" + fname
        except Exception:
            return u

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

    try:
        if str(os.getenv("DISABLE_AUTO_MASK", "1")).strip().lower() in {"1", "true", "yes"}:
            missing_rows = []
    except Exception:
        missing_rows = []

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

    if missing_rows:
        logger.info("[Materializer] Auto-mask disabled (MVP). Skipping %d items without verified masks", len(missing_rows))

    # Optional: inpaint/fill step after cutouts using provider-backed image generation
    if inpaint_node is not None:
        try:
            # Resolve provider/model/prompt/options from node params and run_ctx (supports ${steps[...]})
            prov, model, eff_prompt, options_val = _resolve_inpaint_params_from_node(inpaint_node, run_ctx)

            def _format_filled_output_uri(media_id: str) -> str:
                # Default filled output path parallel to cutout
                return (
                    "static://processed/" + (run_ctx.get("id") or run_id or "run") + f"/{media_id}/filled.png"
                )

            # Build payload from dataset assets and any available masks
            payload_items: List[Dict[str, Any]] = []
            for row in dataset_assets:
                mid = str(row.get("media_id"))
                image_uri = str(row.get("image_uri"))
                mask_list = masks_by_media.get(mid, []) if isinstance(masks_by_media, dict) else []
                if bool(keep_selection) and isinstance(mask_list, list) and mask_list:
                    try:
                        mask_list = [_invert_mask_uri(m) for m in mask_list if isinstance(m, str)]
                    except Exception:
                        pass
                payload_items.append({
                    "image_uri": image_uri,
                    "mask_uris": [u for u in mask_list if isinstance(u, str)],
                    "output_uri": _format_filled_output_uri(mid),
                })

            if payload_items:
                if on_event:
                    on_event({
                        "type": "plan_node_start",
                        "node_id": inpaint_node.id,
                        "run_id": run_id,
                        "batch_count": len(payload_items),
                    })

                opts_call: Dict[str, Any] = options_val if isinstance(options_val, dict) else {}
                # Merge step-level advanced options (e.g., guidance_scale) into inpaint options
                try:
                    adv_opts = _build_step_advanced_options()
                    if adv_opts:
                        base = dict(opts_call) if isinstance(opts_call, dict) else {}
                        for k, v in adv_opts.items():
                            base.setdefault(k, v)
                        opts_call = base
                except Exception:
                    pass

                res_ip = call_tool(
                    "image.gen.inpaint_batch",
                    {
                        "provider_id": str(prov),
                        "model_id": str(model),
                        "prompt": eff_prompt,
                        "options": opts_call,
                        "items": payload_items,
                        "owner_id": owner_id,
                        "workflow_id": run_ctx.get("workflow_id"),
                        "step_id": run_ctx.get("step_id"),
                        "run_id": run_id,
                    },
                )
                # Check for tool-level failure
                if isinstance(res_ip, dict) and res_ip.get("success") is False:
                    err_raw = res_ip.get("error") or res_ip.get("message") or "Inpaint tool execution failed"
                    raise RuntimeError(str(err_raw))
                arts_ip = res_ip.get("artifacts", []) if isinstance(res_ip, dict) else []
                # Attach media_id to artifacts by index order
                try:
                    for i, art in enumerate(arts_ip):
                        if isinstance(art, dict):
                            mid = str(dataset_assets[i].get("media_id")) if i < len(dataset_assets) else None
                            meta = art.get("metadata") or {}
                            if not isinstance(meta, dict):
                                meta = {}
                            if mid is not None:
                                meta.setdefault("media_id", mid)
                            art["metadata"] = meta
                except Exception:
                    pass
                # Consume credits AFTER success: 2 per artifact (image generation)
                try:
                    n_ip = len(arts_ip)
                    if n_ip:
                        credit_iface.consume_credits(owner_id, 2 * n_ip)
                        logger.info("[Materializer] inpaint_batch produced artifacts=%d credits_consumed=%d", n_ip, 2 * n_ip)
                except Exception:
                    pass
                # Merge into final artifacts and node outputs
                artifacts.extend(arts_ip)
                try:
                    node_outputs[inpaint_node.id] = arts_ip  # cache for potential selects
                except Exception:
                    pass
                if on_event:
                    on_event({
                        "type": "plan_node_done",
                        "node_id": inpaint_node.id,
                        "run_id": run_id,
                        "produced": len(arts_ip),
                    })
        except Exception as e:
            # Do not fail the entire run if inpaint step encounters issues
            logger.exception("[Materializer] inpaint step failed; continuing without it")
            raw_msg = str(e) if e is not None else ""
            msg = raw_msg.strip() or "Image generation failed. Please try again with different inputs."
            # Normalize sensitive-content errors to a clearer user-facing message, similar to
            # text-to-image error handling.
            try:
                lm = raw_msg.lower()
                if "flagged as sensitive" in lm or "(e005" in lm:
                    msg = "The image provider flagged this request as sensitive and could not generate an image. Please try different images or adjust your prompt."
            except Exception:
                pass

            try:
                step_id_err = run_ctx.get("step_id") if isinstance(run_ctx, dict) else None
            except Exception:
                step_id_err = None

            try:
                artifacts.append({
                    "type": "ui/error",
                    "uri": "",
                    "metadata": {
                        "message": msg,
                        "node_id": getattr(inpaint_node, "id", None),
                        "tool": getattr(inpaint_node, "tool", "image.gen.inpaint_batch"),
                        "run_id": run_id,
                        "step_id": step_id_err,
                        "provider_error": raw_msg,
                    },
                })
            except Exception:
                pass
            if on_event:
                try:
                    on_event({
                        "type": "plan_node_error",
                        "node_id": getattr(inpaint_node, "id", None),
                        "run_id": run_id,
                        "message": msg,
                    })
                except Exception:
                    pass

    # removed: text-to-image execution loop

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


def _adjust_credits_for_model(per_call: int, per_artifact: int, model_id: Optional[str]) -> Tuple[int, int]:
    """Adjust credit pricing based on the underlying model.

    For premium image models like the Nano Banana family, increase the
    per-artifact cost while keeping the default for other models. Default image
    tools are priced via ToolCreditSpec at 2 credits per artifact.
    """
    try:
        base = (model_id or "").split(":", 1)[0].strip().lower()
    except Exception:
        base = (model_id or "").strip().lower()

    target_per_artifact: int | None = None
    try:
        inferred = max(
            get_credits_per_unit("replicate", base),
            get_credits_per_unit("atlascloud", base),
        )
        if inferred > 2:
            target_per_artifact = inferred
    except Exception:
        target_per_artifact = None

    if target_per_artifact is None:
        if base.startswith("google/nano-banana-pro"):
            target_per_artifact = 8
        elif base.startswith("google/nano-banana-2"):
            target_per_artifact = 4

    if target_per_artifact is not None:
        try:
            if per_artifact > 0:
                if target_per_artifact % per_artifact == 0:
                    factor = target_per_artifact // per_artifact if per_artifact <= target_per_artifact else 1
                    if factor <= 0:
                        factor = 1
                    return per_call * factor, per_artifact * factor
                return per_call, target_per_artifact
            # Fallback if registry per_artifact is 0: treat as target_per_artifact per artifact
            return per_call, target_per_artifact
        except Exception:
            return per_call, max(per_artifact, target_per_artifact)
    return per_call, per_artifact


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
    # Debug prints to trace PlanV2 DAG execution in environments where logger
    # output is not visible.
    try:
        print("[Materializer] execute_plan_v2_dag START", "run_id=", run_id, "owner=", owner_id, "dataset_len=", len(dataset_assets or []))
    except Exception:
        pass

    # Inject dataset_image_uris into run_ctx so aggregation tools (like blend)
    # can access the full list of inputs via ${run.dataset_image_uris}.
    # We filter out any None/empty values.
    try:
        all_uris = [
            str(a.get("image_uri"))
            for a in (dataset_assets or [])
            if a.get("image_uri")
        ]
        run_ctx["dataset_image_uris"] = all_uris
        # Also provide a comma-joined version if needed by some tools, though lists are preferred
        run_ctx["dataset_image_uris_str"] = ",".join(all_uris)
    except Exception:
        pass

    # Detect when this execution is a Regenerate of a specific text-to-image
    # output. In that case dataset_assets will typically contain a single
    # artifact row carrying t2i_prompt_index so the backend can re-run only
    # that prompt line.
    is_regen_t2i: bool = False
    try:
        for row in (dataset_assets or []):
            if not isinstance(row, dict):
                continue
            if row.get("t2i_prompt_index") is not None:
                is_regen_t2i = True
                break
            try:
                raw_regen = row.get("regen")
                regen_flag = False
                if isinstance(raw_regen, bool):
                    regen_flag = raw_regen
                elif isinstance(raw_regen, str):
                    regen_flag = raw_regen.strip().lower() in {"true", "1", "yes", "on"}
                elif isinstance(raw_regen, (int, float)):
                    regen_flag = bool(raw_regen)
                if regen_flag:
                    is_regen_t2i = True
                    break
            except Exception:
                pass
    except Exception:
        is_regen_t2i = False

    # Identify scatter and tool nodes of interest. Some plans (e.g. UGC ads)
    # may contain multiple ScatterNodes (one shared for style/video steps and
    # another dedicated to downstream tools like auto-caption). We track all
    # scatter ids so that any text-to-image node with a Scatter parent is
    # treated as scatter-driven and therefore excluded from the optimized
    # text-to-image path (which intentionally ignores dataset_assets).
    scatter: Optional[ScatterNode] = None
    scatter_ids: Set[str] = set()
    cutout_node: Optional[ToolNode] = None
    auto_mask_node: Optional[ToolNode] = None
    inpaint_node: Optional[ToolNode] = None
    upscale_node: Optional[ToolNode] = None
    export_nodes: List[ExportNode] = []
    # txt2img tools removed: do not collect text-to-image nodes
    for node in plan.graph.nodes:
        if isinstance(node, ScatterNode):
            scatter = node
            try:
                nid = getattr(node, "id", None)
                if isinstance(nid, str) and nid:
                    scatter_ids.add(nid)
            except Exception:
                # best-effort only; absence from scatter_ids just means we
                # fall back to non-scatter behavior for that node
                pass
        elif isinstance(node, ToolNode) and (
            node.tool.endswith("apply_cutouts_with_masks")
            or node.tool.endswith("apply_cutouts_with_masks_batch")
            or node.tool.endswith("auto_mask_and_select")
        ):
            raise RuntimeError(
                "Cutout/auto-mask execution has been retired. Use the editor step instead."
            )
        elif isinstance(node, ToolNode) and node.tool.endswith("image.gen.inpaint_batch"):
            inpaint_node = node
        elif isinstance(node, ToolNode) and node.tool.endswith("image.gen.upscale_batch"):
            upscale_node = node
        # removed: text-to-image tool detection
        elif isinstance(node, ExportNode):
            export_nodes.append(node)

    for node in plan.graph.nodes:
        if not isinstance(node, ToolNode):
            continue
        try:
            md = getattr(node, "metadata", {}) or {}
        except Exception:
            md = {}
        if isinstance(md, dict) and bool(md.get("requires_annotated_image")):
            raise RuntimeError(
                "Annotated-image tool execution has been retired. Use the editor step instead."
            )

    try:
        step_id_ctx_global = str(run_ctx.get("step_id") or "")
    except Exception:
        step_id_ctx_global = ""
    # Allow inpaint-only plans.

    # Fallback: for simple Upscale workflows the planner may omit an explicit
    # image.gen.upscale_batch tool node and only include export nodes wired
    # from scatter. When this happens and the active UI step clearly corresponds
    # to an Upscale step, treat the matching export node as the logical
    # `upscale_node` so that the optimized upscaler path can still run.
    if upscale_node is None:
        try:
            step_id_for_upscale = str(run_ctx.get("step_id") or "").strip()
        except Exception:
            step_id_for_upscale = ""
        if step_id_for_upscale and "upscale" in step_id_for_upscale.lower():
            try:
                for n in plan.graph.nodes:
                    if isinstance(n, ExportNode):
                        meta_n = getattr(n, "metadata", {}) or {}
                        ui_id = str((meta_n or {}).get("ui_step_id") or "")
                        if ui_id and ui_id == step_id_for_upscale:
                            upscale_node = n  # type: ignore[assignment]
                            break
            except Exception:
                pass

    # Resolve key run-scoped parameters
    ks_val = run_ctx.get("keep_selection")
    keep_selection = _to_bool(ks_val)
    if keep_selection is None:
        keep_selection = _infer_keep_selection_from_intent(str(run_ctx.get("intent") or ""))
    logger.info("[Materializer] (generic) Params resolved: keep_selection=%s", keep_selection)

    # Helpers
    def _eval_run_expr(value: Any) -> Any:
        return _resolve_param_value(value, run_ctx)

    batch_size = scatter.batch if scatter else len(dataset_assets)

    # Node outputs cache for simple selection resolver
    node_outputs: Dict[str, List[Dict[str, Any]]] = {}
    artifacts: List[Dict[str, Any]] = []  # Initialize artifacts list for optimized paths
    # Track text-to-image nodes that are executed in the optimized path so we
    # can skip only those in the generic DAG loop.
    optimized_t2i_ids: Set[str] = set()
    def _eval_simple(value: Any, iter_ctx: Dict[str, Any]) -> Any:
        """Resolve ${run.*}, ${iter.*}, ${uuid()}, ${now()}, ${hash(...)} inside a string.
        
        Handles both:
        - Exact matches: "${iter.media_id}" -> "abc123"
        - Embedded placeholders: "/path/${iter.media_id}/file.png" -> "/path/abc123/file.png"
        """
        if not isinstance(value, str):
            return value
        s = value
        
        # Helper to get iter value by key
        def _get_iter_value(key: str) -> Any:
            if key == "media_id":
                return iter_ctx.get("media_id")
            if key == "asset.id":
                return iter_ctx.get("asset_id")
            if key == "asset.uri":
                return iter_ctx.get("asset_uri")
            if key == "asset_uri":
                return iter_ctx.get("asset_uri")
            if key == "asset_id":
                return iter_ctx.get("asset_id")
            if key == "mask_uris":
                return iter_ctx.get("mask_uris")
            if key == "annotated_image_uri":
                # When no explicit annotated image has been generated for this
                # iteration context, fall back to the base asset_uri so that
                # templates using ${iter.annotated_image_uri} still resolve to a
                # valid image path.
                return iter_ctx.get("annotated_image_uri") or iter_ctx.get("asset_uri")
            return None
        
        # Handle exact match case (string is exactly "${...}")
        if s.startswith("${") and s.endswith("}") and s.count("${") == 1:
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
                val = _get_iter_value(key)
                if val is not None:
                    return val
        
        # Handle embedded placeholders (string contains ${...} but has other content too)
        if "${" in s:
            # Replace ${run.*} placeholders
            s = re.sub(r'\$\{run\.(\w+)\}', lambda m: str(run_ctx.get(m.group(1)) or ""), s)
            try:
                s = re.sub(r'\$\{uuid\(\)\}', lambda _m: str(uuid.uuid4()), s)
            except Exception:
                pass
            
            # Replace ${iter.*} placeholders
            def replace_iter(m: re.Match) -> str:
                key = m.group(1)
                val = _get_iter_value(key)
                return str(val) if val is not None else m.group(0)
            s = re.sub(r'\$\{iter\.([a-zA-Z_\.]+)\}', replace_iter, s)
        
        return s

    _SELECT_RE = re.compile(r"^\$\{select\.artifacts\((.*)\)\}$")

    def _resolve_select(expr: str, iter_ctx: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Very small parser for select.artifacts(type='...', media_id=..., from='node').

        Also accepts shorthand: ${select.artifacts(node.some_id)} which is treated as from='node.some_id'.
        """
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
        # Shorthand: single positional argument treated as from/source node id
        if not kwargs and len(parts) == 1:
            raw = parts[0].strip()
            if (raw.startswith("'") and raw.endswith("'")) or (raw.startswith('"') and raw.endswith('"')):
                raw = raw[1:-1]
            kwargs['from'] = raw
        type_filter = kwargs.get('type')
        media_id_filter = kwargs.get('media_id')
        from_node = kwargs.get('from') or kwargs.get('source')
        key = str(from_node)
        arts = node_outputs.get(key) or []
        print(f"[Materializer] RESOLVE_SELECT: from={key} found={len(arts)}")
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
                return [a.get("uri") for a in arts if isinstance(a, dict) and a.get("uri")]
            return _eval_simple(value, iter_ctx)
        if isinstance(value, list):
            return [_resolve_value(v, iter_ctx) for v in value]
        if isinstance(value, dict):
            return {k: _resolve_value(v, iter_ctx) for k, v in value.items()}
        return value

    def _resolve_params(params: Any) -> Any:
        """Resolve export node params (including ${select.artifacts(...)}).

        This is a thin wrapper over _resolve_value with an empty iter_ctx,
        since export nodes do not depend on per-item iteration context.
        """
        return _resolve_value(params, {})

    def _build_step_advanced_options() -> Dict[str, Any]:
        """Build a dict of advanced options for the current UI step.

        Uses run_ctx.step_input_values[step_id] and filters out core
        parameters like provider_id/model_id/prompt. The remaining keys
        are treated as model-specific advanced options and forwarded via
        the "options" field for image.gen tools.
        """
        def _coerce_advanced_value(val: Any) -> Any:
            # Step input values are often stringly typed in the UI store.
            # Coerce common boolean strings so provider payloads receive
            # native booleans (e.g. sound=true for video models).
            try:
                if isinstance(val, str):
                    s = val.strip().lower()
                    if s in {"true", "1", "yes", "y", "on"}:
                        return True
                    if s in {"false", "0", "no", "n", "off"}:
                        return False
            except Exception:
                return val
            return val

        try:
            step_id_ctx = str(run_ctx.get("step_id") or "")
            if not step_id_ctx:
                return {}
            siv = run_ctx.get("step_input_values") or {}
            step_vals = siv.get(step_id_ctx) or {}
            if not isinstance(step_vals, dict):
                return {}
            # Do not forward control flags like chain_prompts or per-step
            # blend_images_* toggles (which are consumed at planning time) to
            # provider options. These flags are used only to shape the PlanV2
            # graph (e.g. choosing blend vs text-to-image) and should not be
            # sent to underlying model APIs.
            reserved_keys = {"provider_id", "model_id", "prompt", "prompts", "chain_prompts"}
            out: Dict[str, Any] = {}
            for k, v in step_vals.items():
                try:
                    if k in reserved_keys:
                        continue
                    # Skip any per-step blend_images_* flags from advanced
                    # options; they are honored at compile/planning time only.
                    if isinstance(k, str) and k.startswith("blend_images_"):
                        continue
                    if v is None:
                        continue
                    if isinstance(v, str) and not v.strip():
                        continue
                    out[k] = _coerce_advanced_value(v)
                except Exception:
                    continue
            try:
                provider_id = step_vals.get("provider_id")
                model_id = step_vals.get("model_id")
                if isinstance(provider_id, str) and provider_id and isinstance(model_id, str) and model_id:
                    adv_params = get_video_model_advanced_params(provider_id, model_id)
                    for param in adv_params or []:
                        if not isinstance(param, dict):
                            continue
                        key = str(param.get("key") or "").strip()
                        if key not in {"generate_audio", "sound", "keep_original_sound"}:
                            continue
                        if key in out:
                            continue
                        default_value = _coerce_advanced_value(param.get("default"))
                        if isinstance(default_value, bool):
                            out[key] = default_value
            except Exception:
                pass
            return out
        except Exception:
            return {}

    def _coerce_seconds_value(val: Any) -> Optional[float]:
        """Best-effort coercion of a duration-like value into seconds.

        Accepts numbers, numeric strings, and strings with a trailing "s"
        (e.g., "4.5s"). Returns None when coercion is not possible or the
        value is non-positive.
        """
        try:
            if isinstance(val, (int, float)):
                v = float(val)
                return v if v > 0 else None
            if isinstance(val, str):
                s2 = val.strip().lower()
                if s2.endswith("s"):
                    s2 = s2[:-1]
                if not s2:
                    return None
                v = float(s2)
                return v if v > 0 else None
        except Exception:
            return None
        return None

    def _get_default_video_duration_for_model(args: Dict[str, Any]) -> Optional[float]:
        """Look up a model-specific default duration using Replicate schema metadata.

        When no explicit duration is provided in advanced options or tool
        options, we fall back to the model's own default for well-known
        duration fields (e.g., duration_seconds, duration) when available.
        """
        try:
            model_raw = args.get("model_id")
            if not isinstance(model_raw, str) or not model_raw.strip():
                return None
            # Lazy import to avoid hard dependency at module import time.
            try:
                from ai.vision.providers.replicate import get_model_advanced_input_params  # type: ignore
            except Exception:
                return None

            adv = get_model_advanced_input_params(str(model_raw))
            if not isinstance(adv, list):
                return None
            # Prefer explicit duration-like fields when present.
            for cand_key in ("duration_seconds", "duration", "video_length", "seconds"):
                for p in adv:
                    try:
                        if not isinstance(p, dict):
                            continue
                        if p.get("key") != cand_key:
                            continue
                        if "default" not in p:
                            continue
                        secs = _coerce_seconds_value(p.get("default"))
                        if secs is not None and secs > 0:
                            return secs
                    except Exception:
                        continue
            return None
        except Exception:
            return None

    def _probe_media_duration_seconds(media_ref: Any) -> Optional[float]:
        """Best-effort ffprobe duration lookup for local or remote-backed media."""
        try:
            raw_ref = str(media_ref or "").strip()
            if not raw_ref:
                return None

            local_path: Optional[str] = None
            try:
                resolved = resolve_uri_to_path(raw_ref)
                if isinstance(resolved, str) and resolved and not resolved.startswith("http"):
                    local_path = resolved
            except Exception:
                local_path = None

            if not local_path:
                try:
                    suffix = os.path.splitext(raw_ref.split("?", 1)[0])[1] or ".bin"
                    local_path = ensure_local_path(raw_ref, suffix=suffix)
                except Exception:
                    local_path = raw_ref

            if not isinstance(local_path, str) or not local_path or local_path.startswith("http"):
                return None

            cmd = [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                local_path,
            ]
            result = subprocess.run(cmd, capture_output=True, text=True)
            if result.returncode != 0:
                logger.warning(
                    "[Materializer] ffprobe duration probe failed for %s: %s",
                    local_path,
                    (result.stderr or result.stdout or "")[:200],
                )
                return None

            out = (result.stdout or "").strip()
            if not out:
                return None

            seconds = float(out)
            if not math.isfinite(seconds) or seconds <= 0:
                return None
            return seconds
        except FileNotFoundError:
            logger.warning("[Materializer] ffprobe not available; cannot probe media duration")
            return None
        except Exception:
            logger.exception("[Materializer] Unexpected error while probing media duration")
            return None

    def _infer_media_duration_seconds(value: Any) -> Optional[float]:
        try:
            if not isinstance(value, dict):
                return None
            for key in ("audio_duration_seconds", "audio_duration"):
                secs = _coerce_seconds_value(value.get(key))
                if secs is not None:
                    return secs
            for key in ("audio_uri", "audio_path", "video_uri", "video_path"):
                media_ref = value.get(key)
                secs = _probe_media_duration_seconds(media_ref)
                if secs is not None:
                    return secs
            return None
        except Exception:
            return None

    def _estimate_video_credits_for_args(args: Dict[str, Any]) -> int:
        """Estimate credits for a video.gen.* tool call based on duration."""
        try:
            if not isinstance(args, dict):
                return 0

            items = args.get("items") or []
            base_opts = args.get("options") or {}
            if not isinstance(base_opts, dict):
                base_opts = {}

            try:
                adv_opts = _build_step_advanced_options()
                if adv_opts:
                    merged_base: Dict[str, Any] = dict(base_opts)
                    for k, v in adv_opts.items():
                        merged_base.setdefault(k, v)
                    base_opts = merged_base
            except Exception:
                pass

            def _extract_secs(opts: Dict[str, Any]) -> Optional[float]:
                if not isinstance(opts, dict):
                    return None
                for key in ("duration_seconds", "duration", "video_length", "seconds"):
                    if key in opts:
                        secs = _coerce_seconds_value(opts.get(key))
                        if secs is not None:
                            return secs
                return None

            total_seconds = 0.0
            default_model_secs = _get_default_video_duration_for_model(args)
            try:
                model_base = str(args.get("model_id") or "").split(":", 1)[0].strip().lower()
            except Exception:
                model_base = ""

            if isinstance(items, list) and items:
                for it in items:
                    it_opts = {}
                    if isinstance(it, dict):
                        it_raw = it.get("options")
                        if isinstance(it_raw, dict):
                            it_opts = it_raw
                    merged: Dict[str, Any] = dict(base_opts)
                    try:
                        for k, v in it_opts.items():
                            merged[k] = v
                    except Exception:
                        pass
                    secs = _extract_secs(merged)
                    if secs is None:
                        if model_base in {"veed/fabric-1.0", "sync/lipsync-2-pro", "kwaivgi/kling-lip-sync"}:
                            secs = _infer_media_duration_seconds(it if isinstance(it, dict) else {})
                        elif isinstance(it, dict) and any(k in it for k in ("audio_uri", "audio_path", "video_uri", "video_path")):
                            secs = _infer_media_duration_seconds(it)
                    if secs is None:
                        secs = default_model_secs if default_model_secs is not None else 5.0
                    total_seconds += max(secs, 1.0)
            else:
                secs = _extract_secs(base_opts)
                if secs is None:
                    if model_base in {"veed/fabric-1.0", "sync/lipsync-2-pro", "kwaivgi/kling-lip-sync"}:
                        secs = _infer_media_duration_seconds(args)
                    elif any(k in args for k in ("audio_uri", "audio_path", "video_uri", "video_path")):
                        secs = _infer_media_duration_seconds(args)
                if secs is None:
                    secs = default_model_secs if default_model_secs is not None else 5.0
                total_seconds += max(secs, 1.0)

            if total_seconds <= 0:
                return 0
            credits_per_second = _get_video_credits_per_second(args)
            return int(math.ceil(total_seconds * float(credits_per_second)))
        except Exception:
            return 0

    def _rewrite_image_generation_error_message(
        raw_error: Any,
        *,
        provider_id_eff: Optional[str],
        model_id_eff: Optional[str],
        call_name: Optional[str],
    ) -> str:
        try:
            return rewrite_workflow_error_for_user(
                raw_error,
                provider_id=provider_id_eff,
                model_id=model_id_eff,
                tool_name=call_name,
                current_message="Image generation failed. Please try again with different inputs.",
            )
        except Exception:
            raw_msg = str(raw_error or "").strip()
            return raw_msg or "Image generation failed. Please try again with different inputs."

    # -------------------------------------------------------------------------
    # TTS Credit Calculation
    # -------------------------------------------------------------------------
    # ElevenLabs charges per character. Our pricing:
    #   - 1 app credit = 1000 ElevenLabs characters
    #   - +10 character margin per audio clip for profit
    #   - Minimum 1 credit per TTS call
    # Configurable via environment variables.
    ELEVENLABS_CHARS_PER_APP_CREDIT = int(os.getenv("ELEVENLABS_CHARS_PER_APP_CREDIT", "100"))
    ELEVENLABS_TTS_MARGIN_PER_ITEM = int(os.getenv("ELEVENLABS_TTS_MARGIN_PER_ITEM", "10"))

    def _estimate_tts_credits_for_args(args: Dict[str, Any]) -> int:
        """Estimate credits for a voice.gen.text_to_speech tool call based on character count.

        ElevenLabs charges per character. We convert to app credits using:
          - 1 app credit = ELEVENLABS_CHARS_PER_APP_CREDIT characters (default 1000)
          - Add ELEVENLABS_TTS_MARGIN_PER_ITEM margin per audio clip (default 10 chars)
          - Round up to nearest whole credit
          - Minimum 1 credit per call

        Returns the number of app credits to charge.
        """
        try:
            if not isinstance(args, dict):
                return 1  # minimum 1 credit

            items = args.get("items") or []
            global_text = args.get("text") or ""
            if isinstance(global_text, str):
                global_text = global_text.strip()
            else:
                global_text = ""

            total_chars = 0
            num_items = 0

            if isinstance(items, list) and items:
                for it in items:
                    if not isinstance(it, dict):
                        continue
                    item_text = it.get("text")
                    if isinstance(item_text, str) and item_text.strip():
                        text = item_text.strip()
                    else:
                        text = global_text
                    if text:
                        # Count all characters including spaces, punctuation, tags
                        char_count = len(text)
                        # Add margin per item
                        total_chars += char_count + ELEVENLABS_TTS_MARGIN_PER_ITEM
                        num_items += 1
            else:
                # Single item with global text
                if global_text:
                    total_chars = len(global_text) + ELEVENLABS_TTS_MARGIN_PER_ITEM
                    num_items = 1

            if total_chars <= 0 or num_items <= 0:
                return 1  # minimum 1 credit

            # Convert to app credits: ceil(total_chars / chars_per_credit)
            app_credits = int(math.ceil(total_chars / ELEVENLABS_CHARS_PER_APP_CREDIT))
            return max(1, app_credits)  # minimum 1 credit
        except Exception:
            return 1  # fallback to minimum 1 credit on any error

    def _postprocess_t2i_args(args: Dict[str, Any], tool_full: Any) -> Dict[str, Any]:
        """Normalize text-to-image arguments for generic per-item execution.

        - Resolve ${steps[...].*} for provider_id/model_id/prompt.
        - Expand multi-line prompts into per-item items.
        - For sequential tools without explicit init config, set init_from_prev on items[1..].
        - Resolve ${run.id} placeholders in any output_uri fields.
        """
        if not isinstance(args, dict):
            return args

        tool_str = str(tool_full) if not isinstance(tool_full, str) else tool_full
        norm = _normalize_tool_name(tool_str)
        is_t2i = False
        is_sequential = False
        try:
            if isinstance(tool_str, str) and tool_str in {"image.gen.text_to_image_batch", "image.gen.text_to_image_sequential"}:
                is_t2i = True
                if tool_str.endswith("text_to_image_sequential"):
                    is_sequential = True
            if isinstance(norm, str) and norm in {"text_to_image_batch", "text_to_image_sequential"}:
                is_t2i = True
                if norm.endswith("text_to_image_sequential"):
                    is_sequential = True
        except Exception:
            pass
        if not is_t2i:
            return args

        def _resolve_step_expr(val: Any) -> Any:
            try:
                ref = _extract_step_param(val)
                if ref:
                    v = _lookup_step_input(run_ctx, ref[0], ref[1])
                    if isinstance(v, str) and v.strip():
                        return v.strip()
            except Exception:
                pass
            return val

        # Resolve provider/model/prompt from step inputs if they use ${steps[...].*}
        try:
            for k in ("provider_id", "model_id", "prompt"):
                if k in args:
                    args[k] = _resolve_step_expr(args.get(k))
        except Exception:
            pass

        # Expand multi-line prompt into one item per line when plan only defines a single item.
        try:
            base_prompt = args.get("prompt")
            items = args.get("items")
            lines: List[str] = []
            if isinstance(base_prompt, str):
                lines = [ln.strip() for ln in base_prompt.splitlines() if ln.strip()]
            if lines and len(lines) > 1 and (not isinstance(items, list) or len(items) <= 1):
                base_item: Dict[str, Any] = {}
                if isinstance(items, list) and len(items) == 1 and isinstance(items[0], dict):
                    base_item = dict(items[0])
                elif isinstance(args.get("output_uri"), str):
                    base_item = {"output_uri": args.get("output_uri")}

                def _bump_output_uri(u: str, idx: int) -> str:
                    try:
                        root, ext = os.path.splitext(u)
                        if not ext:
                            return f"{u}_{idx}"
                        return f"{root}_{idx}{ext}"
                    except Exception:
                        return u

                # Detect whether the base item already has an explicit init image.
                init_keys = ("init_image_uri", "init_image_path", "image_uri", "image_path")
                has_base_init = False
                try:
                    for k in init_keys:
                        if bool(base_item.get(k)):
                            has_base_init = True
                            break
                except Exception:
                    has_base_init = False

                new_items: List[Dict[str, Any]] = []
                for idx, line in enumerate(lines):
                    it: Dict[str, Any] = dict(base_item) if base_item else {}
                    it["prompt"] = line

                    # For sequential tools with an explicit init image, only the first
                    # item should use that init. Later items drop the explicit init and
                    # chain from the previous output via init_from_prev.
                    if is_sequential and has_base_init and idx > 0:
                        try:
                            for k in init_keys:
                                it.pop(k, None)
                            # Respect any explicit chaining hints if already present.
                            if not it.get("init_from_prev") and not isinstance(it.get("init_from_index"), int):
                                it["init_from_prev"] = True
                        except Exception:
                            pass

                    base_out = it.get("output_uri") or args.get("output_uri")
                    if isinstance(base_out, str) and base_out:
                        it["output_uri"] = base_out if idx == 0 else _bump_output_uri(base_out, idx)
                    
                    # Track the prompt index for UI hover effects
                    it["t2i_prompt_index"] = idx
                    
                    new_items.append(it)
                args["items"] = new_items
        except Exception:
            pass

        # Apply step expression resolution to item-level prompts as well.
        try:
            items2 = args.get("items")
            if isinstance(items2, list):
                for it in items2:
                    if isinstance(it, dict) and "prompt" in it:
                        it["prompt"] = _resolve_step_expr(it.get("prompt"))
        except Exception:
            pass

        # Resolve ${run.id} placeholders in output_uri fields to avoid leaking templates downstream.
        try:
            rid = run_ctx.get("id") if isinstance(run_ctx, dict) else None
            rid = rid or run_id or "run"
            if isinstance(args.get("output_uri"), str):
                args["output_uri"] = str(args["output_uri"]).replace("${run.id}", rid)
            items3 = args.get("items")
            if isinstance(items3, list):
                new_items_resolved: List[Dict[str, Any]] = []
                for it in items3:
                    if isinstance(it, dict):
                        ni = dict(it)
                        out_raw = ni.get("output_uri")
                        if isinstance(out_raw, str):
                            ni["output_uri"] = out_raw.replace("${run.id}", rid)
                        new_items_resolved.append(ni)
                    else:
                        new_items_resolved.append(it)
                args["items"] = new_items_resolved
        except Exception:
            pass

        # For sequential tools without explicit init configuration, chain items via init_from_prev.
        try:
            if is_sequential:
                items4 = args.get("items")
                if isinstance(items4, list) and len(items4) > 1:
                    has_explicit_init = False
                    for it in items4:
                        if not isinstance(it, dict):
                            continue
                        if any(bool(it.get(k)) for k in ("init_image_uri", "init_image_path", "image_uri")):
                            has_explicit_init = True
                            break
                        if bool(it.get("init_from_prev")):
                            has_explicit_init = True
                            break
                        try:
                            if isinstance(it.get("init_from_index"), int):
                                has_explicit_init = True
                                break
                        except Exception:
                            pass

                    if not has_explicit_init:
                        new_items_seq: List[Dict[str, Any]] = []
                        for idx, it in enumerate(items4):
                            if not isinstance(it, dict):
                                new_items_seq.append(it)
                                continue
                            ni = dict(it)
                            if idx > 0:
                                ni.setdefault("init_from_prev", True)
                            new_items_seq.append(ni)
                        args["items"] = new_items_seq
        except Exception:
            pass

        # Inject advanced options derived from step_input_values for this step.
        try:
            adv_opts = _build_step_advanced_options()
            if adv_opts:
                existing = args.get("options")
                if isinstance(existing, dict):
                    merged = dict(existing)
                    for k, v in adv_opts.items():
                        # UI-provided advanced params should win over static
                        # node defaults when both are present.
                        merged[k] = v
                    args["options"] = merged
                else:
                    args["options"] = adv_opts
        except Exception:
            pass

        # Remove unresolved iter/asset placeholders from items explicitly.
        # This handles cases where we fall back to generic execution (no scatter items)
        # but the plan still has ${iter.asset_uri} wiring.
        try:
            items_final = args.get("items")
            if isinstance(items_final, list):
                new_items_final = []
                for it in items_final:
                    if isinstance(it, dict):
                        ii = dict(it)
                        # Clean init_image_uri and similar fields
                        for k in ("init_image_uri", "init_image_path", "image_uri", "image_path"):
                            v = ii.get(k)
                            if isinstance(v, str) and (v.strip().startswith("${iter.") or v.strip().startswith("${asset.") or v.strip().startswith("${scatter.")):
                                ii.pop(k, None)
                        new_items_final.append(ii)
                    else:
                        new_items_final.append(it)
                args["items"] = new_items_final
        except Exception:
            pass

        return args

    def _resolve_step_bound_params(args: Dict[str, Any]) -> Dict[str, Any]:
        """Resolve ${step.<id>.<key>} and ${steps[...].<key>} placeholders for generic tools.

        Uses the generic _resolve_param_value helper (which already understands
        run_ctx.step_input_values for ${step.<id>.<key>}) and falls back to the
        legacy _extract_step_param/_lookup_step_input path for ${steps[...].key}.
        This keeps the behavior aligned with text-to-image/inpaint while also
        supporting TTS fields like voice_id/text.
        """
        if not isinstance(args, dict):
            return args

        def _resolve_step_expr(val: Any) -> Any:
            try:
                # First, let the generic run/step resolver try to handle it.
                v1 = _resolve_param_value(val, run_ctx)
                if v1 is not val:
                    return v1

                # Fallback: handle legacy ${steps[...].key} expressions via
                # _extract_step_param + _lookup_step_input.
                ref = _extract_step_param(val)
                if ref:
                    v = _lookup_step_input(run_ctx, ref[0], ref[1])
                    if isinstance(v, str) and v.strip():
                        return v.strip()
            except Exception:
                pass
            return val

        try:
            # Resolve common step-bound fields used by tools, including
            # provider/model/prompt for image tools and voice_id/text for TTS.
            for k in ("provider_id", "model_id", "prompt", "voice_id", "text"):
                if k in args:
                    args[k] = _resolve_step_expr(args.get(k))
        except Exception:
            pass

        # Also apply to per-item prompts/text when present
        try:
            items = args.get("items")
            if isinstance(items, list):
                for it in items:
                    if not isinstance(it, dict):
                        continue
                    for k in ("prompt", "text"):
                        if k in it:
                            it[k] = _resolve_step_expr(it.get(k))
        except Exception:
            pass

        return args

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
    # Decide whether to run the optimized cutout pipeline for this step.
    # When executing an Upscale step (ui_step_id matching run_ctx.step_id),
    # skip this block so that the upscale runs before any selection-based
    # processing.
    # Only run optimized cutouts when executing the cutout step itself, or when
    # running the whole workflow (no specific step_id_ctx provided).
    step_id_ctx_global = str(run_ctx.get("step_id") or "").strip() if isinstance(run_ctx, dict) else ""
    should_run_cutouts = (cutout_node is not None) and (
        (not step_id_ctx_global)
        or (
            step_id_ctx_global
            == str((getattr(cutout_node, "metadata", {}) or {}).get("ui_step_id") or "")
        )
    )
    # When executing a video step (video_generate or video_style), we want to
    # avoid running any text-to-image nodes; only video.gen.* tools should run
    # for that UI step. Detect this up front based on tool names and
    # metadata.ui_step_id so later stages can gate T2I execution.
    is_video_step_ctx = False
    try:
        step_id_ctx = str(run_ctx.get("step_id") or "").strip()
        if step_id_ctx and upscale_node is not None:
            try:
                meta_us = getattr(upscale_node, "metadata", {}) or {}
            except Exception:
                meta_us = {}
            ui_step_us = str((meta_us or {}).get("ui_step_id") or "")
            if ui_step_us and step_id_ctx == ui_step_us:
                should_run_cutouts = False

        # Detect when the active UI step corresponds to a video generation
        # tool (video_generate or video_style). We use this later to gate
        # text-to-image execution so clicking a video step never triggers
        # image.gen.text_to_image_* nodes.
        if step_id_ctx:
            for n in plan.graph.nodes:
                if not isinstance(n, ToolNode):
                    continue
                try:
                    full_tool_name = getattr(n, "tool", "") or ""
                    meta_n = getattr(n, "metadata", {}) or {}
                except Exception:
                    full_tool_name = getattr(n, "tool", "") or ""
                    meta_n = {}
                ui_step_n = str((meta_n or {}).get("ui_step_id") or "")
                if not ui_step_n or ui_step_n != step_id_ctx:
                    continue
                norm_name = _normalize_tool_name(full_tool_name) if isinstance(full_tool_name, str) else _normalize_tool_name(str(full_tool_name))
                if (
                    (isinstance(full_tool_name, str) and full_tool_name.startswith("video.gen."))
                    or norm_name in {"text_to_video_batch", "image_to_video_batch", "text_to_video_sequential", "image_to_video_sequential"}
                ):
                    is_video_step_ctx = True
                    try:
                        print(f"[Materializer] VIDEO_STEP_CTX: step_id={step_id_ctx} node_id={n.id} tool={full_tool_name}")
                    except Exception:
                        pass
                    break
    except Exception:
        should_run_cutouts = True

    # Process the dataset in batches
    print(f"[Materializer] CUTOUT_BATCH_START: dataset_assets={len(dataset_assets)} masks_by_media={masks_by_media} should_run_cutouts={should_run_cutouts}")
    for batch in _chunk_list(dataset_assets, batch_size):
        if not should_run_cutouts:
            print("[Materializer] CUTOUT_SKIP: should_run_cutouts=False")
            break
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
        
        print(f"[Materializer] CUTOUT_BATCH: batch_size={len(batch)} verified={len(verified_rows)} missing={len(missing_rows)}")

        # MVP: disable auto-mask fallback entirely unless explicitly re-enabled
        try:
            if str(os.getenv("DISABLE_AUTO_MASK", "1")).strip().lower() in {"1", "true", "yes"}:
                missing_rows = []
        except Exception:
            missing_rows = []

        # First, apply cutouts for verified items directly (fallback even without explicit cutout node)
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
                    "crop_to_selection": True,  # Crop output to selection bounding box
                    "separate_outputs": True,   # Each selection produces its own cutout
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
                            meta.setdefault("media_id", mid)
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
            print("[Materializer] OPTIMIZED_CUTOUT_RAN: set optimized_cutout_state['ran']=True")
            optimized_cutout_state["ran"] = True
            if on_event:
                on_event({"type": "batch_done", "run_id": run_id, "step_id": run_ctx.get("step_id"), "produced": n})

        # For remaining items, run auto_mask_and_select once, then cutouts.
        # Fallback even if the plan lacks an explicit auto_mask node, as long as an exemplar exists.
        auto_res = None  # ensure defined for downstream suggestion extraction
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
        if missing_rows and exemplar_image_uri and exemplar_binary_mask_uri and (auto_res is not None):
            suggestions: List[Dict[str, Any]] = []
            arts_auto = auto_res.get("artifacts", []) if isinstance(auto_res, dict) else []
            logger.info("[Materializer] Extracting suggestions from auto_res. artifacts_count=%d", len(arts_auto))
            if arts_auto:
                meta = arts_auto[0].get("metadata", {}) if isinstance(arts_auto[0], dict) else {}
                inner = meta.get("result") if isinstance(meta, dict) else None
                if isinstance(inner, dict):
                    suggestions = inner.get("suggestions", []) or []
                    logger.info("[Materializer] Found %d suggestions from artifacts[0].metadata.result", len(suggestions))
            if not suggestions and isinstance(auto_res, dict):
                suggestions = auto_res.get("suggestions", []) or []
                if suggestions:
                    logger.info("[Materializer] Found %d suggestions from auto_res directly", len(suggestions))

            dataset_rows: List[Dict[str, Any]] = []
            virt_arts: List[Dict[str, Any]] = []
            preloaded: List[Dict[str, Any]] = []
            for sel in suggestions:
                mid = _normalize_mid(sel.get("mediaId"))
                masks = sel.get("masks", []) or []
                mask_uris: List[str] = []
                for m in masks:
                    p = m.get("binary_mask_path")
                    if isinstance(p, str) and p.startswith("/static/"):
                        mask_uris.append("static://" + p[len("/static/" ):])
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
                        # Also prepare preloaded editor selections for verification UI
                        try:
                            sel_id = str(m.get("mask_id") or f"auto_{mid}_{len(preloaded)}")
                        except Exception:
                            sel_id = f"auto_{mid}_{len(preloaded)}"
                        # Include bbox and mask_data when available to render precisely in the editor
                        pre_item = {
                            "id": sel_id,
                            "mediaId": str(mid),
                            "type": "object",
                            "x": int(m.get("x") or 0) if isinstance(m, dict) else 0,
                            "y": int(m.get("y") or 0) if isinstance(m, dict) else 0,
                            "width": int(m.get("width") or 100) if isinstance(m, dict) else 100,
                            "height": int(m.get("height") or 100) if isinstance(m, dict) else 100,
                            "mask_data": m.get("mask_data") if isinstance(m, dict) else None,
                            "binary_mask_path": uri,
                            "selection_data": {
                                "mask_id": m.get("mask_id") if isinstance(m, dict) else None,
                                "binary_mask_path": uri,
                                "mask_data": m.get("mask_data") if isinstance(m, dict) else None,
                            },
                            "source": "auto_mask",
                        }
                        preloaded.append(pre_item)
                img_uri = next((t["image_uri"] for t in targets_list if _normalize_mid(t.get("media_id")) == mid), None)
                if not img_uri:
                    continue
                masks_by_media[mid] = mask_uris
                dataset_rows.append({"media_id": mid, "image_uri": img_uri, "mask_uris": mask_uris})

            if auto_mask_node and virt_arts:
                node_outputs[auto_mask_node.id] = virt_arts

            # MVP: verification UI for auto masks disabled
            if preloaded:
                logger.info("[Materializer] Auto-mask verification disabled (MVP); ignoring %d preloaded selections", len(preloaded))
                preloaded = []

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

            # MVP: Skip applying cutouts for auto-masked items
            if filtered:
                logger.info("[Materializer] Auto-mask disabled (MVP). Skipping apply_cutouts_with_masks_batch for %d items", len(filtered))

    # In optimized path, attempt inpaint whenever the plan includes an inpaint node,
    # even if no cutout artifacts were produced (e.g., direct background replacement).
    if inpaint_node is not None:
        try:
            prov_eff, model_eff, eff_prompt, options_val = _resolve_inpaint_params_from_node(inpaint_node, run_ctx)

            # Skip inpaint when user intent indicates no fill/background generation
            _neg = (str(run_ctx.get("intent") or "") + " " + str(run_ctx.get("inpaint_prompt") or "")).lower().strip()
            _skip_inpaint = any(k in _neg for k in [
                "no inpaint",
                "no fill",
                "no background fill",
                "leave hole",
                "leave holes",
                "just the subject",
                "subject only",
                "transparent background",
            ])
            if _skip_inpaint:
                pass
            else:

                def _format_filled_output_uri(media_id: str) -> str:
                    return (
                        "static://processed/" + (run_ctx.get("id") or run_id or "run") + f"/{media_id}/filled.png"
                    )

                payload_items: List[Dict[str, Any]] = []
                for row in (dataset_assets or []):
                    mid = str(row.get("media_id"))
                    img_uri = str(row.get("image_uri"))
                    mask_list = masks_by_media.get(mid, []) if isinstance(masks_by_media, dict) else []
                    if bool(keep_selection) and isinstance(mask_list, list) and mask_list:
                        try:
                            mask_list = [_invert_mask_uri(m) for m in mask_list if isinstance(m, str)]
                        except Exception:
                            pass
                    payload_items.append({
                        "image_uri": img_uri,
                        "mask_uris": [u for u in mask_list if isinstance(u, str)],
                        "output_uri": _format_filled_output_uri(mid),
                    })

                if payload_items:
                    if on_event:
                        on_event({
                            "type": "plan_node_start",
                            "node_id": inpaint_node.id,
                            "run_id": run_id,
                            "batch_count": len(payload_items),
                        })

                    opts_call2: Dict[str, Any] = options_val if isinstance(options_val, dict) else {}
                    try:
                        adv_opts2 = _build_step_advanced_options()
                        if adv_opts2:
                            base2 = dict(opts_call2) if isinstance(opts_call2, dict) else {}
                            for k, v in adv_opts2.items():
                                base2.setdefault(k, v)
                            opts_call2 = base2
                    except Exception:
                        pass

                    res_ip = call_tool(
                        "image.gen.inpaint_batch",
                        {
                            "provider_id": str(prov_eff),
                            "model_id": str(model_eff),
                            "prompt": eff_prompt,
                            "options": opts_call2,
                            "items": payload_items,
                            "owner_id": owner_id,
                            "workflow_id": run_ctx.get("workflow_id"),
                            "step_id": run_ctx.get("step_id"),
                            "run_id": run_id,
                        },
                    )
                    # Check for tool-level failure
                    if isinstance(res_ip, dict) and res_ip.get("success") is False:
                        err_raw = res_ip.get("error") or res_ip.get("message") or "Inpaint tool execution failed"
                        raise RuntimeError(str(err_raw))
                    arts_ip = res_ip.get("artifacts", []) if isinstance(res_ip, dict) else []
                    try:
                        for i, art in enumerate(arts_ip):
                            if isinstance(art, dict):
                                mid = str(dataset_assets[i].get("media_id")) if i < len(dataset_assets) else None
                                meta = art.get("metadata") or {}
                                if not isinstance(meta, dict):
                                    meta = {}
                                if mid is not None:
                                    meta.setdefault("media_id", mid)
                                art["metadata"] = meta
                    except Exception:
                        pass
                    try:
                        reg_ip = get_registry().get("image.gen.inpaint_batch")
                        per_art_ip = int(reg_ip.credits.per_artifact or 2) if reg_ip else 2
                        n_ip = len(arts_ip)
                        if n_ip and per_art_ip:
                            credit_iface.consume_credits(owner_id, per_art_ip * n_ip)
                    except Exception:
                        pass
                    artifacts.extend(arts_ip)
                    try:
                        node_outputs[inpaint_node.id] = arts_ip
                    except Exception:
                        pass
                    if on_event:
                        on_event({
                            "type": "plan_node_done",
                            "node_id": inpaint_node.id,
                            "run_id": run_id,
                            "produced": len(arts_ip),
                        })
        except Exception:
            logger.exception("[Materializer] inpaint step failed in optimized path; continuing without it")

    # Upscale (batch) execution — optimized path for action button execution
    if upscale_node is not None:
        try:
            try:
                print("[Materializer] UPSCALE_DEBUG: upscale_node id=", getattr(upscale_node, "id", None), "tool=", getattr(upscale_node, "tool", None))
            except Exception:
                pass
            step_id_ctx = ""
            try:
                step_id_ctx = str(run_ctx.get("step_id") or "").strip()
            except Exception:
                step_id_ctx = ""
            ui_step_us = ""
            try:
                meta_us0 = getattr(upscale_node, "metadata", {}) or {}
                ui_step_us = str((meta_us0 or {}).get("ui_step_id") or "")
            except Exception:
                ui_step_us = ""
            should_run_upscale = True
            if ui_step_us and step_id_ctx and step_id_ctx != ui_step_us:
                should_run_upscale = False
            try:
                print("[Materializer] UPSCALE_DEBUG: step_id_ctx=", step_id_ctx, "ui_step_us=", ui_step_us, "should_run_upscale=", should_run_upscale)
            except Exception:
                pass
            if should_run_upscale:
                params_us = getattr(upscale_node, "params", {}) or {}
                prov_raw = _resolve_param_value(params_us.get("provider_id"), run_ctx)
                model_raw = _resolve_param_value(params_us.get("model_id"), run_ctx)
                options_raw = _resolve_param_value(params_us.get("options"), run_ctx)

                try:
                    p_ref = _extract_step_param(prov_raw)
                    if p_ref:
                        v = _lookup_step_input(run_ctx, p_ref[0], p_ref[1])
                        if isinstance(v, str) and v.strip():
                            prov_raw = v.strip()
                    m_ref = _extract_step_param(model_raw)
                    if m_ref:
                        v = _lookup_step_input(run_ctx, m_ref[0], m_ref[1])
                        if isinstance(v, str) and v.strip():
                            model_raw = v.strip()
                except Exception:
                    pass

                prov_eff = str(prov_raw).strip().lower() if isinstance(prov_raw, str) else ""
                if not prov_eff or prov_eff.startswith("${"):
                    prov_eff = "replicate"
                model_eff = str(model_raw).strip() if isinstance(model_raw, str) else ""
                if not model_eff or model_eff.startswith("${"):
                    model_eff = "philz1337x/clarity-upscaler"
                opts_eff = options_raw if isinstance(options_raw, dict) else {}

                try:
                    adv_opts_us = _build_step_advanced_options()
                    if adv_opts_us:
                        merged_us = dict(opts_eff) if isinstance(opts_eff, dict) else {}
                        for k, v in adv_opts_us.items():
                            merged_us[k] = v
                        opts_eff = merged_us
                except Exception:
                    pass

                try:
                    model_base_us = (str(model_eff or "").split(":", 1)[0].strip().lower())
                    if model_base_us == "philz1337x/clarity-upscaler":
                        step_vals_us = (run_ctx.get("step_input_values") or {}).get(step_id_ctx) or {}
                        prompt_us = step_vals_us.get("prompt") if isinstance(step_vals_us, dict) else None
                        if isinstance(prompt_us, str) and prompt_us.strip():
                            merged_us = dict(opts_eff) if isinstance(opts_eff, dict) else {}
                            merged_us["prompt"] = prompt_us.strip()
                            opts_eff = merged_us
                except Exception:
                    pass

                try:
                    print("[Materializer] UPSCALE_DEBUG: prov_eff=", prov_eff, "model_eff=", model_eff, "opts_eff_keys=", list(opts_eff.keys()) if isinstance(opts_eff, dict) else None)
                except Exception:
                    pass

                def _format_upscaled_output_uri(media_id: str) -> str:
                    return (
                        "static://processed/" + (run_ctx.get("id") or run_id or "run") + f"/{media_id}/upscaled.png"
                    )

                payload_items: List[Dict[str, Any]] = []
                for row in (dataset_assets or []):
                    mid = str(row.get("media_id"))
                    img_uri = str(row.get("image_uri"))
                    payload_items.append({
                        "image_uri": img_uri,
                        "output_uri": _format_upscaled_output_uri(mid),
                    })

                if payload_items:
                    try:
                        print("[Materializer] UPSCALE_DEBUG: payload_items=", payload_items)
                    except Exception:
                        pass
                    if on_event:
                        on_event({
                            "type": "plan_node_start",
                            "node_id": upscale_node.id,
                            "run_id": run_id,
                            "batch_count": len(payload_items),
                        })
                    try:
                        print("[Materializer] UPSCALE_DEBUG: calling image.gen.upscale_batch ...")
                    except Exception:
                        pass
                    res_us = call_tool(
                        "image.gen.upscale_batch",
                        {
                            "provider_id": str(prov_eff),
                            "model_id": str(model_eff),
                            "options": opts_eff,
                            "items": payload_items,
                            "owner_id": owner_id,
                            "workflow_id": run_ctx.get("workflow_id"),
                            "step_id": run_ctx.get("step_id"),
                            "run_id": run_id,
                        },
                    )
                    try:
                        print("[Materializer] UPSCALE_DEBUG: res_us type=", type(res_us), "keys=", list(res_us.keys()) if isinstance(res_us, dict) else None)
                    except Exception:
                        pass
                    # Check for tool-level failure (success=False)
                    if isinstance(res_us, dict) and res_us.get("success") is False:
                        err_raw = res_us.get("error") or res_us.get("message") or "Upscale tool execution failed"
                        raise RuntimeError(str(err_raw))
                    # Detect MCP-level tool errors (e.g., Celery failure surfaced as text)
                    try:
                        if isinstance(res_us, dict) and not res_us.get("artifacts") and res_us.get("text"):
                            err_msg = str(res_us.get("text"))
                            logger.warning("[Materializer] Upscale tool reported error: %s", err_msg)
                            step_id_err = None
                            try:
                                step_id_err = run_ctx.get("step_id") if isinstance(run_ctx, dict) else None
                            except Exception:
                                step_id_err = None
                            try:
                                artifacts.append({
                                    "type": "ui/error",
                                    "uri": "",
                                    "metadata": {
                                        "message": err_msg,
                                        "node_id": getattr(upscale_node, "id", None),
                                        "tool": getattr(upscale_node, "tool", "image.gen.upscale_batch"),
                                        "run_id": run_id,
                                        "step_id": step_id_err,
                                    },
                                })
                            except Exception:
                                pass
                            if on_event:
                                try:
                                    on_event({
                                        "type": "plan_node_error",
                                        "node_id": getattr(upscale_node, "id", None),
                                        "run_id": run_id,
                                        "message": err_msg,
                                    })
                                except Exception:
                                    pass
                            # Abort normal upscale handling; outer try/except will keep run alive
                            raise RuntimeError(err_msg)
                    except Exception:
                        # Fall through; best-effort error surfacing only
                        pass
                    arts_us = res_us.get("artifacts", []) if isinstance(res_us, dict) else []
                    try:
                        print("[Materializer] UPSCALE_DEBUG: arts_us_len=", len(arts_us) if isinstance(arts_us, list) else None)
                    except Exception:
                        pass
                    try:
                        for i, art in enumerate(arts_us):
                            if isinstance(art, dict):
                                mid = str(dataset_assets[i].get("media_id")) if i < len(dataset_assets) else None
                                meta = art.get("metadata") or {}
                                if not isinstance(meta, dict):
                                    meta = {}
                                if mid is not None:
                                    meta.setdefault("media_id", mid)
                                art["metadata"] = meta
                    except Exception:
                        pass
                    try:
                        reg_us = get_registry().get("image.gen.upscale_batch")
                        per_art_us = int(reg_us.credits.per_artifact or 2) if reg_us else 2
                        n_us = len(arts_us)
                        if n_us and per_art_us:
                            credit_iface.consume_credits(owner_id, per_art_us * n_us)
                    except Exception:
                        pass
                    artifacts.extend(arts_us)
                    try:
                        node_outputs[upscale_node.id] = arts_us
                    except Exception:
                        pass
                    try:
                        for n in plan.graph.nodes:
                            try:
                                if isinstance(n, GatherNode):
                                    ins = getattr(n, "inputs", []) or []
                                    if isinstance(ins, list) and upscale_node.id in ins:
                                        node_outputs[n.id] = list(arts_us)
                            except Exception:
                                continue
                    except Exception:
                        pass
                    try:
                        target_step_id = None
                        if ui_step_us:
                            target_step_id = ui_step_us
                        elif step_id_ctx:
                            target_step_id = step_id_ctx
                        media_uris: List[str] = []
                        for a in arts_us:
                            if isinstance(a, dict):
                                u = a.get("uri")
                                if isinstance(u, str) and u:
                                    media_uris.append(u)
                        if target_step_id and media_uris:
                            export_art = {
                                "type": "ui/export",
                                "uri": "",
                                "metadata": {
                                    "target_step_id": target_step_id,
                                    "media": media_uris,
                                    "from_node": upscale_node.id,
                                },
                            }
                            artifacts.append(export_art)
                    except Exception:
                        pass
                    if on_event:
                        on_event({
                            "type": "plan_node_done",
                            "node_id": upscale_node.id,
                            "run_id": run_id,
                            "produced": len(arts_us),
                        })
        except Exception:
            logger.exception("[Materializer] upscale step failed in optimized path; continuing without it")

    # Text-to-image execution (no scatter) — optimized path
    # When executing a video step (video_generate or video_style), we skip this
    # entire optimized T2I block so that only the video.gen.* tools run.
    try:
        if is_video_step_ctx:
            try:
                print("[Materializer] OPTIMIZED_T2I_SKIP: is_video_step_ctx=True, skipping text-to-image optimized path")
            except Exception:
                pass
            t2i_nodes = []  # type: ignore[assignment]
        else:
            t2i_nodes: List[ToolNode] = []
            for n in plan.graph.nodes:
                if isinstance(n, ToolNode) and (n.tool.endswith("image.gen.text_to_image_sequential") or n.tool.endswith("image.gen.text_to_image_batch")):
                    t2i_nodes.append(n)

        # Debug: log all nodes and which are T2I
        try:
            all_tool_nodes = [(n.id, n.tool) for n in plan.graph.nodes if isinstance(n, ToolNode)]
            print(f"[Materializer] T2I_SEARCH: all_tool_nodes={all_tool_nodes} t2i_nodes_found={len(t2i_nodes)}")
            if not t2i_nodes:
                print("[Materializer] T2I_SEARCH: NO text-to-image nodes found in graph!")
        except Exception:
            pass

        if t2i_nodes:
            reg_t2i = get_registry()
            for t2i in t2i_nodes:
                try:
                    # Step-scoped execution: only run text-to-image nodes whose
                    # metadata.ui_step_id matches the current run_ctx.step_id
                    # when both are present. This prevents executing tools for
                    # other UI steps during a single-step run.
                    step_id_ctx = str(run_ctx.get("step_id") or "")
                    ui_step_t2i = ""
                    try:
                        md_t2i = getattr(t2i, "metadata", {}) or {}
                        if isinstance(md_t2i, dict):
                            ui_step_t2i = str(md_t2i.get("ui_step_id") or "")
                    except Exception:
                        ui_step_t2i = ""
                    should_run_t2i = True
                    # Skip all T2I nodes when executing a video step; only
                    # video.gen.* tools should run in that context.
                    if is_video_step_ctx:
                        should_run_t2i = False
                    elif ui_step_t2i and step_id_ctx and ui_step_t2i != step_id_ctx:
                        should_run_t2i = False

                    # If this text-to-image node is driven by *any* ScatterNode,
                    # we must NOT run it here. It should be executed in the
                    # generic per-item path so that ${iter.*} placeholders such
                    # as init_image_uri = "${iter.asset_uri}" are resolved
                    # against dataset_assets.
                    has_scatter_parent = False
                    try:
                        if scatter_ids:
                            for e in plan.graph.edges or []:
                                to_id = getattr(e, "to", None)
                                from_id = getattr(e, "from_", None)
                                if to_id == t2i.id and isinstance(from_id, str) and from_id in scatter_ids:
                                    has_scatter_parent = True
                                    break
                    except Exception:
                        has_scatter_parent = False
                    if has_scatter_parent:
                        should_run_t2i = False
                    print("[Materializer] OPTIMIZED_T2I_CHECK: node=%s ui_step=%s step_id_ctx=%s has_scatter=%s should_run=%s",
                                t2i.id, ui_step_t2i, step_id_ctx, has_scatter_parent, should_run_t2i)
                    if not should_run_t2i:
                        # Do not mark as optimized; let the generic DAG
                        # execution handle this node instead.
                        continue
                    optimized_t2i_ids.add(t2i.id)
                    # Resolve params without iter-context; drop any ${iter.*} placeholders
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

                    args_base = _resolve_params_no_iter(getattr(t2i, "params", {}) or {})
                    if isinstance(args_base, dict):
                        # Check for a per-step "chain_prompts" flag in step_input_values to
                        # allow the UI to force sequential text-to-image behavior for this step.
                        chain_prompts_enabled = False
                        try:
                            step_id_ctx = str(run_ctx.get("step_id") or "")
                            if step_id_ctx:
                                siv = run_ctx.get("step_input_values") or {}
                                step_vals = siv.get(step_id_ctx) or {}
                                if isinstance(step_vals, dict) and "chain_prompts" in step_vals:
                                    raw = step_vals.get("chain_prompts")
                                    if isinstance(raw, bool):
                                        chain_prompts_enabled = raw
                                    elif isinstance(raw, str):
                                        chain_prompts_enabled = raw.strip().lower() in {"true", "1", "yes", "on"}
                        except Exception:
                            chain_prompts_enabled = False
                        # Resolve step-scoped placeholders for key fields
                        def _resolve_step_expr(val: Any) -> Any:
                            try:
                                ref = _extract_step_param(val)
                                if ref:
                                    v = _lookup_step_input(run_ctx, ref[0], ref[1])
                                    if isinstance(v, str) and v.strip():
                                        return v.strip()
                            except Exception:
                                pass
                            return val

                        for k in ("provider_id", "model_id", "prompt"):
                            if k in args_base:
                                args_base[k] = _resolve_step_expr(args_base.get(k))

                        # If this text-to-image node is being executed with a non-empty
                        # dataset_assets list (e.g., the user clicked Regenerate on a
                        # specific output image), collapse to a single-item run that uses
                        # that asset as the init image. This avoids regenerating the entire
                        # sequential sequence and aligns Regenerate behavior with other
                        # image-conditioned tools.
                        single_asset: Optional[Dict[str, Any]] = None
                        regen_prompt_index: Optional[int] = None
                        try:
                            if dataset_assets:
                                for row in (dataset_assets or []):
                                    if not isinstance(row, dict):
                                        continue
                                    img_uri = row.get("image_uri")
                                    if not isinstance(img_uri, str) or not img_uri:
                                        continue
                                    
                                    # Only treat this as a regeneration source if it looks like a
                                    # T2I artifact (has t2i_prompt_index). This prevents upstream
                                    # uploads (which are in dataset_assets) from accidentally
                                    # triggering this path and injecting init_image_uri into
                                    # pure text-to-image steps.
                                    regen_flag = False
                                    try:
                                        raw_regen = row.get("regen")
                                        if isinstance(raw_regen, bool):
                                            regen_flag = raw_regen
                                        elif isinstance(raw_regen, str):
                                            regen_flag = raw_regen.strip().lower() in {"true", "1", "yes", "on"}
                                        elif isinstance(raw_regen, (int, float)):
                                            regen_flag = bool(raw_regen)
                                    except Exception:
                                        regen_flag = False
                                    if row.get("t2i_prompt_index") is None and not regen_flag:
                                        continue

                                    single_asset = row
                                    idx_raw = row.get("t2i_prompt_index")
                                    # Coerce t2i_prompt_index to a non-negative int when possible,
                                    # accepting both numeric and string representations.
                                    if idx_raw is not None:
                                        try:
                                            cand = int(idx_raw)  # type: ignore[arg-type]
                                        except Exception:
                                            cand = None  # type: ignore[assignment]
                                        if isinstance(cand, int) and cand >= 0:
                                            regen_prompt_index = cand
                                    break
                        except Exception:
                            single_asset = None
                            regen_prompt_index = None

                        if single_asset is not None:
                            try:
                                base_prompt_val = args_base.get("prompt")
                                prompt_str = ""
                                if isinstance(base_prompt_val, str):
                                    lines_full = base_prompt_val.splitlines()
                                    if regen_prompt_index is not None:
                                        if lines_full:
                                            i = regen_prompt_index
                                            if i < 0 or i >= len(lines_full):
                                                i = 0
                                            prompt_candidate = str(lines_full[i] or "").strip()
                                            prompt_str = prompt_candidate or base_prompt_val.strip()
                                        else:
                                            prompt_str = base_prompt_val.strip()
                                    else:
                                        # No explicit index from metadata: default to the
                                        # first non-empty line so we still send a single
                                        # scene/line to the model instead of the full script.
                                        if lines_full:
                                            prompt_candidate = str(lines_full[0] or "").strip()
                                            prompt_str = prompt_candidate or base_prompt_val.strip()
                                        else:
                                            prompt_str = base_prompt_val.strip()
                                if prompt_str:
                                    args_base["prompt"] = prompt_str

                                # Derive an output_uri; prefer any existing value, otherwise
                                # synthesize a stable path under static://processed.
                                out_uri: str
                                if isinstance(args_base.get("output_uri"), str) and args_base.get("output_uri"):
                                    out_uri = str(args_base.get("output_uri"))
                                else:
                                    try:
                                        rid = str(run_ctx.get("id") or run_id or "run")
                                    except Exception:
                                        rid = str(run_id or "run")
                                    step_for_uri = str(run_ctx.get("step_id") or "step")
                                    out_uri = f"static://processed/{rid}/{step_for_uri}/regen.png"

                                item: Dict[str, Any] = {"output_uri": out_uri}
                                if prompt_str:
                                    item["prompt"] = prompt_str
                                img_uri = str(single_asset.get("image_uri") or "")
                                if img_uri:
                                    item["init_image_uri"] = img_uri
                                # Reset items to a single entry for this regen call
                                args_base["items"] = [item]
                                if img_uri:
                                    args_base = _apply_regenerate_model_override(args_base)
                            except Exception:
                                # Best-effort; if anything fails, fall back to normal
                                # multi-item behavior below.
                                pass

                        # If the resolved prompt contains multiple non-empty lines and the
                        # plan did not explicitly define multiple items, expand the prompt
                        # into one item per line so sequential text-to-image tools generate
                        # one image per prompt.
                        #
                        # IMPORTANT: When we are in a single-asset Regenerate path
                        # (single_asset is not None), we intentionally skip this expansion
                        # so that only a single image is generated for the clicked output.
                        try:
                            base_prompt = args_base.get("prompt")
                            items = args_base.get("items")
                            lines: List[str] = []
                            if isinstance(base_prompt, str):
                                lines = [ln.strip() for ln in base_prompt.splitlines() if ln.strip()]
                            if (
                                single_asset is None
                                and lines
                                and len(lines) > 1
                                and (not isinstance(items, list) or len(items) <= 1)
                            ):
                                base_item: Dict[str, Any] = {}
                                if isinstance(items, list) and len(items) == 1 and isinstance(items[0], dict):
                                    base_item = dict(items[0])
                                elif isinstance(args_base.get("output_uri"), str):
                                    base_item = {"output_uri": args_base.get("output_uri")}

                                def _bump_output_uri(u: str, idx: int) -> str:
                                    # Insert an index before the file extension to keep outputs
                                    # unique across multiple prompts.
                                    try:
                                        root, ext = os.path.splitext(u)
                                        if not ext:
                                            return f"{u}_{idx}"
                                        return f"{root}_{idx}{ext}"
                                    except Exception:
                                        return u

                                new_items: List[Dict[str, Any]] = []
                                for idx, line in enumerate(lines):
                                    it: Dict[str, Any] = dict(base_item) if base_item else {}
                                    it["prompt"] = line
                                    base_out = it.get("output_uri") or args_base.get("output_uri")
                                    if isinstance(base_out, str) and base_out:
                                        it["output_uri"] = base_out if idx == 0 else _bump_output_uri(base_out, idx)
                                    
                                    # Track the prompt index for UI hover effects
                                    it["t2i_prompt_index"] = idx
                                    
                                    new_items.append(it)
                                args_base["items"] = new_items
                        except Exception:
                            pass

                        try:
                            items = args_base.get("items")
                            if isinstance(items, list):
                                for idx, it in enumerate(items):
                                    if isinstance(it, dict) and "prompt" in it:
                                        it["prompt"] = _resolve_step_expr(it.get("prompt"))
                        except Exception:
                            pass
                        # Remove unresolved iter placeholders explicitly if any remain
                        try:
                            items = args_base.get("items")
                            if isinstance(items, list):
                                new_items = []
                                for it in items:
                                    if isinstance(it, dict):
                                        ii = dict(it)
                                        v = ii.get("init_image_uri")
                                        if isinstance(v, str) and v.strip().startswith("${iter."):
                                            ii.pop("init_image_uri", None)
                                        new_items.append(ii)
                                args_base["items"] = new_items
                        except Exception:
                            pass

                        # For sequential text-to-image tools (either declared in the plan or
                        # forced via chain_prompts) without explicit init configuration, chain
                        # items by setting init_from_prev on items[1..N] so that later prompts
                        # use the previous output as the init image.
                        try:
                            is_sequential_tool = False
                            if chain_prompts_enabled:
                                is_sequential_tool = True
                                # If the plan used the batch tool for this node, but the UI
                                # requested chained prompts, upgrade the tool to the sequential
                                # variant so we call the correct Celery task.
                                if isinstance(t2i.tool, str) and t2i.tool.endswith("image.gen.text_to_image_batch"):
                                    t2i.tool = "image.gen.text_to_image_sequential"
                            elif isinstance(t2i.tool, str) and t2i.tool.endswith("image.gen.text_to_image_sequential"):
                                is_sequential_tool = True
                            else:
                                norm_name = _normalize_tool_name(t2i.tool) if isinstance(t2i.tool, str) else _normalize_tool_name(str(t2i.tool))
                                if isinstance(norm_name, str) and norm_name == "text_to_image_sequential":
                                    is_sequential_tool = True

                            if is_sequential_tool:
                                items = args_base.get("items")
                                if isinstance(items, list) and len(items) > 1:
                                    has_explicit_init = False
                                    for it in items:
                                        if not isinstance(it, dict):
                                            continue
                                        # Any explicit init image or chaining hints mean we should not override.
                                        if any(bool(it.get(k)) for k in ("init_image_uri", "init_image_path", "image_uri")):
                                            has_explicit_init = True
                                            break
                                        if bool(it.get("init_from_prev")):
                                            has_explicit_init = True
                                            break
                                        try:
                                            if isinstance(it.get("init_from_index"), int):
                                                has_explicit_init = True
                                                break
                                        except Exception:
                                            pass

                                    if not has_explicit_init:
                                        new_items_seq: List[Dict[str, Any]] = []
                                        for idx, it in enumerate(items):
                                            if not isinstance(it, dict):
                                                new_items_seq.append(it)
                                                continue
                                            ni = dict(it)
                                            if idx > 0:
                                                ni.setdefault("init_from_prev", True)
                                            new_items_seq.append(ni)
                                        args_base["items"] = new_items_seq
                        except Exception:
                            pass

                        args_base.update({
                            "owner_id": owner_id,
                            "workflow_id": run_ctx.get("workflow_id"),
                            "step_id": run_ctx.get("step_id"),
                            "run_id": run_id,
                        })

                        # Resolve ${run.id} placeholders in any declared output_uri values so that
                        # downstream workers and the frontend do not see unresolved templates.
                        try:
                            rid = run_ctx.get("id") or run_id or "run"
                            if isinstance(args_base.get("output_uri"), str):
                                args_base["output_uri"] = str(args_base["output_uri"]).replace("${run.id}", rid)
                            if isinstance(args_base.get("items"), list):
                                new_items_resolved: List[Dict[str, Any]] = []
                                for it in args_base["items"]:
                                    if isinstance(it, dict):
                                        ni = dict(it)
                                        out_raw = ni.get("output_uri")
                                        if isinstance(out_raw, str):
                                            ni["output_uri"] = out_raw.replace("${run.id}", rid)
                                        new_items_resolved.append(ni)
                                    else:
                                        new_items_resolved.append(it)
                                args_base["items"] = new_items_resolved
                        except Exception:
                            pass

                        # Idempotency on declared outputs
                        uris: List[str] = []
                        if isinstance(args_base.get("output_uri"), str):
                            uris.append(args_base["output_uri"])
                        if isinstance(args_base.get("items"), list):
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
                        if all_exist and t2i.idempotency_key:
                            if on_event:
                                on_event({"type": "plan_node_skip", "node_id": t2i.id, "run_id": run_id, "reason": "idempotent"})
                            continue

                    if on_event:
                        on_event({"type": "plan_node_start", "node_id": t2i.id, "tool": t2i.tool, "run_id": run_id})
                    # Fill sensible defaults if unresolved
                    if isinstance(args_base, dict):
                        prov_eff = args_base.get("provider_id")
                        if not isinstance(prov_eff, str) or not prov_eff or prov_eff.strip().startswith("${"):
                            args_base["provider_id"] = "replicate"
                        model_eff = args_base.get("model_id")
                        if not isinstance(model_eff, str) or not model_eff or model_eff.strip().startswith("${"):
                            args_base["model_id"] = "bytedance/seedream-4"
                        # Prefer explicit prompt; fallback to run_ctx.intent
                        pr_eff = args_base.get("prompt")
                        if (not isinstance(pr_eff, str) or not pr_eff or pr_eff.strip().startswith("${")) and isinstance(run_ctx.get("intent"), str):
                            args_base["prompt"] = run_ctx.get("intent")
                        # Also fill item-level prompts if missing
                        try:
                            items = args_base.get("items")
                            if isinstance(items, list):
                                for idx, it in enumerate(items):
                                    if isinstance(it, dict) and not it.get("prompt"):
                                        it["prompt"] = args_base.get("prompt")
                                    logger.info("[Materializer] Item[%d] after resolution: output_uri=%s prompt=%s init_image_uri=%s",
                                                idx, it.get("output_uri"), 
                                                it.get("prompt")[:50] if it.get("prompt") else None,
                                                it.get("init_image_uri"))
                        except Exception:
                            pass

                    # Merge step-level advanced options into the tool call's options so
                    # UI advanced settings (e.g., aspect_ratio) are forwarded to the
                    # underlying provider.
                    try:
                        if isinstance(args_base, dict):
                            adv_opts_t2i = _build_step_advanced_options()
                            if adv_opts_t2i:
                                existing_opts = args_base.get("options")
                                if isinstance(existing_opts, dict):
                                    merged = dict(existing_opts)
                                    for k, v in adv_opts_t2i.items():
                                        merged.setdefault(k, v)
                                    args_base["options"] = merged
                                else:
                                    args_base["options"] = adv_opts_t2i
                    except Exception:
                        pass

                    call_name = t2i.tool if (isinstance(t2i.tool, str) and t2i.tool.startswith("image.gen.")) else _normalize_tool_name(t2i.tool)
                    provider_id_used = args_base.get("provider_id") if isinstance(args_base, dict) else None
                    model_id_used = args_base.get("model_id") if isinstance(args_base, dict) else None
                    logger.info("[Materializer] Calling text-to-image tool=%s with args: provider=%s model=%s prompt=%s items=%d",
                                call_name, args_base.get("provider_id"), model_id_used,
                                args_base.get("prompt")[:50] if args_base.get("prompt") else None,
                                len(args_base.get("items", [])) if isinstance(args_base, dict) else 0)

                    # Primary provider call with best-effort auto-fallback to AtlasCloud
                    # when Replicate returns a transient 5xx and we know a mapped
                    # equivalent model.
                    try:
                        # In development, optionally force the AtlasCloud fallback
                        # path without waiting for an actual Replicate 5xx so we
                        # can verify behaviour end-to-end.
                        if (
                            FORCE_ATLASCLOUD_FALLBACK
                            and isinstance(call_name, str)
                            and (call_name.startswith("image.gen.")
                            or call_name.startswith("video.gen."))
                        ):
                            prov_forced = str(provider_id_used or "replicate").strip().lower()
                            if prov_forced == "replicate":
                                raise RuntimeError(
                                    "ReplicateError: status: 503 (forced for testing AtlasCloud fallback)"
                                )

                        res_t2i = call_tool(call_name, args_base if isinstance(args_base, dict) else {})
                    except Exception as primary_err:
                        raw_primary = str(primary_err) if primary_err is not None else ""
                        lm_primary = raw_primary.lower()
                        did_fallback = False
                        try:
                            if "replicateerror" in lm_primary and (
                                "status: 503" in lm_primary
                                or "503 service unavailable" in lm_primary
                                or "service unavailable" in lm_primary
                            ):
                                prov = str(provider_id_used or "replicate").strip().lower() if provider_id_used else "replicate"
                                backup = None
                                try:
                                    if isinstance(model_id_used, str) and model_id_used:
                                        backup = get_atlascloud_equivalent(prov, model_id_used, call_name)
                                except Exception:
                                    backup = None
                                if backup is not None:
                                    backup_provider, backup_model = backup
                                    if isinstance(args_base, dict):
                                        args_fallback = dict(args_base)
                                        args_fallback["provider_id"] = backup_provider
                                        args_fallback["model_id"] = backup_model
                                    else:
                                        args_fallback = args_base
                                    provider_id_used = backup_provider
                                    model_id_used = backup_model
                                    logger.warning(
                                        "[Materializer] Auto-fallback T2I run_id=%s node_id=%s from provider=%s model=%s to provider=%s model=%s",
                                        run_id,
                                        t2i.id,
                                        prov,
                                        model_id_used,
                                        backup_provider,
                                        backup_model,
                                    )
                                    try:
                                        res_t2i = call_tool(call_name, args_fallback if isinstance(args_fallback, dict) else {})
                                        did_fallback = True
                                    except Exception as fb_err:
                                        logger.error(
                                            "[Materializer] AtlasCloud fallback failed for T2I run_id=%s node_id=%s tool=%s provider=%s model=%s: %s",
                                            run_id,
                                            t2i.id,
                                            call_name,
                                            backup_provider,
                                            backup_model,
                                            fb_err,
                                        )
                                        primary_err = fb_err
                        except Exception:
                            # If anything goes wrong in the fallback path, fall back
                            # to the original exception handling below.
                            pass
                        if not did_fallback:
                            raise primary_err

                    logger.info("[Materializer] Text-to-image tool returned: %s", res_t2i)
                    # Check for tool-level failure (success=False)
                    if isinstance(res_t2i, dict):
                        arts_all = res_t2i.get("artifacts", []) if isinstance(res_t2i.get("artifacts"), list) else []
                        arts = [
                            a for a in arts_all
                            if isinstance(a, dict) and a.get("type") != "ui/error"
                        ]
                        error_arts = [
                            a for a in arts_all
                            if isinstance(a, dict) and a.get("type") == "ui/error"
                        ]
                        if res_t2i.get("success") is False and not arts:
                            err_raw = res_t2i.get("error") or res_t2i.get("message") or "Tool execution failed"
                            raise RuntimeError(str(err_raw))
                        if not arts:
                            err_raw = res_t2i.get("error") or res_t2i.get("message") or res_t2i.get("text")
                            if isinstance(err_raw, str) and err_raw.strip():
                                raise RuntimeError(str(err_raw))
                    else:
                        arts = []
                        error_arts = []
                    # Ensure each artifact has a proper static:// or /static/ URI so the frontend
                    # can load images directly without seeing raw filesystem paths.
                    # Also inject model_id and t2i_prompt_index into artifact metadata for UI display.
                    try:
                        items_used = args_base.get("items")
                        for idx, art in enumerate(arts):
                            if not isinstance(art, dict):
                                continue
                            u = art.get("uri")
                            # If uri is missing but metadata has an output_path or similar, attempt to use it.
                            if not u:
                                op = art.get("output_path") or art.get("path")
                                if isinstance(op, str):
                                    art["uri"] = op
                            
                            # Prepare metadata dict
                            meta = art.get("metadata") or {}
                            if not isinstance(meta, dict):
                                meta = {}
                            
                            # Inject model_id into metadata
                            if model_id_used:
                                meta["model_id"] = model_id_used
                            
                            # Inject t2i_prompt_index from the corresponding item if available
                            if isinstance(items_used, list) and idx < len(items_used):
                                item_src = items_used[idx]
                                if isinstance(item_src, dict) and "t2i_prompt_index" in item_src:
                                    meta["t2i_prompt_index"] = item_src["t2i_prompt_index"]
                            
                            art["metadata"] = meta

                            # Normalize /static/... into fully-qualified static path if needed.
                            if isinstance(art.get("uri"), str):
                                uri_str = art["uri"]
                                # leave http(s) URIs as-is; convert filesystem-like paths to /static/ when possible
                                if not (uri_str.startswith("http://") or uri_str.startswith("https://")):
                                    try:
                                        # resolve_uri_to_path will turn static:// into filesystem; here we keep
                                        # uri field as-is since frontend already expects /static/... from Celery
                                        # results (worker writes to STATIC_ROOT mirrored at /static).
                                        if uri_str.startswith("static://"):
                                            art["uri"] = "/static/" + uri_str[len("static://"):].lstrip("/")
                                    except Exception:
                                        pass
                    except Exception:
                        pass
                    logger.info("[Materializer] Text-to-image produced %d artifacts", len(arts))
                    # Credits per artifacts
                    try:
                        spec = reg_t2i.get(t2i.tool) or reg_t2i.get(_normalize_tool_name(t2i.tool))
                        per_call = int(spec.credits.per_call or 0) if spec else 0
                        per_art = int(spec.credits.per_artifact or 0) if spec else 0
                    except Exception:
                        per_call = 0
                        per_art = 2
                    # Apply model-based overrides (e.g., google/nano-banana-pro -> 10 credits per image)
                    per_call, per_art = _adjust_credits_for_model(per_call, per_art, model_id_used)
                    total = per_call + per_art * len(arts)
                    if total:
                        credit_iface.consume_credits(owner_id, total)
                    node_outputs[t2i.id] = arts
                    artifacts.extend(arts)
                    artifacts.extend(error_arts)
                    if on_event:
                        on_event({"type": "plan_node_done", "node_id": t2i.id, "run_id": run_id, "produced": len(arts)})
                except Exception as e:
                    logger.exception("[Materializer] text-to-image step failed in optimized path")
                    raw_msg = str(e) if e is not None else ""
                    msg = raw_msg.strip() or "Image generation failed. Please try again with different inputs."
                    # Normalize provider-specific errors to clearer user-facing messages.
                    try:
                        lm = raw_msg.lower()
                        # Replicate 503 / Service Unavailable  model temporarily down.
                        if "replicateerror" in lm and ("status: 503" in lm or "503 service unavailable" in lm or "service unavailable" in lm):
                            prov = str(provider_id_used or "replicate").strip().lower() if provider_id_used else "replicate"
                            backup = None
                            try:
                                if isinstance(model_id_used, str) and model_id_used:
                                    backup = get_atlascloud_equivalent(prov, model_id_used, call_name)
                            except Exception:
                                backup = None
                            if backup is None:
                                msg = (
                                    "The selected image generation model is temporarily unavailable from the provider, "
                                    "and the same model is not available on our backup provider. "
                                    "Please choose a different model and try again."
                                )
                            else:
                                msg = (
                                    "The selected image generation model is temporarily unavailable from the current provider. "
                                    "You can switch to the AtlasCloud provider for an equivalent model, or choose a different "
                                    "model and try again later."
                                )
                        # Sensitive-content flags from the provider.
                        elif "flagged as sensitive" in lm or "(e005" in lm:
                            msg = (
                                "The image provider flagged this request as sensitive and could not generate an image. "
                                "Please try different images or adjust your prompt."
                            )
                    except Exception:
                        pass

                    try:
                        step_id = run_ctx.get("step_id") if isinstance(run_ctx, dict) else None
                    except Exception:
                        step_id = None

                    try:
                        artifacts.append({
                            "type": "ui/error",
                            "uri": "",
                            "metadata": {
                                "message": msg,
                                "node_id": t2i.id,
                                "tool": t2i.tool,
                                "run_id": run_id,
                                "step_id": step_id,
                                "provider_error": raw_msg,
                            },
                        })
                    except Exception:
                        pass
                    if on_event:
                        try:
                            on_event({"type": "plan_node_error", "node_id": t2i.id, "run_id": run_id, "message": msg})
                        except Exception:
                            pass
    except Exception:
        # Best-effort: do not fail entire run if t2i handling errors out
        pass

    # Route explicit export nodes to UI steps
    for e in export_nodes or []:
        try:
            params = e.params or {}
            resolved = _resolve_params(params)
            uris: List[str] = []
            if isinstance(resolved, dict):
                arts = resolved.get("artifacts")
                if isinstance(arts, list):
                    for u in arts:
                        if isinstance(u, str) and u:
                            uris.append(u)
            elif isinstance(resolved, list):
                for u in resolved:
                    if isinstance(u, str) and u:
                        uris.append(u)
            target_step_id = None
            if isinstance(resolved, dict):
                tsi = resolved.get("to_step_id") or resolved.get("target_step_id")
                if isinstance(tsi, str) and tsi:
                    target_step_id = tsi
            if uris and target_step_id:
                # Try to extract model_id from the source node artifacts for UI display
                model_id_for_export = None
                try:
                    src_arts = node_outputs.get(e.id) or []
                    if isinstance(src_arts, list) and len(src_arts) > 0:
                        first_art = src_arts[0]
                        if isinstance(first_art, dict):
                            meta = first_art.get("metadata") or {}
                            if isinstance(meta, dict):
                                model_id_for_export = meta.get("model_id")
                except Exception:
                    model_id_for_export = None
                export_meta = {
                    "target_step_id": target_step_id,
                    "media": uris,
                    "from_node": e.id,
                }
                if model_id_for_export:
                    export_meta["model_id"] = model_id_for_export
                artifacts.append({
                    "type": "ui/export",
                    "uri": "",
                    "metadata": export_meta,
                })
        except Exception:
            pass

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
            # Also include mask_uris from verified_masks_by_media when provided
            verified_masks = run_ctx.get("verified_masks_by_media") or {}
            items: List[Dict[str, Any]] = []
            for row in (dataset_assets or []):
                if not isinstance(row, dict):
                    continue
                mid = str(row.get("media_id"))
                item_ctx = {"media_id": mid, "asset_id": mid, "asset_uri": row.get("image_uri")}
                media_type = row.get("media_type")
                if isinstance(media_type, str) and media_type.strip():
                    item_ctx["media_type"] = media_type.strip().lower()
                audio_duration_seconds = _coerce_seconds_value(row.get("audio_duration_seconds"))
                if audio_duration_seconds is not None:
                    item_ctx["audio_duration_seconds"] = audio_duration_seconds
                # Add mask_uris if available
                mask_uris = verified_masks.get(mid) or []
                if mask_uris:
                    item_ctx["mask_uris"] = mask_uris
                items.append(item_ctx)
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
        if isinstance(node, ExportNode):
            try:
                resolved = _resolve_params(node.params or {})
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
                    art = {
                        "type": "ui/export",
                        "uri": "",
                        "metadata": {
                            "target_step_id": target_step_id,
                            "media": uris,
                            "from_node": node.id,
                        },
                    }
                    node_outputs[node.id] = [art]
                    artifacts_total.append(art)
                if on_event:
                    on_event({"type": "plan_node_done", "node_id": node.id, "run_id": run_id, "produced": 1 if (uris and target_step_id) else 0})
            except Exception:
                # Do not fail the run if an export node cannot be resolved
                pass
            continue
        # Skip generic execution for the upscale and inpaint ToolNodes; they
        # are already handled above in optimized paths. For text-to-image
        # tools, only skip nodes that were executed in the optimized block.
        if isinstance(node, ToolNode) and (
            (isinstance(upscale_node, ToolNode) and node.id == upscale_node.id) or
            (isinstance(inpaint_node, ToolNode) and node.id == inpaint_node.id) or
            (node.id in optimized_t2i_ids)
        ):
            continue
        if isinstance(node, ToolNode):
            tool_name = _normalize_tool_name(node.tool)
            full_tool_name = node.tool
            # Step-scoped gating for text-to-image tools: when both the
            # node's metadata.ui_step_id and run_ctx.step_id are present and
            # they differ, skip this node for the current run so that only the
            # active UI step's text-to-image nodes execute.
            #
            # However, for scatter-driven text-to-image nodes (those that have
            # the ScatterNode as an upstream parent), we relax this gating and
            # allow them to run even if metadata.ui_step_id does not exactly
            # match run_ctx.step_id. This covers stylize flows where the planner
            # may tag the tool node with the editor step id while the user
            # triggers execution from the preceding Generate step.
            try:
                step_id_ctx = str(run_ctx.get("step_id") or "")
                ui_step_node = ""
                md_node = getattr(node, "metadata", {}) or {}
                if isinstance(md_node, dict):
                    ui_step_node = str(md_node.get("ui_step_id") or "")
                is_t2i_tool = False
                if isinstance(full_tool_name, str) and full_tool_name in {"image.gen.text_to_image_batch", "image.gen.text_to_image_sequential"}:
                    is_t2i_tool = True
                elif isinstance(tool_name, str) and tool_name in {"text_to_image_batch", "text_to_image_sequential"}:
                    is_t2i_tool = True

                # Per-step chain_prompts toggle for text-to-image tools: when enabled
                # for the active UI step, upgrade batch tools to the sequential variant
                # so that _postprocess_t2i_args can apply init_from_prev chaining.
                chain_prompts_enabled = False
                if is_t2i_tool and step_id_ctx:
                    try:
                        siv = run_ctx.get("step_input_values") or {}
                        step_vals = siv.get(step_id_ctx) or {}
                        if isinstance(step_vals, dict) and "chain_prompts" in step_vals:
                            raw = step_vals.get("chain_prompts")
                            if isinstance(raw, bool):
                                chain_prompts_enabled = raw
                            elif isinstance(raw, str):
                                chain_prompts_enabled = raw.strip().lower() in {"true", "1", "yes", "on"}
                    except Exception:
                        chain_prompts_enabled = False

                if is_t2i_tool and chain_prompts_enabled:
                    try:
                        # For canonical generator names, switch the underlying tool to
                        # image.gen.text_to_image_sequential so that both the generic
                        # per-item path and the single-execution path treat this node
                        # as sequential while still honoring any explicit init images
                        # on the first item.
                        if isinstance(full_tool_name, str) and full_tool_name == "image.gen.text_to_image_batch":
                            full_tool_name = "image.gen.text_to_image_sequential"
                            node.tool = full_tool_name
                        elif isinstance(full_tool_name, str) and full_tool_name == "text_to_image_batch":
                            # Normalize alias tools to the canonical sequential name.
                            full_tool_name = "image.gen.text_to_image_sequential"
                            node.tool = full_tool_name
                    except Exception:
                        pass

                # Skip all T2I nodes when executing a video step (video_generate
                # or video_style). The dedicated video.gen.* logic below will
                # handle the active step, and we do not want to regenerate
                # images when the user is animating/stylizing them into video.
                if is_t2i_tool and is_video_step_ctx:
                    print("[Materializer] SKIP_T2I: node=%s is_video_step_ctx=True, skipping generic T2I", node.id)
                    continue

                has_scatter_parent = False
                try:
                    if scatter is not None:
                        for pid in incoming.get(node.id, []) or []:
                            if pid == scatter.id:
                                has_scatter_parent = True
                                break
                except Exception:
                    has_scatter_parent = False

                if is_t2i_tool and step_id_ctx and ui_step_node and ui_step_node != step_id_ctx:
                    # Strict gating: if this node belongs to a specific UI step that is
                    # different from the current execution context, skip it.
                    # This prevents downstream/upstream steps from running unintentionally.
                    continue
            except Exception:
                pass

            # Determine iteration contexts from parents (if any)
            parent_ids = incoming.get(nid, [])
            parent_iters = None
            for pid in parent_ids:
                lst = iter_ctxs_by_node.get(pid)
                if lst:
                    parent_iters = lst
                    break

            try:
                if isinstance(full_tool_name, str) and full_tool_name == "video.gen.image_to_video_batch":
                    m_eff = None
                    try:
                        if step_id_ctx:
                            m_eff = _lookup_step_input(run_ctx, step_id_ctx, "model_id")
                    except Exception:
                        m_eff = None
                    m_base = str(m_eff or "").split(":", 1)[0].strip()
                    if m_base == "kwaivgi/kling-v2.6-motion-control":
                        full_tool_name = "video.gen.video_to_video_kling_motion"
                        node.tool = full_tool_name
                        tool_name = _normalize_tool_name(node.tool)
            except Exception:
                pass

            reg2 = get_registry()
            spec = reg2.get(node.tool) or reg2.get(tool_name)
            per_call = int(spec.credits.per_call or 0) if spec else 0
            per_art = int(spec.credits.per_artifact or 0) if spec else 0

            # Detect blend tool once so we can synthesize iteration context from
            # dataset_assets when there is no upstream ScatterNode (e.g., when
            # blending previously generated images selected in the UI).
            is_blend_tool = False
            try:
                if isinstance(full_tool_name, str) and full_tool_name == "image.gen.blend_images_batch":
                    is_blend_tool = True
                elif isinstance(tool_name, str) and tool_name == "blend_images_batch":
                    is_blend_tool = True
            except Exception:
                is_blend_tool = False

            # Detect voice changer tool (speech-to-speech) so we can also synthesize
            # iteration context from dataset_assets.
            is_voice_changer_tool = False
            try:
                if isinstance(full_tool_name, str) and full_tool_name == "voice.gen.speech_to_speech":
                    is_voice_changer_tool = True
                elif isinstance(tool_name, str) and tool_name == "speech_to_speech":
                    is_voice_changer_tool = True
            except Exception:
                is_voice_changer_tool = False

            is_lipsync_tool = False
            try:
                if isinstance(full_tool_name, str) and full_tool_name == "video.gen.video_lipsync_batch":
                    is_lipsync_tool = True
                elif isinstance(tool_name, str) and tool_name == "video_lipsync_batch":
                    is_lipsync_tool = True
            except Exception:
                is_lipsync_tool = False

            # Detect video generation tools (video.gen.*) so we can enforce per-step
            # execution gating using metadata.ui_step_id, mirroring the behavior for
            # blend/text-to-image tools. This prevents video nodes from running when
            # a different UI step (e.g., Generate Images) is active.
            is_video_tool = False
            try:
                if isinstance(full_tool_name, str) and full_tool_name.startswith("video.gen."):
                    is_video_tool = True
                elif isinstance(tool_name, str) and tool_name in {"text_to_video_batch", "image_to_video_batch"}:
                    is_video_tool = True
            except Exception:
                is_video_tool = False

            # Detect TTS tools so we can gate them per UI step as well. This avoids
            # running voice.gen.text_to_speech when executing a different step
            # (e.g., clicking the Generate Images step in a generate -> tts -> video_style workflow).
            is_tts_tool = False
            try:
                if isinstance(full_tool_name, str) and full_tool_name in ("voice.gen.text_to_speech", "voice.gen.speech_to_speech"):
                    is_tts_tool = True
                elif isinstance(tool_name, str) and tool_name in ("text_to_speech", "speech_to_speech"):
                    is_tts_tool = True
            except Exception:
                is_tts_tool = False

            # Skip blend tool if it belongs to a different UI step than the current context.
            # This prevents the blend step from running when the user clicks Remove Background.
            if is_blend_tool:
                try:
                    if ui_step_node and step_id_ctx and ui_step_node != step_id_ctx:
                        print(f"[Materializer] SKIP_BLEND: node={node.id} ui_step_node={ui_step_node} step_id_ctx={step_id_ctx} (different step) – skip")
                        continue
                except Exception:
                    pass

            # Skip video generation tools when their ui_step_id does not match the
            # current run_ctx.step_id. This ensures that clicking the Generate step
            # does not also trigger video.gen.* tools, which may be much more
            # expensive in credits.
            if is_video_tool:
                try:
                    if ui_step_node and step_id_ctx and ui_step_node != step_id_ctx:
                        print(f"[Materializer] SKIP_VIDEO: node={node.id} ui_step_node={ui_step_node} step_id_ctx={step_id_ctx} (different step) – skip")
                        continue
                except Exception:
                    pass

            # Skip TTS tools when their ui_step_id does not match the current
            # run_ctx.step_id. This mirrors the gating used for video.gen.* and
            # blend tools so that single-step execution only runs the active step's
            # voice.gen.text_to_speech node.
            if is_tts_tool:
                try:
                    if ui_step_node and step_id_ctx and ui_step_node != step_id_ctx:
                        print(f"[Materializer] SKIP_TTS: node={node.id} ui_step_node={ui_step_node} step_id_ctx={step_id_ctx} (different step) – skip")
                        continue
                except Exception:
                    pass

            if (is_blend_tool or is_voice_changer_tool or is_lipsync_tool) and not parent_iters and dataset_assets:
                try:
                    synth: List[Dict[str, Any]] = []
                    for row in (dataset_assets or []):
                        if not isinstance(row, dict):
                            continue
                        mid = str(row.get("media_id"))
                        item_ctx = {
                            "media_id": mid,
                            "asset_id": mid,
                            "asset_uri": row.get("image_uri"),
                        }
                        media_type = row.get("media_type")
                        if isinstance(media_type, str) and media_type.strip():
                            item_ctx["media_type"] = media_type.strip().lower()
                        audio_duration_seconds = _coerce_seconds_value(row.get("audio_duration_seconds"))
                        if audio_duration_seconds is not None:
                            item_ctx["audio_duration_seconds"] = audio_duration_seconds
                        synth.append(item_ctx)
                    if synth:
                        parent_iters = synth
                except Exception:
                    pass

            if (
                is_video_tool
                and not parent_iters
                and not dataset_assets
                and scatter is not None
                and isinstance(full_tool_name, str)
                and full_tool_name in {
                    "video.gen.image_to_video_batch",
                    "video.gen.image_to_video_sequential",
                    "video.gen.text_to_video_batch",
                }
            ):
                try:
                    has_scatter_parent = False
                    for pid in incoming.get(node.id, []) or []:
                        if pid == scatter.id:
                            has_scatter_parent = True
                            break
                    if has_scatter_parent:
                        parent_iters = [{}]
                except Exception:
                    pass

            if parent_iters:
                # Per-item execution with ${iter.*} support.
                # Special cases:
                #   - image.gen.blend_images_batch: SINGLE call over ALL assets using
                #     items[0].image_uris = [...].
                #   - text-to-image sequential with chain_prompts enabled and
                #     multiple input images: SINGLE call over ALL assets so that
                #     the first chained item can perform a multi-image blend and
                #     later items chain from that output via init_from_prev.

                collected: List[Dict[str, Any]] = []
                if is_blend_tool:
                    # Aggregate all asset URIs into a single items[0].image_uris
                    if on_event:
                        on_event({
                            "type": "plan_node_start",
                            "node_id": node.id,
                            "tool": tool_name,
                            "run_id": run_id,
                            "mode": "aggregate",
                            "items": len(parent_iters),
                        })
                    base_iter = parent_iters[0] if parent_iters else {}
                    args_agg = _resolve_value(node.params or {}, base_iter)
                    if isinstance(args_agg, dict):
                        # Apply text-to-image post-processing (no-op for blend) and
                        # resolve step-bound provider_id/model_id/prompt.
                        args_agg = _postprocess_t2i_args(args_agg, full_tool_name)
                        args_agg = _resolve_step_bound_params(args_agg)
                        # Inject advanced options from the current step so multi-image
                        # blends can receive model-specific controls.
                        try:
                            adv_opts = _build_step_advanced_options()
                            if adv_opts:
                                existing = args_agg.get("options")
                                if isinstance(existing, dict):
                                    merged = dict(existing)
                                    for k, v in adv_opts.items():
                                        merged.setdefault(k, v)
                                    args_agg["options"] = merged
                                else:
                                    args_agg["options"] = adv_opts
                        except Exception:
                            pass
                        args_agg.update({
                            "owner_id": owner_id,
                            "workflow_id": run_ctx.get("workflow_id"),
                            "step_id": run_ctx.get("step_id"),
                            "run_id": run_id,
                        })

                        # Collect all asset URIs from parent iteration contexts.
                        all_uris: List[str] = []
                        for ic in parent_iters:
                            uri = ic.get("asset_uri") if isinstance(ic, dict) else None
                            if isinstance(uri, str) and uri:
                                all_uris.append(uri)

                        items_val = args_agg.get("items")
                        if isinstance(items_val, list) and items_val and isinstance(items_val[0], dict):
                            # Overwrite first item's image_uris with all asset URIs and
                            # keep only that item to avoid duplicate blends.
                            first_item = dict(items_val[0])
                            first_item["image_uris"] = all_uris
                            items_val = [first_item]
                        else:
                            # Build a default single item from any top-level output_uri.
                            out_uri = None
                            if isinstance(args_agg.get("output_uri"), str):
                                out_uri = args_agg["output_uri"]
                            else:
                                out_uri = "static://processed/${run.id}/blended.png"
                            items_val = [{"image_uris": all_uris, "output_uri": out_uri}]

                        # Resolve ${run.id} and any ${iter.*} placeholders in output_uri
                        # so Celery/MCP see concrete static paths rather than templates.
                        try:
                            rid = run_ctx.get("id") if isinstance(run_ctx, dict) else None
                        except Exception:
                            rid = None
                        rid = rid or run_id or "run"
                        try:
                            # Stable hash based on all input image URIs for this blend
                            key = "|".join(sorted([u for u in all_uris if isinstance(u, str)]))
                            uri_hash = hashlib.sha1(key.encode("utf-8")).hexdigest()[:12] if key else "blend"
                        except Exception:
                            uri_hash = "blend"

                        resolved_items: List[Dict[str, Any]] = []
                        for it in items_val:
                            if not isinstance(it, dict):
                                resolved_items.append(it)
                                continue
                            it2 = dict(it)
                            out_raw = it2.get("output_uri") or "static://processed/${run.id}/blended.png"
                            if isinstance(out_raw, str):
                                s = out_raw
                                # First resolve run-scoped id
                                s = s.replace("${run.id}", rid)
                                # Collapse various iter/media-id placeholders to uri_hash
                                for ph in (
                                    "${iter.media_id}",
                                    "${iter.asset.media_id}",
                                    "${iter.asset.id}",
                                    "${asset.media_id}",
                                    "${asset.mediaId}",
                                    "${scatter.asset.media_id}",
                                    "${scatter.asset.id}",
                                ):
                                    if ph in s:
                                        s = s.replace(ph, uri_hash)
                                # Final safety: if any ${...} remain, fall back to deterministic path
                                if "${" in s:
                                    s = f"static://processed/{rid}/{uri_hash}/blended.png"
                                it2["output_uri"] = s
                            resolved_items.append(it2)
                        items_val = resolved_items

                        args_agg["items"] = items_val
                        # Remove top-level output_uri if present; items[].output_uri is canonical.
                        if "output_uri" in args_agg:
                            try:
                                del args_agg["output_uri"]
                            except Exception:
                                pass

                        # Idempotency based on aggregated outputs.
                        outs: List[str] = []
                        for it in items_val:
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
                                on_event({
                                    "type": "plan_node_skip",
                                    "node_id": node.id,
                                    "run_id": run_id,
                                    "reason": "idempotent_aggregate",
                                })
                        else:
                            # Prefer full registry name for generator tools (image.gen., video.gen.*)
                            # so MCP calls hit the dynamically-registered FastMCP tools instead of
                            # short aliases that may not exist (e.g., gen.text_to_video_batch).
                            if isinstance(full_tool_name, str) and (
                                full_tool_name.startswith("image.gen.") or full_tool_name.startswith("video.gen.")
                            ):
                                call_name = full_tool_name
                            else:
                                call_name = tool_name
                            provider_id_eff = None
                            model_id_eff = None
                            try:
                                if isinstance(args_agg, dict):
                                    provider_id_eff = args_agg.get("provider_id")
                                    model_id_eff = args_agg.get("model_id")
                            except Exception:
                                provider_id_eff = None
                                model_id_eff = None
                            try:
                                res = call_tool(
                                    call_name,
                                    args_agg,
                                )
                                if isinstance(res, dict):
                                    arts_all = res.get("artifacts", []) if isinstance(res.get("artifacts"), list) else []
                                    arts = [
                                        a for a in arts_all
                                        if isinstance(a, dict) and a.get("type") != "ui/error"
                                    ]
                                    error_arts = [
                                        a for a in arts_all
                                        if isinstance(a, dict) and a.get("type") == "ui/error"
                                    ]
                                    if res.get("success") is False and not arts:
                                        err_raw = res.get("error") or res.get("message") or "Tool execution failed"
                                        raise RuntimeError(str(err_raw))
                                else:
                                    arts = []
                                    error_arts = []
                                # Check for missing artifacts with error
                                if isinstance(res, dict) and not (res.get("artifacts") if isinstance(res.get("artifacts"), list) else []):
                                    err_raw = res.get("error") or res.get("text")
                                    if isinstance(err_raw, str) and err_raw.strip():
                                        raise RuntimeError(str(err_raw))
                                model_id_eff = None
                                try:
                                    if isinstance(args_agg, dict):
                                        model_id_eff = args_agg.get("model_id")
                                except Exception:
                                    model_id_eff = None
                                pc, pa = _adjust_credits_for_model(per_call, per_art, model_id_eff)
                                tot = pc + pa * len(arts)
                                if tot:
                                    credit_iface.consume_credits(owner_id, tot)
                                collected.extend(arts)
                                collected.extend(error_arts)
                            except Exception as e:
                                raw_msg = str(e) if e is not None else ""
                                msg = _rewrite_image_generation_error_message(
                                    raw_msg,
                                    provider_id_eff=provider_id_eff,
                                    model_id_eff=model_id_eff,
                                    call_name=call_name,
                                )
                                err_art = {
                                    "type": "ui/error",
                                    "uri": "",
                                    "metadata": {
                                        "message": msg,
                                        "tool": str(call_name),
                                        "node_id": node.id,
                                        "run_id": run_id,
                                        "provider_error": raw_msg,
                                    },
                                }
                                collected.append(err_art)

                    # ---- Blend post-processing: store artifacts in node_outputs ----
                    # Inject media_id into blend artifacts if missing, using the
                    # first input's media_id so they appear grouped in the UI.
                    try:
                        if collected and parent_iters:
                            first_mid = str(parent_iters[0].get("media_id") or "")
                            for art in collected:
                                if isinstance(art, dict):
                                    md = art.get("metadata") or {}
                                    if not isinstance(md, dict):
                                        md = {}
                                    if not md.get("media_id") and first_mid:
                                        md["media_id"] = first_mid
                                    art["metadata"] = md
                    except Exception:
                        pass

                    node_outputs[node.id] = collected
                    print(f"[Materializer] BLEND_DONE: node={node.id} produced={len(collected)}")
                    artifacts_total.extend(collected)
                    iter_ctxs_by_node[node.id] = parent_iters
                    if on_event:
                        on_event({
                            "type": "plan_node_done",
                            "node_id": node.id,
                            "run_id": run_id,
                            "produced": len(collected),
                        })

                    # Emit a ui/export artifact so the frontend results panel
                    # can render the blended image directly.
                    try:
                        _blend_target_step: Optional[str] = None
                        try:
                            _blend_target_step = str(run_ctx.get("step_id") or "") or None
                        except Exception:
                            _blend_target_step = None
                        if not _blend_target_step:
                            try:
                                _md_blend = getattr(node, "metadata", {}) or {}
                            except Exception:
                                _md_blend = {}
                            if isinstance(_md_blend, dict):
                                _tsi = _md_blend.get("ui_step_id")
                                if isinstance(_tsi, str) and _tsi:
                                    _blend_target_step = _tsi

                        _blend_uris: List[str] = []
                        for _a in collected:
                            if isinstance(_a, dict):
                                _u = _a.get("uri")
                                if isinstance(_u, str) and _u:
                                    _blend_uris.append(_u)

                        if _blend_target_step and _blend_uris:
                            artifacts_total.append({
                                "type": "ui/export",
                                "uri": "",
                                "metadata": {
                                    "target_step_id": _blend_target_step,
                                    "media": _blend_uris,
                                    "from_node": node.id,
                                },
                            })
                    except Exception:
                        pass

                elif is_t2i_tool and chain_prompts_enabled and not is_regen_t2i and isinstance(parent_iters, list) and len(parent_iters) > 1 and (
                    (lambda: (
                        (lambda _sv: (
                            (isinstance(_sv.get("blend_images"), bool) and _sv.get("blend_images"))
                            or (
                                isinstance(_sv.get("blend_images"), str)
                                and _sv.get("blend_images").strip().lower() in {"true", "1", "yes", "on"}
                            )
                        ))( ( (run_ctx.get("step_input_values") or {}).get(str(run_ctx.get("step_id") or "")) or {} ) )
                    ))()
                ):
                    # Aggregated execution for chained text-to-image steps with
                    # multiple selected input images. We build a single
                    # text-to-image invocation where items[0] carries all
                    # dataset image URIs via image_uris, and later items
                    # (generated by _postprocess_t2i_args for sequential
                    # tools) chain from that blended output via init_from_prev.
                    if on_event:
                        on_event({
                            "type": "plan_node_start",
                            "node_id": node.id,
                            "tool": tool_name,
                            "run_id": run_id,
                            "mode": "aggregate_t2i_chain",
                            "items": len(parent_iters),
                        })
                    base_iter = parent_iters[0] if parent_iters else {}
                    args_agg = _resolve_value(node.params or {}, base_iter)
                    if isinstance(args_agg, dict):
                        # Normalize T2I args (prompt expansion, sequential
                        # chaining hints, etc.) and resolve step-bound params.
                        args_agg = _postprocess_t2i_args(args_agg, full_tool_name)
                        args_agg = _resolve_step_bound_params(args_agg)

                        # Attach all dataset image URIs to the first item when
                        # available. For chained prompt flows with multiple
                        # input images, we intentionally override any
                        # per-item init_image_uri/image_path on the first item
                        # so that the worker can treat it as a multi-image
                        # blend step and then chain subsequent prompts via
                        # init_from_prev.
                        try:
                            ds_uris = []
                            if isinstance(run_ctx, dict):
                                ds_uris = run_ctx.get("dataset_image_uris") or []
                            if isinstance(ds_uris, list):
                                ds_uris = [u for u in ds_uris if isinstance(u, str) and u]
                            items_val = args_agg.get("items")
                            if ds_uris and isinstance(items_val, list) and items_val:
                                first = items_val[0]
                                if isinstance(first, dict):
                                    first2 = dict(first)
                                    for k_init in ("init_image_uri", "init_image_path", "image_uri", "image_path"):
                                        first2.pop(k_init, None)
                                    first2["image_uris"] = ds_uris
                                    items_val[0] = first2
                                    args_agg["items"] = items_val
                        except Exception:
                            pass

                        # Attach run-scoped context
                        args_agg.update({
                            "owner_id": owner_id,
                            "workflow_id": run_ctx.get("workflow_id"),
                            "step_id": run_ctx.get("step_id"),
                            "run_id": run_id,
                        })

                        # Idempotency based on declared outputs.
                        outs_t2i: List[str] = []
                        items_val2 = args_agg.get("items")
                        if isinstance(items_val2, list):
                            for it in items_val2:
                                if isinstance(it, dict) and isinstance(it.get("output_uri"), str):
                                    outs_t2i.append(it["output_uri"])
                        all_exist_t2i = bool(outs_t2i)
                        for u in outs_t2i:
                            p = resolve_uri_to_path(u)
                            if isinstance(p, str) and not p.startswith("http"):
                                d = os.path.dirname(p)
                                if d and not os.path.exists(d):
                                    os.makedirs(d, exist_ok=True)
                                if not os.path.exists(p):
                                    all_exist_t2i = False
                            else:
                                all_exist_t2i = False
                        if all_exist_t2i and node.idempotency_key:
                            if on_event:
                                on_event({
                                    "type": "plan_node_skip",
                                    "node_id": node.id,
                                    "run_id": run_id,
                                    "reason": "idempotent_aggregate_t2i_chain",
                                })
                        else:
                            if isinstance(full_tool_name, str) and (
                                full_tool_name.startswith("image.gen.") or full_tool_name.startswith("video.gen.")
                            ):
                                call_name = full_tool_name
                            else:
                                call_name = tool_name
                            provider_id_eff = None
                            model_id_eff = None
                            try:
                                if isinstance(args_agg, dict):
                                    provider_id_eff = args_agg.get("provider_id")
                                    model_id_eff = args_agg.get("model_id")
                            except Exception:
                                provider_id_eff = None
                                model_id_eff = None
                            try:
                                res = call_tool(call_name, args_agg)
                                if isinstance(res, dict):
                                    arts_all = res.get("artifacts", []) if isinstance(res.get("artifacts"), list) else []
                                    arts = [
                                        a for a in arts_all
                                        if isinstance(a, dict) and a.get("type") != "ui/error"
                                    ]
                                    error_arts = [
                                        a for a in arts_all
                                        if isinstance(a, dict) and a.get("type") == "ui/error"
                                    ]
                                    if res.get("success") is False and not arts:
                                        err_raw = res.get("error") or res.get("message") or "Tool execution failed"
                                        raise RuntimeError(str(err_raw))
                                else:
                                    arts = []
                                    error_arts = []
                                if isinstance(res, dict) and not (res.get("artifacts") if isinstance(res.get("artifacts"), list) else []):
                                    err_raw = res.get("error") or res.get("text")
                                    if isinstance(err_raw, str) and err_raw.strip():
                                        raise RuntimeError(str(err_raw))
                                model_id_eff = None
                                try:
                                    if isinstance(args_agg, dict):
                                        model_id_eff = args_agg.get("model_id")
                                except Exception:
                                    model_id_eff = None
                                pc, pa = _adjust_credits_for_model(per_call, per_art, model_id_eff)
                                tot = pc + pa * len(arts)
                                if tot:
                                    credit_iface.consume_credits(owner_id, tot)
                                collected.extend(arts)
                                collected.extend(error_arts)
                            except Exception as e:
                                raw_msg = str(e) if e is not None else ""
                                msg = _rewrite_image_generation_error_message(
                                    raw_msg,
                                    provider_id_eff=provider_id_eff,
                                    model_id_eff=model_id_eff,
                                    call_name=call_name,
                                )
                                err_art = {
                                    "type": "ui/error",
                                    "uri": "",
                                    "metadata": {
                                        "message": msg,
                                        "tool": str(call_name),
                                        "node_id": node.id,
                                        "run_id": run_id,
                                        "provider_error": raw_msg,
                                    },
                                }
                                collected.append(err_art)

                    # ---- Chained T2I post-processing: store artifacts in node_outputs ----
                    try:
                        if collected and parent_iters:
                            first_mid = str(parent_iters[0].get("media_id") or "")
                            for art in collected:
                                if isinstance(art, dict):
                                    md = art.get("metadata") or {}
                                    if not isinstance(md, dict):
                                        md = {}
                                    if not md.get("media_id") and first_mid:
                                        md["media_id"] = first_mid
                                    art["metadata"] = md
                    except Exception:
                        pass

                    node_outputs[node.id] = collected
                    print(f"[Materializer] T2I_CHAIN_DONE: node={node.id} produced={len(collected)}")
                    artifacts_total.extend(collected)
                    iter_ctxs_by_node[node.id] = parent_iters
                    if on_event:
                        on_event({
                            "type": "plan_node_done",
                            "node_id": node.id,
                            "run_id": run_id,
                            "produced": len(collected),
                        })
                else:
                    # Default: one tool call per parent iteration context.
                    if on_event:
                        on_event({"type": "plan_node_start", "node_id": node.id, "tool": tool_name, "run_id": run_id, "mode": "per_item", "items": len(parent_iters)})

                    video_style_invalid = False
                    video_style_error: Optional[str] = None
                    # Optional planner state for video style steps; populated
                    # when we successfully call plan_video_style_execution.
                    video_style_plan: Optional[Dict[str, Any]] = None
                    # Captured planning inputs/derived values for video style.
                    style_type_vs: Optional[str] = None
                    prompt_lines_vs: List[str] = []
                    image_uris_vs: List[str] = []
                    video_uris_vs: List[str] = []
                    num_images_vs = 0
                    num_prompts_vs = 0
                    chain_flag_vs = False

                    (
                        video_style_invalid,
                        video_style_error,
                        video_style_plan,
                        style_type_vs,
                        prompt_lines_vs,
                        image_uris_vs,
                        video_uris_vs,
                        num_images_vs,
                        num_prompts_vs,
                        chain_flag_vs,
                    ) = plan_video_style_if_applicable(
                        full_tool_name=full_tool_name,
                        is_video_tool=is_video_tool,
                        step_id_ctx=step_id_ctx,
                        parent_iters=parent_iters,
                        run_ctx=run_ctx,
                        run_id=run_id,
                    )

                    if video_style_invalid:
                        msg_vs = video_style_error or "Invalid combination of prompts, images, and model for video style."
                        err_art_vs = {
                            "type": "ui/error",
                            "uri": "",
                            "metadata": {
                                "message": msg_vs,
                                "tool": str(full_tool_name),
                                "node_id": node.id,
                                "run_id": run_id,
                                "step_id": run_ctx.get("step_id") if isinstance(run_ctx, dict) else None,
                            },
                        }
                        collected.append(err_art_vs)
                        node_outputs[node.id] = collected
                        artifacts_total.extend(collected)
                        iter_ctxs_by_node[node.id] = parent_iters
                        if on_event:
                            try:
                                on_event(
                                    {
                                        "type": "plan_node_error",
                                        "node_id": node.id,
                                        "run_id": run_id,
                                        "message": msg_vs,
                                    }
                                )
                            except Exception:
                                pass
                            try:
                                on_event(
                                    {
                                        "type": "plan_node_done",
                                        "node_id": node.id,
                                        "run_id": run_id,
                                        "produced": len(collected),
                                    }
                                )
                            except Exception:
                                pass
                        continue

                    # Optional aggregated items for video style steps, derived
                    # from plan_video_style_execution. When present, this
                    # reshapes video.gen.* calls to honor prompt/image mapping
                    # across all clips for the step.
                    video_style_items_agg: Optional[List[Dict[str, Any]]] = None
                    try:
                        full_tool_name, video_style_items_agg = build_video_style_items_agg(
                            full_tool_name=full_tool_name,
                            style_type_vs=style_type_vs,
                            video_style_plan=video_style_plan,
                            prompt_lines_vs=prompt_lines_vs,
                            image_uris_vs=image_uris_vs,
                            video_uris_vs=video_uris_vs,
                            num_images_vs=num_images_vs,
                            chain_flag_vs=chain_flag_vs,
                            run_ctx=run_ctx,
                            run_id=run_id,
                            step_id_ctx=step_id_ctx,
                        )
                    except Exception:
                        video_style_items_agg = None

                    # Special handling for image-to-video batch: when exactly two
                    # dataset assets are provided, treat them as first/last frame
                    # for a single item instead of two separate clips. This
                    # heuristic is disabled when a video style plan is active.
                    two_frame_video_batch, two_frame_first_uri, two_frame_last_uri = (
                        detect_two_frame_video_batch(
                            full_tool_name=full_tool_name,
                            video_style_items_agg=video_style_items_agg,
                            parent_iters=parent_iters,
                        )
                    )

                    kling_pair, kling_image_uri, kling_video_uri = detect_kling_pair(
                        full_tool_name=full_tool_name,
                        parent_iters=parent_iters,
                    )

                    lipsync_pair, lipsync_media_uri, lipsync_audio_uri, lipsync_media_kind = detect_lipsync_pair(
                        full_tool_name=full_tool_name,
                        parent_iters=parent_iters,
                    )

                    two_frame_used = False
                    kling_pair_used = False
                    lipsync_pair_used = False
                    video_style_plan_used = False
                    for iter_ctx in parent_iters:
                        # Check for cancellation before each scatter iteration
                        if should_pause and should_pause(run_id):
                            if on_event:
                                try:
                                    on_event({"type": "execution_cancelled", "run_id": run_id, "node_id": node.id, "produced_before_cancel": len(collected)})
                                except Exception:
                                    pass
                            break
                        # Skip additional iterations once a special two-frame
                        # image-to-video item has been constructed and executed.
                        if (
                            video_style_items_agg
                            and isinstance(full_tool_name, str)
                            and full_tool_name in {
                                "video.gen.image_to_video_batch",
                                "video.gen.image_to_video_sequential",
                                "video.gen.text_to_video_batch",
                            }
                            and video_style_plan_used
                        ):
                            continue
                        if (
                            two_frame_video_batch
                            and two_frame_first_uri
                            and two_frame_last_uri
                            and two_frame_used
                        ):
                            continue
                        if (
                            kling_pair
                            and kling_image_uri
                            and kling_video_uri
                            and kling_pair_used
                        ):
                            continue
                        if (
                            lipsync_pair
                            and lipsync_media_uri
                            and lipsync_audio_uri
                            and lipsync_pair_used
                        ):
                            continue
                        args_i = _resolve_value(node.params or {}, iter_ctx)
                        # Debug: log resolved output_uri to verify ${iter.media_id} is resolved
                        try:
                            items_debug = args_i.get("items", []) if isinstance(args_i, dict) else []
                            for it_d in items_debug if isinstance(items_debug, list) else []:
                                if isinstance(it_d, dict) and "output_uri" in it_d:
                                    print(f"[Materializer] PER_ITEM resolved output_uri={it_d['output_uri']} media_id={iter_ctx.get('media_id')}")
                        except Exception:
                            pass
                        if isinstance(args_i, dict):
                            # For text-to-image tools, resolve ${steps[...].*}
                            # and expand multi-line prompts into per-item items
                            # (e.g., two POV lines -> two outputs per asset).
                            args_i = _postprocess_t2i_args(args_i, full_tool_name)
                            # Resolve generic step-bound params (provider_id/model_id/prompt)
                            # for tools like image.gen.blend_images_batch.
                            args_i = _resolve_step_bound_params(args_i)

                            # Regenerate override for text-to-image tools: when executing the
                            # active UI step with a single dataset asset that carries
                            # t2i_prompt_index (i.e., a previously generated image selected
                            # via Regenerate), narrow execution to just that prompt index and
                            # treat the clicked image as the sole init image. This ensures
                            # Regenerate re-runs only the targeted prompt, regardless of the
                            # chain_prompts toggle, instead of regenerating the entire
                            # sequential script.
                            try:
                                if is_t2i_tool and dataset_assets:
                                    step_id_ctx = str(run_ctx.get("step_id") or "")
                                    if ui_step_node and step_id_ctx and ui_step_node == step_id_ctx:
                                        regen_asset = None
                                        regen_idx: Optional[int] = None
                                        if len(dataset_assets) == 1:
                                            cand = dataset_assets[0]
                                            regen_flag = False
                                            try:
                                                if isinstance(cand, dict):
                                                    raw_regen = cand.get("regen")
                                                    if isinstance(raw_regen, bool):
                                                        regen_flag = raw_regen
                                                    elif isinstance(raw_regen, str):
                                                        regen_flag = raw_regen.strip().lower() in {"true", "1", "yes", "on"}
                                                    elif isinstance(raw_regen, (int, float)):
                                                        regen_flag = bool(raw_regen)
                                            except Exception:
                                                regen_flag = False
                                            if isinstance(cand, dict) and (
                                                cand.get("t2i_prompt_index") is not None or regen_flag
                                            ):
                                                regen_asset = cand
                                                idx_raw = cand.get("t2i_prompt_index")
                                                if idx_raw is not None:
                                                    try:
                                                        regen_idx = int(idx_raw)  # type: ignore[arg-type]
                                                    except Exception:
                                                        regen_idx = None
                                        if regen_asset is not None:
                                            init_uri = regen_asset.get("image_uri")
                                            items_val = args_i.get("items")
                                            if isinstance(items_val, list) and items_val:
                                                # If we have a concrete prompt index, pick only the
                                                # matching item (by t2i_prompt_index) and drop any
                                                # sequential chaining hints so Regenerate does not
                                                # depend on earlier items in the chain.
                                                selected_items: List[Dict[str, Any]] = []
                                                if regen_idx is not None:
                                                    for it in items_val:
                                                        if not isinstance(it, dict):
                                                            continue
                                                        it_idx = it.get("t2i_prompt_index")
                                                        try:
                                                            it_idx_int = int(it_idx) if it_idx is not None else None  # type: ignore[arg-type]
                                                        except Exception:
                                                            it_idx_int = None
                                                        if it_idx_int is not None and it_idx_int == regen_idx:
                                                            it2 = dict(it)
                                                            # Strip sequential chaining hints for Regenerate.
                                                            for k_rm in ("init_from_prev", "init_from_index"):
                                                                it2.pop(k_rm, None)
                                                            selected_items.append(it2)
                                                            break
                                                # Fallback: if we could not match by index, keep the
                                                # first item but still drop sequential hints.
                                                if not selected_items:
                                                    first = items_val[0]
                                                    if isinstance(first, dict):
                                                        it2 = dict(first)
                                                        for k_rm in ("init_from_prev", "init_from_index"):
                                                            it2.pop(k_rm, None)
                                                        selected_items = [it2]
                                                    else:
                                                        selected_items = [first]

                                                # Enforce a single-item run for Regenerate and inject
                                                # init_image_uri on that item when no other explicit
                                                # init/source image is present.
                                                new_items: List[Dict[str, Any]] = []
                                                for it in selected_items:
                                                    if not isinstance(it, dict):
                                                        new_items.append(it)
                                                        continue
                                                    it2 = dict(it)
                                                    has_init = False
                                                    for k_init in ("init_image_uri", "init_image_path", "image_uri", "image_path"):
                                                        if it2.get(k_init):
                                                            has_init = True
                                                            break
                                                    if not has_init and isinstance(init_uri, str) and init_uri:
                                                        it2["init_image_uri"] = init_uri
                                                    new_items.append(it2)
                                                args_i["items"] = new_items
                                                if any(isinstance(it, dict) and it.get("init_image_uri") for it in new_items):
                                                    args_i = _apply_regenerate_model_override(args_i)
                            except Exception:
                                pass

                            try:
                                if isinstance(full_tool_name, str) and full_tool_name.startswith("video.gen."):
                                    adv_opts = _build_step_advanced_options()
                                    if adv_opts:
                                        existing_opts = args_i.get("options")
                                        if isinstance(existing_opts, dict):
                                            merged = dict(existing_opts)
                                            for k, v in adv_opts.items():
                                                # UI-provided advanced params should win over
                                                # static node defaults when both are present.
                                                merged[k] = v
                                            args_i["options"] = merged
                                        else:
                                            args_i["options"] = adv_opts
                            except Exception:
                                pass

                            if isinstance(full_tool_name, str) and full_tool_name == "video.gen.auto_caption_batch":
                                try:
                                    items_val = args_i.get("items")
                                    if isinstance(items_val, list):
                                        fixed_items: List[Dict[str, Any]] = []
                                        for it in items_val:
                                            if not isinstance(it, dict):
                                                fixed_items.append(it)
                                                continue
                                            it2 = dict(it)
                                            asset_uri = iter_ctx.get("asset_uri")
                                            if isinstance(asset_uri, str) and asset_uri:
                                                v_path = it2.get("video_path")
                                                v_uri = it2.get("video_uri")
                                                needs_fix = False
                                                for v in (v_path, v_uri):
                                                    if isinstance(v, str) and ("${iter." in v or "${asset." in v or "${scatter." in v):
                                                        needs_fix = True
                                                        break
                                                if needs_fix:
                                                    it2["video_uri"] = asset_uri
                                                    if isinstance(v_path, str) and ("${iter." in v_path or "${asset." in v_path or "${scatter." in v_path):
                                                        try:
                                                            del it2["video_path"]
                                                        except Exception:
                                                            pass
                                            fixed_items.append(it2)
                                        args_i["items"] = fixed_items
                                except Exception:
                                    pass

                            # If this is a video style node with a
                            # planner-derived aggregation, override items once
                            # using the clip structure from plan_video_style_execution.
                            if (
                                video_style_items_agg
                                and isinstance(full_tool_name, str)
                                and full_tool_name in {
                                    "video.gen.image_to_video_batch",
                                    "video.gen.image_to_video_sequential",
                                    "video.gen.text_to_video_batch",
                                }
                                and not video_style_plan_used
                            ):
                                try:
                                    args_i["items"] = video_style_items_agg
                                    if "output_uri" in args_i:
                                        try:
                                            del args_i["output_uri"]
                                        except Exception:
                                            pass
                                    # Ensure image-to-video items always have an
                                    # init image when we are using the
                                    # image_to_video tool. The style planner may
                                    # omit init_image_uri when only a single
                                    # image is involved; in that case, fall back
                                    # to the current iteration's asset_uri.
                                    try:
                                        if (
                                            isinstance(full_tool_name, str)
                                            and full_tool_name
                                            == "video.gen.image_to_video_batch"
                                        ):
                                            asset_uri = iter_ctx.get("asset_uri")
                                            if isinstance(asset_uri, str) and asset_uri:
                                                model_eff = str(args_i.get("model_id") or "").split(":", 1)[0].strip().lower()
                                                items_val = args_i.get("items")
                                                if isinstance(items_val, list):
                                                    fixed_items: List[Dict[str, Any]] = []
                                                    for it in items_val:
                                                        if not isinstance(it, dict):
                                                            fixed_items.append(it)
                                                            continue
                                                        it2 = dict(it)
                                                        init_raw = it2.get("init_image_uri") or it2.get(
                                                            "init_image_path"
                                                        )
                                                        has_reference_media = bool(it2.get("ref_image_uris")) or bool(
                                                            it2.get("reference_video_uri")
                                                        )
                                                        if not init_raw and not (
                                                            model_eff
                                                            in {
                                                                "atlascloud/sedeo-2.0",
                                                                "atlascloud/sedeo-2.0-fast",
                                                                "bytedance/seedance-2.0/reference-to-video",
                                                                "bytedance/seedance-2.0-fast/reference-to-video",
                                                            }
                                                            and has_reference_media
                                                        ):
                                                            it2["init_image_uri"] = asset_uri
                                                        fixed_items.append(it2)
                                                    args_i["items"] = fixed_items
                                    except Exception:
                                        pass

                                    video_style_plan_used = True
                                except Exception:
                                    video_style_plan_used = False

                            # If this is an image-to-video batch node with exactly
                            # two dataset assets, collapse to a single aggregated
                            # item that uses the first/last asset as init/end
                            # frames. Only do this once (on the first iteration).
                            if (
                                two_frame_video_batch
                                and two_frame_first_uri
                                and two_frame_last_uri
                                and not two_frame_used
                                and isinstance(full_tool_name, str)
                                and full_tool_name == "video.gen.image_to_video_batch"
                            ):
                                try:
                                    items_val = args_i.get("items")
                                    if isinstance(items_val, list) and items_val and isinstance(items_val[0], dict):
                                        first_item = dict(items_val[0])
                                        first_item["init_image_uri"] = two_frame_first_uri
                                        first_item["end_image_uri"] = two_frame_last_uri
                                        out_uri = first_item.get("output_uri")
                                        if not isinstance(out_uri, str) or not out_uri:
                                            out_uri_base = args_i.get("output_uri")
                                            if isinstance(out_uri_base, str) and out_uri_base:
                                                first_item["output_uri"] = out_uri_base
                                        args_i["items"] = [first_item]
                                        if "output_uri" in args_i:
                                            try:
                                                del args_i["output_uri"]
                                            except Exception:
                                                pass
                                    else:
                                        out_uri_base = args_i.get("output_uri")
                                        if not isinstance(out_uri_base, str) or not out_uri_base:
                                            out_uri_base = "static://processed/${run.id}/video/${iter.media_id}/generated.mp4"
                                        args_i["items"] = [{
                                            "init_image_uri": two_frame_first_uri,
                                            "end_image_uri": two_frame_last_uri,
                                            "output_uri": out_uri_base,
                                        }]

                                    try:
                                        logger.info(
                                            "[Materializer] TWO_FRAME_I2V: tool=%s first_uri=%s last_uri=%s step_id=%s run_id=%s",
                                            str(full_tool_name),
                                            str(two_frame_first_uri),
                                            str(two_frame_last_uri),
                                            str(run_ctx.get("step_id") if isinstance(run_ctx, dict) else None),
                                            str(run_id),
                                        )
                                    except Exception:
                                        pass

                                    two_frame_used = True
                                except Exception:
                                    # If anything goes wrong, fall back to default
                                    # per-item behavior.
                                    two_frame_video_batch = False
                                    two_frame_used = False

                            if (
                                kling_pair
                                and kling_image_uri
                                and kling_video_uri
                                and not kling_pair_used
                            ):
                                try:
                                    items_val = args_i.get("items")
                                    first_item: Dict[str, Any]
                                    if isinstance(items_val, list) and items_val and isinstance(items_val[0], dict):
                                        first_item = dict(items_val[0])
                                    else:
                                        first_item = {}
                                    out_uri = first_item.get("output_uri")
                                    if not isinstance(out_uri, str) or not out_uri:
                                        out_uri_base = args_i.get("output_uri")
                                        if isinstance(out_uri_base, str) and out_uri_base:
                                            out_uri = out_uri_base
                                        else:
                                            out_uri = "static://processed/${run.id}/video/${iter.media_id}/kling.mp4"
                                    for k_drop in (
                                        "init_image_uri",
                                        "init_image_path",
                                        "end_image_uri",
                                        "end_image_path",
                                        "ref_image_uris",
                                    ):
                                        try:
                                            first_item.pop(k_drop, None)
                                        except Exception:
                                            pass
                                    first_item["image_uri"] = kling_image_uri
                                    first_item["video_uri"] = kling_video_uri
                                    first_item["output_uri"] = out_uri
                                    args_i["items"] = [first_item]
                                    if "output_uri" in args_i:
                                        try:
                                            del args_i["output_uri"]
                                        except Exception:
                                            pass
                                    kling_pair_used = True
                                except Exception:
                                    pass

                            if (
                                lipsync_pair
                                and lipsync_media_uri
                                and lipsync_audio_uri
                                and not lipsync_pair_used
                            ):
                                try:
                                    audio_duration_seconds_ls: Optional[float] = None
                                    try:
                                        for pit in parent_iters:
                                            if not isinstance(pit, dict):
                                                continue
                                            pit_uri = pit.get("asset_uri")
                                            pit_type = str(pit.get("media_type") or "").strip().lower()
                                            if pit_uri == lipsync_audio_uri or pit_type == "audio":
                                                audio_duration_seconds_ls = _coerce_seconds_value(pit.get("audio_duration_seconds"))
                                                if audio_duration_seconds_ls is not None:
                                                    break
                                    except Exception:
                                        audio_duration_seconds_ls = None
                                    items_val = args_i.get("items")
                                    first_item_ls: Dict[str, Any]
                                    if isinstance(items_val, list) and items_val and isinstance(items_val[0], dict):
                                        first_item_ls = dict(items_val[0])
                                    else:
                                        first_item_ls = {}
                                    out_uri_ls = first_item_ls.get("output_uri")
                                    if not isinstance(out_uri_ls, str) or not out_uri_ls:
                                        out_uri_base_ls = args_i.get("output_uri")
                                        if isinstance(out_uri_base_ls, str) and out_uri_base_ls:
                                            out_uri_ls = out_uri_base_ls
                                        else:
                                            out_uri_ls = "static://processed/${run.id}/video/${iter.media_id}/lipsync.mp4"
                                    model_eff_ls = str(args_i.get("model_id") or "").split(":", 1)[0].strip()
                                    if model_eff_ls == "veed/fabric-1.0" or lipsync_media_kind == "image":
                                        first_item_ls.pop("video_uri", None)
                                        first_item_ls["image_uri"] = lipsync_media_uri
                                    else:
                                        first_item_ls.pop("image_uri", None)
                                        first_item_ls["video_uri"] = lipsync_media_uri
                                    first_item_ls["audio_uri"] = lipsync_audio_uri
                                    if audio_duration_seconds_ls is not None:
                                        first_item_ls["audio_duration_seconds"] = audio_duration_seconds_ls
                                    first_item_ls["output_uri"] = out_uri_ls
                                    args_i["items"] = [first_item_ls]
                                    if "output_uri" in args_i:
                                        try:
                                            del args_i["output_uri"]
                                        except Exception:
                                            pass
                                    lipsync_pair_used = True
                                except Exception:
                                    pass

                            if isinstance(full_tool_name, str) and full_tool_name == "video.gen.video_lipsync_batch":
                                try:
                                    items_val = args_i.get("items")
                                    asset_uri_ls = iter_ctx.get("asset_uri")
                                    media_type_ls = str(iter_ctx.get("media_type") or "").strip().lower()
                                    path_lower_ls = str(asset_uri_ls or "").lower()
                                    is_audio_asset_ls = media_type_ls == "audio" or media_type_ls.startswith("audio/") or path_lower_ls.endswith((".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"))
                                    is_image_asset_ls = media_type_ls == "image" or media_type_ls.startswith("image/") or path_lower_ls.endswith((".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"))
                                    is_video_asset_ls = media_type_ls == "video" or media_type_ls.startswith("video/") or path_lower_ls.endswith((".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"))
                                    model_eff_ls = str(args_i.get("model_id") or "").split(":", 1)[0].strip()
                                    if isinstance(items_val, list) and isinstance(asset_uri_ls, str) and asset_uri_ls and not is_audio_asset_ls:
                                        fixed_items_ls: List[Dict[str, Any]] = []
                                        for it in items_val:
                                            if not isinstance(it, dict):
                                                fixed_items_ls.append(it)
                                                continue
                                            it2 = dict(it)
                                            if model_eff_ls == "veed/fabric-1.0" or is_image_asset_ls:
                                                it2.pop("video_uri", None)
                                                it2["image_uri"] = asset_uri_ls
                                            elif is_video_asset_ls:
                                                it2.pop("image_uri", None)
                                                it2["video_uri"] = asset_uri_ls
                                            fixed_items_ls.append(it2)
                                        args_i["items"] = fixed_items_ls
                                except Exception:
                                    pass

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
                        # Prefer full registry name for generator tools (image.gen.*, video.gen.*, voice.gen.*)
                        # so MCP tools are addressed by their canonical FastMCP name instead of short aliases
                        # like 'gen.text_to_speech' which are not registered.
                        if isinstance(full_tool_name, str) and (
                            full_tool_name.startswith("image.gen.") or full_tool_name.startswith("video.gen.") or full_tool_name.startswith("voice.gen.")
                        ):
                            call_name = full_tool_name
                        else:
                            call_name = tool_name

                        # Pre-flight credit check for video.gen.* tools so we fail fast
                        # when the user does not have enough credits for the requested
                        # duration. This mirrors the direct video_gen API behavior.
                        if isinstance(full_tool_name, str) and full_tool_name.startswith("video.gen.") and not _is_public_tool_session(run_ctx.get("workflow_id")):
                            try:
                                credits_needed = _estimate_video_credits_for_args(
                                    args_i if isinstance(args_i, dict) else {}
                                )
                            except Exception:
                                credits_needed = 0
                            # Auto-captioning is priced at 1 credit/second instead of the
                            # base 8 credits/second rate, so scale down the requirement.
                            if credits_needed and full_tool_name == "video.gen.auto_caption_batch":
                                try:
                                    rate = _get_video_credits_per_second(args_i if isinstance(args_i, dict) else {})
                                    credits_needed = int(
                                        math.ceil(float(credits_needed) / float(rate or 8))
                                    )
                                except Exception:
                                    credits_needed = 0
                            if credits_needed:
                                try:
                                    available = credit_iface.get_credits(owner_id)
                                except Exception:
                                    available = None
                                if isinstance(available, int) and available < credits_needed:
                                    msg = f"Insufficient credits. Need {credits_needed}, have {available}. Upgrade to continue."
                                    err_art = {
                                        "type": "ui/error",
                                        "uri": "",
                                        "metadata": {
                                            "message": msg,
                                            "tool": str(call_name),
                                            "node_id": node.id,
                                            "run_id": run_id,
                                            "step_id": run_ctx.get("step_id") if isinstance(run_ctx, dict) else None,
                                            "credits_needed": credits_needed,
                                            "credits_available": available,
                                        },
                                    }
                                    collected.append(err_art)
                                    if on_event:
                                        try:
                                            on_event({
                                                "type": "plan_node_error",
                                                "node_id": node.id,
                                                "run_id": run_id,
                                                "message": msg,
                                            })
                                        except Exception:
                                            pass
                                    # Skip tool execution for this item when credits are insufficient.
                                    continue

                        try:
                            # Determine effective provider/model so we can both bill
                            # correctly and attempt AtlasCloud fallback when a
                            # Replicate model is temporarily unavailable.
                            provider_id_eff = None
                            model_id_eff = None
                            try:
                                if isinstance(args_i, dict):
                                    provider_id_eff = args_i.get("provider_id")
                                    model_id_eff = args_i.get("model_id")
                            except Exception:
                                provider_id_eff = None
                                model_id_eff = None

                            # Primary provider call with best-effort auto-fallback to
                            # AtlasCloud when Replicate returns a transient 5xx and we
                            # know a mapped equivalent model.
                            try:
                                if (
                                    FORCE_ATLASCLOUD_FALLBACK
                                    and isinstance(call_name, str)
                                    and (
                                        call_name.startswith("image.gen.")
                                        or call_name.startswith("video.gen.")
                                    )
                                ):
                                    prov_forced = str(provider_id_eff or "replicate").strip().lower()
                                    if prov_forced == "replicate":
                                        raise RuntimeError(
                                            "ReplicateError: status: 503 (forced for testing AtlasCloud fallback)"
                                        )

                                res = call_tool(call_name, args_i if isinstance(args_i, dict) else {})
                            except Exception as primary_err:
                                raw_primary = str(primary_err) if primary_err is not None else ""
                                lm_primary = raw_primary.lower()
                                did_fallback = False
                                try:
                                    if isinstance(call_name, str) and call_name.startswith("image.gen."):
                                        if "replicateerror" in lm_primary and (
                                            "status: 503" in lm_primary
                                            or "503 service unavailable" in lm_primary
                                            or "service unavailable" in lm_primary
                                        ):
                                            prov = (
                                                str(provider_id_eff or "replicate").strip().lower()
                                                if provider_id_eff
                                                else "replicate"
                                            )
                                            backup = None
                                            try:
                                                if isinstance(model_id_eff, str) and model_id_eff:
                                                    backup = get_atlascloud_equivalent(prov, model_id_eff, call_name)
                                            except Exception:
                                                backup = None
                                            if backup is not None and isinstance(args_i, dict):
                                                backup_provider, backup_model = backup
                                                args_fallback = dict(args_i)
                                                args_fallback["provider_id"] = backup_provider
                                                args_fallback["model_id"] = backup_model
                                                provider_id_eff = backup_provider
                                                model_id_eff = backup_model
                                                logger.warning(
                                                    "[Materializer] Auto-fallback scatter tool=%s run_id=%s node_id=%s from provider=%s model=%s to provider=%s model=%s",
                                                    call_name,
                                                    run_id,
                                                    node.id,
                                                    prov,
                                                    model_id_eff,
                                                    backup_provider,
                                                    backup_model,
                                                )
                                                try:
                                                    res = call_tool(call_name, args_fallback)
                                                    did_fallback = True
                                                    info_art = {
                                                        "type": "ui/info",
                                                        "uri": "",
                                                        "metadata": {
                                                            "message": "The Replicate provider was unavailable (503). This step was automatically run on our backup AtlasCloud provider so your generation can continue.",
                                                            "tool": str(call_name),
                                                            "node_id": node.id,
                                                            "run_id": run_id,
                                                            "kind": "provider_fallback",
                                                            "fallback_from_provider": prov,
                                                            "fallback_to_provider": backup_provider,
                                                            "fallback_to_model": backup_model,
                                                        },
                                                    }
                                                    artifacts_total.append(info_art)
                                                except Exception as fb_err:
                                                    logger.error(
                                                        "[Materializer] AtlasCloud fallback failed (scatter) for tool=%s run_id=%s node_id=%s provider=%s model=%s: %s",
                                                        call_name,
                                                        run_id,
                                                        node.id,
                                                        backup_provider,
                                                        backup_model,
                                                        fb_err,
                                                    )
                                                    primary_err = fb_err
                                    elif isinstance(call_name, str) and call_name in {
                                        "video.gen.text_to_video_batch",
                                        "video.gen.image_to_video_batch",
                                        "video.gen.image_to_video_sequential",
                                    }:
                                        if "replicateerror" in lm_primary and (
                                            "status: 503" in lm_primary
                                            or "503 service unavailable" in lm_primary
                                            or "service unavailable" in lm_primary
                                        ):
                                            prov = (
                                                str(provider_id_eff or "replicate").strip().lower()
                                                if provider_id_eff
                                                else "replicate"
                                            )
                                            # Try explicit mapping first
                                            mapped = None
                                            try:
                                                if isinstance(model_id_eff, str) and model_id_eff:
                                                    mapped = get_atlascloud_equivalent(prov, model_id_eff)
                                            except Exception:
                                            # fall back below
                                                mapped = None
                                            if mapped is not None:
                                                backup_provider, backup_model = mapped
                                            else:
                                                backup_provider, backup_model = "atlascloud", "alibaba/wan-2.6"
                                    
                                            if isinstance(args_i, dict):
                                                args_fallback = dict(args_i)
                                                args_fallback["provider_id"] = backup_provider
                                                args_fallback["model_id"] = backup_model
                                            else:
                                                args_fallback = args_i
                                    
                                            provider_id_eff = backup_provider
                                            model_id_eff = backup_model
                                            logger.warning(
                                                "[Materializer] Auto-fallback video (scatter) tool=%s run_id=%s node_id=%s from provider=%s model=%s to provider=%s model=%s",
                                                call_name,
                                                run_id,
                                                node.id,
                                                prov,
                                                model_id_eff,
                                                backup_provider,
                                                backup_model,
                                            )
                                            try:
                                                res = call_tool(call_name, args_fallback)
                                                did_fallback = True
                                                info_art = {
                                                    "type": "ui/info",
                                                    "uri": "",
                                                    "metadata": {
                                                        "message": "The Replicate provider was unavailable (503). This step was automatically run on our backup AtlasCloud provider so your generation can continue.",
                                                        "tool": str(call_name),
                                                        "node_id": node.id,
                                                        "run_id": run_id,
                                                        "kind": "provider_fallback",
                                                        "fallback_from_provider": prov,
                                                        "fallback_to_provider": backup_provider,
                                                        "fallback_to_model": backup_model,
                                                    },
                                                }
                                                artifacts_total.append(info_art)
                                            except Exception as fb_err:
                                                logger.error(
                                                    "[Materializer] AtlasCloud video fallback failed (scatter) for tool=%s run_id=%s node_id=%s provider=%s model=%s: %s",
                                                    call_name,
                                                    run_id,
                                                    node.id,
                                                    backup_provider,
                                                    backup_model,
                                                    fb_err,
                                                )
                                                primary_err = fb_err
                                except Exception:
                                    # If anything goes wrong in the fallback path, fall
                                    # back to the original exception handling below.
                                    pass
                                if not did_fallback:
                                    raise primary_err

                            if isinstance(res, dict):
                                arts_all = res.get("artifacts", []) if isinstance(res.get("artifacts"), list) else []
                                arts = [
                                    a for a in arts_all
                                    if isinstance(a, dict) and a.get("type") != "ui/error"
                                ]
                                error_arts = [
                                    a for a in arts_all
                                    if isinstance(a, dict) and a.get("type") == "ui/error"
                                ]
                                if res.get("success") is False and not arts:
                                    err_raw = res.get("error") or res.get("message") or "Tool execution failed"
                                    raise RuntimeError(str(err_raw))
                            else:
                                arts = []
                                error_arts = []
                            # Check for missing artifacts with error
                            if isinstance(res, dict) and not (res.get("artifacts") if isinstance(res.get("artifacts"), list) else []):
                                err_raw = res.get("error") or res.get("text")
                                if isinstance(err_raw, str) and err_raw.strip():
                                    raise RuntimeError(str(err_raw))
                            # For video.gen.* tools, charge credits based on requested
                            # video duration (summing across items). Most tools use the
                            # default rate (currently 8 credits/sec); auto captioning is
                            # cheaper at 1 credit/sec.
                            _is_public_scatter = _is_public_tool_session(run_ctx.get("workflow_id"))
                            if isinstance(full_tool_name, str) and full_tool_name.startswith("video.gen.") and not _is_public_scatter:
                                try:
                                    base_args = args_i if isinstance(args_i, dict) else {}
                                    credits_video = _estimate_video_credits_for_args(base_args)
                                except Exception:
                                    credits_video = 0
                                if credits_video:
                                    if full_tool_name == "video.gen.auto_caption_batch":
                                        try:
                                            rate = _get_video_credits_per_second(base_args)
                                            credits_video = int(
                                                math.ceil(float(credits_video) / float(rate or 8))
                                            )
                                        except Exception:
                                            credits_video = 0
                                    if credits_video > 0:
                                        credit_iface.consume_credits(owner_id, credits_video)
                            # For voice.gen.text_to_speech, charge based on character count
                            # (1 app credit = 1000 ElevenLabs chars + margin)
                            elif isinstance(full_tool_name, str) and full_tool_name == "voice.gen.text_to_speech" and not _is_public_scatter:
                                try:
                                    credits_tts = _estimate_tts_credits_for_args(args_i if isinstance(args_i, dict) else {})
                                except Exception:
                                    credits_tts = 1  # minimum fallback
                                if credits_tts:
                                    credit_iface.consume_credits(owner_id, credits_tts)
                                    logger.info("[Materializer] TTS credits consumed: %d for node %s", credits_tts, node.id)
                            else:
                                if not _is_public_scatter:
                                    pc, pa = _adjust_credits_for_model(per_call, per_art, model_id_eff)
                                    tot = pc + pa * len(arts)
                                    if tot:
                                        credit_iface.consume_credits(owner_id, tot)
                            # Annotate media_id and t2i_prompt_index on artifacts
                            try:
                                items_used = args_i.get("items")
                                for idx, a in enumerate(arts):
                                    if isinstance(a, dict):
                                        md = a.get("metadata") or {}
                                        if not isinstance(md, dict):
                                            md = {}
                                        md.setdefault("media_id", str(iter_ctx.get("media_id")))
                                        
                                        # Inject t2i_prompt_index from the corresponding item if available
                                        if isinstance(items_used, list) and idx < len(items_used):
                                            item_src = items_used[idx]
                                            if isinstance(item_src, dict) and "t2i_prompt_index" in item_src:
                                                md["t2i_prompt_index"] = item_src["t2i_prompt_index"]
                                        
                                        a["metadata"] = md
                            except Exception:
                                pass
                            collected.extend(arts)
                            # Stream each successful artifact to frontend via SSE
                            if on_event:
                                _tool_name_norm = _normalize_tool_name(full_tool_name if isinstance(full_tool_name, str) else str(call_name))
                                _worker_streams_artifacts = _tool_name_norm in {"text_to_image_batch", "text_to_image_sequential", "image_to_video_sequential"}
                                if not _worker_streams_artifacts:
                                    _step_id_ctx = run_ctx.get("step_id") if isinstance(run_ctx, dict) else None
                                    for _stream_art in arts:
                                        if isinstance(_stream_art, dict) and _stream_art.get("type") != "ui/error":
                                            try:
                                                on_event({
                                                    "type": "artifact_ready",
                                                    "run_id": run_id,
                                                    "node_id": node.id,
                                                    "step_id": _step_id_ctx,
                                                    "artifact": _stream_art,
                                                })
                                            except Exception:
                                                pass
                        except Exception as e:
                            raw_msg = str(e) if e is not None else ""
                            msg = _rewrite_image_generation_error_message(
                                raw_msg,
                                provider_id_eff=provider_id_eff,
                                model_id_eff=model_id_eff,
                                call_name=call_name,
                            )
                            err_art = {
                                "type": "ui/error",
                                "uri": "",
                                "metadata": {
                                    "message": msg,
                                    "tool": str(call_name),
                                    "node_id": node.id,
                                    "run_id": run_id,
                                    "media_id": str(iter_ctx.get("media_id")),
                                    "provider_error": raw_msg,
                                },
                            }
                            collected.append(err_art)
                    node_outputs[node.id] = collected
                    artifacts_total.extend(collected)
                    iter_ctxs_by_node[node.id] = parent_iters
                    if on_event:
                        on_event({"type": "plan_node_done", "node_id": node.id, "run_id": run_id, "produced": len(collected)})
            else:
                # Single execution (no scatter)
                # Skip cutout tool nodes if optimized cutout batch already ran
                is_cutout_tool_ns = False
                if isinstance(full_tool_name, str) and "apply_cutouts_with_masks" in full_tool_name:
                    is_cutout_tool_ns = True
                elif isinstance(tool_name, str) and "apply_cutouts_with_masks" in tool_name:
                    is_cutout_tool_ns = True
                if is_cutout_tool_ns and optimized_cutout_state["ran"]:
                    print("[Materializer] SKIP_CUTOUT_NS: node=%s optimized_cutout_state['ran']=True, already handled by optimized path", node.id)
                    continue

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
                    # For text-to-image tools (including batch/sequential variants),
                    # normalize arguments and strip unresolved ${iter.*}/${asset.*}
                    # init image placeholders before resolving generic step-bound
                    # params. This ensures that pure text-to-image models like
                    # prunaai/z-image-turbo never receive an init_image_uri when
                    # there are no input media items (dataset_assets is empty and
                    # we fall back to the non-scatter single-execution path).
                    args_base = _postprocess_t2i_args(args_base, full_tool_name)

                    # Resolve generic step-bound params (provider_id/model_id/prompt)
                    # before attaching run-scoped context.
                    args_base = _resolve_step_bound_params(args_base)
                    args_base.update({
                        "owner_id": owner_id,
                        "workflow_id": run_ctx.get("workflow_id"),
                        "step_id": run_ctx.get("step_id"),
                        "run_id": run_id,
                    })
                    # Do not pass masks to image models (inpaint)
                    if isinstance(tool_name, str) and tool_name.endswith("inpaint_batch"):
                        try:
                            # Keep mask_uris intact so compatible models can use them
                            pass
                        except Exception:
                            pass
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
                # Prefer full registry name for generator tools (image.gen.*, video.gen.) so MCP
                # invokes the FastMCP dynamic tools by their canonical names instead of short
                # aliases like 'gen.text_to_video_batch' which are not registered.
                if isinstance(full_tool_name, str) and (
                    full_tool_name.startswith("image.gen.") or full_tool_name.startswith("video.gen.")
                ):
                    call_name = full_tool_name
                else:
                    call_name = tool_name

                # Pre-flight credit check for video.gen.* tools in non-scatter mode,
                # using the same duration-based estimate as the post-call billing.
                if isinstance(full_tool_name, str) and full_tool_name.startswith("video.gen.") and not _is_public_tool_session(run_ctx.get("workflow_id")):
                    try:
                        credits_needed = _estimate_video_credits_for_args(
                            args_base if isinstance(args_base, dict) else {}
                        )
                    except Exception:
                        credits_needed = 0
                    # Auto-captioning is priced at 1 credit/second instead of the
                    # base 8 credits/second rate, so scale down the requirement.
                    if credits_needed and full_tool_name == "video.gen.auto_caption_batch":
                        try:
                            rate = _get_video_credits_per_second(args_base if isinstance(args_base, dict) else {})
                            credits_needed = int(
                                math.ceil(float(credits_needed) / float(rate or 8))
                            )
                        except Exception:
                            credits_needed = 0
                    if credits_needed:
                        try:
                            available = credit_iface.get_credits(owner_id)
                        except Exception:
                            available = None
                        if isinstance(available, int) and available < credits_needed:
                            msg = f"Insufficient credits. Need {credits_needed}, have {available}. Upgrade to continue."
                            err_art = {
                                "type": "ui/error",
                                "uri": "",
                                "metadata": {
                                    "message": msg,
                                    "tool": str(call_name),
                                    "node_id": node.id,
                                    "run_id": run_id,
                                    "step_id": run_ctx.get("step_id") if isinstance(run_ctx, dict) else None,
                                    "credits_needed": credits_needed,
                                    "credits_available": available,
                                },
                            }
                            node_outputs[node.id] = [err_art]
                            artifacts_total.append(err_art)
                            if on_event:
                                try:
                                    on_event({
                                        "type": "plan_node_error",
                                        "node_id": node.id,
                                        "run_id": run_id,
                                        "message": msg,
                                    })
                                except Exception:
                                    pass
                            # Skip tool execution for this node when credits are insufficient.
                            continue

                try:
                    provider_id_eff = None
                    model_id_eff = None
                    try:
                        if isinstance(args_base, dict):
                            provider_id_eff = args_base.get("provider_id")
                            model_id_eff = args_base.get("model_id")
                    except Exception:
                        provider_id_eff = None
                        model_id_eff = None

                    # Primary provider call with best-effort auto-fallback to AtlasCloud
                    # when Replicate returns a transient 5xx and we know a mapped
                    # equivalent model.
                    try:
                        if (
                            FORCE_ATLASCLOUD_FALLBACK
                            and isinstance(call_name, str)
                            and (
                                call_name.startswith("image.gen.")
                                or call_name.startswith("video.gen.")
                            )
                        ):
                            prov_forced = str(provider_id_eff or "replicate").strip().lower()
                            if prov_forced == "replicate":
                                raise RuntimeError(
                                    "ReplicateError: status: 503 (forced for testing AtlasCloud fallback)"
                                )

                        res = call_tool(call_name, args_base if isinstance(args_base, dict) else {})
                    except Exception as primary_err:
                        raw_primary = str(primary_err) if primary_err is not None else ""
                        lm_primary = raw_primary.lower()
                        did_fallback = False
                        try:
                            if isinstance(call_name, str) and call_name.startswith("image.gen."):
                                if "replicateerror" in lm_primary and (
                                    "status: 503" in lm_primary
                                    or "503 service unavailable" in lm_primary
                                    or "service unavailable" in lm_primary
                                ):
                                    prov = str(provider_id_eff or "replicate").strip().lower() if provider_id_eff else "replicate"
                                    backup = None
                                    try:
                                        if isinstance(model_id_eff, str) and model_id_eff:
                                            backup = get_atlascloud_equivalent(prov, model_id_eff, call_name)
                                    except Exception:
                                        backup = None
                                    if backup is not None and isinstance(args_base, dict):
                                        backup_provider, backup_model = backup
                                        args_fallback = dict(args_base)
                                        args_fallback["provider_id"] = backup_provider
                                        args_fallback["model_id"] = backup_model
                                        provider_id_eff = backup_provider
                                        model_id_eff = backup_model
                                        logger.warning(
                                            "[Materializer] Auto-fallback tool=%s run_id=%s node_id=%s from provider=%s model=%s to provider=%s model=%s",
                                            call_name,
                                            run_id,
                                            node.id,
                                            prov,
                                            model_id_eff,
                                            backup_provider,
                                            backup_model,
                                        )
                                        try:
                                            res = call_tool(call_name, args_fallback)
                                            did_fallback = True
                                            info_art = {
                                                "type": "ui/info",
                                                "uri": "",
                                                "metadata": {
                                                    "message": "The Replicate provider was unavailable (503). This step was automatically run on our backup AtlasCloud provider so your generation can continue.",
                                                    "tool": str(call_name),
                                                    "node_id": node.id,
                                                    "run_id": run_id,
                                                    "kind": "provider_fallback",
                                                    "fallback_from_provider": prov,
                                                    "fallback_to_provider": backup_provider,
                                                    "fallback_to_model": backup_model,
                                                },
                                            }
                                            artifacts_total.append(info_art)
                                        except Exception as fb_err:
                                            logger.error(
                                                "[Materializer] AtlasCloud fallback failed for tool=%s run_id=%s node_id=%s provider=%s model=%s: %s",
                                                call_name,
                                                run_id,
                                                node.id,
                                                backup_provider,
                                                backup_model,
                                                fb_err,
                                            )
                                            primary_err = fb_err
                            elif isinstance(call_name, str) and call_name in {
                                "video.gen.text_to_video_batch",
                                "video.gen.image_to_video_batch",
                                "video.gen.image_to_video_sequential",
                            }:
                                if "replicateerror" in lm_primary and (
                                    "status: 503" in lm_primary
                                    or "503 service unavailable" in lm_primary
                                    or "service unavailable" in lm_primary
                                ):
                                    prov = (
                                        str(provider_id_eff or "replicate").strip().lower()
                                        if provider_id_eff
                                        else "replicate"
                                    )
                                    mapped = None
                                    try:
                                        if isinstance(model_id_eff, str) and model_id_eff:
                                            mapped = get_atlascloud_equivalent(prov, model_id_eff)
                                    except Exception:
                                        mapped = None
                                    if mapped is not None:
                                        backup_provider, backup_model = mapped
                                    else:
                                        backup_provider, backup_model = "atlascloud", "alibaba/wan-2.6"

                                    if isinstance(args_base, dict):
                                        args_fallback = dict(args_base)
                                        args_fallback["provider_id"] = backup_provider
                                        args_fallback["model_id"] = backup_model
                                    else:
                                        args_fallback = args_base

                                    provider_id_eff = backup_provider
                                    model_id_eff = backup_model
                                    logger.warning(
                                        "[Materializer] Auto-fallback video tool=%s run_id=%s node_id=%s from provider=%s model=%s to provider=%s model=%s",
                                        call_name,
                                        run_id,
                                        node.id,
                                        prov,
                                        model_id_eff,
                                        backup_provider,
                                        backup_model,
                                    )
                                    try:
                                        res = call_tool(call_name, args_fallback)
                                        did_fallback = True
                                        info_art = {
                                            "type": "ui/info",
                                            "uri": "",
                                            "metadata": {
                                                "message": "The Replicate provider was unavailable (503). This step was automatically run on our backup AtlasCloud provider so your generation can continue.",
                                                "tool": str(call_name),
                                                "node_id": node.id,
                                                "run_id": run_id,
                                                "kind": "provider_fallback",
                                                "fallback_from_provider": prov,
                                                "fallback_to_provider": backup_provider,
                                                "fallback_to_model": backup_model,
                                            },
                                        }
                                        artifacts_total.append(info_art)
                                    except Exception as fb_err:
                                        logger.error(
                                            "[Materializer] AtlasCloud video fallback failed for tool=%s run_id=%s node_id=%s provider=%s model=%s: %s",
                                            call_name,
                                            run_id,
                                            node.id,
                                            backup_provider,
                                            backup_model,
                                            fb_err,
                                        )
                                        primary_err = fb_err
                        except Exception:
                            # If anything goes wrong in the fallback path, fall back
                            # to the original exception handling below.
                            pass
                        if not did_fallback:
                            raise primary_err

                    if isinstance(res, dict):
                        arts_all = res.get("artifacts", []) if isinstance(res.get("artifacts"), list) else []
                        arts = [
                            a for a in arts_all
                            if isinstance(a, dict) and a.get("type") != "ui/error"
                        ]
                        error_arts = [
                            a for a in arts_all
                            if isinstance(a, dict) and a.get("type") == "ui/error"
                        ]
                        if res.get("success") is False and not arts:
                            err_raw = res.get("error") or res.get("message") or "Tool execution failed"
                            raise RuntimeError(str(err_raw))
                    else:
                        arts = []
                        error_arts = []
                    # Check for missing artifacts with error
                    if isinstance(res, dict) and not (res.get("artifacts") if isinstance(res.get("artifacts"), list) else []):
                        err_raw = res.get("error") or res.get("text")
                        if isinstance(err_raw, str) and err_raw.strip():
                            raise RuntimeError(str(err_raw))
                    # For video.gen.* tools, charge 8 credits per second of requested
                    # video duration using advanced options/defaults, rather than the
                    # generic per-call/per-artifact pricing. Auto captioning is cheaper
                    # at 1 credit/sec, so we override the effective credits when
                    # full_tool_name == "video.gen.auto_caption_batch".
                    _is_public_single = _is_public_tool_session(run_ctx.get("workflow_id"))
                    if isinstance(full_tool_name, str) and full_tool_name.startswith("video.gen.") and not _is_public_single:
                        try:
                            credits_video = _estimate_video_credits_for_args(
                                args_base if isinstance(args_base, dict) else {}
                            )
                        except Exception:
                            credits_video = 0
                        if credits_video:
                            if full_tool_name == "video.gen.auto_caption_batch":
                                try:
                                    rate = _get_video_credits_per_second(args_base if isinstance(args_base, dict) else {})
                                    credits_video = int(
                                        math.ceil(float(credits_video) / float(rate or 8))
                                    )
                                except Exception:
                                    credits_video = 0
                            if credits_video:
                                credit_iface.consume_credits(owner_id, credits_video)
                    # For voice.gen.text_to_speech, charge based on character count
                    # (1 app credit = 1000 ElevenLabs chars + margin)
                    elif isinstance(full_tool_name, str) and full_tool_name == "voice.gen.text_to_speech" and not _is_public_single:
                        try:
                            credits_tts = _estimate_tts_credits_for_args(
                                args_base if isinstance(args_base, dict) else {}
                            )
                        except Exception:
                            credits_tts = 1  # minimum fallback
                        if credits_tts:
                            credit_iface.consume_credits(owner_id, credits_tts)
                            logger.info("[Materializer] TTS credits consumed (single): %d for node %s", credits_tts, node.id)
                    else:
                        if not _is_public_single:
                            pc, pa = _adjust_credits_for_model(per_call, per_art, model_id_eff)
                            total = pc + pa * len(arts)
                            if total:
                                credit_iface.consume_credits(owner_id, total)

                    # Annotate media_id and t2i_prompt_index on artifacts (single execution)
                    try:
                        items_used = args_base.get("items", []) if isinstance(args_base, dict) else []
                        for idx, a in enumerate(arts):
                            if isinstance(a, dict):
                                md = a.get("metadata") or {}
                                if not isinstance(md, dict):
                                    md = {}
                                # In single execution, there's no iteration context media_id to attach,
                                # but we can still attach prompt index.

                                # Inject t2i_prompt_index from the corresponding item if available
                                if isinstance(items_used, list) and idx < len(items_used):
                                    item_src = items_used[idx]
                                    if isinstance(item_src, dict) and "t2i_prompt_index" in item_src:
                                        md["t2i_prompt_index"] = item_src["t2i_prompt_index"]

                                a["metadata"] = md
                    except Exception:
                        pass

                    node_outputs[node.id] = arts
                    artifacts_total.extend(arts)
                    # Stream artifacts for single-execution nodes
                    if on_event:
                        _tool_name_norm_s = _normalize_tool_name(full_tool_name if isinstance(full_tool_name, str) else str(call_name))
                        _worker_streams_artifacts_s = _tool_name_norm_s in {"text_to_image_batch", "text_to_image_sequential", "image_to_video_sequential"}
                        if not _worker_streams_artifacts_s:
                            _step_id_ctx_s = run_ctx.get("step_id") if isinstance(run_ctx, dict) else None
                            for _stream_art_s in arts:
                                if isinstance(_stream_art_s, dict) and _stream_art_s.get("type") != "ui/error":
                                    try:
                                        on_event({
                                            "type": "artifact_ready",
                                            "run_id": run_id,
                                            "node_id": node.id,
                                            "step_id": _step_id_ctx_s,
                                            "artifact": _stream_art_s,
                                        })
                                    except Exception:
                                        pass
                        on_event({"type": "plan_node_done", "node_id": node.id, "run_id": run_id, "produced": len(arts)})
                except Exception as e:
                    raw_msg = str(e) if e is not None else ""
                    msg = raw_msg.strip() or "Tool execution failed. Please try again with different settings."
                    try:
                        if isinstance(call_name, str) and call_name.startswith("image.gen."):
                            lm = raw_msg.lower()
                            # Replicate 503 / Service Unavailable  model temporarily down.
                            if "replicateerror" in lm and ("status: 503" in lm or "503 service unavailable" in lm or "service unavailable" in lm):
                                prov = str(provider_id_eff or "replicate").strip().lower() if provider_id_eff else "replicate"
                                backup = None
                                try:
                                    if isinstance(model_id_eff, str) and model_id_eff:
                                        backup = get_atlascloud_equivalent(prov, model_id_eff, call_name)
                                except Exception:
                                    backup = None
                                if backup is None:
                                    msg = (
                                        "The selected image generation model is temporarily unavailable from the provider, "
                                        "and the same model is not available on our backup provider. "
                                        "Please choose a different model and try again."
                                    )
                                else:
                                    msg = (
                                        "The selected image generation model is temporarily unavailable from the current provider. "
                                        "You can switch to the AtlasCloud provider for an equivalent model, or choose a different "
                                        "model and try again later."
                                    )
                            elif "flagged as sensitive" in lm or "(e005" in lm:
                                msg = "The image provider flagged this request as sensitive and could not generate an image. Please try different images or adjust your prompt."
                    except Exception:
                        pass
                    err_art = {
                        "type": "ui/error",
                        "uri": "",
                        "metadata": {
                            "message": msg,
                            "tool": str(call_name),
                            "node_id": node.id,
                            "run_id": run_id,
                            "provider_error": raw_msg,
                        },
                    }
                    node_outputs[node.id] = [err_art]
                    artifacts_total.append(err_art)
                    if on_event:
                        on_event({"type": "plan_node_done", "node_id": node.id, "run_id": run_id, "produced": 0, "error": msg})

    # Merge optimized path artifacts with topological execution artifacts
    artifacts_total.extend(artifacts)
    
    if on_event:
        on_event({"type": "plan_complete", "run_id": run_id, "count": len(artifacts_total)})
    return artifacts_total
