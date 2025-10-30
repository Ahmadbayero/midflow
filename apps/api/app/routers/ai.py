from typing import Dict, Any, Optional, Tuple
import os
import logging
from fastapi import APIRouter, Header, HTTPException, Request
from starlette.responses import StreamingResponse
import uuid

from ..celery_client import celery_app, record_task
from ..schemas import (
    CreateWorkflowRequest,
    RefineWorkflowRequest,
    PlanExecutionRequest,
    ExecuteWorkflowRequest,
    OrchestrateBatchCutoutsRequest,
    OrchestrateAutoMaskAndCutoutRequest,
    BuildAutoMaskCutoutPlanRequest,
    BuildPlanV2LLMRequest,
    ExecutePlanV2Request,
    BuildPlanFromStepsRequest,
    ValidateWorkflowExecutionRequest,
)
from ..auth import get_bearer_token
from ..routers.auth import verify_any_token
from ..db import db_enabled, db_insert, db_update, now_iso
from ..redis_client import ensure_defaults, get_credits, consume_credits, publish_event, get_events, set_paused, is_paused
from ai.executor.orchestrator import (
    execute_batch_cutouts_with_masks,
    CreditIface,
)
from ai.agents.planner_v2 import build_scatter_inpaint_plan
from ai.agents.plan_v2_llm import build_plan_v2_with_llm, build_plan_v2_from_steps, PlanV2PlannerDeps
from ai.executor.materializer import execute_plan_v2, execute_plan_v2_generic, execute_plan_v2_dag
from ai.executor.tool_registry import get_registry
from shared.models.plan_v2 import PlanV2
from ..redis_client import sse_event_stream
from shared.deps.model_config import get_all_models
from shared.deps.workflow import WorkflowDependencies
from shared.models.workflow import WorkflowStep, UploadedMediaContext, Workflow, WorkflowGenerationFailed
from ai.agents.workflow_agent import refine_workflow_with_media_context
from ai.agents.validation_agent import validate_workflow_execution

router = APIRouter(prefix="/v1/ai", tags=["ai"])
logger = logging.getLogger(__name__)

# Feature flag: disable legacy workflow endpoints by default
LEGACY_API_ENABLED = (os.getenv("ENABLE_LEGACY_API", "").strip().lower() in {"1", "true", "yes"})

# MVP allowlist and plan validator
MVP_ALLOWED_TOOLS = {
    "vision.apply_cutouts_with_masks",
    "vision.apply_cutouts_with_masks_batch",
    "image.gen.inpaint_batch",
    "image.gen.upscale_batch",
    "image.gen.text_to_image_batch",
    "image.gen.text_to_image_sequential",
}

def _validate_mvp_plan(pv2: PlanV2) -> Tuple[bool, Optional[str]]:
    try:
        # Node type gate
        for n in pv2.graph.nodes:
            t = getattr(n, "type", None)
            if t not in {"scatter", "tool", "gather", "export"}:
                return False, f"Unsupported node type: {t}"
            if t == "tool":
                tool_name = getattr(n, "tool", None)
                if not isinstance(tool_name, str) or tool_name not in MVP_ALLOWED_TOOLS:
                    return False, f"Tool not allowed: {tool_name}"
        # Allow any combination of inpaint and cutout tools. Some flows are inpaint-only; others may be cutout-only by request.
        return True, None
    except Exception as e:
        return False, str(e)


