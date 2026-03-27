import { useState, useEffect, useCallback, useRef } from 'react';
import { Step } from '@/types/workflow';
import { MediaFile, SelectionArea, UploadedMediaFile } from '@/types/media'; // Added UploadedMediaFile
import { useWorkflowStore } from '@/stores/workflowStore';
import { useSelectionStore } from '@/stores';
import { useMediaStore } from '@/stores/mediaStore';
import { clearMaskCacheForMedia } from '@/components/canvas/CanvasSelections';

interface UseWorkflowEditorProps {
  steps: Step[];
  setWorkflowStoreSteps: (steps: Step[]) => void;
  setGlobalWorkflowError?: (message: string, suggestions?: string[]) => void;
}

export const useWorkflowEditor = ({
  steps,
  setWorkflowStoreSteps,
  setGlobalWorkflowError,
}: UseWorkflowEditorProps) => {
  const [isEditorOpen, setIsEditorOpen] = useState<boolean>(false);
  const [editorMediaFile, setEditorMediaFile] = useState<MediaFile | null>(null);
  const [editorInitialSelections, setEditorInitialSelections] = useState<SelectionArea[]>([]);
  const [currentEditorStep, setCurrentEditorStep] = useState<Step | null>(null);
  const [editorActiveTool, setEditorActiveTool] = useState<string>('select');

  // Object URL management has been removed from this hook.
  // It's assumed that mediaToEdit.url provided to openEditor is a stable, displayable URL.
  // If it's a temporary Object URL, its creator is responsible for its lifecycle.

  // Effect for body scroll lock when editor is open
  useEffect(() => {
    const bodyClass = 'body-no-scroll-when-editor-open';
    if (isEditorOpen) {
      document.body.classList.add(bodyClass);
    } else {
      document.body.classList.remove(bodyClass);
    }
    return () => {
      document.body.classList.remove(bodyClass);
    };
  }, [isEditorOpen]);

  // REMOVED: Effect that listened to activeMediaFromStore to update editorMediaFile and currentEditorStep.
  // This decoupling is key to the simplification.

  const openEditor = useCallback((step: Step, mediaToEdit: UploadedMediaFile) => {
    if (!mediaToEdit || !mediaToEdit.id || !mediaToEdit.url) {
      const errorMessage = `Cannot open editor: Invalid media file provided for step "${step.title}".`;
      if (setGlobalWorkflowError) {
        setGlobalWorkflowError(errorMessage, ['Ensure the media file is correctly processed and has a valid ID and URL.']);
      } else {
        console.error(errorMessage);
        alert(errorMessage);
      }
      return;
    }

    // Resolve the most up-to-date step from the global store by id to avoid using a stale step object
    const storeSteps = useWorkflowStore.getState().steps;
    const storedStep = (storeSteps && storeSteps.length > 0
      ? storeSteps.find(s => s.id === step.id)
      : undefined) || steps.find(s => s.id === step.id);

    // Prefer the stored step to preserve id and other fields, but merge editor overrides
    // If the incoming step requests editor input (manual override) while the stored step does not,
    // merge requires_editor_input/editor_mode/editor_prompt so the editor tools activate.
    let latestStep: Step = storedStep || step;
    const incomingWantsEditor = !!step.requires_editor_input || !!step.editor_mode;
    const storedAllowsEditor = !!(latestStep.requires_editor_input) || !!(latestStep.editor_mode);
    if (incomingWantsEditor && !storedAllowsEditor) {
      latestStep = {
        ...latestStep,
        requires_editor_input: true,
        editor_mode: step.editor_mode || 'multi_area_selection',
        editor_prompt: step.editor_prompt || latestStep.editor_prompt,
      } as Step;
    }

    console.log(`[useWorkflowEditor] Opening editor for step: "${latestStep.title}", media: "${mediaToEdit.name}" (ID: ${mediaToEdit.id})`);
    console.log('[useWorkflowEditor] Step selections/preloaded snapshot:', {
      stepId: latestStep.id,
      totalSelections: (latestStep.selections || []).length,
      totalPreloaded: (latestStep.preloaded_editor_selections || []).length,
    });

    const mediaFileForStore: MediaFile = {
      id: mediaToEdit.id, // This is UploadedMediaFile.id, which is serverFileId (UUID)
      url: mediaToEdit.url, // URL for client-side display
      file_path: mediaToEdit.url, // Client-side display path
      serverFilePath: mediaToEdit.serverFilePath, // The crucial server-side path for backend operations
      filename: mediaToEdit.serverFileId || mediaToEdit.id, // Server-assigned UUID filename
      original_filename: mediaToEdit.name, // Original filename from user's computer
      file_type: mediaToEdit.type.startsWith('video') ? 'video' : 'image', // Simplified type
      mime_type: mediaToEdit.type, // Populate the mime_type field
      metadata: (mediaToEdit.metadata && (mediaToEdit.metadata.width !== undefined || mediaToEdit.metadata.height !== undefined || mediaToEdit.metadata.duration !== undefined))
        ? {
            width: mediaToEdit.metadata.width!,
            height: mediaToEdit.metadata.height!,
            duration: mediaToEdit.metadata.duration,
            // format: mediaToEdit.metadata.format, // Example: include other metadata if needed
            // mode: mediaToEdit.metadata.mode,
            // fps: mediaToEdit.metadata.fps,
            // frame_count: mediaToEdit.metadata.frame_count,
          }
        : undefined, // Or provide default metadata if appropriate
      // The 'dimensions' property could also be populated if preferred:
      // dimensions: (mediaToEdit.metadata?.width !== undefined && mediaToEdit.metadata?.height !== undefined)
      //   ? { width: mediaToEdit.metadata.width, height: mediaToEdit.metadata.height }
      //   : undefined,
    };

    setEditorMediaFile(mediaFileForStore);
    setCurrentEditorStep(latestStep);
    useMediaStore.getState().setCurrentMedia(mediaFileForStore); // Make this media globally current

    // IMPORTANT: Clear any stale mask cache for this media before loading selections.
    // This prevents old mask images from appearing if media IDs were reused or if there's
    // lingering cache from previous sessions.
    clearMaskCacheForMedia(mediaToEdit.id!);

    // Load selections for this specific media into useSelectionStore
    let initialSelectionsForEditor: SelectionArea[] = [];
    const selState = useSelectionStore.getState() as any;
    const storeSelections = selState.getSelectionsForMedia ? selState.getSelectionsForMedia(mediaToEdit.id!) : [];
    const isDirty = selState.isMediaDirty ? selState.isMediaDirty(mediaToEdit.id!) : false;
    const stepSelectionsForThisMedia = (latestStep.selections || []).filter(sel => sel.mediaId === mediaToEdit.id);

    if (stepSelectionsForThisMedia.length > 0) {
      // Prefer step-specific selections to avoid cross-step contamination
      initialSelectionsForEditor = stepSelectionsForThisMedia.map(sel => ({...sel, mediaId: mediaToEdit.id!}));
      console.log(`[useWorkflowEditor] Using step selections for media ${mediaToEdit.id} in step "${latestStep.title}". Count=${initialSelectionsForEditor.length}`);
    } else if (isDirty || (storeSelections && storeSelections.length > 0)) {
      // Fall back to store if no step selections exist
      initialSelectionsForEditor = storeSelections.map((s: any) => ({ ...s, mediaId: mediaToEdit.id! }));
      console.log(`[useWorkflowEditor] Using selection store state for media ${mediaToEdit.id} (dirty=${isDirty}). Count=${initialSelectionsForEditor.length}`);
    } else if (latestStep.preloaded_editor_selections && latestStep.preloaded_editor_selections.length > 0) {
      // Only accept preloaded selections explicitly tagged for this media.
      const preloaded = latestStep.preloaded_editor_selections as any[];
      const source = preloaded.filter(ps => ps && ps.mediaId === mediaToEdit.id);
      // Assign current mediaId to preloaded selections and ensure all required fields are present
      initialSelectionsForEditor = source.map((ps: any) => {
        const newSelection: SelectionArea = {
          id: ps.id || crypto.randomUUID(),
          mediaId: mediaToEdit.id!,
          x: typeof ps.x === 'number' ? ps.x : 0,
          y: typeof ps.y === 'number' ? ps.y : 0,
          width: typeof ps.width === 'number' ? ps.width : 100,
          height: typeof ps.height === 'number' ? ps.height : 100,
          type: typeof ps.type === 'string' ? ps.type : 'object',
          label: typeof ps.label === 'string' ? ps.label : undefined,
          points: Array.isArray(ps.points) ? ps.points : undefined,
          binary_mask_path: ps.binary_mask_path,
          mask_data: ps.mask_data,
          selection_data: ps.selection_data,
        };
        return newSelection;
      });
      console.log(`[useWorkflowEditor] Using ${initialSelectionsForEditor.length} preloaded selections for media ${mediaToEdit.id} in step "${latestStep.title}"`);
    }

    // Save selections for this media to the global selection store
    useSelectionStore.getState().setSelectionsForMedia(initialSelectionsForEditor, mediaToEdit.id!);
    setEditorInitialSelections(initialSelectionsForEditor);

    console.log(`[useWorkflowEditor] Initial selections set in store for media ${mediaToEdit.id}:`, JSON.stringify(initialSelectionsForEditor, null, 2));

    if (latestStep.editor_mode === 'foreground_selection') setEditorActiveTool('object');
    else if (latestStep.editor_mode === 'crop_definition') setEditorActiveTool('crop');
    else if (latestStep.editor_mode === 'detection_verification' || latestStep.editor_mode === 'multi_area_selection' || latestStep.editor_mode === 'generic_selection') setEditorActiveTool('rectangle');
    else setEditorActiveTool('select');
    
    setIsEditorOpen(true);
  }, [
    steps, // steps is still needed to potentially find the step object if not passed directly, though current signature takes step directly
    setGlobalWorkflowError, 
    setEditorMediaFile, 
    setCurrentEditorStep, 
    setEditorInitialSelections, 
    setEditorActiveTool, 
    setIsEditorOpen
    // Removed dependencies related to object URL and stepMedia
  ]);

  const confirmEditor = useCallback(() => {
    console.log(`[useWorkflowEditor] confirmEditor INVOKED. currentEditorStep ID: ${currentEditorStep?.id}, Title: ${currentEditorStep?.title}`);


    if (currentEditorStep && editorMediaFile && editorMediaFile.id) {
      const activeMediaFromStore = useMediaStore.getState().currentMedia;
      const currentMediaId = activeMediaFromStore?.id || editorMediaFile.id;
      const selectionsFromStore = useSelectionStore.getState().getSelectionsForMedia(currentMediaId) as SelectionArea[];
      console.log(`[useWorkflowEditor] Selections fetched from store for media ${currentMediaId}:`, JSON.stringify(selectionsFromStore, null, 2));

      const guessMimeTypeFromUrl = (u?: string): string => {
        const raw = typeof u === 'string' ? u : '';
        const base = raw.split('?', 1)[0].toLowerCase();
        if (base.endsWith('.png')) return 'image/png';
        if (base.endsWith('.jpg') || base.endsWith('.jpeg')) return 'image/jpeg';
        if (base.endsWith('.webp')) return 'image/webp';
        if (base.endsWith('.gif')) return 'image/gif';
        if (base.endsWith('.mp4')) return 'video/mp4';
        if (base.endsWith('.webm')) return 'video/webm';
        if (base.endsWith('.mov')) return 'video/quicktime';
        if (base.endsWith('.mp3')) return 'audio/mpeg';
        if (base.endsWith('.wav')) return 'audio/wav';
        if (base.endsWith('.m4a')) return 'audio/mp4';
        return 'application/octet-stream';
      };

      const basenameFromUrl = (u?: string): string => {
        const raw = typeof u === 'string' ? u : '';
        const base = raw.split('?', 1)[0];
        const part = base.split('/').pop();
        return part && part.trim().length > 0 ? part : 'edited_media';
      };

      const toServerPath = (p?: string): string => {
        if (!p) return '';
        try {
          if (p.startsWith('static://')) return `/static/${p.slice('static://'.length)}`;
          if (p.startsWith('/static/')) return p;
          if (p.startsWith('static/')) return `/static/${p.slice('static/'.length)}`;
          if (p.startsWith('http')) return new URL(p).pathname;
        } catch {}
        return p;
      };
      const isAutoMaskPath = (p?: string): boolean => {
        const sp = toServerPath(p);
        return !!sp && sp.includes('/auto_mask/');
      };
      // Prune auto_mask-only entries without RLE, keep bbox and verified (with mask_data), then dedupe
      const compact = (arr: SelectionArea[]) => {
        const filtered = (arr || []).filter((sel: any) => {
          const hasRLE = !!(sel?.mask_data || sel?.selection_data?.mask_data);
          const bmp = sel?.selection_data?.binary_mask_path || sel?.binary_mask_path || sel?.mask_path;
          if (!hasRLE && isAutoMaskPath(bmp)) return false; // drop unverified auto masks
          return true;
        });
        const seen = new Set<string>();
        const out: SelectionArea[] = [];
        for (const s of filtered) {
          const mid = s.mediaId || currentMediaId;
          let key = '';
          if (s.binary_mask_path || (s as any)?.selection_data?.binary_mask_path) {
            key = `${mid}|mask|${toServerPath((s as any)?.selection_data?.binary_mask_path || s.binary_mask_path)}`;
          } else if (s.mask_data || (s as any)?.selection_data?.mask_data) {
            key = `${mid}|rle|${JSON.stringify(s.mask_data || (s as any)?.selection_data?.mask_data)}`;
          } else if ('x' in s && 'y' in s && 'width' in s && 'height' in s) {
            key = `${mid}|bbox|${s.x},${s.y},${s.width},${s.height}`;
          } else {
            key = `${mid}|other|${JSON.stringify(s)}`;
          }
          if (!seen.has(key)) {
            seen.add(key);
            out.push({ ...s, mediaId: mid });
          }
        }
        return out;
      };

      // Persist selections for ALL media belonging to this editor's source upload step.
      // Determine target media set from workflow store -> stepUploadedMediaFiles[media_source_step_id].
      // Fallback: nearest previous upload step with media; final fallback: all uploaded media across workflow.
      const workflowStoreState = useWorkflowStore.getState();
      const allStepMediaMaps: Record<string, Record<string, any>> = (workflowStoreState.stepUploadedMediaFiles || {}) as any;
      const mediaSourceStepId = (currentEditorStep as any).media_source_step_id || '';
      let sourceMediaMap: Record<string, any> = (allStepMediaMaps[mediaSourceStepId] || {});
      let targetMediaIdsForStep: string[] = Object.keys(sourceMediaMap || {});
      if (!targetMediaIdsForStep.length) {
        // Find nearest previous upload step with media
        const idx = steps.findIndex(s => s.id === currentEditorStep.id);
        if (idx > 0) {
          for (let i = idx - 1; i >= 0; i--) {
            const prev = steps[i];
            if (prev.component_type === 'upload') {
              const m = allStepMediaMaps[prev.id] || {};
              const mids = Object.keys(m || {});
              if (mids.length > 0) {
                sourceMediaMap = m;
                targetMediaIdsForStep = mids;
                break;
              }
            }
          }
        }
      }
      if (!targetMediaIdsForStep.length) {
        // Final fallback: include all uploaded media ids across workflow
        const allIds = new Set<string>();
        Object.values(allStepMediaMaps || {}).forEach((mm: any) => {
          Object.keys(mm || {}).forEach(id => allIds.add(id));
        });
        targetMediaIdsForStep = Array.from(allIds);
      }

      // IMPORTANT: Preserve any media or other fields that may have been
      // attached to this step while the editor was open (e.g., timeline
      // export videos written directly into the workflow store). Use the
      // latest version of the step from `steps` as the base, and only
      // overwrite selections/preloaded_editor_selections.
      const baseStepFromSteps = steps.find(s => s.id === currentEditorStep.id);
      const baseStep = baseStepFromSteps || currentEditorStep;

      const collectAllSelectionsForStep = (): SelectionArea[] => {
        const merged: SelectionArea[] = [];
        const pushCompacted = (mid: string, arr: SelectionArea[]) => {
          const tagged = arr.map(s => ({ ...s, mediaId: mid }));
          const compacted = compact(tagged);
          merged.push(...compacted);
        };
        // Always include current media selections first
        pushCompacted(currentMediaId, selectionsFromStore);
        // Include all other media for this step's source
        for (const mid of targetMediaIdsForStep) {
          if (!mid || mid === currentMediaId) continue;
          const storeSels = (useSelectionStore.getState().getSelectionsForMedia(mid) || []) as SelectionArea[];
          if (storeSels && storeSels.length) {
            pushCompacted(mid, storeSels);
            continue;
          }
          const stepSels = ((baseStep as any)?.selections || []) as SelectionArea[];
          const stepSelsForMedia = (stepSels || []).filter((s: any) => String(s?.mediaId || '') === String(mid));
          if (stepSelsForMedia && stepSelsForMedia.length) {
            pushCompacted(mid, stepSelsForMedia);
          }
        }
        return merged;
      };

      const allUpdatedSelectionsForStep = collectAllSelectionsForStep();

      // Also prune preloaded suggestions for media that now have verified selections, so they don't resurrect
      const verifiedMediaSet = new Set(allUpdatedSelectionsForStep.map(s => s.mediaId).filter(Boolean) as string[]);
      const prunedPreloaded = (currentEditorStep.preloaded_editor_selections || []).filter((ps: any) => ps && ps.mediaId && !verifiedMediaSet.has(ps.mediaId));

      let nextMedia: any[] | undefined = Array.isArray((baseStep as any).media) ? ([...(baseStep as any).media] as any[]) : undefined;
      try {
        const mediaState: any = useMediaStore.getState() as any;
        const stacksById = (mediaState?.mediaVersionStacksById || {}) as any;

        const allMediaIds = Array.from(
          new Set([currentMediaId, ...(targetMediaIdsForStep || [])].filter(Boolean).map((x) => String(x)))
        );

        let arr = Array.isArray(nextMedia) ? nextMedia : [];
        for (const mid of allMediaIds) {
          const stack = stacksById?.[mid];
          const activeIdx = typeof stack?.activeIndex === 'number' ? stack.activeIndex : 0;
          const activeVersion = (stack && Array.isArray(stack.versions) && stack.versions[activeIdx]) ? stack.versions[activeIdx] : null;
          if (!activeVersion) continue;

          const activeUrl = String(activeVersion?.url || '').trim();
          if (!activeUrl) continue;

          const activeSource = String((activeVersion as any)?.source || '').trim();
          const hasDerivedVersion = activeIdx > 0 || (activeSource && activeSource !== 'base');
          if (!hasDerivedVersion) continue;

          const urlKey = (() => {
            try {
              const base = String(activeUrl || '').split('?', 1)[0].split('#', 1)[0];
              return base;
            } catch {
              return String(activeUrl || '');
            }
          })();

          const activeServerFilePath = String((activeVersion as any)?.serverFilePath || '').trim();
          const createdAt = String((activeVersion as any)?.created_at || '').trim();
          const outItem: any = {
            id: `editor_output:${currentEditorStep.id}:${mid}:${createdAt || Date.now()}`,
            name: basenameFromUrl(activeUrl),
            type: guessMimeTypeFromUrl(activeUrl),
            url: activeUrl,
            serverFilePath: activeServerFilePath || toServerPath(activeUrl) || activeUrl,
            metadata: {
              step_id: currentEditorStep.id,
              editor_output: true,
              editor_source_media_id: mid,
              editor_active_version_index: activeIdx,
            },
          };

          const alreadyHasUrl = (arr || []).some((m: any) => {
            try {
              const u = String((m as any)?.url || '').split('?', 1)[0].split('#', 1)[0];
              return Boolean(u && urlKey && u === urlKey);
            } catch {
              return false;
            }
          });
          if (!alreadyHasUrl) {
            arr.push(outItem);
          }
        }

        nextMedia = arr;
      } catch (e) {
        console.warn('[useWorkflowEditor] Failed to publish editor output media:', e);
      }

      const updatedStep = { ...baseStep, selections: allUpdatedSelectionsForStep, preloaded_editor_selections: prunedPreloaded, media: nextMedia };
      const newSteps = steps.map(s => s.id === currentEditorStep.id ? updatedStep : s);
      
      console.log(`[useWorkflowEditor] Updated step in confirmEditor. New selections count: ${allUpdatedSelectionsForStep.length}`);
      // console.log(`[useWorkflowEditor] Full updated step:`, JSON.stringify(updatedStep, null, 2));
      setWorkflowStoreSteps(newSteps);
      
      // DO NOT clearAllSelections from useSelectionStore. Selections should persist there.
      // Individual media selections can be cleared if/when a media item is deleted or explicitly reset.
      console.log(`[useWorkflowEditor] END for step ID: ${currentEditorStep.id}. Selections for media ${editorMediaFile.id} updated in step. Global selections NOT cleared.`);
    } else {
      console.warn(`[useWorkflowEditor] SKIPPING update. Reason: Missing currentEditorStep, editorMediaFile, or editorMediaFile.id.`);
    }
    
    setIsEditorOpen(false);
    // setCurrentEditorStep(null); // Keep currentEditorStep and editorMediaFile to allow quick reopen with same context if needed
    // setEditorMediaFile(null);
    // setEditorInitialSelections(null); // This is sourced from store now
  }, [currentEditorStep, editorMediaFile, steps, setWorkflowStoreSteps]);

  const cancelEditor = useCallback(() => {
    setIsEditorOpen(false);
    // Do not clear currentEditorStep or editorMediaFile here.
    // This allows the editor to potentially reopen with the same context quickly.
    // Selections in useSelectionStore are preserved.
    console.log('[useWorkflowEditor] cancelEditor called. Editor closed.');
  }, []);

  return {
    isEditorOpen,
    editorMediaFile,
    editorInitialSelections,
    currentEditorStep,
    editorActiveTool,
    openEditor,
    confirmEditor,
    cancelEditor,
  };
};
