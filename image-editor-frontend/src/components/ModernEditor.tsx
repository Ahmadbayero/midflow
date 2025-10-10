'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSelectionStore, useMediaStore, useWorkflowStore } from '@/stores';
import MediaLibraryPanel from './MediaLibraryPanel';
import { ProcessingResult, MediaFile, SelectionArea, MaskData, UploadedMediaFile } from '@/types/media';
import { Step, EditorMode } from '@/types/workflow';

import ImageEditor from './ImageEditor';

import Toolbar from './Toolbar';
import { clearMaskFromCache } from '@/components/canvas/CanvasSelections';
import { fetchAndApplyMaskForSelection } from '@/utils/samUtils';
import { v4 as uuidv4 } from 'uuid';

import { toolService } from '@/services/toolService';

const LLM_MODELS = [
  { label: 'GPT-4.1', value: 'gpt-4.1' },
  { label: 'GPT-4o', value: 'gpt-4o' },
  { label: 'GPT-3.5 Turbo', value: 'gpt-3.5-turbo' },
  { label: 'Gemini 2.0 Flash', value: 'google-gla:gemini-2.0-flash' },
  { label: 'Gemini 2.0 Pro', value: 'google-gla:gemini-2.0-pro' }
];

interface ModernEditorProps {
  mediaFile: MediaFile;
  currentStepId: string;
  activeTool: string;
  initialSelections?: SelectionArea[];
  onConfirm: () => void;
  onCancel: () => void;
  editorMode?: EditorMode;
  editorPrompt?: string;
}

