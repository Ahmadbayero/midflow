import { useState, useCallback, useRef } from 'react';
import { Step } from '@/types/workflow';
import { UploadedMediaFile } from '@/types/media';

interface ValidationBlocker {
  step_id: string;
  step_title: string;
  issue: string;
  suggestion: string;
}

interface ValidationResult {
  ready: boolean;
  blockers: ValidationBlocker[];
  warnings: string[];
  suggestions: string[];
  summary: string;
}

interface UseWorkflowValidationOptions {
  workflowIntent: string;
  steps: Step[];
  graphSpec: any;
  stepNodeMap: Record<string, string[]> | null;
  stepUploadedMediaFiles: Record<string, Record<string, UploadedMediaFile>>;
  stepInputValues: Record<string, Record<string, string>>;
  nodeStatusById?: Record<string, 'pending' | 'running' | 'success' | 'error' | undefined> | null;
  onShowQuotaModal?: (config: {
    visible: boolean;
    title: string;
    message: string;
    showSignIn: boolean;
    showBuy: boolean;
  }) => void;
  isAnonymous?: boolean;
}

interface UseWorkflowValidationReturn {
  validationResult: ValidationResult | null;
  isValidating: boolean;
  validateExecution: () => Promise<ValidationResult>;
  clearValidation: () => void;
}

