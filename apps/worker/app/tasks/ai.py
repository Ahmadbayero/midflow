from typing import Any, Dict, List, Optional
import asyncio
import os

from app.celery_app import celery_app
 

from shared.deps.workflow import WorkflowDependencies
from shared.models.workflow import (
    WorkflowStep,
    UploadedMediaContext,
    Workflow,
    WorkflowGenerationFailed,
)

from ai.agents.workflow_agent import (
    create_workflow as _create_workflow_agent,
    refine_workflow_with_media_context as _refine_workflow_agent,
)
from ai.legacy.agents.execution_planner import (
    get_execution_planner_agent,
    ExecutionPlannerDependencies,
    ExecutionPlannerOutput,
)
from ai.legacy.agents.execution_agent import get_execution_agent

# Step-first PlanV2 planner (build/refine DAG from UI steps)
from ai.agents.plan_v2_llm import build_plan_v2_from_steps, PlanV2PlannerDeps, PlanV2BuildFailed
from shared.models.plan_v2 import PlanV2
from ai.agents.planner_v2 import build_scatter_inpaint_plan

# Feature flag: disable legacy workflow agents by default to favor PlanV2 + MCP
LEGACY_API_ENABLED = (os.getenv("ENABLE_LEGACY_API", "").strip().lower() in {"1", "true", "yes"})


def _get_llm_timeout_sec(default: int = 60) -> int:
    """Parse LLM_TIMEOUT_SEC robustly, falling back to default if unset/invalid."""
    _env = (os.getenv("LLM_TIMEOUT_SEC", "") or "").strip()
    try:
        return int(_env) if _env else default
    except ValueError:
        return default


@celery_app.task(name="tasks.create_workflow")
def create_workflow_task(task: str, chat_history: Optional[List[Dict[str, Any]]] = None, llm_model: Optional[str] = None) -> Dict[str, Any]:
    if not LEGACY_API_ENABLED:
        return {"success": False, "error": "Deprecated: legacy workflow API disabled. Use PlanV2 + MCP endpoints instead."}
    deps = WorkflowDependencies(task=task, chat_history=chat_history or [])
    try:
        AGENT_TIMEOUT_SEC = _get_llm_timeout_sec(60)
        print("[worker] create_workflow_task.start", {"timeout_sec": AGENT_TIMEOUT_SEC}, flush=True)
        try:
            result = asyncio.run(asyncio.wait_for(_create_workflow_agent(task, deps, model=llm_model), timeout=AGENT_TIMEOUT_SEC))
        except asyncio.TimeoutError:
            print("[worker] create_workflow_task.timeout", {"timeout_sec": AGENT_TIMEOUT_SEC}, flush=True)
            return {"success": False, "error": f"Workflow creation timed out after {AGENT_TIMEOUT_SEC}s"}
        if isinstance(result, Workflow):
            # Enforce: selection editor step for removal flows (post-process guard)
            try:
                steps_models: List[WorkflowStep] = list(result.steps or [])
                t = (task or "").lower()
                removal_intent = any(k in t for k in ["remove", "remove subject", "remove object", "remove background", "erase", "cut out", "cutout"])
                if removal_intent:
                    has_editor = False
                    for s in steps_models:
                        try:
                            if bool(getattr(s, "requires_editor_input", False)):
                                mode = (getattr(s, "editor_mode", "") or "").lower()
                                title = (getattr(s, "title", "") or "").lower()
                                if mode == "foreground_selection" or "selection" in title:
                                    has_editor = True
                                    break
                        except Exception:
                            continue
                    if not has_editor:
                        upload_idx = None
                        upload_id = None
                        for i, s in enumerate(steps_models):
                            if getattr(s, "component_type", None) == "upload":
                                upload_idx = i
                                upload_id = getattr(s, "id", None)
                                break
                        if upload_idx is not None and upload_id:
                            existing_ids = {getattr(s, "id", "") for s in steps_models}
                            # Prefer an id aligned with position if available
                            base = f"step_{upload_idx + 2}_editor"
                            sid = base
                            suffix = 2
                            while sid in existing_ids:
                                sid = f"{base}_{suffix}"
                                suffix += 1
                            sel = WorkflowStep(
                                id=sid,
                                title="Make Selection on Exemplar",
                                description="Mark the region to remove.",
                                component_type="button_action",
                                required_parameters=[],
                                requires_editor_input=True,  # type: ignore
                                editor_mode="foreground_selection",  # type: ignore
                                editor_prompt="Draw a selection around the subject/object to remove.",  # type: ignore
                                media_source_step_id=upload_id,  # type: ignore
                            )
                            steps_models.insert(upload_idx + 1, sel)
                            result.steps = steps_models
            except Exception:
                pass

            # Build initial PlanV2 graph_spec from steps (step-first)
            steps_list: List[Dict[str, Any]] = [s.model_dump() for s in (result.steps or [])]
            deps_planner = PlanV2PlannerDeps(
                allowed_tools=[
                    "vision.apply_cutouts_with_masks",
                    "vision.apply_cutouts_with_masks_batch",
                    "image.gen.inpaint_batch",
                ],
                dataset_summary=None,
            )
            try:
                plan_timeout = _get_llm_timeout_sec(45)
                plan_result = asyncio.run(
                    asyncio.wait_for(
                        build_plan_v2_from_steps(
                            steps=steps_list,
                            dataset_key="dataset.assets",
                            deps=deps_planner,
                            previous_plan=None,
                            model=llm_model,
                        ),
                        timeout=plan_timeout,
                    )
                )
                if isinstance(plan_result, PlanV2):
                    result.graph_spec = plan_result.model_dump(by_alias=True)
                elif isinstance(plan_result, PlanV2BuildFailed):
                    fallback = build_scatter_inpaint_plan(dataset_key="dataset.assets")
                    result.graph_spec = fallback.model_dump(by_alias=True)
                else:
                    fallback = build_scatter_inpaint_plan(dataset_key="dataset.assets")
                    result.graph_spec = fallback.model_dump(by_alias=True)
            except Exception:
                try:
                    fallback = build_scatter_inpaint_plan(dataset_key="dataset.assets")
                    result.graph_spec = fallback.model_dump(by_alias=True)
                except Exception:
                    result.graph_spec = None

            workflow_data = result.model_dump()
            return {"success": True, "workflow": workflow_data}
        elif isinstance(result, WorkflowGenerationFailed):
            return {"success": False, "error": result.reason, "suggestions": getattr(result, "suggestions", None)}
        else:
            return {"success": False, "error": f"Unexpected result type: {type(result)}"}
    except Exception as e:
        return {"success": False, "error": str(e)}


