'use client'

import { useState, useCallback } from 'react';
import { useWorkflowStore } from '@/stores/workflowStore';
import { executePlanV2WithSSE } from '@/services/workflowService';

/**
 * Hook for executing PlanV2 graph nodes for a given step.
 *
 * SSE has been removed from the backend; we now rely solely on the
 * synchronous execute-plan-v2 response and mark node statuses
 * (running/success/error) on the client based on that result.
 */
export function usePlanV2Execution() {
  const [isExecuting, setIsExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  
  const setNodeStatus = useWorkflowStore(s => s.setNodeStatus);
  const stepNodeMap = useWorkflowStore(s => s.stepNodeMap);
  const graphSpec = useWorkflowStore(s => s.graphSpec);
  const workflowId = useWorkflowStore(s => s.workflowId);
  const initialRequest = useWorkflowStore(s => s.initialRequest);

  /**
   * Execute a workflow step via its graph nodes.
   * @param stepId - The step ID to execute
   * @param datasetAssets - Media assets for execution
   * @param stepInputValues - Input values for the step
   * @param verifiedMasksByMedia - Verified masks if applicable
   * @returns Promise resolving to execution result with artifacts
   */
  const executeStep = useCallback(
    async (params: {
      stepId: string;
      datasetAssets: Array<{ media_id: string; image_uri: string }>;
      stepInputValues?: Record<string, Record<string, any>>;
      verifiedMasksByMedia?: Record<string, any[]>;
      beforeByMediaIdServerPath?: Record<string, string>;
      // Optional override for the PlanV2 graph; when provided, this is used
      // instead of the stored graphSpec. This allows callers to execute
      // immediately after compiling a new plan.
      planOverride?: any;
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

      // Set all nodes for this step to 'running' status
      const nodeIds = stepNodeMap[params.stepId] || [];
      nodeIds.forEach(nid => setNodeStatus(nid, 'running'));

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
        });

        setIsExecuting(false);

        if (!result.success) {
          setError(result.error || 'Execution failed');
          // Mark nodes as error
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

        // Mark nodes as success on successful execution
        nodeIds.forEach(nid => setNodeStatus(nid, 'success'));

        return result;
      } catch (err: any) {
        setIsExecuting(false);
        const errMsg = err instanceof Error ? err.message : 'Unknown error';
        setError(errMsg);
        nodeIds.forEach(nid => setNodeStatus(nid, 'error'));
        return { success: false, error: errMsg };
      }
    },
    [workflowId, graphSpec, stepNodeMap, setNodeStatus]
  );

  return {
    executeStep,
    isExecuting,
    error,
  };
}