const ModernEditor: React.FC<ModernEditorProps> = ({
  mediaFile,
  currentStepId,
  activeTool: activeToolProp,
  initialSelections,
  onConfirm,
  onCancel,
  editorMode,
  editorPrompt,
}) => {
  const [currentActiveTool, setCurrentActiveTool] = useState(activeToolProp || 'select');
  const [isMediaPanelOpen, setIsMediaPanelOpen] = useState(false);
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const [canvasStyle, setCanvasStyle] = useState<React.CSSProperties>({
    position: 'absolute',
    top: '0px',
    left: '0px',
    width: '0px',
    height: '0px',
    zIndex: 10,
    pointerEvents: 'none',
  });
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { currentMedia: storeMedia, setCurrentMedia } = useMediaStore();
  const {
    activeSelection,
    addSelection,
    updateSelection,
    removeSelection,
    setActiveSelection,
    clearSelectionsForMedia,
    setSelectionsForMedia,
    getSelectionsForMedia,
    setSelectionMaskStale,
    updateSelectionMask,
  } = useSelectionStore();

  // Use store media if it's different from the prop (MediaLibraryPanel changed it)
  // Otherwise use the prop media (initial load from workflow editor)
  const currentMedia = storeMedia?.id !== mediaFile?.id && storeMedia ? storeMedia : mediaFile;

  const EMPTY_SELECTIONS: any[] = useMemo(() => [], []);
  const selections = useSelectionStore(state => {
    if (currentMedia?.id) {
      return state.selectionsByMediaId[currentMedia.id] || EMPTY_SELECTIONS;
    }
    return EMPTY_SELECTIONS;
  });

  const { workflowId, steps, stepUploadedMediaFiles, stepNodeMap, graphSpec } = useWorkflowStore();

  const toggleMediaPanel = useCallback(() => setIsMediaPanelOpen(prev => !prev), []);



  const handleToolChange = (tool: string) => setCurrentActiveTool(tool);

  // Only update store when mediaFile prop changes to a different media
  // This allows MediaLibraryPanel to update the store without being overwritten
  useEffect(() => {
    if (mediaFile && (!storeMedia || storeMedia.id !== mediaFile.id)) {
      setCurrentMedia(mediaFile);
    }
  }, [mediaFile?.id]); // Only depend on ID to avoid unnecessary updates

  // AbortController for in-flight segmentation/mask fetches
  const abortControllerRef = useRef<AbortController | null>(null);
  const prevMediaIdRef = useRef<string | null>(null);

  // Centralized media change handling
  useEffect(() => {
    const newMediaId = currentMedia?.id || null;
    const prevMediaId = prevMediaIdRef.current;

    // Abort any in-flight requests from previous media
    if (abortControllerRef.current) {
      try {
        abortControllerRef.current.abort();
        // eslint-disable-next-line no-console
        console.log('[ModernEditor] Aborted in-flight mask requests due to media change');
      } catch {}
    }

    // Create a new controller for the new media context
    abortControllerRef.current = new AbortController();

    // If previous media had unsaved edits in the selection store, persist them to the step
    try {
      if (prevMediaId && prevMediaId !== newMediaId && currentStepId) {
        const selState = useSelectionStore.getState();
        const wasDirty = (selState as any).isMediaDirty ? selState.isMediaDirty(prevMediaId) : true; // default to true if API missing
        if (wasDirty) {
          const prevSelections = selState.getSelectionsForMedia(prevMediaId);
          const wfState = useWorkflowStore.getState();
          const storeSteps = wfState.steps || [];
          const idx = storeSteps.findIndex(s => s.id === currentStepId);
          if (idx !== -1) {
            const step = storeSteps[idx];
            const existing = Array.isArray(step.selections) ? step.selections : [];
            const others = existing.filter(sel => sel.mediaId !== prevMediaId);
            const merged = [...others, ...prevSelections.map(s => ({ ...s, mediaId: prevMediaId }))];
            const updatedStep: Step = { ...step, selections: merged } as any;
            const newSteps = storeSteps.map(s => s.id === step.id ? updatedStep : s);
            wfState.setSteps(newSteps as any);
            // eslint-disable-next-line no-console
            console.log(`[ModernEditor] Persisted selections for media ${prevMediaId} into step ${step.id} on media switch.`);
          }
        }
      }
    } catch (e) {
      console.warn('[ModernEditor] Failed to persist selections on media switch:', e);
    }

    // Do NOT clear selections for the previous media when switching.
    // We want to preserve manual edits across media switches. Just reset active selection.
    setActiveSelection(null);

    // Track current as previous for the next change
    prevMediaIdRef.current = newMediaId;

    return () => {
      // On unmount, abort any outstanding work
      try {
        abortControllerRef.current?.abort();
      } catch {}
    };
  }, [currentMedia?.id, clearSelectionsForMedia, setActiveSelection]);

  useEffect(() => {
    setCanvasStyle(prev => ({
      ...prev,
      pointerEvents: currentActiveTool !== 'select' ? 'auto' : 'none',
    }));
  }, [currentActiveTool]);

  useEffect(() => {
    if (currentMedia?.id && initialSelections?.length && !useSelectionStore.getState().selectionsByMediaId[currentMedia.id]) {
      setSelectionsForMedia(initialSelections, currentMedia.id);
    }
  }, [currentMedia?.id, initialSelections, setSelectionsForMedia]);

  // Determine whether to show overlays (masks/selections) for current step/media
  // Strict rules: step.show_masks, editor_mode === 'preview', or graphSpec node.metadata.preview_only
  const showOverlays = useMemo(() => {
    try {
      // 1) Editor mode override
      const mode = (editorMode || '').toString();
      if (mode === 'preview') return false;

      // 2) Step-level toggle if present
      const step = steps?.find(s => s.id === currentStepId);
      if (typeof (step as any)?.show_masks === 'boolean') {
        return (step as any).show_masks === true;
      }

      // 3) Graph metadata hint
      try {
        const nodes: any[] = Array.isArray((graphSpec as any)?.graph?.nodes)
          ? (graphSpec as any).graph.nodes
          : (Array.isArray((graphSpec as any)?.nodes) ? (graphSpec as any).nodes : []);
        const nodeIds = (stepNodeMap && stepNodeMap[currentStepId]) ? stepNodeMap[currentStepId] : [];
        if (nodeIds && nodeIds.length > 0 && Array.isArray(nodes)) {
          for (const nid of nodeIds) {
            const n = nodes.find((x: any) => String(x?.id ?? x?.node_id ?? '') === String(nid));
            const meta = (n?.metadata ?? n?.meta ?? {}) as any;
            if (meta && (meta.preview_only === true || meta.show_masks === false)) {
              return false;
            }
          }
        }
      } catch {}

      // 4) Fallback heuristics: processed outputs often should hide overlays
      const path = (currentMedia?.serverFilePath || currentMedia?.file_path || currentMedia?.url || '').toLowerCase();
      const isProcessed = path.includes('/static/processed/');
      if (isProcessed) return false;

      // 5) Default allow for editor modes that require overlays
      const allowModes = new Set(['detection_verification', 'foreground_selection', 'multi_area_selection', 'crop_definition', 'generic_selection']);
      return allowModes.has(mode);
    } catch {
      return true;
    }
  }, [editorMode, steps, currentStepId, graphSpec, stepNodeMap, currentMedia?.serverFilePath, currentMedia?.file_path, currentMedia?.url]);

  // Helper: find the step id that owns the current media
  const currentMediaStepId = useMemo(() => {
    const map = stepUploadedMediaFiles || {};
    const cid = currentMedia?.id;
    if (!cid) return currentStepId;
    for (const sid of Object.keys(map)) {
      if (map[sid]?.[cid]) return sid;
    }
    return currentStepId;
  }, [stepUploadedMediaFiles, currentMedia?.id, currentStepId]);

  // Select a media file from a given step (mirrors MediaLibraryPanel behavior)
  const selectMediaFromStep = useCallback((stepIdForFile: string, selectedMediaFile: UploadedMediaFile) => {
    if (!selectedMediaFile) return;
    const mediaFileForEditor: MediaFile = {
      id: selectedMediaFile.id,
      url: selectedMediaFile.url,
      file_path: selectedMediaFile.serverFilePath || selectedMediaFile.url,
      filename: selectedMediaFile.serverFileId || selectedMediaFile.id,
      original_filename: selectedMediaFile.name,
      file_type: 'image',
      mime_type: selectedMediaFile.type,
      metadata: (selectedMediaFile.metadata && (selectedMediaFile.metadata.width !== undefined || selectedMediaFile.metadata.height !== undefined || selectedMediaFile.metadata.duration !== undefined))
        ? {
            width: selectedMediaFile.metadata.width!,
            height: selectedMediaFile.metadata.height!,
            duration: selectedMediaFile.metadata.duration,
          }
        : undefined,
    };

    // Update current media in the store
    setCurrentMedia(mediaFileForEditor);
    try {
      const wf = useWorkflowStore.getState();
      if (wf && typeof wf.setActiveMedia === 'function') {
        wf.setActiveMedia(stepIdForFile, selectedMediaFile.id);
      }
    } catch {}

    // Preserve existing selections if present or if marked dirty
    const selState = useSelectionStore.getState() as any;
    const existingInStore: SelectionArea[] = selState.getSelectionsForMedia ? selState.getSelectionsForMedia(selectedMediaFile.id) : [];
    const isDirty = selState.isMediaDirty ? selState.isMediaDirty(selectedMediaFile.id) : false;
    if ((existingInStore && existingInStore.length > 0) || isDirty) {
      console.log(`[ModernEditor] Preserving existing selections in store for media ${selectedMediaFile.id} (dirty=${isDirty}).`);
      return;
    }

    // Search across all steps for selections for this media
    let selectionsForMedia: SelectionArea[] = [];
    let foundSelections = false;
    for (const step of steps) {
      if (step.selections && step.selections.length > 0) {
        const stepSelectionsForMedia = (step.selections || []).filter((sel: SelectionArea) => sel.mediaId === selectedMediaFile.id);
        if (stepSelectionsForMedia.length > 0) {
          selectionsForMedia = stepSelectionsForMedia;
          foundSelections = true;
          console.log(`[ModernEditor] Found ${stepSelectionsForMedia.length} selections for media ${selectedMediaFile.id} in step ${step.id}`);
          break;
        }
      }
    }

    if (foundSelections && selectionsForMedia.length > 0) {
      useSelectionStore.getState().setSelectionsForMedia(selectionsForMedia, selectedMediaFile.id);
    } else {
      useSelectionStore.getState().clearSelectionsForMedia(selectedMediaFile.id);
    }
  }, [steps, setCurrentMedia]);

  // Keyboard navigation: ArrowLeft/ArrowRight to switch media within the active step only
  const navigateMedia = useCallback((dir: 'prev' | 'next') => {
    const map = stepUploadedMediaFiles || {};
    const sid = currentMediaStepId || currentStepId;
    const filesMap = (sid && map[sid]) ? map[sid] : {};
    const items = Object.values(filesMap) as UploadedMediaFile[];
    if (!items.length) return;
    const currentId = currentMedia?.id;
    let idx = items.findIndex(it => it.id === currentId);
    if (idx < 0) idx = 0;
    const nextIdx = dir === 'prev' ? (idx - 1 + items.length) % items.length : (idx + 1) % items.length;
    const target = items[nextIdx];
    if (target) selectMediaFromStep(sid, target);
  }, [stepUploadedMediaFiles, currentMediaStepId, currentStepId, currentMedia?.id, selectMediaFromStep]);

  // Keep the editor container focusable and focused for key handling
  // Use multiple delayed refocus attempts to handle React re-renders and panel clicks
  useEffect(() => {
    const el = editorContainerRef.current;
    if (el && typeof el.focus === 'function') {
      // Immediate focus
      try { el.focus({ preventScroll: true } as any); } catch { try { el.focus(); } catch {} }
      
      // Multiple delayed refocus attempts to ensure focus is retained
      const timer1 = setTimeout(() => {
        try { el.focus({ preventScroll: true } as any); } catch { try { el.focus(); } catch {} }
      }, 50);
      
      const timer2 = setTimeout(() => {
        try { el.focus({ preventScroll: true } as any); } catch { try { el.focus(); } catch {} }
      }, 150);
      
      return () => {
        clearTimeout(timer1);
        clearTimeout(timer2);
      };
    }
  }, [currentMedia?.id, isMediaPanelOpen]);

  // Fallback: also listen on window in case focus is lost
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); navigateMedia('prev'); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); navigateMedia('next'); }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true } as any);
  }, [navigateMedia]);



  const handleSelectionCreated = (selection: Omit<SelectionArea, 'id' | 'mediaId'>) => {
    if (currentMedia?.id) {
      const newSelection: SelectionArea = {
        ...selection,
        id: uuidv4(),
        mediaId: currentMedia.id,
        label: `Object ${selections.length + 1}`,
      };
      addSelection(newSelection, currentMedia.id);
      setActiveSelection(newSelection);


    } else {
      console.error("Cannot add selection, currentMedia or currentMedia.id is not set.");
    }
  };

  const handleSelectionClick = (selection: SelectionArea | null) => setActiveSelection(selection);

  const handleSelectionDelete = (selectionToDelete: SelectionArea) => {
    if (currentMedia?.id && selectionToDelete?.id) {
      removeSelection(selectionToDelete.id, currentMedia.id);
    } else {
      console.warn('Attempted to delete selection without currentMedia or selectionId.');
    }
  };

  const handleSelectionResized = (resizedSelection: SelectionArea) => {
    if (currentMedia?.id && resizedSelection?.id) {
      updateSelection(resizedSelection.id, resizedSelection, currentMedia.id);
    }
  };

  const handleResizeStart = (selection: SelectionArea) => {
    if (currentMedia?.id && selection?.id) {
      console.log('Resize started for selection:', selection.id, 'on media:', currentMedia.id);
    }
  };

  const handleRegenerateMaskRequest = async (selection: SelectionArea) => {
    if (!currentMedia?.id || !currentMedia.file_path || !selection?.id || selection.type !== 'object') {
      console.error('Cannot regenerate mask: invalid media or selection state.');
      return;
    }
    const selectionId = selection.id;
    console.log(`[ModernEditor] Regenerating mask for selection ${selectionId}`);
    setSelectionMaskStale(selectionId, true, currentMedia.id);

    const onMaskDataFetchedCallback = (
      fetchedSelectionId: string,
      maskData: MaskData | undefined,
      selectionData: Partial<SelectionArea> | undefined,
      _binaryMaskPath?: string,
    ) => {
      if (fetchedSelectionId === selectionId && currentMedia?.id) {
        // Update mask RLE + selection metadata only; do NOT change binary_mask_path here.
        // We want to preserve the original path so the executor can overwrite it in place.
        updateSelectionMask(selectionId, maskData, currentMedia.id, selectionData);
      }
    };

    try {
      await fetchAndApplyMaskForSelection(currentMedia, selection, onMaskDataFetchedCallback, workflowId ?? undefined, currentStepId, abortControllerRef.current?.signal);
    } catch (error) {
      console.error(`Error during mask regeneration for ${selectionId}:`, error);
      // Intentionally keep maskStale=true on errors/aborts. It will be set to false
      // only upon successful mask application via updateSelectionMask().
    }
  };

  const handleMaskDataFetched = (
    selectionId: string,
    maskData: MaskData | undefined,
    selectionData?: Partial<SelectionArea>,
    _binaryMaskPath?: string,
  ) => {
    if (currentMedia?.id) {
      // Do not overwrite binary_mask_path during editing; persist only mask_data/selection_data.
      updateSelectionMask(selectionId, maskData, currentMedia.id, selectionData);
    }
  };

  const handleClearSelections = () => {
    if (currentMedia?.id) {
      clearSelectionsForMedia(currentMedia.id);
    }
  };

  const handleApplyCutout = async () => {
    if (!currentMedia?.serverFilePath) {
      console.error('No serverFilePath available for cutout.');
      return;
    }
    const selectionsToCut = getSelectionsForMedia(currentMedia.id as string);
    if (!selectionsToCut?.length) {
      console.warn('No selections made for cutout.');
      return;
    }

    try {
      const objectSelectionsWithMasks = selectionsToCut.filter(sel => sel.type === 'object' && sel.binary_mask_path);
      let result;
      if (objectSelectionsWithMasks.length > 0) {
        const maskPaths = objectSelectionsWithMasks.map(sel => sel.binary_mask_path as string);
        result = await toolService.applyCutoutWithMask(currentMedia.serverFilePath, maskPaths);
      } else {
        result = await toolService.applyCutout(currentMedia.serverFilePath, selectionsToCut);
      }

      console.log('Cutout successful:', result);
      setCurrentMedia({
        ...currentMedia,
        url: result.output_path,
        id: uuidv4(),
      });
      clearSelectionsForMedia(currentMedia.id as string);
      setActiveSelection(null);
      onConfirm();
    } catch (error) {
      console.error('Failed to apply cutout:', error);
    }
  };

  const handleConfirmClick = () => {
    if (currentActiveTool === 'cutout') {
      handleApplyCutout();
    } else {
      onConfirm();
    }
  };

  const handleCancelClick = () => onCancel();


  return (
    <div className="flex h-full w-full bg-gray-900 dark:bg-black text-white relative">
      <div className="flex flex-1 overflow-hidden">
        <div className="w-20 bg-gray-800 dark:bg-gray-900 border-r border-gray-700 dark:border-gray-800 flex-shrink-0">
          <Toolbar 
            activeTool={currentActiveTool} 
            onToolChange={handleToolChange} 
            onToggleMediaPanel={toggleMediaPanel} 
            disabled={false} 
          />
        </div>
        {isMediaPanelOpen && (
          <div className="absolute top-0 left-20 w-72 h-full bg-gray-800 dark:bg-gray-900 border-r border-gray-700 dark:border-gray-800 flex-shrink-0 overflow-y-auto z-10">
            <MediaLibraryPanel 
              steps={steps}
              stepUploadedMediaFiles={stepUploadedMediaFiles}
              currentEditorStepId={currentStepId} 
              activeMedia={(() => {
                if (!currentMedia?.id) return null;
                // Find the step that contains the current media id
                const map = stepUploadedMediaFiles || {};
                for (const sid of Object.keys(map)) {
                  if (map[sid]?.[currentMedia.id]) {
                    return { stepId: sid, mediaId: currentMedia.id };
                  }
                }
                // Fallback to the editor step
                return { stepId: currentStepId, mediaId: currentMedia.id };
              })()}
            />
          </div>
        )}
        <div
          ref={editorContainerRef}
          className="flex-1 bg-gray-100 dark:bg-gray-900 flex"
          tabIndex={0}
          onKeyDown={(e) => {
            const target = e.target as HTMLElement | null;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
            if (e.key === 'ArrowLeft') { e.preventDefault(); navigateMedia('prev'); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); navigateMedia('next'); }
          }}
        >
          <div className="flex-1 w-full h-full flex flex-col">
            {currentMedia ? (
              <div className="relative flex-1 w-full h-full bg-gray-800 rounded-lg">
                {isLoading && (
                  <div className="absolute inset-0 bg-black bg-opacity-75 flex flex-col items-center justify-center z-50 rounded-lg">
                    <div className="text-white text-2xl font-semibold">Processing Video...</div>
                    <div className="text-gray-300 mt-2">This may take a moment.</div>
                  </div>
                )}
                {error && (
                  <div className="absolute top-4 left-4 bg-red-500 text-white p-3 rounded-lg z-50 shadow-lg">
                    <div className="flex items-center justify-between">
                      <p className="font-semibold">Error: {error}</p>
                      <button onClick={() => setError(null)} className="ml-4 font-bold text-lg">&times;</button>
                    </div>
                  </div>
                )} 
                {currentMedia.file_type === 'image' ? (
                  <ImageEditor
                    mediaFile={currentMedia}
                    activeTool={currentActiveTool}
                    selections={selections}
                    activeSelection={activeSelection}
                    onSelectionCreated={handleSelectionCreated}
                    onSelectionClick={handleSelectionClick}
                    onSelectionDelete={handleSelectionDelete}
                    onSelectionResized={handleSelectionResized}
                    onResizeStart={handleResizeStart}
                    onMaskDataFetched={handleMaskDataFetched}
                    onRegenerateMaskRequest={handleRegenerateMaskRequest}
                    workflowId={workflowId ?? undefined}
                    stepId={currentStepId}
                    abortSignal={abortControllerRef.current?.signal}
                    showOverlays={showOverlays}
                  />
                ) : null}
                {/* Filmstrip removed per requirement. Use ArrowLeft/ArrowRight for navigation. */}
              </div>
            ) : (
              <div className="text-gray-500">No media selected or available.</div>
            )}
          </div>
          <div className="absolute top-4 right-4 z-20 flex space-x-2">
            <button 
              onClick={handleCancelClick}
              className="px-5 py-3 text-base font-medium text-white bg-gray-700 hover:bg-gray-600 rounded-md transition-colors shadow-lg border border-gray-500"
            >
              Cancel
            </button>
            <button 
              onClick={handleConfirmClick}
              className="px-5 py-3 text-base font-medium text-white bg-green-600 hover:bg-green-500 rounded-md transition-colors shadow-lg border border-green-400"
            >
              Confirm
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ModernEditor;
