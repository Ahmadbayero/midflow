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


# Helpers for resolving inpaint params from plan placeholders or run_ctx
def _extract_step_param(expr: Any) -> Optional[tuple[str, str]]:
    """Parse expressions like "${steps[step_id].param}" and return (step_id, param).

    Returns None if the expression doesn't match the pattern or is not a string.
    """
    try:
        if not isinstance(expr, str):
            return None
        s = expr.strip()
        if not (s.startswith("${") and s.endswith("}")):
            return None
        inner = s[2:-1]
        # Expected pattern: steps[<id>].<key>
        if not inner.startswith("steps["):
            return None
        # Extract inside brackets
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


def _resolve_txt2img_params(
    node: Optional[ToolNode], run_ctx: Dict[str, Any]
) -> tuple[str, str, List[str], Dict[str, Any], Optional[str]]:
    """Resolve provider_id, model_id, prompts(list), options, and associated ui_step_id.

    Prompts resolution rules:
    - Prefer node.params.prompts when a list.
    - If a string or a ${steps[...].prompts} placeholder, look up the step input value and split by newlines.
    - If no prompts found, fall back to run.intent.
    - If num_images is present (via ${steps[...].num_images}) and > len(prompts), duplicate the last prompt to match.
    """
    params = (getattr(node, "params", None) or {}) if node is not None else {}
    md = getattr(node, "metadata", {}) or {}
    ui_sid = md.get("ui_step_id") if isinstance(md, dict) else None

    def _split_prompts(s: str) -> List[str]:
        # Split on newlines; trim empties
        try:
            raw = (s or "").replace("\r", "\n")
            lines = [p.strip() for p in raw.split("\n")]
            return [p for p in lines if p]
        except Exception:
            return [s] if s else []

    prov_raw = _resolve_param_value(params.get("provider_id"), run_ctx)
    model_raw = _resolve_param_value(params.get("model_id"), run_ctx)
    prompts_raw = params.get("prompts") or params.get("prompt")
    options_raw = _resolve_param_value(params.get("options"), run_ctx)

    # Resolve prompts from step-scoped placeholder if needed
    prompts_list: List[str] = []
    if isinstance(prompts_raw, list):
        prompts_list = [str(x) for x in prompts_raw if isinstance(x, (str, int, float))]
    elif isinstance(prompts_raw, str):
        p_ref = _extract_step_param(prompts_raw)
        if p_ref:
            v = _lookup_step_input(run_ctx, p_ref[0], p_ref[1])
            if isinstance(v, str):
                prompts_list = _split_prompts(v)
            elif isinstance(v, list):
                prompts_list = [str(x) for x in v if isinstance(x, (str, int, float))]
        else:
            prompts_list = _split_prompts(prompts_raw)
    else:
        # Try to pull prompts from the Generate step inputs
        if isinstance(ui_sid, str):
            v = _lookup_step_input(run_ctx, ui_sid, "prompts")
            if isinstance(v, str):
                prompts_list = _split_prompts(v)
            elif isinstance(v, list):
                prompts_list = [str(x) for x in v if isinstance(x, (str, int, float))]
            if not prompts_list:
                v2 = _lookup_step_input(run_ctx, ui_sid, "prompt")
                if isinstance(v2, str):
                    prompts_list = _split_prompts(v2)
                elif isinstance(v2, list):
                    prompts_list = [str(x) for x in v2 if isinstance(x, (str, int, float))]

    # Fallback to intent when empty
    if not prompts_list:
        intent = run_ctx.get("intent")
        if isinstance(intent, str) and intent.strip():
            prompts_list = [intent.strip()]

    # Determine num_images (optional)
    num_images_val = None
    try:
        if isinstance(ui_sid, str):
            nv = _lookup_step_input(run_ctx, ui_sid, "num_images")
            if isinstance(nv, (int, float)):
                num_images_val = int(nv)
            elif isinstance(nv, str) and nv.strip().isdigit():
                num_images_val = int(nv.strip())
    except Exception:
        num_images_val = None

    if isinstance(num_images_val, int) and num_images_val > 0 and len(prompts_list) < num_images_val:
        base = prompts_list[-1] if prompts_list else (run_ctx.get("intent") or "")
        prompts_list = (prompts_list or [str(base)])
        while len(prompts_list) < num_images_val:
            prompts_list.append(str(base))

    prov_eff = str(prov_raw).strip().lower() if isinstance(prov_raw, str) else ""
    if not prov_eff or prov_eff.startswith("${"):
        prov_eff = "replicate"
    model_eff = str(model_raw).strip() if isinstance(model_raw, str) else ""
    if not model_eff or model_eff.startswith("${"):
        model_eff = "bytedance/seedream-4"
    opts_eff = options_raw if isinstance(options_raw, dict) else {}
    return prov_eff, model_eff, prompts_list, opts_eff, (ui_sid if isinstance(ui_sid, str) else None)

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

    def _invert_mask_uri(u: str) -> str:
        try:
            s = str(u)
            if not s:
                return s
            if s.startswith("http://") or s.startswith("https://"):
                return s
            static_root = os.getenv("STATIC_ROOT", "/static")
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
                res_ip = call_tool(
                    "image.gen.inpaint_batch",
                    {
                        "provider_id": str(prov),
                        "model_id": str(model),
                        "prompt": eff_prompt,
                        "options": options_val if isinstance(options_val, dict) else {},
                        "items": payload_items,
                        "owner_id": owner_id,
                        "workflow_id": run_ctx.get("workflow_id"),
                        "step_id": run_ctx.get("step_id"),
                        "run_id": run_id,
                    },
                )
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
        except Exception:
            # Do not fail the entire run if inpaint step encounters issues
            logger.exception("[Materializer] inpaint step failed; continuing without it")

    # Text-to-Image generation (batch and sequential)
    for tnode in text2img_nodes:
        try:
            prov, model, prompts_list, options_val, ui_sid = _resolve_txt2img_params(tnode, run_ctx)
            if not prompts_list:
                continue
            # Build output URIs (static) per prompt
            base_dir = f"static://processed/{run_id}/" + (ui_sid or "txt2img")
            output_uris = [f"{base_dir}/gen_{i+1}.png" for i in range(len(prompts_list))]
            # Event: node start
            if on_event:
                on_event({
                    "type": "plan_node_start",
                    "node_id": tnode.id,
                    "run_id": run_id,
                    "count": len(prompts_list),
                })
            tool_name = str(getattr(tnode, "tool", ""))
            payload = {
                "provider_id": str(prov),
                "model_id": str(model),
                "prompts": prompts_list,
                "options": options_val if isinstance(options_val, dict) else {},
                "output_uris": output_uris,
                "owner_id": owner_id,
                "workflow_id": run_ctx.get("workflow_id"),
                "step_id": run_ctx.get("step_id"),
                "run_id": run_id,
            }
            res_txt = call_tool(tool_name, payload)
            arts_txt = res_txt.get("artifacts", []) if isinstance(res_txt, dict) else []
            # Consume credits AFTER success: 2 per artifact
            try:
                n_txt = len(arts_txt)
                if n_txt:
                    credit_iface.consume_credits(owner_id, 2 * n_txt)
                    logger.info("[Materializer] %s produced artifacts=%d credits_consumed=%d", tool_name, n_txt, 2 * n_txt)
            except Exception:
                pass
            artifacts.extend(arts_txt)
            try:
                node_outputs[tnode.id] = arts_txt
            except Exception:
                pass
            if on_event:
                on_event({
                    "type": "plan_node_done",
                    "node_id": tnode.id,
                    "run_id": run_id,
                    "produced": len(arts_txt),
                })
        except Exception:
            logger.exception("[Materializer] text-to-image node failed; continuing without it")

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
    inpaint_node: Optional[ToolNode] = None
    export_nodes: List[ExportNode] = []
    text2img_nodes: List[ToolNode] = []
    for node in plan.graph.nodes:
        if isinstance(node, ScatterNode):
            scatter = node
        elif isinstance(node, ToolNode) and node.tool.endswith("auto_mask_and_select"):
            auto_mask_node = node
        elif isinstance(node, ToolNode) and (node.tool.endswith("apply_cutouts_with_masks") or node.tool.endswith("apply_cutouts_with_masks_batch")):
            cutout_node = node
        elif isinstance(node, ToolNode) and node.tool.endswith("image.gen.inpaint_batch"):
            inpaint_node = node
        elif isinstance(node, ToolNode) and (str(getattr(node, "tool", "")).endswith("image.gen.text_to_image_batch") or str(getattr(node, "tool", "")).endswith("image.gen.text_to_image_sequential")):
            text2img_nodes.append(node)
        elif isinstance(node, ExportNode):
            export_nodes.append(node)

    # Allow inpaint-only plans: cutout/auto-mask nodes are optional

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
    if cutout_node is not None:
        output_uri_template = str(cutout_node.params.get("output_uri") or "static://processed/${run.id}/${iter.media_id}/cutout.png")
    else:
        output_uri_template = "static://processed/${run.id}/${iter.media_id}/cutout.png"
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
                    res_ip = call_tool(
                        "image.gen.inpaint_batch",
                        {
                            "provider_id": str(prov_eff),
                            "model_id": str(model_eff),
                            "prompt": eff_prompt,
                            "options": options_val if isinstance(options_val, dict) else {},
                            "items": payload_items,
                            "owner_id": owner_id,
                            "workflow_id": run_ctx.get("workflow_id"),
                            "step_id": run_ctx.get("step_id"),
                            "run_id": run_id,
                        },
                    )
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

    # Text-to-Image generation (batch and sequential)
    for tnode in text2img_nodes:
        try:
            prov_eff, model_eff, prompts_list, options_val, ui_sid = _resolve_txt2img_params(tnode, run_ctx)
            if not prompts_list:
                continue
            # Build output URIs per prompt
            base_dir = f"static://processed/{run_id}/" + (ui_sid or "txt2img")
            output_uris = [f"{base_dir}/gen_{i+1}.png" for i in range(len(prompts_list))]
            # Event: node start
            if on_event:
                on_event({
                    "type": "plan_node_start",
                    "node_id": tnode.id,
                    "run_id": run_id,
                    "count": len(prompts_list),
                })
            tool_name = str(getattr(tnode, "tool", "image.gen.text_to_image_batch"))
            payload = {
                "provider_id": str(prov_eff),
                "model_id": str(model_eff),
                "prompts": prompts_list,
                "options": options_val if isinstance(options_val, dict) else {},
                "output_uris": output_uris,
                "owner_id": owner_id,
                "workflow_id": run_ctx.get("workflow_id"),
                "step_id": run_ctx.get("step_id"),
                "run_id": run_id,
            }
            res_txt = call_tool(tool_name, payload)
            arts_txt = res_txt.get("artifacts", []) if isinstance(res_txt, dict) else []
            # Consume credits AFTER success: 2 per artifact (image generation)
            try:
                n_txt = len(arts_txt)
                if n_txt:
                    credit_iface.consume_credits(owner_id, 2 * n_txt)
                    logger.info("[Materializer] %s produced artifacts=%d credits_consumed=%d", tool_name, n_txt, 2 * n_txt)
            except Exception:
                pass
            artifacts.extend(arts_txt)
            try:
                node_outputs[tnode.id] = arts_txt
            except Exception:
                pass
            if on_event:
                on_event({
                    "type": "plan_node_done",
                    "node_id": tnode.id,
                    "run_id": run_id,
                    "produced": len(arts_txt),
                })
        except Exception:
            logger.exception("[Materializer] text-to-image node failed in optimized path; continuing without it")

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
            pass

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
