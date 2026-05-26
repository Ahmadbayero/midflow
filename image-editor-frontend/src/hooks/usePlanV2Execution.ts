'use client'

import { useState, useCallback, useRef } from 'react';
import { useWorkflowStore } from '@/stores/workflowStore';
import { executePlanV2WithSSE, cancelRun, ensureAuthToken } from '@/services/workflowService';

/**
 * Hook for executing PlanV2 graph nodes for a given step.
 *
 * Opens an SSE connection to /v1/ai/runs/{runId}/events/stream so
 * artifact_ready events are streamed to the frontend in real-time.
 * Also exposes a cancelExecution helper that hits the cancel endpoint.
 */
export function usePlanV2Execution() {
  const [isExecuting, setIsExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currentRunIdRef = useRef<string | null>(null);
  const runIdByStepRef = useRef<Record<string, string>>({});
  const sseRef = useRef<EventSource | null>(null);
  const sseByStepRef = useRef<Record<string, EventSource | null>>({});
  const activeStepIdsRef = useRef<Set<string>>(new Set());
  
  const setNodeStatus = useWorkflowStore(s => s.setNodeStatus);
  const stepNodeMap = useWorkflowStore(s => s.stepNodeMap);
  const graphSpec = useWorkflowStore(s => s.graphSpec);
  const workflowId = useWorkflowStore(s => s.workflowId);
  const initialRequest = useWorkflowStore(s => s.initialRequest);

  const setStepExecutingState = useCallback((stepId: string, executing: boolean) => {
    const next = new Set(activeStepIdsRef.current);
    if (executing) {
      next.add(stepId);
    } else {
      next.delete(stepId);
    }
    activeStepIdsRef.current = next;
    setIsExecuting(next.size > 0);
  }, []);

  const clearRunForStep = useCallback((stepId: string, runId?: string) => {
    delete runIdByStepRef.current[stepId];
    if (!runId || currentRunIdRef.current === runId) {
      const remainingRunIds = Object.values(runIdByStepRef.current);
      currentRunIdRef.current = remainingRunIds.length > 0 ? remainingRunIds[remainingRunIds.length - 1] : null;
    }
  }, []);

  /** Close the SSE connection if open */
  const closeSSE = useCallback(() => {
    if (sseRef.current) {
      try { sseRef.current.close(); } catch {}
      sseRef.current = null;
    }
  }, []);

  const closeSSEForStep = useCallback((stepId: string) => {
    const es = sseByStepRef.current[stepId];
    if (es) {
      try { es.close(); } catch {}
      if (sseRef.current === es) {
        sseRef.current = null;
      }
    }
    delete sseByStepRef.current[stepId];
  }, []);

  /**
   * Cancel the currently running execution (if any).
   * Returns true if the cancel signal was sent successfully.
   */
  const cancelExecution = useCallback(async (): Promise<boolean> => {
    const runId = currentRunIdRef.current;
    if (!runId) return false;
    try {
      const { cancelled } = await cancelRun(runId);
      if (cancelled) {
        closeSSE();
      }
      return cancelled;
    } catch {
      return false;
    }
  }, [closeSSE]);

  const cancelExecutionForStep = useCallback(async (stepId: string): Promise<boolean> => {
    const runId = runIdByStepRef.current[stepId];
    if (!runId) return false;
    try {
      const { cancelled } = await cancelRun(runId);
      if (cancelled) {
        closeSSEForStep(stepId);
      }
      return cancelled;
    } catch {
      return false;
    }
  }, [closeSSEForStep]);

  /**
   * Execute a workflow step via its graph nodes.
   * @param params.onArtifactReady - Called for each artifact as it streams in via SSE
   */
  const executeStep = useCallback(
    async (params: {
      stepId: string;
      datasetAssets: Array<{ media_id: string; image_uri: string }>;
      stepInputValues?: Record<string, Record<string, any>>;
      verifiedMasksByMedia?: Record<string, any[]>;
      beforeByMediaIdServerPath?: Record<string, string>;
      planOverride?: any;
      onArtifactReady?: (artifact: any) => void;
    }) => {
      if (!workflowId) {
        setError('No workflow ID available');
        return { success: false, error: 'No workflow ID' };
      }

      const planToUse = params.planOverride || graphSpec;
      if (!planToUse) {
        setError('No graph spec available. Please plan the workflow first.');
        return { success: false, error: 'No graph spec' };
      }

      setIsExecuting(true);
      setError(null);

      // Generate a client-side run_id so we can open SSE before the POST returns
      const runId = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `run-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      currentRunIdRef.current = runId;
      runIdByStepRef.current[params.stepId] = runId;
      setStepExecutingState(params.stepId, true);

      // Set all nodes for this step to 'running' status
      const nodeIds = stepNodeMap[params.stepId] || [];
      nodeIds.forEach(nid => setNodeStatus(nid, 'running'));

      // Open SSE connection for real-time artifact streaming
      const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
      try {
        const token = await ensureAuthToken();
        const sseUrl = `${API_BASE}/v1/ai/runs/${encodeURIComponent(runId)}/events/stream${token ? `?token=${encodeURIComponent(token)}` : ''}`;
        const es = new EventSource(sseUrl);
        sseRef.current = es;
        sseByStepRef.current[params.stepId] = es;
        es.onmessage = (ev) => {
          try {
            const data = JSON.parse(ev.data);
            if (data.type === 'artifact_ready' && data.artifact && params.onArtifactReady) {
              const artifact = data.artifact && typeof data.artifact === 'object'
                ? {
                    ...data.artifact,
                    metadata: {
                      ...((data.artifact as any).metadata || {}),
                      run_id: typeof (data.artifact as any)?.metadata?.run_id === 'string' && (data.artifact as any).metadata.run_id.trim()
                        ? (data.artifact as any).metadata.run_id
                        : (typeof data.run_id === 'string' && data.run_id.trim() ? data.run_id : runId),
                    },
                  }
                : data.artifact;
              params.onArtifactReady(artifact);
            } else if (data.type === 'execution_cancelled') {
              closeSSEForStep(params.stepId);
              clearRunForStep(params.stepId, runId);
              setStepExecutingState(params.stepId, false);
            }
          } catch {}
        };
        es.onerror = () => {
          // SSE errors are non-fatal; the POST response is the source of truth
          closeSSEForStep(params.stepId);
        };
      } catch {
        // SSE setup failure is non-fatal
      }

      try {
        const result = await executePlanV2WithSSE({
          workflowId,
          stepId: params.stepId,
          graphSpec: planToUse,
          datasetAssets: params.datasetAssets,
          stepInputValues: params.stepInputValues,
          verifiedMasksByMedia: params.verifiedMasksByMedia,
          beforeByMediaIdServerPath: params.beforeByMediaIdServerPath,
          intent: initialRequest || '',
          runId,
        });

        // POST returned — close SSE stream
        closeSSEForStep(params.stepId);
        clearRunForStep(params.stepId, runId);
        setStepExecutingState(params.stepId, false);

        if (!result.success) {
          setError(result.error || 'Execution failed');
          nodeIds.forEach(nid => setNodeStatus(nid, 'error'));
          return result;
        }

        const artifacts = Array.isArray((result as any)?.artifacts) ? ((result as any).artifacts as any[]) : [];
        const stepErrorArtifact = artifacts.find((artifact: any) => {
          if (!artifact || artifact.type !== 'ui/error') return false;
          const meta = artifact.metadata;
          if (!meta || typeof meta !== 'object') return false;
          const artifactStepId = meta.step_id ?? meta.target_step_id;
          return typeof artifactStepId === 'string' && artifactStepId === params.stepId;
        });
        if (stepErrorArtifact) {
          const meta = (stepErrorArtifact as any).metadata || {};
          const message = typeof meta.message === 'string' && meta.message.trim()
            ? meta.message.trim()
            : 'Execution failed';
          setError(message);
          nodeIds.forEach(nid => setNodeStatus(nid, 'error'));
          return {
            ...result,
            success: false,
            error: message,
          };
        }

        // Mark cancelled runs distinctly
        if ((result as any).cancelled) {
          nodeIds.forEach(nid => setNodeStatus(nid, 'success'));
          return result;
        }

        // Mark nodes as success on successful execution
        nodeIds.forEach(nid => setNodeStatus(nid, 'success'));

        return result;
      } catch (err: any) {
        closeSSEForStep(params.stepId);
        clearRunForStep(params.stepId, runId);
        setStepExecutingState(params.stepId, false);
        const errMsg = err instanceof Error ? err.message : 'Unknown error';
        setError(errMsg);
        nodeIds.forEach(nid => setNodeStatus(nid, 'error'));
        return { success: false, error: errMsg };
      }
    },
    [workflowId, graphSpec, stepNodeMap, setNodeStatus, initialRequest, clearRunForStep, closeSSEForStep, setStepExecutingState]
  );

  return {
    executeStep,
    isExecuting,
    error,
    cancelExecution,
    cancelExecutionForStep,
    currentRunId: currentRunIdRef,
  };
}
