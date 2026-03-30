import { useRef, useEffect, useCallback } from 'react';
import { getTaskStatus } from '@/services/workflowService';

interface UseTaskPollingOptions {
  onStepSuccess: (stepId: string) => void;
  onStepError: (stepId: string, error?: string) => void;
  onStepRunning: (stepId: string) => void;
  pollIntervalMs?: number;
  maxPollMs?: number;
}

export function useTaskPolling({
  onStepSuccess,
  onStepError,
  onStepRunning,
  pollIntervalMs = 2000,
  maxPollMs = 9 * 60 * 1000, // 9 minutes
}: UseTaskPollingOptions) {
  const pollingIntervalsRef = useRef<Record<string, ReturnType<typeof setInterval>>>({});

  // Clear polling for a specific step
  const clearStepPolling = useCallback((stepId: string) => {
    const timer = pollingIntervalsRef.current[stepId];
    if (timer) {
      clearInterval(timer);
      delete pollingIntervalsRef.current[stepId];
    }
  }, []);

  // Poll Celery task status with robust handling of all states and timeouts
  const pollTaskStatus = useCallback(async (taskId: string, stepId: string) => {
    // If an existing poll is running for this step, clear it first
    clearStepPolling(stepId);

    const startedAt = Date.now();
    console.log(`[pollTaskStatus] start poll: step=${stepId}, task=${taskId}`);

    const interval = setInterval(async () => {
      try {
        // Enforce max polling duration to prevent hanging forever
        const elapsed = Date.now() - startedAt;
        if (elapsed >= maxPollMs) {
          console.warn(`[pollTaskStatus] timeout reached for step=${stepId}, task=${taskId} after ${elapsed}ms`);
          clearStepPolling(stepId);
          onStepError(stepId, 'This step timed out while waiting for the provider. Please try again.');
          return;
        }

        const statusResponse = await getTaskStatus(taskId);
        const state = statusResponse.state;
        console.log(`[pollTaskStatus] step=${stepId}, task=${taskId}, state=${state}`);

        if (state === 'SUCCESS') {
          clearStepPolling(stepId);
          onStepSuccess(stepId);
          console.log(`Task ${taskId} for step ${stepId} completed successfully.`, statusResponse.result);
          return;
        }
        if (state === 'FAILURE') {
          clearStepPolling(stepId);
          onStepError(stepId, statusResponse.error || statusResponse.result?.error || statusResponse.result?.message);
          console.error(`Task ${taskId} for step ${stepId} failed.`, statusResponse.error);
          return;
        }
        if (state === 'REVOKED') {
          // Treat cancellation as terminal error for UI purposes
          clearStepPolling(stepId);
          onStepError(stepId, 'This step was cancelled before completion.');
          console.warn(`Task ${taskId} for step ${stepId} was revoked.`);
          return;
        }
        if (state === 'RETRY') {
          // Explicitly handle retry as in-progress. Keep polling.
          onStepRunning(stepId);
          console.info(`Task ${taskId} for step ${stepId} is retrying...`);
          return;
        }
        // PENDING/STARTED or other in-progress states: keep polling
        onStepRunning(stepId);
      } catch (error) {
        clearStepPolling(stepId);
        onStepError(stepId, error instanceof Error ? error.message : 'Error polling task status');
        console.error(`Error polling task status for step ${stepId}:`, error);
      }
    }, pollIntervalMs);

    // Store interval for cleanup/cancel
    pollingIntervalsRef.current[stepId] = interval;
  }, [clearStepPolling, maxPollMs, pollIntervalMs, onStepSuccess, onStepError, onStepRunning]);

  // Cleanup: clear all polling intervals on unmount to avoid memory leaks
  useEffect(() => {
    return () => {
      Object.values(pollingIntervalsRef.current).forEach((timer) => clearInterval(timer));
      pollingIntervalsRef.current = {};
    };
  }, []);

  return {
    pollTaskStatus,
    clearStepPolling,
  };
}