@router.get("/models")
def ai_models(authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    """Return resolved models by role. Useful for debugging credit usage and central changes.

    NOTE: If exposing publicly, consider adding auth or rate-limiting.
    """
    try:
        models = get_all_models()
    except Exception:
        models = {}
    provider = "openrouter" if os.getenv("OPENROUTER_API_KEY") else ("openai" if os.getenv("OPENAI_API_KEY") else "unknown")
    return {"models": models, "provider": provider}


@router.post("/create-workflow")
def ai_create_workflow(payload: CreateWorkflowRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    if not LEGACY_API_ENABLED:
        raise HTTPException(status_code=410, detail="Deprecated. Use /v1/ai/planner/build-plan-v2-llm and /v1/ai/planner/execute-plan-v2.")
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


@router.post("/refine-workflow")
def ai_refine_workflow(payload: RefineWorkflowRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    if not LEGACY_API_ENABLED:
        raise HTTPException(status_code=410, detail="Deprecated. Use /v1/ai/planner/build-plan-v2-llm and /v1/ai/planner/execute-plan-v2.")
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
        "tasks.refine_workflow",
        kwargs={
            "original_task": payload.original_task,
            "current_steps": payload.current_steps,
            "media_contexts": payload.media_contexts or [],
            "chat_history": payload.chat_history or [],
            "llm_model": payload.llm_model,
            "previous_graph_spec": payload.previous_graph_spec,
        },
    )
    record_task(task.id, "ai.refine_workflow", payload.model_dump(), owner_id=sub)
    return {"task_id": task.id, "status": "queued"}


@router.post("/plan-execution")
def ai_plan_execution(payload: PlanExecutionRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    if not LEGACY_API_ENABLED:
        raise HTTPException(status_code=410, detail="Deprecated. Use /v1/ai/planner/build-plan-v2-llm and /v1/ai/planner/execute-plan-v2.")
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    # Determine plan and enforce credits for ALL plans (1 credit per request)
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
    cur = get_credits(sub)
    if cur <= 0:
        raise HTTPException(status_code=403, detail="Insufficient credits. Upgrade to continue.")
    consume_credits(sub, 1)
    task = celery_app.send_task("tasks.plan_execution", kwargs={"steps": payload.steps})
    record_task(task.id, "ai.plan_execution", payload.model_dump(), owner_id=sub)
    return {"task_id": task.id, "status": "queued"}


@router.post("/execute-workflow")
def ai_execute_workflow(payload: ExecuteWorkflowRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    if not LEGACY_API_ENABLED:
        raise HTTPException(status_code=410, detail="Deprecated. Use /v1/ai/planner/execute-plan-v2.")
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    claims = verify_any_token(token)
    sub = claims.get("sub") or None
    if not sub:
        raise HTTPException(status_code=401, detail="Invalid token: missing sub claim")
    # Determine plan and enforce credits for ALL plans (1 credit per LLM execution)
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
    cur = get_credits(sub)
    if cur <= 0:
        raise HTTPException(status_code=403, detail="Insufficient credits. Upgrade to continue.")
    consume_credits(sub, 1)
    # If a PlanV2 graph_spec is present, prefer orchestrator execution path (PlanV2 + MCP)
    if payload.graph_spec:
        # Prepare run context
        run_id = payload.run_id or str(uuid.uuid4())

        pv2 = None
        try:
            pv2 = PlanV2(**payload.graph_spec)
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Invalid graph_spec: {str(e)}")

        # Derive dataset assets
        if payload.dataset_assets and len(payload.dataset_assets) > 0:
            dataset_assets = [
                {"media_id": a.media_id, "image_uri": a.image_uri}
                for a in payload.dataset_assets
            ]
        else:
            # For now, require dataset_assets from the caller for PlanV2 execution
            raise HTTPException(status_code=400, detail="dataset_assets are required when using graph_spec")

        # Wire credit interface for orchestrator
        iface = CreditIface(get_credits=get_credits, consume_credits=consume_credits)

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
                wf = payload.workflow_id
                try:
                    if wf:
                        uuid.UUID(str(wf))
                        run_row["workflow_id"] = wf
                except Exception:
                    pass
                db_insert("runs", run_row)
            except Exception:
                pass

        try:
            artifacts = execute_plan_v2_dag(
                owner_id=sub,
                plan=pv2,
                run_ctx={**(payload.run_ctx or {}), "id": run_id, "workflow_id": payload.workflow_id},
                dataset_assets=dataset_assets,
                credit_iface=iface,
                run_id=run_id,
                on_event=_on_event,
                should_pause=lambda _: is_paused(run_id),
            )
            if db_enabled():
                try:
                    db_update("runs", run_id, {"status": "completed", "updated_at": now_iso()})
                except Exception:
                    pass
            return {"success": True, "run_id": run_id, "artifacts": artifacts}
        except Exception as e:
            _on_event({"type": "run_error", "message": str(e)})
            if db_enabled():
                try:
                    db_update("runs", run_id, {"status": "failed", "error": str(e), "updated_at": now_iso()})
                except Exception:
                    pass
            raise HTTPException(status_code=500, detail=str(e))

    # Legacy path: queue Celery execution agent
    if payload.workflow_id and db_enabled():
        try:
            run_id = str(uuid.uuid4())
            run = {
                "id": run_id,
                "workflow_id": payload.workflow_id,
                "status": "queued",
                "created_at": now_iso(),
            }
            run["owner_id"] = sub
            db_insert("runs", run)
        except Exception:
            # Non-fatal: run list won't show until task updates
            pass

    task = celery_app.send_task(
        "tasks.execute_workflow",
        kwargs={
            "plan": payload.plan,
            "workflow_id": payload.workflow_id,
            "llm_model": payload.llm_model,
            "owner_id": sub,
        },
    )
    record_task(task.id, "ai.execute_workflow", payload.model_dump(), owner_id=sub, workflow_id=payload.workflow_id)
    return {"task_id": task.id, "status": "queued"}


@router.post("/orchestrate/batch-cutouts")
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
        except Exception:
            pass

    # Wire credit interface for orchestrator
    iface = CreditIface(get_credits=get_credits, consume_credits=consume_credits)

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
                db_update("runs", run_id, {"status": "completed", "updated_at": now_iso()})
            except Exception:
                pass
        return {"success": True, "run_id": run_id, "artifacts": artifacts}
    except Exception as e:
        _on_event({"type": "run_error", "message": str(e)})
        if db_enabled():
            try:
                db_update("runs", run_id, {"status": "failed", "error": str(e), "updated_at": now_iso()})
            except Exception:
                pass
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/orchestrate/auto-mask-and-cutout")
def ai_orchestrate_auto_mask_and_cutout(payload: OrchestrateAutoMaskAndCutoutRequest, request: Request, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    from fastapi import HTTPException
    raise HTTPException(status_code=410, detail="Disabled in MVP")


@router.get("/runs/{run_id}/events")
def ai_get_run_events(run_id: str, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    # We don't strictly check owner here in this sample; add ownership check if needed
    return {"run_id": run_id, "events": get_events(run_id)}


@router.get("/runs/{run_id}/events/stream")
def ai_stream_run_events(run_id: str, authorization: Optional[str] = Header(default=None)) -> StreamingResponse:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    return StreamingResponse(sse_event_stream(run_id), media_type="text/event-stream")


@router.post("/planner/build-auto-mask-cutout-plan")
def ai_build_auto_mask_cutout_plan(payload: BuildAutoMaskCutoutPlanRequest, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    raise HTTPException(status_code=410, detail="Disabled in MVP")


@router.post("/planner/build-plan-v2-llm")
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


@router.post("/planner/refine-steps")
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
    if get_credits(sub) <= 0:
        raise HTTPException(status_code=403, detail="Insufficient credits. Upgrade to continue.")

    run_id = payload.run_id or payload.run_ctx.get("id") or str(uuid.uuid4())
    pv2 = PlanV2(**payload.plan)
    ok, reason = _validate_mvp_plan(pv2)
    if not ok:
        raise HTTPException(status_code=400, detail=f"Plan rejected by MVP validator: {reason}")
    dataset_assets = [
        {"media_id": a.media_id, "image_uri": a.image_uri}
        for a in payload.dataset_assets
    ]
    iface = CreditIface(get_credits=get_credits, consume_credits=consume_credits)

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
        except Exception:
            pass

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
        if db_enabled():
            try:
                db_update("runs", run_id, {"status": "completed", "updated_at": now_iso()})
            except Exception:
                pass
        logger.info("[API] execute-plan-v2 complete run_id=%s artifacts=%d", run_id, len(artifacts))
        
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
        return {"success": True, "run_id": run_id, "artifacts": normalized_artifacts}
    except Exception as e:
        logger.exception("[API] execute-plan-v2 error run_id=%s: %s", run_id, str(e))
        _on_event({"type": "run_error", "message": str(e)})
        if db_enabled():
            try:
                db_update("runs", run_id, {"status": "failed", "error": str(e), "updated_at": now_iso()})
            except Exception:
                pass
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/planner/validate-execution")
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


@router.post("/runs/{run_id}/pause")
def ai_pause_run(run_id: str, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    set_paused(run_id, True)
    return {"run_id": run_id, "paused": True}


@router.post("/runs/{run_id}/resume")
def ai_resume_run(run_id: str, authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    token = get_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")
    set_paused(run_id, False)
    return {"run_id": run_id, "paused": False}
