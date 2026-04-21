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
  const sseRef = useRef<EventSource | null>(null);
  
  const setNodeStatus = useWorkflowStore(s => s.setNodeStatus);
  const stepNodeMap = useWorkflowStore(s => s.stepNodeMap);
  const graphSpec = useWorkflowStore(s => s.graphSpec);
  const workflowId = useWorkflowStore(s => s.workflowId);
  const initialRequest = useWorkflowStore(s => s.initialRequest);

  /** Close the SSE connection if open */
  const closeSSE = useCallback(() => {
    if (sseRef.current) {
      try { sseRef.current.close(); } catch {}
      sseRef.current = null;
    }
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
      return cancelled;
    } catch {
      return false;
    }
  }, []);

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
        es.onmessage = (ev) => {
          try {
            const data = JSON.parse(ev.data);
            if (data.type === 'artifact_ready' && data.artifact && params.onArtifactReady) {
              params.onArtifactReady(data.artifact);
            } else if (data.type === 'execution_cancelled') {
              closeSSE();
              setIsExecuting(false);
              currentRunIdRef.current = null;
            }
          } catch {}
        };
        es.onerror = () => {
          // SSE errors are non-fatal; the POST response is the source of truth
          closeSSE();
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
        closeSSE();
        setIsExecuting(false);
        currentRunIdRef.current = null;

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
        closeSSE();
        setIsExecuting(false);
        currentRunIdRef.current = null;
        const errMsg = err instanceof Error ? err.message : 'Unknown error';
        setError(errMsg);
        nodeIds.forEach(nid => setNodeStatus(nid, 'error'));
        return { success: false, error: errMsg };
      }
    },
    [workflowId, graphSpec, stepNodeMap, setNodeStatus, closeSSE]
  );

  return {
    executeStep,
    isExecuting,
    error,
    cancelExecution,
    currentRunId: currentRunIdRef,
  };
}
