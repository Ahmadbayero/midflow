from typing import Dict, Any, Optional, Tuple, List
import os
import logging
import math
import json
import difflib
from fastapi import APIRouter, Header, HTTPException, Request
from starlette.responses import StreamingResponse
import uuid

from ..celery_client import celery_app, record_task
from ..schemas import (
    CreateWorkflowRequest,
    RefineWorkflowRequest,
    ChatAgentRewriteRequest,
    OrchestrateBatchCutoutsRequest,
    OrchestrateAutoMaskAndCutoutRequest,
    BuildAutoMaskCutoutPlanRequest,
    BuildPlanV2LLMRequest,
    ExecutePlanV2Request,
    BuildPlanFromStepsRequest,
    ValidateWorkflowExecutionRequest,
    VideoCloneAnalyzeRequest,
)
from ..auth import get_bearer_token
from ..marketplace import get_or_create_run_marketplace_attribution
from ..routers.auth import verify_any_token
from ..db import db_enabled, db_insert, db_update, now_iso
from ..profit_ledger import write_run_profit_ledger
from ..routers.workflows import (
    attach_artifacts_to_workflow,
    _refresh_supabase_media_urls,
    _select_workflow_steps_by_ids,
)
from ..redis_client import ensure_defaults, get_credits, consume_credits, publish_event, get_events, set_paused, is_paused
from ai.executor.orchestrator import (
    execute_batch_cutouts_with_masks,
    CreditIface,
)
from ai.agents.planner_v2 import build_scatter_inpaint_plan
from ai.agents.plan_v2_llm import build_plan_v2_with_llm, build_plan_v2_from_steps, PlanV2PlannerDeps
from ai.agents.errors_agent import rewrite_workflow_error_for_user
from ai.agents.prompts_parameters_agent import enrich_prompt_parameters_for_workflow
from ai.agents.chat_rewrite_agent import rewrite_downstream_prompts_for_workflow
from ai.executor.materializer import execute_plan_v2, execute_plan_v2_generic, execute_plan_v2_dag
from ai.executor.tool_registry import get_registry
from shared.models.plan_v2 import PlanV2
from ..redis_client import sse_event_stream
from shared.deps.model_config import get_all_models
from shared.deps.workflow import WorkflowDependencies
from shared.models.workflow import WorkflowStep, UploadedMediaContext, Workflow, WorkflowGenerationFailed
from ai.agents.workflow_agent import refine_workflow_with_media_context
from ai.agents.validation_agent import validate_workflow_execution
from shared.models.workflow_spec import WorkflowSpec
from ai.agents.video_clone_analyzer import _probe_video_duration_seconds
from ai.agents.workflow_spec_compiler import build_plan_v2_from_spec as build_plan_v2_from_workflow_spec
from ai.utils.tts_provider import is_tts_tool_available

from ..config import RATE_LIMIT_GLOBAL
from ..limiter import limiter

router = APIRouter(prefix="/v1/ai", tags=["ai"])
logger = logging.getLogger(__name__)


def _is_public_tool_session(workflow_id: Optional[str]) -> bool:
    return str(workflow_id or "").startswith("public-tool-session:")


def _normalize_step_kind_for_chat_rewrite(step: Dict[str, Any]) -> Optional[str]:
    component_type = str(step.get("component_type") or "").strip().lower()
    title = str(step.get("title") or "").strip().lower()
    description = str(step.get("description") or "").strip().lower()
    step_id = str(step.get("id") or "").strip().lower()
    media_type = str(step.get("media_type") or "").strip().lower()
    params = step.get("required_parameters") if isinstance(step.get("required_parameters"), list) else []
    param_keys = {str((p or {}).get("key") or "").strip().lower() for p in params if isinstance(p, dict)}

    if component_type == "chat_agent":
        return None
    if component_type == "upload":
        return "upload"
    if component_type == "download" or "download" in title:
        return "download"
    if component_type == "button_action" and param_keys.issuperset({"brand_description", "target_audience", "max_scenes"}):
        return "analyze_video"
    if component_type == "button_action" and param_keys.issuperset({"voice_id", "text"}):
        return "tts"
    if component_type == "button_action" and media_type == "video":
        if "character replacement" in title or "character replacement" in description or "video_character_replace" in step_id:
            return "video_style"
        if "lip sync" in title or "lipsync" in title or "lip sync" in description or "lipsync" in description or "video_lipsync" in step_id:
            return "video_lipsync"
        if "auto caption" in title or "auto-caption" in title or "subtitle" in title or "auto caption" in description or "subtitle" in description:
            return "auto_caption"
        if "style video" in title or "stylize video" in description or "video_style" in step_id:
            return "video_style"
        return "video_generate"
    if component_type == "button_action" and step.get("requires_editor_input"):
        return None
    if component_type == "button_action":
        if "upscale" in title or "upscale" in description or "upscale" in step_id:
            return "upscale"
        if "style" in title or "style" in description or ("style" in step_id and "video" not in step_id):
            return "style"
        if param_keys.issuperset({"provider_id", "model_id", "prompt"}):
            return "generate"
    return None


def _extract_param_default(step: Dict[str, Any], key: str) -> str:
    params = step.get("required_parameters") if isinstance(step.get("required_parameters"), list) else []
    for item in params:
        if not isinstance(item, dict):
            continue
        if str(item.get("key") or "").strip().lower() == key.strip().lower():
            value = item.get("default_value")
            return "" if value is None else str(value)
    return ""


def _set_param_default(step: Dict[str, Any], key: str, value: Any, label: Optional[str] = None) -> None:
    params = step.get("required_parameters") if isinstance(step.get("required_parameters"), list) else []
    normalized_value = "" if value is None else str(value)
    for item in params:
        if not isinstance(item, dict):
            continue
        if str(item.get("key") or "").strip().lower() == key.strip().lower():
            item["default_value"] = normalized_value
            if label and not item.get("label"):
                item["label"] = label
            return
    params.append({"key": key, "label": label or key, "default_value": normalized_value})
    step["required_parameters"] = params


def _stringify_field_value(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, (int, float, bool)):
        return str(value)
    try:
        return json.dumps(value, ensure_ascii=False, sort_keys=True)
    except Exception:
        return str(value)


def _summarize_changed_text_lines(before_value: Any, after_value: Any) -> Tuple[str, str]:
    before_text = _stringify_field_value(before_value)
    after_text = _stringify_field_value(after_value)
    if before_text == after_text:
        return before_text, after_text
    before_lines = before_text.split("\n")
    after_lines = after_text.split("\n")
    if len(before_lines) <= 1 and len(after_lines) <= 1:
        return before_text, after_text
    matcher = difflib.SequenceMatcher(a=before_lines, b=after_lines)
    changed_before: List[str] = []
    changed_after: List[str] = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            continue
        if tag in {"replace", "delete"}:
            changed_before.extend(before_lines[i1:i2])
        if tag in {"replace", "insert"}:
            changed_after.extend(after_lines[j1:j2])
    summarized_before = "\n".join(changed_before)
    summarized_after = "\n".join(changed_after)
    return summarized_before, summarized_after


