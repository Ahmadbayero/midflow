import { useCallback } from 'react';
import { autoMaskAndSelect, AutoMaskAndSelectRequest, TargetImage } from '@/services/workflowService';
import { Step } from '@/types/workflow';
import { UploadedMediaFile, SelectionArea } from '@/types/media';
import { useSelectionStore } from '@/stores';

interface UseAutoMaskOptions {
  workflowId: string | null;
  initialRequest: string;
  steps: Step[];
  stepUploadedMediaFiles: Record<string, Record<string, UploadedMediaFile>>;
  onStepsUpdate: (updatedSteps: Step[]) => void;
  onSelectStep: (stepId: string) => void;
}

export function useAutoMask({
  workflowId,
  initialRequest,
  steps,
  stepUploadedMediaFiles,
  onStepsUpdate,
  onSelectStep,
}: UseAutoMaskOptions) {
  
  const handleAutoMask = useCallback(async (stepId: string, step: Step) => {
    console.log('Generate Selections button detected, initiating auto-mask process...');
    
    // Helper to convert absolute URLs to server web paths expected by backend (e.g., '/static/...')
    const toServerWebPath = (p?: string): string => {
      if (!p) return '';
      try {
        if (p.startsWith('http')) {
          return new URL(p).pathname;
        }
        if (typeof window !== 'undefined' && p.startsWith(window.location.origin)) {
          return p.replace(window.location.origin, '');
        }
      } catch {}
      return p;
    };

    // Helper: robustly resolve an UploadedMediaFile by (possibly normalized) mediaId
    const normalizeId = (id: string) => {
      try {
        const base = id.split('?')[0];
        const last = base.split('/').pop() || base;
        return last.toLowerCase().replace(/\.[a-z0-9]+$/i, '');
      } catch {
        return (id || '').toLowerCase();
      }
    };

    const resolveFileForMediaId = (mid: string): UploadedMediaFile | undefined => {
      // 1) Exact key match
      for (const mediaMap of Object.values(stepUploadedMediaFiles)) {
        if (mediaMap && (mediaMap as any)[mid]) {
          return (mediaMap as any)[mid] as UploadedMediaFile;
        }
      }
      // 2) Normalized key match
      const targetNorm = normalizeId(String(mid));
      for (const mediaMap of Object.values(stepUploadedMediaFiles)) {
        if (!mediaMap) continue;
        for (const [k, v] of Object.entries(mediaMap)) {
          if (normalizeId(k) === targetNorm) return v as UploadedMediaFile;
        }
      }
      return undefined;
    };

    // Log current state for debugging
    console.log('Current steps:', steps);
    console.log('Current stepUploadedMediaFiles:', stepUploadedMediaFiles);

    // Determine exemplar selection step (prefer the explicit select-subject step, then fall back)
    const exemplarSelectionStep =
      steps.find(s => ['step_2_select_subject', 'step_2', 'step_2_mark_subject'].includes(s.id)) ||
      steps.find(s => (s.selections || []).some(sel => (sel.selection_data && (sel.selection_data as any).binary_mask_path) || !!(sel as any).binary_mask_path));

    console.log('Found exemplar selection step:', exemplarSelectionStep);

    if (!exemplarSelectionStep) {
      throw new Error('No exemplar selection found. Please make a selection on the exemplar image first.');
    }

    // Collect selections from that step
    const allExemplarSelections = exemplarSelectionStep?.selections || [];
    if (allExemplarSelections.length === 0) {
      throw new Error('No selection found on the exemplar image. Please select the area to remove first.');
    }

    // Choose a selection that has a mask and whose media file exists in the uploaded pool
    let exemplarSelection = allExemplarSelections.find(sel => (
      ((sel.selection_data && (sel.selection_data as any).binary_mask_path) || !!(sel as any).binary_mask_path) &&
      sel.mediaId && !!resolveFileForMediaId(sel.mediaId as string)
    ));

    if (!exemplarSelection) {
      const hasAnyMasked = allExemplarSelections.some(sel => (sel.selection_data && (sel.selection_data as any).binary_mask_path) || !!(sel as any).binary_mask_path);
      if (hasAnyMasked) {
        throw new Error('Could not locate the exemplar image file for the selected mask. Please ensure the mask is drawn on one of the uploaded images and try again.');
      } else {
        throw new Error('No mask found for the exemplar selection.');
      }
    }

    const exemplarMediaId = exemplarSelection.mediaId as string;
    let exemplarFile: UploadedMediaFile | undefined = resolveFileForMediaId(exemplarMediaId);
    if (!exemplarFile) {
      const knownIds = Object.values(stepUploadedMediaFiles).flatMap(m => m ? Object.keys(m) : []);
      console.error('[handleAutoMask] Could not locate exemplar media file. exemplarMediaId:', exemplarMediaId, 'knownIds:', knownIds);
      throw new Error('Could not locate exemplar media file for the selection.');
    }

    // Handle different selection data formats
    let exemplarMaskPath = '';
    if ((exemplarSelection as any).selection_data?.binary_mask_path) {
      exemplarMaskPath = (exemplarSelection as any).selection_data.binary_mask_path;
    } else if ((exemplarSelection as any).binary_mask_path) {
      exemplarMaskPath = (exemplarSelection as any).binary_mask_path;
    } else {
      throw new Error('No mask found for the exemplar selection.');
    }

    // Prepare target images from all uploaded media excluding the exemplar
    const exemplarIdNorm = normalizeId(String(exemplarMediaId));
    const targets: TargetImage[] = [];
    Object.entries(stepUploadedMediaFiles).forEach(([_, mediaMap]) => {
      if (!mediaMap) return;
      Object.entries(mediaMap).forEach(([mediaId, mediaFile]) => {
        if (normalizeId(mediaId) !== exemplarIdNorm) {
          targets.push({
            mediaId,
            serverFilePath: toServerWebPath((mediaFile as UploadedMediaFile).serverFilePath || (mediaFile as UploadedMediaFile).url)
          });
        }
      });
    });
    if (targets.length === 0) {
      throw new Error('No target images found. Please upload images to process.');
    }

    // Always use the original initial request for selection generation
    const userRequest = initialRequest || 'Remove similar areas from target images';

    // Prepare the API request
    const request: AutoMaskAndSelectRequest = {
      workflow_id: workflowId || undefined,
      step_id: stepId,
      user_request: userRequest,
      exemplar_image_path: toServerWebPath(exemplarFile.serverFilePath || exemplarFile.url),
      exemplar_binary_mask_path: toServerWebPath(exemplarMaskPath),
      exemplar_mask_data: (exemplarSelection as any).mask_data || (exemplarSelection as any).selection_data?.mask_data,
      targets: targets,
      options: {
        max_masks_per_image: 8,
        overlay_max_width: 1024,
        temperature: 0.0
      }
    };

    console.log('Calling auto mask and select API with:', request);

    // Call the API
    const response = await autoMaskAndSelect(request);

    if (!response.success) {
      throw new Error(response.error || response.message || 'Failed to generate selections');
    }

    console.log('Auto mask and select response:', response);

    // Update the workflow steps with the selected masks as selections
    if (response.suggestions && response.suggestions.length > 0) {
      // Determine the correct target step: the next step after current (auto-mask) that requires editor input
      const currentIdx = steps.findIndex(s => s.id === stepId);
      let targetEditorStepId: string | null = null;
      if (currentIdx !== -1) {
        for (let i = currentIdx + 1; i < steps.length; i++) {
          if (steps[i].requires_editor_input) {
            targetEditorStepId = steps[i].id;
            break;
          }
        }
      }
      if (!targetEditorStepId) {
        // Fallback: first step that requires editor input anywhere in the workflow
        const firstEditorStep = steps.find(s => s.requires_editor_input);
        targetEditorStepId = firstEditorStep ? firstEditorStep.id : null;
      }
      console.log('[useAutoMask] Target step for attaching selections:', { stepId: targetEditorStepId, fromStepId: stepId });

      const updatedSteps = steps.map(s => {
        const isTarget = targetEditorStepId && s.id === targetEditorStepId;
        if (!isTarget) return s;

        const existingSelections = Array.isArray(s.selections) ? s.selections : [];
        const prevPreloaded = Array.isArray(s.preloaded_editor_selections) ? s.preloaded_editor_selections : [];

        // Build sets for deduplication
        const existingKey = (sel: any) => `${sel.mediaId || ''}|${sel.selection_data?.mask_id || sel.binary_mask_path || sel.id || ''}`;
        const existingKeys = new Set(existingSelections.map(existingKey));
        const preloadedKeys = new Set(prevPreloaded.map(existingKey));

        // Determine which media already have selections in this step (likely manual edits)
        const mediaWithExisting = new Set(
          existingSelections.filter(es => !!es.mediaId).map(es => es.mediaId as string)
        );
        // Also treat a media as existing if the selection store has unsaved edits or any selections for it
        const selState = useSelectionStore.getState() as any;
        const hasStoreSelections = (mid: string) => {
          try {
            return (selState.getSelectionsForMedia && selState.getSelectionsForMedia(mid) || []).length > 0;
          } catch {
            return false;
          }
        };
        const isStoreDirty = (mid: string) => {
          try {
            return selState.isMediaDirty ? !!selState.isMediaDirty(mid) : false;
          } catch {
            return false;
          }
        };

        // Partition suggestions per media and decide placement
        const addToSelections: SelectionArea[] = [];
        const addToPreloaded: SelectionArea[] = [];

        for (const suggestion of response.suggestions) {
          const hasExistingForMedia = mediaWithExisting.has(suggestion.mediaId) || hasStoreSelections(suggestion.mediaId) || isStoreDirty(suggestion.mediaId);
          for (const mask of suggestion.masks) {
            const sel: SelectionArea = {
              id: `selection_${suggestion.mediaId}_${mask.mask_id}`,
              mediaId: suggestion.mediaId,
              type: 'object',
              x: mask.x || 0,
              y: mask.y || 0,
              width: mask.width || 100,
              height: mask.height || 100,
              mask_data: mask.mask_data,
              selection_data: {
                mask_id: mask.mask_id,
                binary_mask_path: mask.binary_mask_path,
                mask_data: mask.mask_data,
              },
              binary_mask_path: mask.binary_mask_path,
              label: `Mask ${mask.mask_id}`,
            };
            const key = existingKey(sel);
            if (hasExistingForMedia) {
              // Do not overwrite manual selections; place into preloaded if not present
              if (!preloadedKeys.has(key)) {
                addToPreloaded.push(sel);
                preloadedKeys.add(key);
              }
            } else {
              // No existing selections for this media: add to selections if not duplicate
              if (!existingKeys.has(key)) {
                addToSelections.push(sel);
                existingKeys.add(key);
              }
            }
          }
        }

        const mergedSelections = [...existingSelections, ...addToSelections];
        const mergedPreloaded = [...prevPreloaded, ...addToPreloaded];

        console.log('[useAutoMask] Merging selections into step', {
          stepId: s.id,
          addToSelections: addToSelections.length,
          addToPreloaded: addToPreloaded.length,
          existingCount: existingSelections.length,
          totalSelections: mergedSelections.length,
        });

        return {
          ...s,
          selections: mergedSelections,
          preloaded_editor_selections: mergedPreloaded,
        };
      });

      onStepsUpdate(updatedSteps);
      // After attaching selections, auto-select the target editor step to guide the user forward
      if (targetEditorStepId) {
        onSelectStep(targetEditorStepId);
      }

      console.log(`Generated ${response.suggestions.length} selection suggestions for ${targets.length} target images`);
    } else {
      console.warn('No suggestions returned from auto mask and select');
    }
  }, [workflowId, initialRequest, steps, stepUploadedMediaFiles, onStepsUpdate, onSelectStep]);

  return {
    handleAutoMask,
  };
}