@celery_app.task(name="tasks.refine_workflow")
def refine_workflow_task(
    original_task: str,
    current_steps: List[Dict[str, Any]],
    media_contexts: Optional[List[Dict[str, Any]]] = None,
    chat_history: Optional[List[Dict[str, Any]]] = None,
    llm_model: Optional[str] = None,
    previous_graph_spec: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if not LEGACY_API_ENABLED:
        return {"success": False, "error": "Deprecated: legacy workflow API disabled. Use PlanV2 + MCP endpoints instead."}
    deps = WorkflowDependencies(task=original_task, chat_history=chat_history or [])
    steps_models = [WorkflowStep(**s) for s in (current_steps or [])]
    media_ctx_models = [UploadedMediaContext(**m) for m in (media_contexts or [])]
    try:
        AGENT_TIMEOUT_SEC = _get_llm_timeout_sec(60)
        print("[worker] refine_workflow_task.start", {"timeout_sec": AGENT_TIMEOUT_SEC, "steps": len(steps_models), "media_ctx": len(media_ctx_models)}, flush=True)
        try:
            result = asyncio.run(
                asyncio.wait_for(
                    _refine_workflow_agent(
                        original_task=original_task,
                        current_workflow_steps=steps_models,
                        media_contexts=media_ctx_models,
                        deps=deps,
                        model=llm_model,
                    ),
                    timeout=AGENT_TIMEOUT_SEC,
                )
            )
        except asyncio.TimeoutError:
            print("[worker] refine_workflow_task.timeout", {"timeout_sec": AGENT_TIMEOUT_SEC}, flush=True)
            return {"success": False, "error": f"Workflow refinement timed out after {AGENT_TIMEOUT_SEC}s"}
        if isinstance(result, Workflow):
            # Refine PlanV2 graph_spec using previous_graph_spec when provided
            steps_list: List[Dict[str, Any]] = [s.model_dump() for s in (result.steps or [])]
            deps_planner = PlanV2PlannerDeps(
                allowed_tools=[
                    "vision.apply_cutouts_with_masks",
                    "vision.apply_cutouts_with_masks_batch",
                    "image.gen.inpaint_batch",
                ],
                dataset_summary=None,
            )
            try:
                plan_timeout = _get_llm_timeout_sec(45)
                plan_result = asyncio.run(
                    asyncio.wait_for(
                        build_plan_v2_from_steps(
                            steps=steps_list,
                            dataset_key="dataset.assets",
                            deps=deps_planner,
                            previous_plan=previous_graph_spec,
                            model=llm_model,
                        ),
                        timeout=plan_timeout,
                    )
                )
                if hasattr(plan_result, "model_dump"):
                    # PlanV2
                    result.graph_spec = plan_result.model_dump(by_alias=True)
                else:
                    # BuildFailed -> fallback deterministic minimal plan
                    fallback = build_scatter_inpaint_plan(dataset_key="dataset.assets")
                    result.graph_spec = fallback.model_dump(by_alias=True)
            except Exception:
                try:
                    fallback = build_scatter_inpaint_plan(dataset_key="dataset.assets")
                    result.graph_spec = fallback.model_dump(by_alias=True)
                except Exception:
                    result.graph_spec = None

            return {"success": True, "workflow": result.model_dump()}
        elif isinstance(result, WorkflowGenerationFailed):
            return {"success": False, "error": result.reason}
        else:
            return {"success": False, "error": f"Unexpected result type: {type(result)}"}
    except Exception as e:
        return {"success": False, "error": str(e)}


@celery_app.task(name="tasks.plan_execution")
def plan_execution_task(steps: List[Dict[str, Any]]) -> Dict[str, Any]:
    if not LEGACY_API_ENABLED:
        return {"success": False, "error": "Deprecated: legacy workflow API disabled. Use PlanV2 + MCP endpoints instead."}
    steps_map: Dict[str, WorkflowStep] = {s["id"]: WorkflowStep(**s) for s in steps if "id" in s}
    agent = get_execution_planner_agent()
    try:
        import json as _json

        # Compact steps JSON to reduce tokens
        steps_json = _json.dumps(steps, separators=(",", ":"))
        user_prompt = (
            "Analyze the following workflow steps (JSON array) and produce the 'results' mapping as specified.\n\n"
            + steps_json
        )
        AGENT_TIMEOUT_SEC = _get_llm_timeout_sec(60)
        print("[worker] plan_execution_task.start", {"timeout_sec": AGENT_TIMEOUT_SEC, "steps": len(steps_map)}, flush=True)
        try:
            result = asyncio.run(
                asyncio.wait_for(
                    agent.run(user_prompt, deps=ExecutionPlannerDependencies(steps=steps_map)),
                    timeout=AGENT_TIMEOUT_SEC,
                )
            )
        except asyncio.TimeoutError:
            print("[worker] plan_execution_task.timeout", {"timeout_sec": AGENT_TIMEOUT_SEC}, flush=True)
            return {"success": False, "error": f"Execution planning timed out after {AGENT_TIMEOUT_SEC}s"}
        if hasattr(result, "output"):
            output = result.output
            return {"success": True, "plan": output.model_dump() if hasattr(output, "model_dump") else output}
        return {"success": False, "error": "No output from planner"}
    except Exception as e:
        return {"success": False, "error": str(e)}


@celery_app.task(name="tasks.execute_workflow")
def execute_workflow_task(
    plan: Dict[str, Any],
    workflow_id: Optional[str] = None,
    llm_model: Optional[str] = None,
    owner_id: Optional[str] = None,
) -> Dict[str, Any]:
    if not LEGACY_API_ENABLED:
        return {"success": False, "workflow_id": workflow_id, "error": "Deprecated: legacy workflow API disabled. Use PlanV2 + MCP endpoints instead."}
    try:
        agent = get_execution_agent(model=llm_model)
        import json as _json

        # Compact plan to only include tool_name and parameters to minimize tokens
        raw_results = plan.get("results", {}) or {}
        results_compact: Dict[str, Any] = {}
        if isinstance(raw_results, dict):
            for k, v in raw_results.items():
                if isinstance(v, dict):
                    tn = v.get("tool_name")
                    params = v.get("parameters", {})
                    results_compact[str(k)] = {"tool_name": tn, "parameters": params}
        compact_plan = {"results": results_compact}
        plan_json = _json.dumps(compact_plan, separators=(",", ":"))
        user_prompt = (
            "Execute the workflow plan. Use the tool_name and parameters from the JSON below exactly as provided.\n\n"
            f"Plan (JSON):\n{plan_json}"
        )
        deps = ExecutionPlannerOutput(results=raw_results)
        AGENT_TIMEOUT_SEC = _get_llm_timeout_sec(60)
        print("[worker] execute_workflow_task.start", {"timeout_sec": AGENT_TIMEOUT_SEC, "workflow_id": workflow_id, "owner_id": owner_id}, flush=True)
        try:
            result = asyncio.run(asyncio.wait_for(agent.run(user_prompt, deps=deps), timeout=AGENT_TIMEOUT_SEC))
        except asyncio.TimeoutError:
            print("[worker] execute_workflow_task.timeout", {"timeout_sec": AGENT_TIMEOUT_SEC, "workflow_id": workflow_id}, flush=True)
            return {"success": False, "workflow_id": workflow_id, "error": f"Execution timed out after {AGENT_TIMEOUT_SEC}s"}
        if hasattr(result, "output"):
            output = result.output
            payload = output.model_dump() if hasattr(output, "model_dump") else output
            # Do not upload to Supabase here; defer uploads until workflow save/update.
            # Payload should carry only local output paths (e.g., under /static/processed/...)
            return {"success": True, "workflow_id": workflow_id, "result": payload}
        return {"success": False, "workflow_id": workflow_id, "error": "No output from execution agent"}
    except Exception as e:
        return {"success": False, "workflow_id": workflow_id, "error": str(e)}