def _build_chat_rewrite_config(step: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    kind = _normalize_step_kind_for_chat_rewrite(step)
    if not kind:
        return None
    config: Dict[str, Any] = {
        "kind": kind,
        "step_id": str(step.get("id") or ""),
        "title": str(step.get("title") or ""),
        "description": str(step.get("description") or ""),
    }
    provider_id = _extract_param_default(step, "provider_id")
    model_id = _extract_param_default(step, "model_id")
    prompt = _extract_param_default(step, "prompt")
    text = _extract_param_default(step, "text")
    voice_id = _extract_param_default(step, "voice_id")
    if provider_id:
        config["provider_id"] = provider_id
    if model_id:
        config["model_id"] = model_id
    if prompt or kind in {"generate", "style", "video_generate", "video_style", "video_lipsync", "video_character_replace"}:
        config["prompt"] = prompt
    if text or kind == "tts":
        config["text"] = text
    if voice_id:
        config["voice_id"] = voice_id
    advanced_defaults = step.get("advanced_defaults") if isinstance(step.get("advanced_defaults"), dict) else None
    if advanced_defaults:
        config["advanced_defaults"] = {str(k): str(v) for k, v in advanced_defaults.items()}
    return config


def _apply_chat_rewrite_to_step(step: Dict[str, Any], config: Dict[str, Any]) -> Dict[str, Any]:
    updated = dict(step)
    updated["required_parameters"] = [dict(item) if isinstance(item, dict) else item for item in (step.get("required_parameters") or [])]
    if "description" in config and config.get("description") is not None:
        updated["description"] = str(config.get("description") or "")
    if "prompt" in config and config.get("prompt") is not None:
        _set_param_default(updated, "prompt", config.get("prompt"), "Prompt")
    if "text" in config and config.get("text") is not None:
        _set_param_default(updated, "text", config.get("text"), "Script")
    if isinstance(config.get("advanced_defaults"), dict):
        updated["advanced_defaults"] = {str(k): str(v) for k, v in dict(config.get("advanced_defaults") or {}).items()}
    return updated


def _collect_chat_rewrite_changes(before_step: Dict[str, Any], after_step: Dict[str, Any]) -> List[Dict[str, str]]:
    changes: List[Dict[str, str]] = []
    before_prompt = _extract_param_default(before_step, "prompt")
    after_prompt = _extract_param_default(after_step, "prompt")
    if before_prompt != after_prompt:
        summarized_before_prompt, summarized_after_prompt = _summarize_changed_text_lines(before_prompt, after_prompt)
        changes.append({
            "key": "prompt",
            "label": "Prompt",
            "before": summarized_before_prompt,
            "after": summarized_after_prompt,
        })
    before_text = _extract_param_default(before_step, "text")
    after_text = _extract_param_default(after_step, "text")
    if before_text != after_text:
        summarized_before_text, summarized_after_text = _summarize_changed_text_lines(before_text, after_text)
        changes.append({
            "key": "text",
            "label": "Script",
            "before": summarized_before_text,
            "after": summarized_after_text,
        })
    before_defaults = _stringify_field_value(before_step.get("advanced_defaults") if isinstance(before_step.get("advanced_defaults"), dict) else {})
    after_defaults = _stringify_field_value(after_step.get("advanced_defaults") if isinstance(after_step.get("advanced_defaults"), dict) else {})
    if before_defaults != after_defaults:
        changes.append({
            "key": "advanced_defaults",
            "label": "Advanced defaults",
            "before": before_defaults,
            "after": after_defaults,
        })
    return changes

# MVP allowlist and plan validator
MVP_ALLOWED_TOOLS = {
    "image.gen.inpaint_batch",
    "image.gen.upscale_batch",
    "image.gen.text_to_image_batch",
    "image.gen.text_to_image_sequential",
    "image.gen.blend_images_batch",
    # Video generation and processing tools allowed in MVP workflows
    "video.gen.text_to_video_batch",
    "video.gen.image_to_video_batch",
    "video.gen.image_to_video_sequential",
    "video.gen.auto_caption_batch",
    "video.gen.video_to_video_kling_motion",
    "video.gen.video_lipsync_batch",
    # Voice generation tools (text-to-speech) allowed in MVP workflows
    "voice.gen.text_to_speech",
    "voice.gen.speech_to_speech",
    "voice.gen.voice_clone",
    "voice.gen.video_clone_analyze",
}
MVP_ALLOWED_TOOLS = {name for name in MVP_ALLOWED_TOOLS if is_tts_tool_available(name)}

def _validate_mvp_plan(pv2: PlanV2) -> Tuple[bool, Optional[str]]:
    try:
        # Node type gate
        for n in pv2.graph.nodes:
            t = getattr(n, "type", None)
            if t not in {"scatter", "tool", "gather", "export"}:
                return False, f"Unsupported node type: {t}"
            if t == "tool":
                try:
                    md = getattr(n, "metadata", None)
                except Exception:
                    md = None
                if isinstance(md, dict) and bool(md.get("requires_annotated_image")):
                    return False, "Tool node metadata requires_annotated_image is not supported"
                tool_name = getattr(n, "tool", None)
                if not isinstance(tool_name, str) or tool_name not in MVP_ALLOWED_TOOLS:
                    return False, f"Tool not allowed: {tool_name}"
        # Allow any combination of inpaint and cutout tools. Some flows are inpaint-only; others may be cutout-only by request.
        return True, None
    except Exception as e:
        return False, str(e)


@router.post("/planner/chat-agent-rewrite")
@limiter.limit(RATE_LIMIT_GLOBAL)
def ai_chat_agent_rewrite(payload: ChatAgentRewriteRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    normalized_plan = str(((claims.get("user_metadata") or {}).get("plan") or (claims.get("app_metadata") or {}).get("plan") or "free")).lower()
    guest_ref = request.cookies.get("guest_ref") if normalized_plan in {"free", "anon", "anonymous"} else None
    ensure_defaults(sub, plan=normalized_plan, guest_ref=guest_ref)
    if get_credits(sub) <= 0:
        raise HTTPException(status_code=403, detail="Insufficient credits. Upgrade to continue.")
    consume_credits(sub, 1)

    raw_steps = [dict(step) for step in (payload.current_steps or []) if isinstance(step, dict)]
    target_ids = {str(step_id).strip() for step_id in (payload.target_step_ids or []) if str(step_id).strip()}
    if not raw_steps:
        return {"success": False, "error": "No workflow steps were provided."}
    if not target_ids:
        return {"success": False, "error": "No eligible downstream steps were selected."}

    target_steps = [step for step in raw_steps if str(step.get("id") or "") in target_ids]
    configs = [cfg for cfg in (_build_chat_rewrite_config(step) for step in target_steps) if isinstance(cfg, dict)]
    if not configs:
        return {"success": False, "error": "No supported downstream prompt steps were found below this chat step."}

    history_lines: List[str] = []
    for item in (payload.chat_history or []):
        if not isinstance(item, dict):
            continue
        role = str(item.get("role") or "user").strip().lower() or "user"
        content = str(item.get("content") or "").strip()
        if not content:
            continue
        history_lines.append(f"{role}: {content}")
    rewrite_text = str(payload.rewrite_request or "").strip()
    user_request = (
        f"Original workflow request:\n{str(payload.original_task or '').strip()}\n\n"
        f"Rewrite request:\n{rewrite_text}\n\n"
        f"Conversation so far:\n{chr(10).join(history_lines) if history_lines else '(none)'}\n\n"
        "Rewrite only the selected downstream steps. Keep the same steps, same step order, same providers/models unless strictly unnecessary. Update only prompt-like content for the new story, script, and scenes."
    )

    try:
        enriched_configs = rewrite_downstream_prompts_for_workflow(
            user_request=user_request,
            step_configs=configs,
            model=payload.llm_model,
        )
    except Exception as exc:
        logger.exception("[API] chat-agent-rewrite error: %s", str(exc))
        return {"success": False, "error": str(exc)}

    config_by_id = {str(cfg.get("step_id") or ""): cfg for cfg in enriched_configs if isinstance(cfg, dict)}
    updated_steps: List[Dict[str, Any]] = []
    changes: List[Dict[str, Any]] = []
    for step in target_steps:
        step_id = str(step.get("id") or "")
        config = config_by_id.get(step_id)
        if not config:
            continue
        updated_step = _apply_chat_rewrite_to_step(step, config)
        field_changes = _collect_chat_rewrite_changes(step, updated_step)
        if not field_changes:
            continue
        updated_steps.append(updated_step)
        changes.append({
            "step_id": step_id,
            "step_title": str(updated_step.get("title") or step.get("title") or step_id),
            "fields": field_changes,
        })

    assistant_message = f"I drafted story updates for {len(changes)} downstream step{'s' if len(changes) != 1 else ''}. Review them before applying."
    return {
        "success": True,
        "assistant_message": assistant_message,
        "updated_steps": updated_steps,
        "changes": changes,
    }


def _infer_primary_model_from_plan(pv2: PlanV2, run_ctx: Dict[str, Any]) -> Tuple[Optional[str], Optional[str]]:
    """Best-effort inference of provider/model used in a PlanV2 run.

    Preference order:
    1) Explicit values on run_ctx (e.g., from the active UI step).
    2) Explicit provider_id/model_id on image.gen.* or video.gen.* tool nodes.

    We intentionally avoid defaulting provider to "replicate" when no
    provider_id is present so that AtlasCloud runs are not mis-labeled.
    """

    def _clean_str(val: Any) -> Optional[str]:
        if not isinstance(val, str):
            return None
        s = val.strip()
        if not s or s.startswith("${"):
            return None
        return s

    # 1) Prefer explicit provider/model coming from the active UI step inputs
    try:
        rc = run_ctx or {}
        step_id = _clean_str(rc.get("step_id"))
        siv = rc.get("step_input_values") or {}
        if isinstance(siv, dict) and step_id and step_id in siv:
            step_vals = siv.get(step_id) or {}
            if isinstance(step_vals, dict):
                step_prov = _clean_str(step_vals.get("provider_id") or step_vals.get("provider"))
                step_model = _clean_str(step_vals.get("model_id") or step_vals.get("provider_model_id"))
                if step_prov is not None or step_model is not None:
                    return step_prov, step_model
    except Exception:
        pass

    # 2) Fallback: explicit provider/model directly on the run context (if any)
    try:
        rc = run_ctx or {}
        ctx_prov = _clean_str(rc.get("provider_id") or rc.get("provider"))
        ctx_model = _clean_str(rc.get("model_id") or rc.get("provider_model_id"))
        if ctx_prov is not None or ctx_model is not None:
            return ctx_prov, ctx_model
    except Exception:
        pass

    # 3) Inspect tool nodes for concrete provider_id/model_id params
    try:
        nodes = pv2.graph.nodes or []
    except Exception:
        return None, None

    prefixes = ("image.gen.", "video.gen.")
    for prefix in prefixes:
        for n in nodes:
            tool_name = getattr(n, "tool", None)
            if not isinstance(tool_name, str) or not tool_name.startswith(prefix):
                continue
            params = getattr(n, "params", {}) or {}
            prov = _clean_str(params.get("provider_id"))
            model = _clean_str(params.get("model_id"))
            # Only return when we have at least one concrete value; otherwise
            # keep searching or fall back to None/None.
            if prov is None and model is None:
                continue
            return prov, model

    return None, None


def _extract_dataset_assets_from_workflow_steps(steps: Any) -> List[Dict[str, Any]]:
    upload_assets: List[Dict[str, Any]] = []
    fallback_assets: List[Dict[str, Any]] = []
    seen_keys: set[str] = set()

    def _append_asset(target: List[Dict[str, Any]], media: Dict[str, Any]) -> None:
        media_id = str(media.get("id") or media.get("media_id") or "").strip()
        image_uri_raw = media.get("serverFilePath") or media.get("url")
        image_uri = str(image_uri_raw or "").strip()
        media_type_raw = str(media.get("type") or "").strip().lower()
        media_type: Optional[str] = None
        if media_type_raw == "image" or media_type_raw.startswith("image/"):
            media_type = "image"
        elif media_type_raw == "video" or media_type_raw.startswith("video/"):
            media_type = "video"
        elif media_type_raw == "audio" or media_type_raw.startswith("audio/"):
            media_type = "audio"
        if not media_id or not image_uri:
            return
        dedupe_key = f"{media_id}|{image_uri}"
        if dedupe_key in seen_keys:
            return
        seen_keys.add(dedupe_key)
        item = {"media_id": media_id, "image_uri": image_uri}
        if media_type:
            item["media_type"] = media_type
        target.append(item)

    if not isinstance(steps, list):
        return upload_assets

    for step in steps:
        if not isinstance(step, dict):
            continue
        media = step.get("media")
        if not isinstance(media, list) or not media:
            continue
        component_type = str(step.get("component_type") or "").strip().lower()
        target = upload_assets if component_type == "upload" else fallback_assets
        for item in media:
            if isinstance(item, dict):
                _append_asset(target, item)

    return upload_assets or fallback_assets


@router.get("/models")
@limiter.limit(RATE_LIMIT_GLOBAL)
def ai_models(request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    """Return resolved models by role. Useful for debugging credit usage and central changes.

    NOTE: If exposing publicly, consider adding auth or rate-limiting.
    """
    try:
        models = get_all_models()
    except Exception:
        models = {}
    provider = "openrouter" if os.getenv("OPENROUTER_API_KEY") else ("openai" if os.getenv("OPENAI_API_KEY") else "unknown")
    return {"models": models, "provider": provider}


@router.post("/video-clone/analyze")
@limiter.limit(RATE_LIMIT_GLOBAL)
def ai_video_clone_analyze(
    payload: VideoCloneAnalyzeRequest,
    request: Request,
    authorization: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    """Analyze reference media for the Video Cloning template using an LLM agent.

    This enqueues the Celery task ``tasks.video_clone_analyze`` and returns the
    task id so the frontend can poll for completion via the existing task
    polling mechanism.
    """
    is_public_tool_session = _is_public_tool_session(payload.workflow_id)
    token = get_bearer_token(authorization)
    if not token and not is_public_tool_session:
        raise HTTPException(status_code=401, detail="Missing bearer token")

    claims: Dict[str, Any] = {}
    sub: Optional[str] = None
    if token:
        try:
            claims = verify_any_token(token)
            sub = claims.get("sub") or None
        except Exception:
            if not is_public_tool_session:
                raise
    if not sub and not is_public_tool_session:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Determine billing for the LLM analysis
    plan = None
    try:
        plan = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan = None
    normalized_plan = (plan or "free").lower()

    guest_ref = None
    try:
        guest_ref = request.cookies.get("guest_ref") if normalized_plan in {"free", "anon", "anonymous"} else None
    except Exception:
        guest_ref = None

    cur = 0
    if not is_public_tool_session:
        ensure_defaults(sub, plan=normalized_plan, guest_ref=guest_ref)
        cur = get_credits(sub)
        if cur <= 0:
            raise HTTPException(status_code=403, detail="Insufficient credits. Upgrade to continue.")

    video_uri = (payload.video_uri or "").strip()
    image_uris = [str(uri).strip() for uri in (payload.image_uris or []) if str(uri).strip()]

    if video_uri and image_uris:
        raise HTTPException(
            status_code=400,
            detail=(
                "Reference media analysis supports either images or videos, not both. "
                "Please create another analysis step after the current downstream image/video steps."
            ),
        )
    if not video_uri and not image_uris:
        raise HTTPException(status_code=400, detail="Reference media analysis requires at least one image or video input.")

    if video_uri:
        try:
            duration_sec = _probe_video_duration_seconds(video_uri) or 0.0
        except Exception:
            duration_sec = 0.0

        if duration_sec <= 0:
            effective_seconds = 10
        else:
            effective_seconds = int(math.ceil(min(duration_sec, 60.0)))
        credits_needed = max(1, effective_seconds)
        insufficient_detail = (
            f"Insufficient credits for video analysis. Required: {credits_needed}, available: {cur}."
        )
        run_kind = "video_clone_analyze"
    else:
        credits_needed = max(1, min(len(image_uris), 20))
        insufficient_detail = (
            f"Insufficient credits for image analysis. Required: {credits_needed}, available: {cur}."
        )
        run_kind = "image_clone_analyze"

    if not is_public_tool_session and cur < credits_needed:
        raise HTTPException(
            status_code=403,
            detail=insufficient_detail,
        )

    task = celery_app.send_task(
        "tasks.video_clone_analyze",
        kwargs={
            "video_uri": video_uri or None,
            "image_uris": image_uris,
            "brand_description": payload.brand_description or "",
            "target_audience": payload.target_audience or "",
            "max_scenes": int(payload.max_scenes or 10),
            "llm_model": payload.llm_model,
        },
    )
    task_payload = payload.model_dump()
    if not is_public_tool_session:
        task_payload["_billing"] = {
            "credits_needed": int(credits_needed),
            "charged_upfront": True,
            "run_id": task.id,
            "run_kind": run_kind,
            "workflow_id": payload.workflow_id,
            "step_id": payload.step_id,
        }

    if not is_public_tool_session:
        consume_credits(sub, credits_needed)

    if not is_public_tool_session and db_enabled() and getattr(payload, "workflow_id", None):
        try:
            run_row = {
                "id": task.id,
                "owner_id": sub,
                "workflow_id": payload.workflow_id,
                "kind": run_kind,
                "status": "queued",
                "created_at": now_iso(),
                "updated_at": now_iso(),
            }
            db_insert("runs", run_row)
            get_or_create_run_marketplace_attribution(run_id=task.id, owner_id=sub, workflow_id=payload.workflow_id)
        except Exception:
            pass

    record_task(
        task.id,
        "ai.video_clone_analyze",
        task_payload,
        owner_id=sub,
        workflow_id=payload.workflow_id,
        step_id=payload.step_id,
    )
    return {"task_id": task.id, "status": "queued"}


@router.post("/create-workflow")
@limiter.limit(RATE_LIMIT_GLOBAL)
def ai_create_workflow(payload: CreateWorkflowRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    # Determine plan and enforce credits for ALL plans (1 credit per LLM request)
    plan = None
    try:
        plan = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan = None
    normalized_plan = (plan or "free").lower()
    # Ensure defaults for free/anon (for initial grant), no-op for others
    guest_ref = None
    try:
        guest_ref = request.cookies.get("guest_ref") if normalized_plan in {"free", "anon", "anonymous"} else None
    except Exception:
        guest_ref = None
    ensure_defaults(sub, plan=normalized_plan, guest_ref=guest_ref)
    cur = get_credits(sub)
    if cur <= 0:
        raise HTTPException(status_code=403, detail="Insufficient credits. Upgrade to continue.")
    consume_credits(sub, 1)
    task = celery_app.send_task(
        "tasks.create_workflow",
        kwargs={
            "task": payload.task,
            "chat_history": payload.chat_history or [],
            "llm_model": payload.llm_model,
        },
    )
    record_task(task.id, "ai.create_workflow", payload.model_dump(), owner_id=sub)
    return {"task_id": task.id, "status": "queued"}


@router.post("/orchestrate/batch-cutouts")
@limiter.limit(RATE_LIMIT_GLOBAL)
def ai_orchestrate_batch_cutouts(payload: OrchestrateBatchCutoutsRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    # Plan + credits preflight (do not consume here; orchestrator will consume per artifact)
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
        guest_ref = None
        try:
            guest_ref = request.cookies.get("guest_ref") if request else None
        except Exception:
            guest_ref = None
        ensure_defaults(sub, plan=normalized_plan, guest_ref=guest_ref)
        cur = get_credits(sub)
        if cur <= 0:
            raise HTTPException(status_code=403, detail="Insufficient credits. Upgrade to continue.")

    # Build dataset items
    dataset = [
        {
            "media_id": (item.media_id or str(i)),
            "image_uri": item.image_uri,
            "mask_uris": item.mask_uris or [],
        }
        for i, item in enumerate(payload.items)
    ]
    run_id = payload.run_id or str(uuid.uuid4())

    credits_consumed_total = 0

    def _tracking_consume_credits(owner_id: str, amount: int) -> None:
        nonlocal credits_consumed_total
        try:
            amt_int = int(amount or 0)
        except Exception:
            amt_int = 0
        consume_credits(owner_id, amt_int)
        if amt_int <= 0:
            return
        try:
            credits_consumed_total += max(amt_int, 0)
        except Exception:
            pass

    # Helper: DB-backed run + events
    def _on_event(e: Dict[str, Any]):
        publish_event(run_id, e)
        if db_enabled():
            try:
                db_insert("events", {"id": str(uuid.uuid4()), "run_id": run_id, "type": e.get("type"), "payload": e, "created_at": now_iso()})
            except Exception:
                pass

    if db_enabled():
        try:
            run_row = {"id": run_id, "owner_id": sub, "kind": "batch_cutouts", "status": "running", "created_at": now_iso(), "updated_at": now_iso()}
            wf = payload.workflow_id
            try:
                if wf:
                    uuid.UUID(str(wf))
                    run_row["workflow_id"] = wf
            except Exception:
                # skip non-uuid workflow_id for DB schemas expecting uuid
                pass
            db_insert("runs", run_row)
            get_or_create_run_marketplace_attribution(run_id=run_id, owner_id=sub, workflow_id=payload.workflow_id)
        except Exception:
            pass

    # Wire credit interface for orchestrator
    iface = CreditIface(get_credits=get_credits, consume_credits=_tracking_consume_credits)

    try:
        artifacts = execute_batch_cutouts_with_masks(
            owner_id=sub,
            dataset=dataset,
            output_uri_template=payload.output_uri_template,
            credit_iface=iface,
            workflow_id=payload.workflow_id,
            step_id=payload.step_id,
            run_id=run_id,
            batch_size=16,
            on_event=_on_event,
            should_pause=lambda _: is_paused(run_id),
        )
        if db_enabled():
            try:
                patch_ok: Dict[str, Any] = {"status": "completed", "updated_at": now_iso()}
                if credits_consumed_total > 0:
                    patch_ok["credits_used"] = int(credits_consumed_total)
                db_update("runs", run_id, patch_ok)
            except Exception:
                pass
        if credits_consumed_total > 0:
            try:
                write_run_profit_ledger(
                    owner_id=sub,
                    run_id=run_id,
                    workflow_id=payload.workflow_id,
                    kind="batch_cutouts",
                    credits_used=int(credits_consumed_total),
                )
            except Exception:
                pass
        return {"success": True, "run_id": run_id, "artifacts": artifacts}
    except Exception as e:
        _on_event({"type": "run_error", "message": str(e)})
        if db_enabled():
            try:
                patch_err: Dict[str, Any] = {"status": "failed", "error": str(e), "updated_at": now_iso()}
                try:
                    if credits_consumed_total > 0:
                        patch_err["credits_used"] = int(credits_consumed_total)
                except Exception:
                    pass
                db_update("runs", run_id, patch_err)
            except Exception:
                pass
        if credits_consumed_total > 0:
            try:
                write_run_profit_ledger(
                    owner_id=sub,
                    run_id=run_id,
                    workflow_id=payload.workflow_id,
                    kind="batch_cutouts",
                    credits_used=int(credits_consumed_total),
                )
            except Exception:
                pass
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/orchestrate/auto-mask-and-cutout")
@limiter.limit(RATE_LIMIT_GLOBAL)
def ai_orchestrate_auto_mask_and_cutout(payload: OrchestrateAutoMaskAndCutoutRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    from fastapi import HTTPException
    raise HTTPException(status_code=410, detail="Disabled in MVP")


@router.get("/runs/{run_id}/events")
@limiter.limit(RATE_LIMIT_GLOBAL)
def ai_get_run_events(request: Request, run_id: str, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    # We don't strictly check owner here in this sample; add ownership check if needed
    return {"run_id": run_id, "events": get_events(run_id)}


@router.get("/runs/{run_id}/events/stream")
@limiter.limit(RATE_LIMIT_GLOBAL)
def ai_stream_run_events(run_id: str, request: Request, authorization: Optional[str] = Header(default=None)) -> StreamingResponse:
    token = get_bearer_token(authorization)
    if not token:
        try:
            # Fallback: accept token via query string for EventSource which doesn't allow custom headers
            token = request.query_params.get("token")
        except Exception:
            token = None
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    return StreamingResponse(
        sse_event_stream(run_id),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/planner/build-auto-mask-cutout-plan")
@limiter.limit(RATE_LIMIT_GLOBAL)
def ai_build_auto_mask_cutout_plan(request: Request, payload: BuildAutoMaskCutoutPlanRequest, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    raise HTTPException(status_code=410, detail="Disabled in MVP")


@router.post("/planner/build-plan-v2-llm")
@limiter.limit(RATE_LIMIT_GLOBAL)
async def ai_build_plan_v2_llm(payload: BuildPlanV2LLMRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Preflight credits for LLM planning (consume 1)
    plan_name = None
    try:
        plan_name = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan_name = None
    normalized_plan = (plan_name or "free").lower()
    guest_ref = None
    try:
        guest_ref = request.cookies.get("guest_ref") if normalized_plan in {"free", "anon", "anonymous"} else None
    except Exception:
        guest_ref = None
    ensure_defaults(sub, plan=normalized_plan, guest_ref=guest_ref)
    cur = get_credits(sub)
    if cur <= 0:
        raise HTTPException(status_code=403, detail="Insufficient credits. Upgrade to continue.")
    consume_credits(sub, 1)

    # Build deps with MVP tool allowlist + rich tool catalog
    tool_catalog = []
    if payload.allowed_tools is not None:
        allowed_tools = [t for t in payload.allowed_tools if t in MVP_ALLOWED_TOOLS] or list(MVP_ALLOWED_TOOLS)
    else:
        allowed_tools = list(MVP_ALLOWED_TOOLS)
        try:
            reg = get_registry()
            for name in allowed_tools:
                spec = reg.get(name)
                if spec:
                    tool_catalog.append({
                        "name": spec.name,
                        "title": spec.title,
                        "description": spec.description,
                        "params_schema": spec.params_schema,
                        "outputs": [{"type": o.type, "description": o.description} for o in (spec.outputs or [])],
                        "tags": spec.tags or [],
                        "batchable": bool(getattr(spec, "batchable", False)),
                    })
        except Exception:
            pass
    deps = PlanV2PlannerDeps(allowed_tools=allowed_tools, dataset_summary=payload.dataset_summary, tool_catalog=tool_catalog)

    try:
        result = await build_plan_v2_with_llm(
            request_text=payload.request_text,
            dataset_key=payload.dataset_key or "dataset.assets",
            deps=deps,
            model=payload.llm_model,
        )
        if isinstance(result, PlanV2):
            ok, reason = _validate_mvp_plan(result)
            if not ok:
                logger.warning("[API] build-plan-v2-llm rejected by MVP validator: %s", reason)
                fb = build_scatter_inpaint_plan(dataset_key=payload.dataset_key or "dataset.assets")
                return {"plan": fb.model_dump(by_alias=True), "warning": f"Plan rejected: {reason}"}
            return {"plan": result.model_dump(by_alias=True)}
        # Failed -> fallback to minimal deterministic plan
        fallback = build_scatter_inpaint_plan(dataset_key=payload.dataset_key or "dataset.assets")
        return {"plan": fallback.model_dump(by_alias=True), "warning": getattr(result, "reason", "LLM planning failed; returned fallback plan.")}
    except Exception as e:
        # Final fallback
        fallback = build_scatter_inpaint_plan(dataset_key=payload.dataset_key or "dataset.assets")
        return {"plan": fallback.model_dump(by_alias=True), "warning": f"LLM planner error: {str(e)}"}


@router.post("/planner/plan-from-steps")
@limiter.limit(RATE_LIMIT_GLOBAL)
async def ai_plan_from_steps(payload: BuildPlanFromStepsRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Preflight credits for LLM planning (consume 1)
    plan_name = None
    try:
        plan_name = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan_name = None
    normalized_plan = (plan_name or "free").lower()
    guest_ref = None
    try:
        guest_ref = request.cookies.get("guest_ref") if normalized_plan in {"free", "anon", "anonymous"} else None
    except Exception:
        guest_ref = None
    ensure_defaults(sub, plan=normalized_plan, guest_ref=guest_ref)
    cur = get_credits(sub)
    if cur <= 0:
        raise HTTPException(status_code=403, detail="Insufficient credits. Upgrade to continue.")
    consume_credits(sub, 1)

    # Build deps with tool allowlist + rich tool catalog (from registry unless provided)
    tool_catalog = []
    if payload.allowed_tools is not None:
        allowed_tools = [t for t in payload.allowed_tools if t in MVP_ALLOWED_TOOLS] or list(MVP_ALLOWED_TOOLS)
    else:
        # Enforce MVP allowlist
        allowed_tools = list(MVP_ALLOWED_TOOLS)
        try:
            reg = get_registry()
            for name in allowed_tools:
                spec = reg.get(name)
                if spec:
                    tool_catalog.append({
                        "name": spec.name,
                        "title": spec.title,
                        "description": spec.description,
                        "params_schema": spec.params_schema,
                        "outputs": [{"type": o.type, "description": o.description} for o in (spec.outputs or [])],
                        "tags": spec.tags or [],
                        "batchable": bool(getattr(spec, "batchable", False)),
                    })
        except Exception:
            pass
    deps = PlanV2PlannerDeps(allowed_tools=allowed_tools, dataset_summary=payload.dataset_summary, tool_catalog=tool_catalog)

    try:
        logger.info("[API] plan-from-steps start steps=%d dataset_key=%s allowed_tools=%d",
                    len(payload.steps or []), payload.dataset_key or "dataset.assets", len(allowed_tools))
        result = await build_plan_v2_from_steps(
            steps=payload.steps,
            dataset_key=payload.dataset_key or "dataset.assets",
            deps=deps,
            previous_plan=payload.previous_plan,
            refinement_request=getattr(payload, "refinement_request", None),
            model=payload.llm_model,
        )
        if isinstance(result, PlanV2):
            try:
                logger.info("[API] plan-from-steps success nodes=%d edges=%d",
                            len(result.graph.nodes), len(result.graph.edges))
            except Exception:
                logger.info("[API] plan-from-steps success (graph stats unavailable)")
            ok, reason = _validate_mvp_plan(result)
            if not ok:
                logger.warning("[API] plan-from-steps rejected by MVP validator: %s", reason)
                fb = build_scatter_inpaint_plan(dataset_key=payload.dataset_key or "dataset.assets")
                return {"plan": fb.model_dump(by_alias=True), "warning": f"Plan rejected: {reason}"}
            return {"plan": result.model_dump(by_alias=True)}
        # Fallback on failure
        fallback = build_scatter_inpaint_plan(dataset_key=payload.dataset_key or "dataset.assets")
        try:
            logger.info("[API] plan-from-steps fallback nodes=%d edges=%d",
                        len(fallback.graph.nodes), len(fallback.graph.edges))
        except Exception:
            logger.info("[API] plan-from-steps fallback (graph stats unavailable)")
        return {"plan": fallback.model_dump(by_alias=True), "warning": getattr(result, "reason", "Step-first planner failed; returned fallback plan.")}
    except Exception as e:
        # Final fallback
        fallback = build_scatter_inpaint_plan(dataset_key=payload.dataset_key or "dataset.assets")
        logger.exception("[API] plan-from-steps error: %s", str(e))
        return {"plan": fallback.model_dump(by_alias=True), "warning": f"Step-first planner error: {str(e)}"}


@router.post("/planner/compile-spec")
@limiter.limit(RATE_LIMIT_GLOBAL)
def ai_compile_workflow_spec(request: Request, payload: WorkflowSpec, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Debug: log incoming steps
    try:
        step_kinds = [(s.id, s.kind) for s in (payload.steps or [])]
        logger.info("[API] compile-spec: received %d steps: %s", len(payload.steps or []), step_kinds)
    except Exception:
        pass

    try:
        plan = build_plan_v2_from_workflow_spec(payload, dataset_key="dataset.assets")
        # Debug: log compiled nodes
        try:
            from shared.models.plan_v2 import ToolNode as _ToolNode
            tool_nodes = [(n.id, n.tool) for n in (plan.graph.nodes or []) if isinstance(n, _ToolNode)]
            logger.info("[API] compile-spec: compiled %d nodes, tool_nodes=%s", len(plan.graph.nodes or []), tool_nodes)
        except Exception:
            pass
    except Exception as e:
        logger.exception("[API] compile-spec error: %s", str(e))
        raise HTTPException(status_code=400, detail=f"Failed to compile WorkflowSpec: {str(e)}")

    ok, reason = _validate_mvp_plan(plan)
    body: Dict[str, Any] = {"plan": plan.model_dump(by_alias=True)}
    if not ok and reason:
        body["warning"] = f"Plan violates MVP validator: {reason}"
    return body


@router.post("/planner/refine-steps")
@limiter.limit(RATE_LIMIT_GLOBAL)
async def ai_refine_steps(payload: RefineWorkflowRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Preflight credits for LLM refinement (consume 1)
    plan_name = None
    try:
        plan_name = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan_name = None
    normalized_plan = (plan_name or "free").lower()
    guest_ref = None
    try:
        guest_ref = request.cookies.get("guest_ref") if normalized_plan in {"free", "anon", "anonymous"} else None
    except Exception:
        guest_ref = None
    ensure_defaults(sub, plan=normalized_plan, guest_ref=guest_ref)
    cur = get_credits(sub)
    if cur <= 0:
        raise HTTPException(status_code=403, detail="Insufficient credits. Upgrade to continue.")
    consume_credits(sub, 1)

    # Run refinement agent to update steps while preserving unchanged ones
    deps_wf = WorkflowDependencies(task=payload.original_task, chat_history=payload.chat_history or [])
    steps_models = [WorkflowStep(**s) for s in (payload.current_steps or [])]
    media_models = [UploadedMediaContext(**m) for m in (payload.media_contexts or [])]

    # Logging: input summary
    try:
        prev_nodes = 0
        prev_edges = 0
        try:
            g = (payload.previous_graph_spec or {}).get("graph", {})
            prev_nodes = len(g.get("nodes", []) or [])
            prev_edges = len(g.get("edges", []) or [])
        except Exception:
            prev_nodes = 0
            prev_edges = 0
        snippet = (payload.refinement_request or "").strip()
        if len(snippet) > 120:
            snippet = snippet[:120] + "…"
        logger.info(
            "[API] refine-steps start steps=%d media=%d prev_graph(n=%d,e=%d) refine_text=\"%s\"",
            len(steps_models), len(media_models), prev_nodes, prev_edges, snippet,
        )
    except Exception:
        pass

    try:
        result = await refine_workflow_with_media_context(
            original_task=payload.original_task,
            current_workflow_steps=steps_models,
            media_contexts=media_models,
            deps=deps_wf,
            model=payload.llm_model,
            refinement_request=getattr(payload, "refinement_request", None),
        )
        if isinstance(result, Workflow):
            # Materialize/Refine PlanV2 graph from refined steps, preserving previous graph when provided
            refined_steps_list = [s.model_dump(by_alias=True) for s in (result.steps or [])]

            try:
                logger.info("[API] refine-steps agent success refined_steps=%d", len(refined_steps_list))
            except Exception:
                pass

            # Build deps with tool allowlist + rich tool catalog
            tool_catalog = []
            try:
                reg = get_registry()
                allowed_tools = list(MVP_ALLOWED_TOOLS)
                for name in allowed_tools:
                    spec = reg.get(name)
                    if spec:
                        tool_catalog.append({
                            "name": spec.name,
                            "title": spec.title,
                            "description": spec.description,
                            "params_schema": spec.params_schema,
                            "outputs": [{"type": o.type, "description": o.description} for o in (spec.outputs or [])],
                            "tags": spec.tags or [],
                            "batchable": bool(getattr(spec, "batchable", False)),
                        })
            except Exception:
                allowed_tools = list(MVP_ALLOWED_TOOLS)
            deps_planner = PlanV2PlannerDeps(allowed_tools=allowed_tools, dataset_summary=None, tool_catalog=tool_catalog)

            try:
                plan_result = await build_plan_v2_from_steps(
                    steps=refined_steps_list,
                    dataset_key="dataset.assets",
                    deps=deps_planner,
                    previous_plan=payload.previous_graph_spec,
                    refinement_request=getattr(payload, "refinement_request", None),
                    model=payload.llm_model,
                )
                if isinstance(plan_result, PlanV2):
                    graph_spec = plan_result.model_dump(by_alias=True)
                    ok, reason = _validate_mvp_plan(plan_result)
                    if not ok:
                        logger.warning("[API] refine-steps planner plan rejected: %s", reason)
                        fb = build_scatter_inpaint_plan(dataset_key="dataset.assets")
                        graph_spec = fb.model_dump(by_alias=True)
                    try:
                        logger.info(
                            "[API] refine-steps planner success nodes=%d edges=%d",
                            len(graph_spec.get("graph", {}).get("nodes", []) or []),
                            len(graph_spec.get("graph", {}).get("edges", []) or []),
                        )
                    except Exception:
                        pass
                else:
                    fallback = build_scatter_inpaint_plan(dataset_key="dataset.assets")
                    graph_spec = fallback.model_dump(by_alias=True)
                    try:
                        logger.info(
                            "[API] refine-steps planner fallback nodes=%d edges=%d",
                            len(graph_spec.get("graph", {}).get("nodes", []) or []),
                            len(graph_spec.get("graph", {}).get("edges", []) or []),
                        )
                    except Exception:
                        pass
            except Exception as e:
                fallback = build_scatter_inpaint_plan(dataset_key="dataset.assets")
                graph_spec = fallback.model_dump(by_alias=True)
                try:
                    logger.exception("[API] refine-steps planner error: %s", str(e))
                    logger.info(
                        "[API] refine-steps planner fallback nodes=%d edges=%d",
                        len(graph_spec.get("graph", {}).get("nodes", []) or []),
                        len(graph_spec.get("graph", {}).get("edges", []) or []),
                    )
                except Exception:
                    pass

            wf = result.model_dump(by_alias=True)
            wf["graph_spec"] = graph_spec
            return {"success": True, "workflow": wf}
        elif isinstance(result, WorkflowGenerationFailed):
            return {"success": False, "error": result.reason}
        else:
            return {"success": False, "error": f"Unexpected result type: {type(result)}"}
    except Exception as e:
        logger.exception("[API] planner/refine-steps error: %s", str(e))
        return {"success": False, "error": str(e)}

@router.post("/planner/execute-plan-v2")
@limiter.limit(RATE_LIMIT_GLOBAL)
def ai_execute_plan_v2(payload: ExecutePlanV2Request, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Preflight ensure defaults (does not consume here; orchestrator/mats consume per step)
    plan = None
    try:
        plan = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan = None
    normalized_plan = (plan or "free").lower()
    guest_ref = None
    try:
        guest_ref = request.cookies.get("guest_ref") if normalized_plan in {"free", "anon", "anonymous"} else None
    except Exception:
        guest_ref = None
    ensure_defaults(sub, plan=normalized_plan, guest_ref=guest_ref)
    _is_public_exec = _is_public_tool_session((payload.run_ctx or {}).get("workflow_id"))
    if not _is_public_exec and get_credits(sub) <= 0:
        raise HTTPException(status_code=403, detail="Insufficient credits. Upgrade to continue.")

    credits_consumed_total = 0

    def _tracking_consume_credits(owner_id: str, amount: int) -> None:
        if _is_public_exec:
            return
        nonlocal credits_consumed_total
        try:
            amt_int = int(amount or 0)
        except Exception:
            amt_int = 0
        consume_credits(owner_id, amt_int)
        if amt_int <= 0:
            return
        try:
            credits_consumed_total += max(amt_int, 0)
        except Exception:
            pass

    run_id = payload.run_id or payload.run_ctx.get("id") or str(uuid.uuid4())
    pv2 = PlanV2(**payload.plan)
    # Debug: inspect how nodes are parsed so we can verify ToolNode detection
    try:
        from shared.models.plan_v2 import ToolNode as _ToolNode

        node_classes = [n.__class__.__name__ for n in (pv2.graph.nodes or [])]
        tool_nodes = [getattr(n, "id", None) for n in (pv2.graph.nodes or []) if isinstance(n, _ToolNode)]
        print(".........THIS IS WHERE THE MAGIC HAPPENS.........")
        print(
            "[API] execute-plan-v2 debug: nodes=%d classes=%s tool_nodes=%s",
            len(pv2.graph.nodes or []),
            node_classes,
            tool_nodes
        )
    except Exception as _e:
        print("[API] execute-plan-v2 debug: introspection failed: %s", str(_e))
    ok, reason = _validate_mvp_plan(pv2)
    if not ok:
        raise HTTPException(status_code=400, detail=f"Plan rejected by MVP validator: {reason}")

    # Preserve all fields from incoming dataset_assets so downstream executors
    # (e.g., the optimized text-to-image path) can see per-asset metadata like
    # t2i_prompt_index for sequential regenerate.
    dataset_assets: List[Dict[str, Any]] = []
    for a in payload.dataset_assets or []:
        try:
            if isinstance(a, dict):
                # If the client passed plain dicts, accept them as-is.
                dataset_assets.append(dict(a))
            else:
                # Pydantic model: convert to dict including any optional fields
                d = a.model_dump() if hasattr(a, "model_dump") else dict(a.__dict__)
                dataset_assets.append(d)
        except Exception:
            # Fallback: keep minimal required fields
            dataset_assets.append({
                "media_id": getattr(a, "media_id", None),
                "image_uri": getattr(a, "image_uri", None),
            })
    preserve_empty_dataset = False
    try:
        preserve_empty_dataset = bool((payload.run_ctx or {}).get("preserve_empty_dataset"))
    except Exception:
        preserve_empty_dataset = False
    if not dataset_assets and not preserve_empty_dataset:
        try:
            workflow_id = str((payload.run_ctx or {}).get("workflow_id") or "").strip()
            if workflow_id:
                steps_by_wf = _select_workflow_steps_by_ids(sub, [workflow_id])
                workflow_steps = steps_by_wf.get(workflow_id)
                workflow_steps = _refresh_supabase_media_urls(workflow_steps)
                hydrated_assets = _extract_dataset_assets_from_workflow_steps(workflow_steps)
                if hydrated_assets:
                    dataset_assets = hydrated_assets
                    logger.info(
                        "[API] execute-plan-v2 hydrated dataset=%d from workflow=%s",
                        len(dataset_assets),
                        workflow_id,
                    )
        except Exception:
            pass
    if _is_public_exec:
        iface = CreditIface(get_credits=lambda _uid: 999999, consume_credits=lambda _uid, _amt: None)
    else:
        iface = CreditIface(get_credits=get_credits, consume_credits=_tracking_consume_credits)
    print(".........THIS IS WHERE THE MAGIC ENDS.........")
    # Helper: DB-backed event for this run
    def _on_event(e: Dict[str, Any]):
        publish_event(run_id, e)
        if db_enabled():
            try:
                db_insert("events", {"id": str(uuid.uuid4()), "run_id": run_id, "type": e.get("type"), "payload": e, "created_at": now_iso()})
            except Exception:
                pass

    # Create a run record if DB is enabled
    if db_enabled():
        try:
            run_row = {
                "id": run_id,
                "owner_id": sub,
                "kind": "plan_v2",
                "status": "running",
                "created_at": now_iso(),
                "updated_at": now_iso(),
            }
            wf = payload.run_ctx.get("workflow_id")
            try:
                if wf:
                    uuid.UUID(str(wf))
                    run_row["workflow_id"] = wf
            except Exception:
                pass
            db_insert("runs", run_row)
            get_or_create_run_marketplace_attribution(run_id=run_id, owner_id=sub, workflow_id=payload.run_ctx.get("workflow_id"))
        except Exception:
            pass

    prov_used: Optional[str] = None
    model_used: Optional[str] = None

    try:
        try:
            masks = payload.run_ctx.get("verified_masks_by_media") if payload.run_ctx else None
            logger.info("[API] execute-plan-v2 start run_id=%s nodes=%d edges=%d dataset=%d verified_masks_media=%d",
                        run_id, len(pv2.graph.nodes), len(pv2.graph.edges), len(dataset_assets), len(masks or {}))
        except Exception:
            logger.info("[API] execute-plan-v2 start run_id=%s (stats unavailable)", run_id)
        artifacts = execute_plan_v2_dag(
            owner_id=sub,
            plan=pv2,
            run_ctx={**payload.run_ctx, "id": run_id},
            dataset_assets=dataset_assets,
            credit_iface=iface,
            run_id=run_id,
            on_event=_on_event,
            should_pause=lambda _: is_paused(run_id),
        )
        # Detect if execution was cancelled via the pause flag
        was_cancelled = is_paused(run_id)
        if was_cancelled:
            # Clear the pause flag
            set_paused(run_id, False)
            _on_event({"type": "execution_cancelled", "run_id": run_id, "credits_consumed": credits_consumed_total})
        if db_enabled():
            try:
                run_status = "cancelled" if was_cancelled else "completed"
                patch: Dict[str, Any] = {"status": run_status, "updated_at": now_iso()}
                try:
                    if credits_consumed_total > 0:
                        patch["credits_used"] = int(credits_consumed_total)
                        prov_used, model_used = _infer_primary_model_from_plan(pv2, payload.run_ctx or {})
                        if prov_used:
                            patch["provider"] = prov_used
                        if model_used:
                            patch["provider_model_id"] = model_used
                except Exception:
                    pass
                db_update("runs", run_id, patch)
            except Exception:
                pass
        try:
            if credits_consumed_total > 0:
                if prov_used is None and model_used is None:
                    prov_used, model_used = _infer_primary_model_from_plan(pv2, payload.run_ctx or {})
                if prov_used or model_used:
                    _on_event(
                        {
                            "type": "run_cost_metadata",
                            "run_id": run_id,
                            "provider_id": prov_used,
                            "model_id": model_used,
                            "credits_used": int(credits_consumed_total),
                        }
                    )
        except Exception:
            pass
        if credits_consumed_total > 0:
            try:
                write_run_profit_ledger(
                    owner_id=sub,
                    run_id=run_id,
                    workflow_id=payload.run_ctx.get("workflow_id"),
                    kind="plan_v2",
                    credits_used=int(credits_consumed_total),
                    provider_id=prov_used,
                    model_id=model_used,
                )
            except Exception:
                pass
        logger.info("[API] execute-plan-v2 complete run_id=%s artifacts=%d", run_id, len(artifacts))

        # Inspect artifacts for ui/error entries. When *all* artifacts are errors,
        # we treat the run as failed. When there is at least one non-error
        # artifact, we treat it as a partial success and surface the first error
        # as a warning while still returning success=True so that any generated
        # media is not discarded by the frontend.
        first_error_message: Optional[str] = None
        first_error_meta: Optional[Dict[str, Any]] = None
        has_non_error = False
        provider_fallback_warning: Optional[str] = None
        for art in artifacts:
            if not isinstance(art, dict):
                continue
            t = art.get("type")
            if t == "ui/error":
                if first_error_message is None:
                    meta = art.get("metadata") or {}
                    first_error_meta = meta if isinstance(meta, dict) else None
                    raw = meta.get("message") or meta.get("error") or meta.get("detail")
                    if raw is None:
                        raw = "PlanV2 execution failed"
                    first_error_message = str(raw)
            elif t == "ui/info":
                try:
                    meta = art.get("metadata") or {}
                    kind = meta.get("kind")
                    if kind == "provider_fallback":
                        if provider_fallback_warning is None:
                            raw_msg = meta.get("message")
                            if isinstance(raw_msg, str) and raw_msg.strip():
                                provider_fallback_warning = raw_msg.strip()
                            else:
                                from_p = meta.get("fallback_from_provider") or "replicate"
                                to_p = meta.get("fallback_to_provider") or "atlascloud"
                                to_m = meta.get("fallback_to_model")
                                base = (
                                    "The primary provider was unavailable. This step was automatically "
                                    "run on our backup provider so your generation can continue."
                                )
                                if to_m:
                                    provider_fallback_warning = f"{base} (from {from_p} to {to_p} model {to_m})."
                                else:
                                    provider_fallback_warning = f"{base} (from {from_p} to {to_p})."
                        continue
                except Exception:
                    pass
                has_non_error = True
            else:
                has_non_error = True

        try:
            if first_error_message:
                logger.info("[API] ErrorsAgent checking error: %s", str(first_error_message)[:200])
                raw_provider_error = None
                tool_name = None
                if isinstance(first_error_meta, dict):
                    raw_provider_error = first_error_meta.get("provider_error") or first_error_meta.get("error") or first_error_meta.get("detail")
                    tool_name = first_error_meta.get("tool")
                inferred_provider, inferred_model = _infer_primary_model_from_plan(pv2, payload.run_ctx or {})
                first_error_message = rewrite_workflow_error_for_user(
                    raw_provider_error or first_error_message,
                    provider_id=inferred_provider,
                    model_id=inferred_model,
                    tool_name=str(tool_name) if tool_name is not None else None,
                    current_message=first_error_message,
                )
                logger.info("[API] ErrorsAgent result: %s", str(first_error_message)[:200])
        except Exception as e:
            logger.warning("[API] ErrorsAgent rewrite failed: %s", e)
            pass

        # Hard failure only when *all* artifacts are errors (no successful
        # outputs). This preserves existing behavior for full failures while
        # allowing partial successes to return successfully.
        if first_error_message is not None and not has_non_error:
            logger.warning(
                "[API] execute-plan-v2 encountered ui/error artifact (no outputs): %s",
                first_error_message,
            )
            return {"success": False, "run_id": run_id, "error": first_error_message, "artifacts": artifacts}

        # For partial successes, carry the first error message (if any) as a
        # non-fatal warning so the frontend can notify the user without dropping
        # already-generated artifacts.
        warning_message: Optional[str] = (
            first_error_message if first_error_message is not None and has_non_error else None
        )
        if provider_fallback_warning:
            if warning_message and warning_message != provider_fallback_warning:
                warning_message = f"{provider_fallback_warning} Also: {warning_message}"
            else:
                warning_message = provider_fallback_warning

        # Server-side persistence: attach artifacts to workflow so generated media
        # is saved even if the frontend navigates away before the run completes.
        workflow_id = payload.run_ctx.get("workflow_id")
        step_id = payload.run_ctx.get("step_id")
        if workflow_id and step_id and db_enabled():
            try:
                persisted = attach_artifacts_to_workflow(
                    owner_id=sub,
                    workflow_id=workflow_id,
                    step_id=step_id,
                    artifacts=artifacts,
                    run_id=run_id,
                )
                logger.info(
                    "[API] execute-plan-v2 server-side persistence: workflow=%s step=%s success=%s",
                    workflow_id, step_id, persisted
                )
            except Exception as persist_err:
                # Non-fatal: log and continue. The frontend can still handle persistence.
                logger.warning(
                    "[API] execute-plan-v2 server-side persistence failed (non-fatal): %s",
                    str(persist_err)
                )

        # Log artifact types for debugging
        for idx, art in enumerate(artifacts):
            if isinstance(art, dict):
                logger.info("[API] execute-plan-v2 artifact[%d]: type=%s", idx, art.get("type"))
        
        # Normalize static:// → /static/ for browser rendering in verification preloaded selections
        def normalize_static_uri(u: str) -> str:
            if not u or not isinstance(u, str):
                return u
            if u.startswith("static://"):
                return "/static/" + u[len("static://"):].lstrip("/")
            return u
        
        normalized_artifacts = []
        for art in artifacts:
            if isinstance(art, dict) and art.get("type") == "ui/verify_auto_masks":
                meta = art.get("metadata") or {}
                preloaded = meta.get("preloaded_selections") or []
                norm_preloaded = []
                for ps in preloaded:
                    if not isinstance(ps, dict):
                        norm_preloaded.append(ps)
                        continue
                    bin_path = ps.get("selection_data", {}).get("binary_mask_path") or ps.get("binary_mask_path") or ""
                    web_path = normalize_static_uri(bin_path)
                    norm_ps = {
                        **ps,
                        "binary_mask_path": web_path,
                        "selection_data": {
                            **(ps.get("selection_data") or {}),
                            "binary_mask_path": web_path,
                        },
                    }
                    norm_preloaded.append(norm_ps)
                norm_art = {
                    **art,
                    "metadata": {**meta, "preloaded_selections": norm_preloaded},
                }
                normalized_artifacts.append(norm_art)
                logger.info("[API] execute-plan-v2 normalized verification artifact with %d preloaded selections", len(norm_preloaded))
                for idx, ps in enumerate(norm_preloaded[:3]):  # Log first 3
                    logger.info("[API] execute-plan-v2 preloaded[%d]: mediaId=%s, binary_mask_path=%s", 
                               idx, ps.get("mediaId"), ps.get("binary_mask_path"))
            else:
                normalized_artifacts.append(art)
        
        logger.info("[API] execute-plan-v2 returning %d artifacts to frontend", len(normalized_artifacts))
        response: Dict[str, Any] = {"success": True, "run_id": run_id, "artifacts": normalized_artifacts}
        if was_cancelled:
            response["cancelled"] = True
        if warning_message is not None:
            response["warning"] = warning_message
        return response
    except Exception as e:
        logger.exception("[API] execute-plan-v2 error run_id=%s: %s", run_id, str(e))
        _on_event({"type": "run_error", "message": str(e)})
        if db_enabled():
            try:
                patch_err: Dict[str, Any] = {"status": "failed", "error": str(e), "updated_at": now_iso()}
                if credits_consumed_total > 0:
                    patch_err["credits_used"] = int(credits_consumed_total)
                    if prov_used is None and model_used is None:
                        prov_used, model_used = _infer_primary_model_from_plan(pv2, payload.run_ctx or {})
                    if prov_used:
                        patch_err["provider"] = prov_used
                    if model_used:
                        patch_err["provider_model_id"] = model_used
                db_update("runs", run_id, patch_err)
            except Exception:
                pass
        if credits_consumed_total > 0:
            try:
                write_run_profit_ledger(
                    owner_id=sub,
                    run_id=run_id,
                    workflow_id=payload.run_ctx.get("workflow_id"),
                    kind="plan_v2",
                    credits_used=int(credits_consumed_total),
                    provider_id=prov_used,
                    model_id=model_used,
                )
            except Exception:
                pass
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/planner/validate-execution")
@limiter.limit(RATE_LIMIT_GLOBAL)
async def ai_validate_workflow_execution(
    payload: ValidateWorkflowExecutionRequest,
    request: Request,
    authorization: Optional[str] = Header(default=None)
) -> Dict[str, Any]:
    """
    Validate workflow execution readiness using LLM analysis.
    Returns smart, actionable feedback on what's blocking execution.
    """
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")

    # Preflight credits (consume 1 for validation LLM call - cheap model)
    plan_name = None
    try:
        plan_name = (
            (claims.get("user_metadata") or {}).get("plan")
            or (claims.get("app_metadata") or {}).get("plan")
        )
    except Exception:
        plan_name = None
    normalized_plan = (plan_name or "free").lower()
    guest_ref = None
    try:
        guest_ref = request.cookies.get("guest_ref") if normalized_plan in {"free", "anon", "anonymous"} else None
    except Exception:
        guest_ref = None
    ensure_defaults(sub, plan=normalized_plan, guest_ref=guest_ref)
    cur = get_credits(sub)
    if cur <= 0:
        raise HTTPException(status_code=403, detail="Insufficient credits. Upgrade to continue.")
    consume_credits(sub, 1)

    # Build deps
    deps = WorkflowDependencies(task=payload.workflow_intent, chat_history=[])
    steps_models = [WorkflowStep(**s) for s in payload.steps]

    try:
        result = await validate_workflow_execution(
            workflow_intent=payload.workflow_intent,
            steps=steps_models,
            graph_spec=payload.graph_spec,
            step_node_map=payload.step_node_map,
            step_contexts=payload.step_contexts,
            deps=deps,
            model=payload.llm_model,
        )
        
        # Return result (ValidationResult or ValidationFailed)
        return result.model_dump()
    except Exception as e:
        logger.exception("[API] validate-execution error: %s", str(e))
        # Fallback: basic validation result
        return {
            "ready": False,
            "blockers": [],
            "warnings": [f"Validation agent error: {str(e)}"],
            "suggestions": ["Try executing anyway - validation may recover"],
            "summary": "Validation check failed, but execution may still succeed"
        }


@router.post("/runs/{run_id}/cancel")
@limiter.limit(RATE_LIMIT_GLOBAL)
def ai_cancel_run(request: Request, run_id: str, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    """Cancel a running execution. Sets the pause flag so the materializer stops,
    deducts a 1-credit cancellation fee, and marks the run as cancelled."""
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token")
    already_paused = is_paused(run_id)
    # Signal the materializer loop to stop
    set_paused(run_id, True)
    if not already_paused:
        # Deduct 1-credit cancellation fee once per run cancellation.
        try:
            consume_credits(sub, 1)
        except Exception:
            pass
    # Publish cancel event for SSE listeners
    publish_event(run_id, {"type": "execution_cancelled", "run_id": run_id})
    logger.info("[API] Run %s cancelled by user %s already_paused=%s", run_id, sub, already_paused)
    return {"run_id": run_id, "cancelled": True}


@router.post("/runs/{run_id}/pause")
@limiter.limit(RATE_LIMIT_GLOBAL)
def ai_pause_run(request: Request, run_id: str, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    set_paused(run_id, True)
    return {"run_id": run_id, "paused": True}


@router.post("/runs/{run_id}/resume")
@limiter.limit(RATE_LIMIT_GLOBAL)
def ai_resume_run(request: Request, run_id: str, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    set_paused(run_id, False)
    return {"run_id": run_id, "paused": False}
