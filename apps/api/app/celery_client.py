import os
import logging
import uuid
from typing import Dict, Any, Optional
from celery import Celery
from celery.result import AsyncResult
from .config import REDIS_URL
from ai.agents.errors_agent import rewrite_workflow_error_for_user
from .db import db_enabled, db_insert, db_update, now_iso, db_select_where
from .profit_ledger import write_run_profit_ledger
from .redis_client import add_credits, consume_credits

# Set up logging
logger = logging.getLogger(__name__)

celery_app = Celery("selectiontool-api", broker=REDIS_URL, backend=REDIS_URL)

_TASK_RECORDS_FALLBACK: Dict[str, Dict[str, Any]] = {}


def record_task(
    task_id: str,
    task_type: str,
    payload: Dict[str, Any],
    owner_id: Optional[str] = None,
    workflow_id: Optional[str] = None,
    step_id: Optional[str] = None,
) -> None:
    rec = {
        "id": task_id,
        "type": task_type,
        "payload": payload,
        "status": "queued",
        "created_at": now_iso(),
    }
    if owner_id is not None:
        rec["owner_id"] = owner_id
    # Only add workflow_id if it's a valid UUID to avoid DB type errors
    if workflow_id is not None:
        try:
            uuid.UUID(workflow_id)
            rec["workflow_id"] = workflow_id
        except (ValueError, AttributeError, TypeError):
            logger.warning(f"Skipping non-UUID workflow_id in task record: {workflow_id}")
    _TASK_RECORDS_FALLBACK[task_id] = dict(rec)
    # Do not include step_id in tasks insert to avoid schema mismatches.
    # We keep step_id inside payload and use fallbacks when reading.
    try:
        if db_enabled():
            try:
                db_insert("tasks", rec)
            except Exception as e:
                msg = str(e)
                retried = False
                if "step_id" in rec and ("PGRST204" in msg or "step_id" in msg):
                    try:
                        rec_no_step = dict(rec)
                        rec_no_step.pop("step_id", None)
                        db_insert("tasks", rec_no_step)
                        retried = True
                        logger.warning(
                            "Inserted task without step_id column due to schema: task_id=%s", task_id
                        )
                    except Exception as e2:
                        msg2 = str(e2)
                        if "workflow_id" in rec_no_step and ("PGRST204" in msg2 or "workflow_id" in msg2):
                            try:
                                rec_min = dict(rec_no_step)
                                rec_min.pop("workflow_id", None)
                                db_insert("tasks", rec_min)
                                retried = True
                                logger.warning(
                                    "Inserted task without step_id/workflow_id due to schema: task_id=%s",
                                    task_id,
                                )
                            except Exception:
                                logger.warning(
                                    "Failed to record task %s in DB after retries: %s", task_id, e2
                                )
                        else:
                            logger.warning("Failed to record task %s in DB: %s", task_id, e2)
                elif "workflow_id" in rec and ("PGRST204" in msg or "workflow_id" in msg):
                    try:
                        rec_no_wf = dict(rec)
                        rec_no_wf.pop("workflow_id", None)
                        db_insert("tasks", rec_no_wf)
                        retried = True
                        logger.warning(
                            "Inserted task without workflow_id column due to schema: task_id=%s", task_id
                        )
                    except Exception as e2:
                        logger.warning("Failed to record task %s in DB: %s", task_id, e2)
                else:
                    logger.warning("Failed to record task %s in DB: %s", task_id, e)
                if not retried:
                    pass
        # Optimistically set step status to running for step-scoped tasks (even if insert failed)
        if workflow_id and step_id:
            try:
                _update_workflow_step_status(workflow_id, step_id, "running")
            except Exception:
                pass
    except Exception as e:
        # Do not fail the request if task logging fails; log and continue
        logger.warning(f"Failed to record task {task_id} in DB: {e}")


def update_task(task_id: str, patch: Dict[str, Any]) -> None:
    existing = _TASK_RECORDS_FALLBACK.get(task_id)
    if existing is not None:
        merged = dict(existing)
        merged.update(patch or {})
        _TASK_RECORDS_FALLBACK[task_id] = merged
    if not db_enabled():
        return
    try:
        db_update("tasks", task_id, patch)
    except Exception as e:
        logger.warning(f"Failed to update task {task_id} in DB: {e}")


def _get_task_record(task_id: str) -> Optional[Dict[str, Any]]:
    """Fetch a single task record by ID from the DB, if available."""
    if db_enabled():
        try:
            rows = db_select_where("tasks", {"id": task_id})
            if rows:
                record = rows[0]
                _TASK_RECORDS_FALLBACK[task_id] = dict(record)
                return record
        except Exception:
            pass
    fallback = _TASK_RECORDS_FALLBACK.get(task_id)
    return dict(fallback) if isinstance(fallback, dict) else None


