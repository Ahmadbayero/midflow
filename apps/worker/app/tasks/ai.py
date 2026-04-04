from typing import Any, Dict, List, Optional
import asyncio
import os

from app.celery_app import celery_app

from shared.deps.workflow import WorkflowDependencies
from shared.models.workflow import (
    WorkflowStep,
    Workflow,
    WorkflowGenerationFailed,
)

# New lightweight arranger agent
from ai.agents.workflow_arranger import (
    arrange_workflow_with_configs,
    build_steps_from_configs,
    build_workflow_spec_from_configs,
)
from ai.agents.prompts_parameters_agent import enrich_prompt_parameters_for_workflow

# Deterministic compiler (no LLM)
from ai.agents.workflow_spec_compiler import build_plan_v2_from_spec
from shared.models.workflow_spec import WorkflowSpec

# Legacy imports for fallback (can be removed later)
from ai.agents.workflow_agent import (
    create_workflow as _create_workflow_agent,
)
from ai.agents.plan_v2_llm import build_plan_v2_from_steps, PlanV2PlannerDeps, PlanV2BuildFailed
from shared.models.plan_v2 import PlanV2
from ai.agents.planner_v2 import build_scatter_inpaint_plan
from ai.agents.video_clone_analyzer import analyze_reference_media_for_cloning


def _get_llm_timeout_sec(default: int = 60) -> int:
    """Parse LLM_TIMEOUT_SEC robustly, falling back to default if unset/invalid."""
    _env = (os.getenv("LLM_TIMEOUT_SEC", "") or "").strip()
    try:
        return int(_env) if _env else default
    except ValueError:
        return default


@celery_app.task(name="tasks.create_workflow")
def create_workflow_task(task: str, chat_history: Optional[List[Dict[str, Any]]] = None, llm_model: Optional[str] = None) -> Dict[str, Any]:
    """
    Create a workflow from a user's task description.
    
    New approach (component-arranger):
    1. LLM arranges components (one lightweight call)
    2. Deterministic step building
    3. Deterministic spec building
    4. Deterministic PlanV2 compilation (no second LLM call)
    """
    try:
        AGENT_TIMEOUT_SEC = _get_llm_timeout_sec(30)  # Reduced timeout since arranger is simpler
        print(f"[worker] create_workflow_task.start task='{task[:50]}...' timeout_sec={AGENT_TIMEOUT_SEC}", flush=True)
        
        # Step 1: Use the lightweight arranger agent to get component configs
        # This includes kind, prompt, title from the LLM
        try:
            step_configs = arrange_workflow_with_configs(task, model=llm_model)
            step_kinds = [s.get("kind") for s in step_configs]
            print(f"[worker] create_workflow_task.arranged step_kinds={step_kinds}", flush=True)
        except Exception as arrange_err:
            print(f"[worker] create_workflow_task.arrange_failed: {arrange_err}", flush=True)
            return {"success": False, "error": f"Failed to arrange workflow components: {arrange_err}"}
        
        if not step_configs:
            return {"success": False, "error": "Could not determine workflow components for the given task"}
        
        try:
            enriched_step_configs = enrich_prompt_parameters_for_workflow(task, step_configs, model=llm_model)
            if enriched_step_configs:
                step_configs = enriched_step_configs
            enriched_kinds = [s.get("kind") for s in step_configs]
            print(f"[worker] create_workflow_task.prompt_params_enriched step_kinds={enriched_kinds}", flush=True)
        except Exception as enrich_err:
            print(f"[worker] create_workflow_task.prompt_params_failed: {enrich_err}", flush=True)
        
        # Step 2: Build Step objects from the configs (includes LLM-provided prompts/titles)
        steps_data = build_steps_from_configs(
            step_configs=step_configs,
            user_request=task,
            provider_id="replicate",
            model_id="bytedance/seedream-4",
        )
        print(f"[worker] create_workflow_task.steps_built count={len(steps_data)}", flush=True)
        
        # Step 3: Build WorkflowSpec from the configs (uses ${step.<id>.<key>} placeholders)
        spec_data = build_workflow_spec_from_configs(
            step_configs=step_configs,
            user_request=task,
            workflow_name=task[:80] if len(task) <= 80 else task[:77] + "...",
            provider_id="replicate",
            model_id="bytedance/seedream-4",
        )
        
        # Step 4: Compile the spec into a PlanV2 graph (deterministic, no LLM)
        try:
            spec = WorkflowSpec(**spec_data)
            plan_v2 = build_plan_v2_from_spec(spec, dataset_key="dataset.assets")
            graph_spec = plan_v2.model_dump(by_alias=True)
            print(f"[worker] create_workflow_task.compiled nodes={len(plan_v2.graph.nodes)}", flush=True)
        except Exception as compile_err:
            print(f"[worker] create_workflow_task.compile_failed: {compile_err}", flush=True)
            # Use a simple fallback graph
            try:
                fallback = build_scatter_inpaint_plan(dataset_key="dataset.assets")
                graph_spec = fallback.model_dump(by_alias=True)
            except Exception:
                graph_spec = None
        
        # Build the final workflow response
        workflow_data = {
            "id": None,  # Will be assigned on save
            "name": spec_data.get("name", task[:80]),
            "request": task,
            "steps": steps_data,
            "graph_spec": graph_spec,
        }
        
        print(f"[worker] create_workflow_task.success steps={len(steps_data)}", flush=True)
        return {"success": True, "workflow": workflow_data}
        
    except Exception as e:
        print(f"[worker] create_workflow_task.error: {e}", flush=True)
        return {"success": False, "error": str(e)}


@celery_app.task(name="tasks.video_clone_analyze")
def video_clone_analyze_task(
    *,
    video_uri: Optional[str] = None,
    image_uris: Optional[List[str]] = None,
    brand_description: Optional[str] = None,
    target_audience: Optional[str] = None,
    max_scenes: int = 10,
    llm_model: Optional[str] = None,
) -> Dict[str, Any]:
    """Analyze a reference video for cloning using OpenRouter Gemini 3 Pro.

    Returns a structured JSON object with scenes and global_style suitable for
    auto-filling prompts in the Video Cloning template.
    """
    try:
        print(
            f"[worker] video_clone_analyze_task.start video_uri='{video_uri}' image_count={len(image_uris or [])} max_scenes={max_scenes}",
            flush=True,
        )
        analysis = analyze_reference_media_for_cloning(
            video_uri=video_uri,
            image_uris=image_uris or [],
            brand_description=brand_description or "",
            target_audience=target_audience or "",
            max_scenes=max_scenes or 10,
            model=llm_model,
        )
        print(
            f"[worker] video_clone_analyze_task.success scenes={len(analysis.get('scenes') or [])}",
            flush=True,
        )
        return {"success": True, "analysis": analysis}
    except Exception as e:
        print(f"[worker] video_clone_analyze_task.error: {e}", flush=True)
        return {"success": False, "error": str(e)}