export function useWorkflowValidation({
  workflowIntent,
  steps,
  graphSpec,
  stepNodeMap,
  stepUploadedMediaFiles,
  stepInputValues,
  nodeStatusById,
  onShowQuotaModal,
  isAnonymous,
}: UseWorkflowValidationOptions): UseWorkflowValidationReturn {
  const [validationResult, setValidationResult] = useState<ValidationResult | null>(null);
  const [isValidating, setIsValidating] = useState(false);
  const inFlightRef = useRef<Promise<ValidationResult> | null>(null);

  const buildStepContexts = useCallback((): Record<string, any> => {
    const contexts: Record<string, any> = {};
    
    // Build a set of ALL currently uploaded media IDs across all steps
    const allCurrentMediaIds = new Set<string>();
    Object.values(stepUploadedMediaFiles || {}).forEach(mediaMap => {
      Object.keys(mediaMap || {}).forEach(id => allCurrentMediaIds.add(id));
    });
    
    // Helper: for a given step, determine its allowed media IDs.
    // Priority: media uploaded on the step itself; fallback to nearest previous upload step.
    const getAllowedMediaIdsForStep = (stepId: string): Set<string> => {
      const direct = stepUploadedMediaFiles[stepId] || {};
      const ids = Object.keys(direct || {});
      if (ids.length > 0) return new Set(ids);
      const idx = steps.findIndex(s => s.id === stepId);
      if (idx > 0) {
        for (let i = idx - 1; i >= 0; i--) {
          const prev = steps[i];
          if (prev.component_type === 'upload') {
            const m = stepUploadedMediaFiles[prev.id] || {};
            const mids = Object.keys(m || {});
            if (mids.length > 0) return new Set(mids);
          }
        }
      }
      return new Set<string>();
    };

    // Helper: find a media name by its id across all steps' uploaded media
    const findMediaNameById = (mediaId: string): string | undefined => {
      try {
        const maps = Object.values(stepUploadedMediaFiles || {});
        for (const mm of maps) {
          if (mm && mm[mediaId]) {
            const f: any = mm[mediaId];
            return typeof f?.name === 'string' ? f.name : undefined;
          }
        }
      } catch {}
      return undefined;
    };

    for (const step of steps) {
      const context: any = {
        step_id: step.id,
        component_type: step.component_type,
        requires_editor_input: step.requires_editor_input || false,
      };

      // Media context
      const media = stepUploadedMediaFiles[step.id];
      if (media && Object.keys(media).length > 0) {
        context.has_media = true;
        context.media_count = Object.keys(media).length;
        context.media_ids = Object.keys(media);
        context.media_name_by_id = Object.fromEntries(
          Object.entries(media).map(([id, f]) => [id, (f as any)?.name || ''])
        );
      } else {
        context.has_media = false;
        context.media_count = 0;
      }

      // Upstream media inference (what this step can see)
      const allowed = getAllowedMediaIdsForStep(step.id);
      context.allowed_media_ids = Array.from(allowed);
      if (!context.has_media && allowed.size > 0) {
        context.upstream_upload_step_id = steps
          .slice(0, steps.findIndex(s => s.id === step.id))
          .reverse()
          .find(s => s.component_type === 'upload' && Object.keys(stepUploadedMediaFiles[s.id] || {}).length > 0)?.id;
      }
      // Names for allowed media for readability in validation messages
      const allowedNameMap: Record<string, string> = {};
      context.allowed_media_ids.forEach((mid: string) => {
        const nm = findMediaNameById(mid);
        if (nm) allowedNameMap[mid] = nm;
      });
      context.allowed_media_name_by_id = allowedNameMap;

      // Selection context - FILTER OUT STALE SELECTIONS (mediaIds not in current upload pool)
      const rawSelections = step.selections || [];
      const validSelections = rawSelections.filter((sel: any) => {
        const mid = sel?.mediaId;
        // Keep selections without mediaId (legacy/generic), or those matching current uploads
        if (!mid) return true;
        const isValid = allCurrentMediaIds.has(mid);
        if (!isValid) {
          console.warn(`[useWorkflowValidation] Filtering out stale selection for step "${step.id}" with mediaId "${mid}" (not in current uploads)`);
        }
        return isValid;
      });
      
      if (validSelections.length > 0) {
        context.has_selections = true;
        context.selection_count = validSelections.length;
        context.selections_by_media = validSelections.reduce((acc: Record<string, number>, sel: any) => {
          const mid = sel.mediaId || 'unknown';
          acc[mid] = (acc[mid] || 0) + 1;
          return acc;
        }, {});
        // Selection media names for readability (not for equality checks)
        const selNameMap: Record<string, string> = {};
        Object.keys(context.selections_by_media).forEach((mid: string) => {
          const nm = findMediaNameById(mid);
          if (nm) selNameMap[mid] = nm;
        });
        context.selection_media_name_by_id = selNameMap;

        // Verified masks context (RLE or binary mask path present)
        const byMedia: Record<string, number> = {};
        let totalMasks = 0;
        for (const sel of validSelections as any[]) {
          const rle = sel?.mask_data || sel?.selection_data?.mask_data;
          const bmp = sel?.selection_data?.binary_mask_path || sel?.binary_mask_path || sel?.mask_path;
          if (rle || bmp) {
            const mid = sel.mediaId || 'unknown';
            byMedia[mid] = (byMedia[mid] || 0) + 1;
            totalMasks += 1;
          }
        }
        context.has_verified_masks = totalMasks > 0;
        context.verified_mask_count = totalMasks;
        context.verified_masks_by_media = byMedia;
      } else {
        context.has_selections = false;
        context.selection_count = 0;
        context.has_verified_masks = false;
        context.verified_mask_count = 0;
        context.verified_masks_by_media = {};
      }

      // Preloaded (auto-mask) suggestions context for verification flows
      try {
        const preloadedRaw: any[] = Array.isArray((step as any).preloaded_editor_selections)
          ? (step as any).preloaded_editor_selections
          : [];
        const preloadedFiltered = preloadedRaw.filter((ps: any) => {
          const mid = ps?.mediaId;
          return !mid || allCurrentMediaIds.has(mid);
        });
        const preByMedia: Record<string, number> = {};
        for (const ps of preloadedFiltered) {
          const mid = ps?.mediaId || 'unknown';
          preByMedia[mid] = (preByMedia[mid] || 0) + 1;
        }
        context.has_preloaded_suggestions = preloadedFiltered.length > 0;
        context.preloaded_suggestions_count = preloadedFiltered.length;
        context.auto_mask_suggestions_by_media = preByMedia;
        // Names for readability
        const preNm: Record<string, string> = {};
        Object.keys(preByMedia).forEach((mid: string) => {
          const nm = findMediaNameById(mid);
          if (nm) preNm[mid] = nm;
        });
        context.preloaded_media_name_by_id = preNm;
      } catch {}

      // Input values
      const inputs = stepInputValues[step.id];
      if (inputs && Object.keys(inputs).length > 0) {
        context.has_inputs = true;
        context.input_values = inputs;
      } else {
        context.has_inputs = false;
      }

      // Graph/node context
      const nodeIds = (stepNodeMap && stepNodeMap[step.id]) || [];
      context.node_ids = nodeIds;
      if (nodeStatusById && nodeIds.length > 0) {
        const statuses: Record<string, any> = {};
        nodeIds.forEach(nid => { statuses[nid] = nodeStatusById[nid] || 'pending'; });
        context.node_statuses = statuses;
      }

      contexts[step.id] = context;
    }

    return contexts;
  }, [steps, stepUploadedMediaFiles, stepInputValues, stepNodeMap, nodeStatusById]);

  const validateExecution = useCallback(async (): Promise<ValidationResult> => {
    // Deduplicate overlapping calls by returning the in-flight promise
    if (inFlightRef.current) return inFlightRef.current;

    const run = (async (): Promise<ValidationResult> => {
      setIsValidating(true);
      try {
        // Debug: log current upload state
        const uploadSnapshot = Object.fromEntries(
          Object.entries(stepUploadedMediaFiles).map(([stepId, mediaMap]) => [
            stepId,
            Object.keys(mediaMap || {})
          ])
        );
        console.log('[useWorkflowValidation] stepUploadedMediaFiles snapshot:', JSON.stringify(uploadSnapshot, null, 2));

        // Debug: log selection mediaIds across all steps to identify stale references
        const selectionMediaIds = new Set<string>();
        steps.forEach(s => {
          (s.selections || []).forEach((sel: any) => {
            if (sel?.mediaId) selectionMediaIds.add(sel.mediaId);
          });
        });
        const currentUploadedIds = new Set(Object.values(stepUploadedMediaFiles).flatMap(m => Object.keys(m || {})));
        const staleIds = Array.from(selectionMediaIds).filter(id => !currentUploadedIds.has(id));
        if (staleIds.length > 0) {
          console.warn('[useWorkflowValidation] Found stale selection mediaIds (not in uploads):', staleIds);
        }

        // Basic fast checks first (no LLM call needed)
        const hasUploadSteps = steps.some(s => s.component_type === 'upload');
        const uploadStepsWithMedia = steps.filter(
          s => s.component_type === 'upload' && stepUploadedMediaFiles[s.id] && Object.keys(stepUploadedMediaFiles[s.id]).length > 0
        );
        console.log('[useWorkflowValidation] Upload steps with media:', uploadStepsWithMedia.map(s => s.id));

        if (hasUploadSteps && uploadStepsWithMedia.length === 0) {
          // Immediate blocker: no media uploaded
          console.warn('[useWorkflowValidation] Fast-check BLOCKER: No upload steps have media in stepUploadedMediaFiles');
          const result: ValidationResult = {
            ready: false,
            blockers: [{
              step_id: steps.find(s => s.component_type === 'upload')?.id || 'upload',
              step_title: steps.find(s => s.component_type === 'upload')?.title || 'Upload',
              issue: 'No files have been uploaded',
              suggestion: 'Upload at least one file to continue',
            }],
            warnings: [],
            suggestions: [],
            summary: 'Cannot execute: Upload files first',
          };
          setValidationResult(result);
          return result;
        }

        const hasEditorRequired = steps.some(s => s.requires_editor_input === true);
        if (!hasUploadSteps && !hasEditorRequired) {
          const inputSteps = steps.filter(s => s.component_type === 'input_text');
          let blockers: ValidationBlocker[] = [];
          for (const st of inputSteps) {
            const params = Array.isArray(st.required_parameters) ? st.required_parameters : [];
            const vals = stepInputValues[st.id] || {};
            const missing: string[] = [];
            for (const p of params) {
              const v = (vals as any)[p.key];
              if (!v || String(v).trim().length === 0) {
                missing.push(p.label || p.key);
              }
            }
            if (missing.length > 0) {
              blockers.push({
                step_id: st.id,
                step_title: st.title,
                issue: `Missing required input${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}`,
                suggestion: 'Fill in the required field(s) to continue',
              });
            }
          }
          if (blockers.length > 0) {
            const result: ValidationResult = {
              ready: false,
              blockers,
              warnings: [],
              suggestions: [],
              summary: 'Cannot execute: Provide the required prompt/settings',
            };
            setValidationResult(result);
            return result;
          }
          const result: ValidationResult = {
            ready: true,
            blockers: [],
            warnings: [],
            suggestions: [],
            summary: 'Ready to execute',
          };
          setValidationResult(result);
          return result;
        }

        // Call LLM validation endpoint for semantic analysis
        const stepContexts = buildStepContexts();

        // Fast-check: if any requires_editor_input step has unverified preloaded suggestions, block execution
        try {
          for (const step of steps) {
            const ctx = stepContexts[step.id];
            if (
              step.requires_editor_input === true &&
              ctx?.has_preloaded_suggestions && ctx.preloaded_suggestions_count > 0 &&
              !ctx?.has_verified_masks
            ) {
              const count = Number(ctx.preloaded_suggestions_count) || 0;
              const result: ValidationResult = {
                ready: false,
                blockers: [{
                  step_id: step.id,
                  step_title: step.title,
                  issue: `Auto masks pending verification (${count} item${count === 1 ? '' : 's'})`,
                  suggestion: 'Open the verification step, review the masks, and click Confirm to proceed',
                }],
                warnings: [],
                suggestions: [],
                summary: 'Verification required before execution can continue',
              };
              setValidationResult(result);
              return result;
            }
          }
        } catch {}

        // Build set of valid mediaIds for filtering
        const allUploadedIds = new Set(
          Object.values(stepUploadedMediaFiles).flatMap(m => Object.keys(m || {}))
        );

        const response = await fetch('/api/workflow/validate-execution', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workflow_intent: workflowIntent,
            steps: steps.map(s => ({
              id: s.id,
              title: s.title,
              description: s.description,
              component_type: s.component_type,
              requires_editor_input: s.requires_editor_input,
              editor_mode: s.editor_mode,
              selections: (s.selections || []).filter((sel: any) => {
                const mid = sel?.mediaId;
                return !mid || allUploadedIds.has(mid);
              }),
              media_source_step_id: s.media_source_step_id,
            })),
            graph_spec: graphSpec,
            step_node_map: stepNodeMap,
            step_contexts: stepContexts,
          }),
        });

        if (!response.ok) {
          // Special-case insufficient credits (403): show QuotaModal and BLOCK execution
          if (response.status === 403) {
            const text = await response.text();
            let data: any = {};
            try { data = JSON.parse(text); } catch {}
            const msg = data?.detail || data?.error || data?.message || 'Insufficient credits. Upgrade to continue.';
            // Surface modal to user
            try {
              if (onShowQuotaModal) {
                onShowQuotaModal({
                  visible: true,
                  title: 'Out of credits',
                  message: msg,
                  showSignIn: !!isAnonymous,
                  showBuy: !isAnonymous,
                });
              }
            } catch {}
            // Block execution via validation result
            const denied: ValidationResult = {
              ready: false,
              blockers: [{
                step_id: 'credits',
                step_title: 'Credits',
                issue: 'Insufficient credits',
                suggestion: 'Purchase credits to continue',
              }],
              warnings: [],
              suggestions: [],
              summary: 'Cannot execute: Insufficient credits',
            };
            setValidationResult(denied);
            return denied;
          }
          throw new Error(`Validation failed: ${response.status} ${response.statusText}`);
        }

        const result: ValidationResult = await response.json();
        setValidationResult(result);
        return result;
      } catch (error: any) {
        console.error('[useWorkflowValidation] Validation error:', error);
        const fallbackResult: ValidationResult = {
          ready: true,
          blockers: [],
          warnings: [`Validation check failed: ${error.message}`],
          suggestions: ['Execution may still succeed - validation is advisory'],
          summary: 'Validation unavailable, but execution can proceed',
        };
        setValidationResult(fallbackResult);
        return fallbackResult;
      } finally {
        setIsValidating(false);
      }
    })();

    inFlightRef.current = run;
    try {
      return await run;
    } finally {
      inFlightRef.current = null;
    }
  }, [workflowIntent, steps, graphSpec, stepNodeMap, nodeStatusById, buildStepContexts, stepUploadedMediaFiles]);

  const clearValidation = useCallback(() => {
    setValidationResult(null);
  }, []);

  return {
    validationResult,
    isValidating,
    validateExecution,
    clearValidation,
  };
}