def _update_workflow_step_status(
    workflow_id: Optional[str], step_id: Optional[str], status: str, *, error: Optional[str] = None
) -> None:
    """Update a step's execution status inside the workflow document.

    Adds/updates fields on the step object:
    - execution_status: one of 'running' | 'success' | 'error'
    - last_execution_at: ISO timestamp
    - last_execution_error: error message when status == 'error'
    """
    if not db_enabled() or not workflow_id or not step_id:
        return
    try:
        wfs = db_select_where("workflows", {"id": workflow_id})
        if not wfs:
            return
        wf = wfs[0]
        steps = list(wf.get("steps") or [])
        changed = False
        for s in steps:
            if isinstance(s, dict) and s.get("id") == step_id:
                s["execution_status"] = status
                s["last_execution_at"] = now_iso()
                if status == "error":
                    s["last_execution_error"] = error or s.get("last_execution_error")
                elif "last_execution_error" in s:
                    # Clear stale error on success/running
                    if status in {"running", "success"}:
                        try:
                            del s["last_execution_error"]
                        except Exception:
                            pass
                changed = True
                break
        if changed:
            db_update("workflows", workflow_id, {"steps": steps})
    except Exception as e:
        logger.warning(f"Failed updating workflow step status wf={workflow_id} step={step_id} -> {status}: {e}")


def _update_latest_run_status(workflow_id: Optional[str], status: str) -> None:
    """Update the most recent run for a workflow if it's still active.

    This avoids requiring a run_id linkage on tasks by selecting the latest
    run for the workflow and updating it when appropriate.
    """
    if not db_enabled() or not workflow_id:
        return
    try:
        runs = db_select_where("runs", {"workflow_id": workflow_id}, order_by="created_at", desc=True)
        if not runs:
            return
        latest = runs[0]
        current_status = latest.get("status")
        # Only transition active/non-final runs
        if current_status in {"queued", "running", None, ""} or status in {"failed", "completed"}:
            db_update("runs", latest.get("id"), {"status": status})
    except Exception as e:
        logger.warning(f"Failed to update latest run status for workflow {workflow_id} -> {status}: {e}")


def _extract_analysis_billing(task_rec: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not isinstance(task_rec, dict) or task_rec.get("type") != "ai.video_clone_analyze":
        return None
    try:
        rec_payload = task_rec.get("payload")
        if not isinstance(rec_payload, dict):
            return None
        raw = rec_payload.get("_billing")
        if not isinstance(raw, dict):
            return None
        return raw
    except Exception:
        return None


def _analysis_billing_is_settled(task_rec: Optional[Dict[str, Any]]) -> bool:
    if not isinstance(task_rec, dict):
        return False
    try:
        existing_result = task_rec.get("result")
        if isinstance(existing_result, dict):
            meta = existing_result.get("_billing")
            if isinstance(meta, dict):
                return bool(meta.get("settled"))
    except Exception:
        return False
    return False


def _attach_analysis_billing(result_value: Any, *, charged: bool, credits_used: int, error: Optional[str] = None) -> Any:
    if not isinstance(result_value, dict):
        return result_value
    patched = dict(result_value)
    meta = patched.get("_billing")
    if not isinstance(meta, dict):
        meta = {}
    meta.update(
        {
            "settled": True,
            "charged": bool(charged),
            "credits_used": int(max(credits_used, 0)),
            "settled_at": now_iso(),
        }
    )
    if error:
        meta["error"] = error
    patched["_billing"] = meta
    return patched


def _update_analysis_run(task_id: str, billing_meta: Optional[Dict[str, Any]], *, status: str, error: Optional[str] = None, credits_used: Optional[int] = None) -> None:
    if not db_enabled():
        return
    run_id = None
    try:
        run_id = (billing_meta or {}).get("run_id") or task_id
    except Exception:
        run_id = task_id
    if not run_id:
        return
    patch: Dict[str, Any] = {"status": status, "updated_at": now_iso()}
    if error:
        patch["error"] = error
    if credits_used is not None:
        patch["credits_used"] = int(max(credits_used, 0))
    try:
        db_update("runs", run_id, patch)
    except Exception as e:
        logger.warning("Failed to update analysis run %s -> %s: %s", run_id, status, e)


def _write_analysis_profit_ledger(task_rec: Optional[Dict[str, Any]], billing_meta: Optional[Dict[str, Any]], credits_used: int) -> None:
    if not db_enabled() or not isinstance(task_rec, dict):
        return
    try:
        credits = int(max(credits_used or 0, 0))
    except Exception:
        credits = 0
    if credits <= 0:
        return
    owner_id = task_rec.get("owner_id")
    if not owner_id:
        return
    payload = task_rec.get("payload") if isinstance(task_rec.get("payload"), dict) else {}
    run_id = None
    try:
        run_id = (billing_meta or {}).get("run_id") or task_rec.get("id")
    except Exception:
        run_id = task_rec.get("id")
    if not run_id:
        return
    workflow_id = task_rec.get("workflow_id") or payload.get("workflow_id") or (billing_meta or {}).get("workflow_id")
    kind = (billing_meta or {}).get("run_kind") or task_rec.get("kind") or task_rec.get("type")
    model_id = payload.get("llm_model") if isinstance(payload.get("llm_model"), str) else None
    settled_at = None
    try:
        result_payload = task_rec.get("result")
        if isinstance(result_payload, dict):
            meta = result_payload.get("_billing")
            if isinstance(meta, dict) and meta.get("settled_at"):
                settled_at = str(meta.get("settled_at"))
    except Exception:
        settled_at = None
    if not settled_at:
        settled_at = str(task_rec.get("updated_at") or now_iso())
    try:
        write_run_profit_ledger(
            owner_id=str(owner_id),
            run_id=str(run_id),
            workflow_id=str(workflow_id) if workflow_id else None,
            kind=str(kind) if kind else None,
            credits_used=credits,
            model_id=model_id,
            settled_at=settled_at,
        )
    except Exception as e:
        logger.warning("Failed to write analysis profit ledger for run %s: %s", run_id, e)


def get_task_status_payload(task_id: str) -> Dict[str, Any]:
    """Get task status from Celery and update DB accordingly."""
    result = AsyncResult(task_id, app=celery_app)
    state = result.state
    payload = {"task_id": task_id, "state": state}
    
    logger.info(f"Task {task_id} status check: state={state}")
    # Fetch task record once to gain context (workflow_id/step_id/type)
    task_rec = _get_task_record(task_id)
    workflow_id = task_rec.get("workflow_id") if task_rec else None
    step_id = task_rec.get("step_id") if task_rec else None
    task_type = task_rec.get("type") if task_rec else None
    # Fallback: extract context from stored payload if top-level fields absent
    if task_rec and (workflow_id is None or step_id is None):
        try:
            rec_payload = task_rec.get("payload")
            if isinstance(rec_payload, dict):
                workflow_id = workflow_id or rec_payload.get("workflow_id")
                step_id = step_id or rec_payload.get("step_id")
        except Exception:
            pass
    analysis_billing = _extract_analysis_billing(task_rec)
    
    if state == "PENDING":
        payload["info"] = "Task not found or waiting to start"
    elif state == "SUCCESS":
        payload["result"] = result.result
        # Update workflow step/run on success
        try:
            # Fallback: extract workflow/step from returned result if DB record lacks them
            try:
                if (workflow_id is None or step_id is None) and isinstance(result.result, dict):
                    workflow_id = workflow_id or result.result.get("workflow_id")
                    step_id = step_id or result.result.get("step_id")
            except Exception:
                pass
            # If the result payload has a semantic success flag, respect it for step status
            semantic_success = True
            error_msg: Optional[str] = None
            try:
                if isinstance(result.result, dict) and "success" in result.result:
                    semantic_success = bool(result.result.get("success"))
                    if not semantic_success:
                        error_msg = (
                            str(result.result.get("error"))
                            or str(result.result.get("message") or "Task returned success=false")
                        )
            except Exception:
                pass

            persisted_result = result.result
            analysis_credits_used = 0
            if analysis_billing:
                if _analysis_billing_is_settled(task_rec):
                    try:
                        existing_result = task_rec.get("result") if isinstance(task_rec, dict) else None
                        if isinstance(existing_result, dict):
                            persisted_result = existing_result
                            meta = existing_result.get("_billing")
                            if isinstance(meta, dict):
                                analysis_credits_used = int(meta.get("credits_used") or 0)
                    except Exception:
                        pass
                else:
                    try:
                        credits_needed = int((analysis_billing or {}).get("credits_needed") or 0)
                    except Exception:
                        credits_needed = 0
                    try:
                        charged_upfront = bool((analysis_billing or {}).get("charged_upfront"))
                    except Exception:
                        charged_upfront = False
                    owner_id = task_rec.get("owner_id") if isinstance(task_rec, dict) else None
                    if semantic_success:
                        if charged_upfront:
                            analysis_credits_used = credits_needed
                        elif owner_id and credits_needed > 0:
                            consume_credits(owner_id, credits_needed)
                            analysis_credits_used = credits_needed
                    elif charged_upfront and owner_id and credits_needed > 0:
                        add_credits(owner_id, credits_needed)
                    persisted_result = _attach_analysis_billing(
                        result.result,
                        charged=bool(semantic_success and analysis_credits_used > 0),
                        credits_used=analysis_credits_used,
                        error=None if semantic_success else error_msg,
                    )

            payload["result"] = persisted_result

            if semantic_success:
                logger.info(f"Task {task_id} completed successfully, updating DB")
                update_task(task_id, {"status": "completed", "result": persisted_result, "updated_at": now_iso()})
            else:
                # Rewrite raw error into a friendly message for the user
                rec_payload = task_rec.get("payload") if isinstance(task_rec, dict) else {}
                provider_id = None
                model_id = None
                try:
                    if task_type == "ai.video_clone_analyze":
                        provider_id = "openrouter"
                        if isinstance(rec_payload, dict):
                            model_id = rec_payload.get("llm_model")
                except Exception:
                    provider_id = provider_id or None
                user_msg = rewrite_workflow_error_for_user(
                    error_msg or "Task returned success=false",
                    provider_id=provider_id,
                    model_id=model_id,
                    tool_name=task_type,
                    current_message=None,
                )
                payload["state"] = "FAILURE"
                payload["error"] = user_msg
                logger.error(f"Task {task_id} completed with semantic failure: {payload['error']}")
                update_task(
                    task_id,
                    {
                        "status": "failed",
                        "error": user_msg,
                        "result": persisted_result,
                        "updated_at": now_iso(),
                    },
                )

            if analysis_billing:
                if semantic_success:
                    _update_analysis_run(task_id, analysis_billing, status="completed", credits_used=analysis_credits_used)
                    _write_analysis_profit_ledger(task_rec, analysis_billing, analysis_credits_used)
                else:
                    _update_analysis_run(task_id, analysis_billing, status="failed", error=error_msg, credits_used=0)

            if step_id and workflow_id:
                if semantic_success:
                    _update_workflow_step_status(workflow_id, step_id, "success")
                else:
                    _update_workflow_step_status(workflow_id, step_id, "error", error=user_msg)
            # If this was a full workflow execution, mark the run completed and optionally mark steps
            if task_type == "ai.execute_workflow" and workflow_id:
                if semantic_success:
                    _update_latest_run_status(workflow_id, "completed")
                    try:
                        # Best-effort: mark any step_ids present in the returned payload as success
                        res = result.result or {}
                        if isinstance(res, dict):
                            inner = res.get("result") if isinstance(res.get("result"), dict) else res
                            step_results = inner.get("step_results") if isinstance(inner, dict) else None
                            if isinstance(step_results, list):
                                for sr in step_results:
                                    if isinstance(sr, dict):
                                        sid = sr.get("step_id")
                                        if isinstance(sid, str):
                                            _update_workflow_step_status(workflow_id, sid, "success")
                    except Exception:
                        pass
                else:
                    _update_latest_run_status(workflow_id, "failed")
        except Exception:
            pass
    elif state == "FAILURE":
        raw_info = str(result.info)
        rec = _get_task_record(task_id)
        task_type = rec.get("type") if isinstance(rec, dict) else None
        rec_payload = rec.get("payload") if isinstance(rec, dict) else {}
        provider_id = None
        model_id = None
        try:
            if task_type == "ai.video_clone_analyze":
                provider_id = "openrouter"
                if isinstance(rec_payload, dict):
                    model_id = rec_payload.get("llm_model")
        except Exception:
            provider_id = provider_id or None
        friendly_error = rewrite_workflow_error_for_user(
            raw_info,
            provider_id=provider_id,
            model_id=model_id,
            tool_name=task_type,
            current_message=None,
        )
        payload["error"] = friendly_error
        logger.error(f"Task {task_id} failed: {raw_info}")
        update_task(task_id, {"status": "failed", "error": friendly_error, "updated_at": now_iso()})
        if analysis_billing:
            _update_analysis_run(task_id, analysis_billing, status="failed", error=friendly_error, credits_used=0)
        # Update workflow step/run on failure
        try:
            # Fallback: try to parse context from info if it's a dict-like (rare)
            try:
                info_obj = result.info
                if (workflow_id is None or step_id is None) and isinstance(info_obj, dict):
                    workflow_id = workflow_id or info_obj.get("workflow_id")
                    step_id = step_id or info_obj.get("step_id")
            except Exception:
                pass
            if step_id and workflow_id:
                _update_workflow_step_status(workflow_id, step_id, "error", error=friendly_error)
            if task_type == "ai.execute_workflow" and workflow_id:
                _update_latest_run_status(workflow_id, "failed")
        except Exception:
            pass
    else:
        payload["info"] = str(result.info) if result.info else state
        logger.info(f"Task {task_id} in progress: {state}")
        update_task(task_id, {"status": state, "updated_at": now_iso()})
        # Reflect in-progress state to workflow step/run where possible
        try:
            if step_id and workflow_id:
                _update_workflow_step_status(workflow_id, step_id, "running")
            if task_type == "ai.execute_workflow" and workflow_id:
                _update_latest_run_status(workflow_id, "running")
        except Exception:
            pass
    return payload
