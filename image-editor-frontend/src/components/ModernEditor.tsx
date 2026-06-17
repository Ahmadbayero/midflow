'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSelectionStore, useMediaStore, useWorkflowStore } from '@/stores';
import { ProcessingResult, MediaFile, SelectionArea, MaskData, UploadedMediaFile } from '@/types/media';
import { Step, EditorMode } from '@/types/workflow';

import ImageEditor from './ImageEditor';
import TimelineEditor from './TimelineEditor';
import CropOverlay, { CropPreset, CropRect } from './CropOverlay';

import Toolbar from './Toolbar';
import { clearMaskFromCache } from '@/components/canvas/CanvasSelections';
import { fetchAndApplyMaskForSelection } from '@/utils/samUtils';
import { useInpaint } from '@/hooks/useInpaint';


interface ModernEditorProps {
  mediaFile: MediaFile;
  currentStepId: string;
  activeTool: string;
  initialSelections?: SelectionArea[];
  onConfirm: () => void;
  onCancel: () => void;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmAction?: 'external' | 'runSelection';
  editorMode?: EditorMode;
  editorPrompt?: string;
  selectionTaskPanelVisibility?: 'auto' | 'hidden';
  allowedSelectionTasks?: SelectionTaskOption[];
  visibleEditorTools?: Array<'select' | 'rectangle' | 'crop' | 'object'>;
  timeline?: any;
  onTimelineChange?: (updater: (prev: any) => any) => void;
}

type SelectionTaskOption = 'remove_background' | 'custom' | 'upscale';

type TimelinePreviewClip = {
  trackId: string;
  clipId: string;
  clipStart: number;
  clipEnd: number;
  url?: string;
  volume?: number;
  mediaOffset?: number;
  speed?: number;
  mediaType: 'video' | 'image';
};

type TimelineVolumeClip = {
  trackId: string;
  clipId: string;
  clipStart: number;
  clipEnd: number;
  url?: string;
  volume?: number;
  mediaOffset?: number;
  speed?: number;
  mediaType: 'video' | 'audio';
};

type ActiveVisualTransitionPreview = {
  type: string;
  progress: number;
  outgoing: TimelinePreviewClip;
  incoming: TimelinePreviewClip;
};

const formatSpeedMultiplier = (speed: number): string => {
  if (!Number.isFinite(speed) || speed <= 0) return '1.00';
  return speed.toFixed(2);
};

const SELECTION_TASK_DEFAULTS: Record<SelectionTaskOption, string> = {
  remove_background: 'Remove the background and keep the selected subject clean.',
  custom: 'Describe exactly how to edit the selected area.',
  upscale: '',
};

const getSelectionTaskDefaultPrompt = (task: SelectionTaskOption, editorPrompt?: string): string => {
  if (task === 'upscale') {
    return '';
  }
  if (task === 'custom') {
    const customPrompt = String(editorPrompt || '').trim();
    return customPrompt || SELECTION_TASK_DEFAULTS.custom;
  }
  return SELECTION_TASK_DEFAULTS.remove_background;
};

const isBoxSelectionType = (selectionType: unknown): boolean => {
  const normalized = String(selectionType || '').trim().toLowerCase();
  return normalized === 'rectangle' || normalized === 'box';
};

const CROP_PRESET_OPTIONS: Array<{ id: CropPreset; label: string; subtitle: string }> = [
  { id: 'landscape', label: 'Landscape', subtitle: '16:9' },
  { id: 'portrait', label: 'Portrait', subtitle: '9:16' },
  { id: 'square', label: 'Square', subtitle: '1:1' },
  { id: 'freeform', label: 'Freeform', subtitle: 'Custom' },
];

const getCropPresetAspectRatio = (preset: CropPreset): number | null => {
  if (preset === 'landscape') return 16 / 9;
  if (preset === 'portrait') return 9 / 16;
  if (preset === 'square') return 1;
  return null;
};

const makeCropRectForPreset = (imageWidth: number, imageHeight: number, preset: CropPreset): CropRect => {
  const aspectRatio = getCropPresetAspectRatio(preset);
  const inset = 0.9;
  if (!aspectRatio) {
    const width = Math.max(24, Math.round(imageWidth * inset));
    const height = Math.max(24, Math.round(imageHeight * inset));
    return {
      x: Math.max(0, Math.round((imageWidth - width) / 2)),
      y: Math.max(0, Math.round((imageHeight - height) / 2)),
      width,
      height,
    };
  }

  let width = Math.round(imageWidth * inset);
  let height = Math.round(width / aspectRatio);
  if (height > imageHeight * inset) {
    height = Math.round(imageHeight * inset);
    width = Math.round(height * aspectRatio);
  }

  width = Math.max(24, Math.min(width, imageWidth));
  height = Math.max(24, Math.min(height, imageHeight));

  return {
    x: Math.max(0, Math.round((imageWidth - width) / 2)),
    y: Math.max(0, Math.round((imageHeight - height) / 2)),
    width,
    height,
  };
};

const toFriendlyEditorErrorMessage = (value: unknown): string => {
  const raw = typeof value === 'string'
    ? value.trim()
    : (value && typeof value === 'object' && typeof (value as any).message === 'string'
      ? String((value as any).message).trim()
      : '');
  const lower = raw.toLowerCase();
  if (!raw) return 'We could not complete this edit. Please try again.';
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('network request failed')) {
    return 'We could not reach the image editing service. Please check your connection and try again.';
  }
  if (lower.includes('aborted due to timeout') || lower.includes('timed out while checking upscale task status')) {
    return 'The upscale is still processing. Please wait a moment and try again.';
  }
  return raw;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const formatTransitionPreviewLabel = (value: string | undefined): string => {
  const raw = String(value || '').trim();
  if (!raw) return 'Transition';
  return raw
    .split('_')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
};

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
  return part && part.trim().length > 0 ? part : 'timeline_export';
};

const pollTaskResult = async (taskId: string, timeoutMs = 9 * 60 * 1000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const resp = await fetch(`/api/v1/tasks/${encodeURIComponent(taskId)}`, { cache: 'no-store' });
    const data = await resp.json().catch(() => ({} as any));
    const resultPayload = data?.state === 'SUCCESS' && data?.result ? data.result : data;
    if (data?.state === 'SUCCESS' || resultPayload?.success) {
      if (!resultPayload?.success) {
        const msg = resultPayload?.error || resultPayload?.detail || resultPayload?.message || 'Upscale completed without a usable result';
        throw new Error(msg);
      }
      return resultPayload;
    }
    if (data?.state === 'FAILURE') {
      const msg = resultPayload?.error || resultPayload?.detail || resultPayload?.message || 'Upscale task failed';
      throw new Error(msg);
    }
    if (!resp.ok && data?.state !== 'PENDING' && data?.state !== 'STARTED' && data?.state !== 'RETRY') {
      const msg = data?.error || data?.detail || data?.message || 'Failed to check upscale task status';
      throw new Error(msg);
    }
    await wait(1500);
  }
  throw new Error('Upscale is taking longer than expected. Please try again in a moment.');
};

const ModernEditor: React.FC<ModernEditorProps> = ({
  mediaFile,
  currentStepId,
  activeTool: activeToolProp,
  initialSelections,
  onConfirm,
  onCancel,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  confirmAction = 'external',
  editorMode,
  editorPrompt,
  selectionTaskPanelVisibility = 'auto',
  allowedSelectionTasks: allowedSelectionTasksProp,
  visibleEditorTools,
  timeline,
  onTimelineChange,
}) => {
  const [currentActiveTool, setCurrentActiveTool] = useState(activeToolProp || 'select');
  const [activeEditorTab, setActiveEditorTab] = useState<'canvas' | 'timeline'>(
    onTimelineChange ? 'timeline' : 'canvas',
  );
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const canvasContainerRef = useRef<HTMLDivElement>(null);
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
  const [selectionProcessingCountsByMediaId, setSelectionProcessingCountsByMediaId] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [cropPreset, setCropPreset] = useState<CropPreset>('freeform');
  const [showCropOptions, setShowCropOptions] = useState(activeToolProp === 'crop');
  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const [cropImageSize, setCropImageSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const selectionTaskPanelRef = useRef<HTMLDivElement>(null);
  const selectionTaskPanelDragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const [selectionTaskPanelPos, setSelectionTaskPanelPos] = useState<{ x: number; y: number } | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [timelineZoom, setTimelineZoom] = useState(1.5);
  const [selectedClip, setSelectedClip] = useState<{ trackId: string; clipId: string } | null>(null);
  const [videoSrc, setVideoSrc] = useState<string | undefined>(undefined);
  const [isPlaying, setIsPlaying] = useState(false);
  const isPlayingRef = useRef(false);
  const [activeVideoClip, setActiveVideoClip] = useState<{
    trackId: string;
    clipId: string;
    clipStart: number;
    clipEnd: number;
    url?: string;
    volume?: number;
    mediaOffset?: number;
    speed?: number;
  } | null>(null);
  // Track any active clip (video/image/audio) at current playhead position
  const [activeClipAtPlayhead, setActiveClipAtPlayhead] = useState<{
    trackId: string;
    clipId: string;
    clipStart: number;
    clipEnd: number;
    url?: string;
    volume?: number;
    mediaOffset?: number;
    speed?: number;
    mediaType: 'video' | 'image' | 'audio';
  } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const transitionVideoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [activeAudioClip, setActiveAudioClip] = useState<{
    trackId: string;
    clipId: string;
    clipStart: number;
    clipEnd: number;
    url?: string;
    volume?: number;
    mediaOffset?: number;
    speed?: number;
  } | null>(null);
  const timelineRafIdRef = useRef<number | null>(null);
  const lastTimelineTickRef = useRef<number | null>(null);

  const {
    currentMedia: storeMedia,
    setCurrentMedia,
    ensureMediaVersionStack,
    pushMediaVersion,
    undoMediaVersion,
    mediaVersionStacksById,
  } = useMediaStore();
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
  const currentMedia = storeMedia || mediaFile;

  const isVideoMedia = useMemo(() => {
    const src: any = currentMedia || mediaFile;
    if (!src) return false;
    const mime = (src.mime_type || src.type || src.file_type || '') as string;
    if (!mime) return false;
    return mime.toLowerCase().startsWith('video');
  }, [currentMedia, mediaFile]);

  useEffect(() => {
    if (isVideoMedia) {
      setCropImageSize({ width: 0, height: 0 });
      return;
    }
    const src = String(currentMedia?.url || currentMedia?.file_path || '').trim();
    if (!src) {
      setCropImageSize({ width: 0, height: 0 });
      return;
    }
    let cancelled = false;
    const img = new window.Image();
    img.onload = () => {
      if (cancelled) return;
      setCropImageSize({
        width: img.naturalWidth || Number(currentMedia?.metadata?.width || 0),
        height: img.naturalHeight || Number(currentMedia?.metadata?.height || 0),
      });
    };
    img.onerror = () => {
      if (cancelled) return;
      setCropImageSize({
        width: Number(currentMedia?.metadata?.width || 0),
        height: Number(currentMedia?.metadata?.height || 0),
      });
    };
    img.src = src;
    return () => {
      cancelled = true;
    };
  }, [currentMedia?.file_path, currentMedia?.id, currentMedia?.metadata?.height, currentMedia?.metadata?.width, currentMedia?.url, isVideoMedia]);

  const EMPTY_SELECTIONS: any[] = useMemo(() => [], []);
  const rawSelections = useSelectionStore(state => {
    if (currentMedia?.id) {
      return state.selectionsByMediaId[currentMedia.id] || EMPTY_SELECTIONS;
    }
    return EMPTY_SELECTIONS;
  });

  const normalizeVersionKey = useCallback((x?: any): string => {
    try {
      const raw = String(x || '').trim();
      if (!raw) return '';

      let sp = raw;
      try {
        if (sp.startsWith('static://')) sp = `/static/${sp.slice('static://'.length)}`;
        else if (sp.startsWith('static/')) sp = `/static/${sp.slice('static/'.length)}`;
        else if (sp.startsWith('http://') || sp.startsWith('https://')) {
          const u = new URL(sp);
          if (u.pathname.startsWith('/static/')) sp = u.pathname;
        }
      } catch {
      }

      return String(sp).split('?', 1)[0].split('#', 1)[0];
    } catch {
      return '';
    }
  }, []);

  const currentMediaVersionKey = useMemo(() => {
    try {
      return normalizeVersionKey(currentMedia?.serverFilePath || currentMedia?.url || currentMedia?.file_path || '');
    } catch {
      return '';
    }
  }, [currentMedia?.serverFilePath, currentMedia?.url, currentMedia?.file_path, normalizeVersionKey]);

  useEffect(() => {
    try {
      if (!currentMedia?.id) return;
      if (!currentMediaVersionKey) return;
      if (!Array.isArray(rawSelections) || rawSelections.length === 0) return;
      const needsBackfill = rawSelections.some((s: any) => s && !s.mediaVersionKey);
      if (!needsBackfill) return;
      setSelectionsForMedia(
        rawSelections.map((s: any) => (s && !s.mediaVersionKey ? { ...s, mediaVersionKey: currentMediaVersionKey } : s)),
        currentMedia.id,
      );
    } catch {
    }
  }, [currentMedia?.id, currentMediaVersionKey, rawSelections, setSelectionsForMedia]);

  const selections = useMemo(() => {
    try {
      if (!Array.isArray(rawSelections) || rawSelections.length === 0) return EMPTY_SELECTIONS;
      if (!currentMediaVersionKey) return rawSelections;
      const ck = normalizeVersionKey(currentMediaVersionKey);
      return rawSelections.filter((sel: any) => {
        if (!sel) return false;
        const vk = sel.mediaVersionKey;
        if (!vk) return true;
        return normalizeVersionKey(vk) === ck;
      });
    } catch {
      return rawSelections;
    }
  }, [rawSelections, currentMediaVersionKey, EMPTY_SELECTIONS, normalizeVersionKey]);

  const activeSelectionForCurrentVersion = useMemo(() => {
    try {
      if (!activeSelection) return null;
      if (!currentMedia?.id) return null;
      if (String((activeSelection as any)?.mediaId || '') !== String(currentMedia.id)) return null;
      const vk = (activeSelection as any)?.mediaVersionKey;
      if (!vk) return activeSelection;
      return normalizeVersionKey(vk) === normalizeVersionKey(currentMediaVersionKey) ? activeSelection : null;
    } catch {
      return activeSelection;
    }
  }, [activeSelection, currentMedia?.id, currentMediaVersionKey, normalizeVersionKey]);

  const currentVersionStack = useMemo(() => {
    try {
      const mid = currentMedia?.id;
      if (!mid) return null;
      return (mediaVersionStacksById as any)?.[mid] || null;
    } catch {
      return null;
    }
  }, [currentMedia?.id, mediaVersionStacksById]);

  const toServerPath = useCallback((p?: string): string => {
    const raw = String(p || '').trim();
    if (!raw) return '';
    try {
      if (raw.startsWith('static://')) return `/static/${raw.slice('static://'.length)}`;
      if (raw.startsWith('/static/')) return raw;
      if (raw.startsWith('static/')) return `/static/${raw.slice('static/'.length)}`;
      if (raw.startsWith('http://') || raw.startsWith('https://')) {
        const u = new URL(raw);
        if (u.pathname.startsWith('/static/')) return u.pathname;
        return raw;
      }
    } catch {
    }
    return raw;
  }, []);

  const {
    workflowId,
    steps,
    stepUploadedMediaFiles,
    stepNodeMap,
    graphSpec,
    stepInputValues,
    setStepInputValue,
  } = useWorkflowStore();

  const handleUndoVersion = useCallback(() => {
    try {
      const mid = currentMedia?.id;
      if (!mid) return;
      undoMediaVersion(mid);
    } catch {}
  }, [currentMedia?.id, undoMediaVersion]);



  const handleToolChange = useCallback((tool: string) => {
    setCurrentActiveTool((prev) => {
      if (tool === 'crop') {
        setShowCropOptions(true);
      } else if (prev === 'crop') {
        setShowCropOptions(false);
      }
      return tool;
    });
  }, []);

  // Only update store when mediaFile prop changes to a different media
  // This allows MediaLibraryPanel to update the store without being overwritten
  useEffect(() => {
    if (mediaFile && (!storeMedia || storeMedia.id !== mediaFile.id)) {
      setCurrentMedia(mediaFile);
    }
  }, [mediaFile?.id]); // Only depend on ID to avoid unnecessary updates

  const prevMediaIdRef = useRef<string | null>(null);

  // Centralized media change handling
  useEffect(() => {
    const newMediaId = currentMedia?.id || null;
    const prevMediaId = prevMediaIdRef.current;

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
  }, [currentMedia?.id, clearSelectionsForMedia, setActiveSelection]);

  const isSelectionProcessing = useMemo(() => {
    const targetMediaId = String(currentMedia?.id || '').trim();
    if (!targetMediaId) return false;
    return (selectionProcessingCountsByMediaId[targetMediaId] || 0) > 0;
  }, [currentMedia?.id, selectionProcessingCountsByMediaId]);

  useEffect(() => {
    setCanvasStyle(prev => ({
      ...prev,
      pointerEvents: currentActiveTool !== 'select' ? 'auto' : 'none',
    }));
  }, [currentActiveTool]);

  useEffect(() => {
    // Seed initial selections only for the original mediaFile (the one the editor was opened on).
    // Do NOT reseed when switching to other media via MediaLibraryPanel, otherwise the same
    // selections/masks would be incorrectly copied onto every image.
    if (mediaFile?.id && initialSelections?.length && !useSelectionStore.getState().selectionsByMediaId[mediaFile.id]) {
      setSelectionsForMedia(initialSelections, mediaFile.id);
    }
  }, [mediaFile?.id, initialSelections, setSelectionsForMedia]);

  // Determine whether to show overlays (masks/selections) for current step/media
  // Strict rules: step.show_masks, editor_mode === 'preview', or graphSpec node.metadata.preview_only
  const showOverlays = useMemo(() => {
    try {
      // Force overlays/interactions when the user explicitly chose a drawing tool
      if (activeToolProp && activeToolProp !== 'select') return true;

      // 1) Editor mode override
      const mode = (editorMode || '').toString();
      if (mode === 'preview') return false;

      // If the step requires editor input, default to allowing overlays
      const step = steps?.find(s => s.id === currentStepId);
      if (step?.requires_editor_input) return true;

      // 2) Step-level toggle if present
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

      // 5) Default allow for editor modes that require overlays
      const allowModes = new Set(['detection_verification', 'foreground_selection', 'multi_area_selection', 'crop_definition', 'generic_selection']);
      return allowModes.has(mode);
    } catch {
      return true;
    }
  }, [activeToolProp, editorMode, steps, currentStepId, graphSpec, stepNodeMap, currentMedia?.serverFilePath, currentMedia?.file_path, currentMedia?.url, currentVersionStack]);

  const SELECTION_TASK_INPUT_KEY = 'selection_task';
  const SELECTION_PROMPT_INPUT_KEY = 'selection_prompt';
  const SELECTION_PROVIDER_INPUT_KEY = 'selection_provider_id';
  const SELECTION_MODEL_INPUT_KEY = 'selection_model_id';

  const stepInputsForCurrentStep = useMemo(
    () => (stepInputValues && currentStepId ? stepInputValues[currentStepId] || {} : {}),
    [stepInputValues, currentStepId],
  );

  const activeSelectionTask = useMemo<SelectionTaskOption>(() => {
    const raw = String(stepInputsForCurrentStep[SELECTION_TASK_INPUT_KEY] || '').trim().toLowerCase();
    if (raw === 'upscale') return 'upscale';
    if (raw === 'custom') return 'custom';
    if (raw === 'remove_object') return 'custom';
    if (raw === 'remove_background') return 'remove_background';
    return 'custom';
  }, [stepInputsForCurrentStep]);

  const selectionTaskPrompt = useMemo(
    () => String(stepInputsForCurrentStep[SELECTION_PROMPT_INPUT_KEY] ?? ''),
    [stepInputsForCurrentStep],
  );

  const allowedSelectionTasks = useMemo<SelectionTaskOption[]>(() => {
    const normalized = (Array.isArray(allowedSelectionTasksProp) ? allowedSelectionTasksProp : [])
      .map((task) => String(task || '').trim().toLowerCase())
      .map((task) => {
        if (task === 'remove_background') return 'remove_background' as const;
        if (task === 'upscale') return 'upscale' as const;
        return 'custom' as const;
      });

    return normalized.length > 0 ? Array.from(new Set(normalized)) : ['remove_background', 'upscale', 'custom'];
  }, [allowedSelectionTasksProp]);

  const { providers: inpaintProviders, fetchProviders: fetchInpaintProviders } = useInpaint('image');

  const selectionProviderId = useMemo(
    () => String(stepInputsForCurrentStep[SELECTION_PROVIDER_INPUT_KEY] ?? '').trim(),
    [stepInputsForCurrentStep],
  );

  const selectionModelId = useMemo(
    () => String(stepInputsForCurrentStep[SELECTION_MODEL_INPUT_KEY] ?? '').trim(),
    [stepInputsForCurrentStep],
  );

  const isSelectionOptionalEditModel = useMemo(() => {
    const provider = String(selectionProviderId || '').trim().toLowerCase();
    const model = String(selectionModelId || '').trim().toLowerCase();
    return provider === 'replicate' && model.startsWith('851-labs/background-remover');
  }, [selectionModelId, selectionProviderId]);

  const isUpscaleSelectionTask = activeSelectionTask === 'upscale';
  const isEditSelectionTask = activeSelectionTask === 'custom';
  const isModelBackedSelectionTask = activeSelectionTask === 'custom' || activeSelectionTask === 'upscale';

  const isEditModel = useCallback((m: any): boolean => {
    try {
      const modes = Array.isArray(m?.modes) ? m.modes : [];
      const norm = modes.map((x: any) => String(x || '').toLowerCase());
      return norm.some((x: string) => x === 'edit' || x === 'inpaint' || x === 'image_to_image' || x === 'i2i');
    } catch {
      return false;
    }
  }, []);

  const isUpscaleModel = useCallback((m: any): boolean => {
    try {
      const modes = Array.isArray(m?.modes) ? m.modes : [];
      const norm = modes.map((x: any) => String(x || '').toLowerCase());
      return norm.some((x: string) => x === 'upscale' || x === 'super_res' || x === 'super-resolution' || x.includes('upscale'));
    } catch {
      return false;
    }
  }, []);

  const hasMaskSelections = useMemo(() => {
    if (!Array.isArray(selections) || selections.length === 0) return false;
    return selections.some((sel: any) => {
      if (!sel) return false;
      const md = sel?.mask_data || sel?.selection_data?.mask_data;
      const mu =
        sel?.selection_data?.binary_mask_path ||
        sel?.binary_mask_path ||
        sel?.selection_data?.mask_path ||
        sel?.mask_path ||
        sel?.selection_data?.outlined_mask_path ||
        sel?.outlined_mask_path ||
        sel?.mask_uri ||
        sel?.uri ||
        sel?.path;
      return Boolean(md || (typeof mu === 'string' && String(mu).trim().length > 0));
    });
  }, [selections]);

  const boxSelections = useMemo(() => {
    if (!Array.isArray(selections) || selections.length === 0) return [] as SelectionArea[];
    return selections.filter((sel: any) => isBoxSelectionType(sel?.type));
  }, [selections]);

  const hasBoxSelections = boxSelections.length > 0;

  const activeBoxSelection = useMemo(() => {
    if (activeSelectionForCurrentVersion && isBoxSelectionType((activeSelectionForCurrentVersion as any)?.type)) {
      return activeSelectionForCurrentVersion;
    }
    if (boxSelections.length === 1) return boxSelections[0];
    return null;
  }, [activeSelectionForCurrentVersion, boxSelections]);

  const hasExplicitWholeImageTool = useMemo(
    () => Array.isArray(visibleEditorTools) && visibleEditorTools.includes('select'),
    [visibleEditorTools],
  );

  const isWholeImageToolActive = hasExplicitWholeImageTool && currentActiveTool === 'select';

  const fullImageUpscaleSelection = useMemo(() => {
    const width = Math.max(
      0,
      Number(currentMedia?.metadata?.width || 0),
      Number(currentMedia?.dimensions?.width || 0),
      Number(mediaFile?.metadata?.width || 0),
      Number(mediaFile?.dimensions?.width || 0),
      Number(cropImageSize.width || 0),
    );
    const height = Math.max(
      0,
      Number(currentMedia?.metadata?.height || 0),
      Number(currentMedia?.dimensions?.height || 0),
      Number(mediaFile?.metadata?.height || 0),
      Number(mediaFile?.dimensions?.height || 0),
      Number(cropImageSize.height || 0),
    );

    if (!width || !height) return null;

    return {
      x: 0,
      y: 0,
      width,
      height,
    };
  }, [cropImageSize.height, cropImageSize.width, currentMedia?.dimensions?.height, currentMedia?.dimensions?.width, currentMedia?.metadata?.height, currentMedia?.metadata?.width, mediaFile?.dimensions?.height, mediaFile?.dimensions?.width, mediaFile?.metadata?.height, mediaFile?.metadata?.width]);

  const effectiveUpscaleSelection = useMemo(() => {
    if (isWholeImageToolActive) {
      return fullImageUpscaleSelection;
    }
    if (activeBoxSelection) {
      return {
        x: Math.max(0, Math.floor(Number(activeBoxSelection?.x ?? 0))),
        y: Math.max(0, Math.floor(Number(activeBoxSelection?.y ?? 0))),
        width: Math.max(1, Math.floor(Number(activeBoxSelection?.width ?? 0))),
        height: Math.max(1, Math.floor(Number(activeBoxSelection?.height ?? 0))),
      };
    }
    return null;
  }, [activeBoxSelection, fullImageUpscaleSelection, isWholeImageToolActive]);

  const canUpscaleSelection = Boolean(effectiveUpscaleSelection);
  const canRunCurrentSelectionAction = useMemo(() => {
    if (activeSelectionTask === 'upscale') {
      return Boolean(effectiveUpscaleSelection);
    }

    if (activeSelectionTask === 'remove_background') {
      if (isWholeImageToolActive) {
        return isSelectionOptionalEditModel;
      }
      return hasMaskSelections;
    }

    return isSelectionOptionalEditModel || hasMaskSelections || hasBoxSelections;
  }, [activeSelectionTask, effectiveUpscaleSelection, hasBoxSelections, hasMaskSelections, isSelectionOptionalEditModel, isWholeImageToolActive]);

  const isCanvasTabActive = activeEditorTab === 'canvas' || !onTimelineChange;
  const isCropToolActive = isCanvasTabActive && !isVideoMedia && currentActiveTool === 'crop';
  const showSelectionTaskPanel = selectionTaskPanelVisibility !== 'hidden' && isCanvasTabActive && !isVideoMedia && !isCropToolActive && (hasMaskSelections || hasBoxSelections);

  useEffect(() => {
    if (!cropImageSize.width || !cropImageSize.height) {
      setCropRect(null);
      return;
    }
    setCropRect(makeCropRectForPreset(cropImageSize.width, cropImageSize.height, cropPreset));
  }, [cropImageSize.height, cropImageSize.width, cropPreset, currentMediaVersionKey]);

  const clampSelectionTaskPanelPos = useCallback((pos: { x: number; y: number }): { x: number; y: number } => {
    const container = canvasContainerRef.current;
    const panel = selectionTaskPanelRef.current;
    if (!container || !panel) return pos;
    const cr = container.getBoundingClientRect();
    const pr = panel.getBoundingClientRect();
    const pad = 12;
    const maxX = Math.max(pad, Math.floor(cr.width - pr.width - pad));
    const maxY = Math.max(pad, Math.floor(cr.height - pr.height - pad));
    return {
      x: Math.min(Math.max(pad, Math.floor(pos.x)), maxX),
      y: Math.min(Math.max(pad, Math.floor(pos.y)), maxY),
    };
  }, []);

  useEffect(() => {
    if (!showSelectionTaskPanel) return;
    const raf = window.requestAnimationFrame(() => {
      const container = canvasContainerRef.current;
      const panel = selectionTaskPanelRef.current;
      if (!container || !panel) return;
      const cr = container.getBoundingClientRect();
      const pr = panel.getBoundingClientRect();
      const pad = 12;
      const x0 = Math.max(pad, Math.floor((cr.width - pr.width) / 2));
      const y0 = Math.max(pad, Math.floor(cr.height - pr.height - pad));
      setSelectionTaskPanelPos((prev) => (prev ? clampSelectionTaskPanelPos(prev) : { x: x0, y: y0 }));
    });
    return () => window.cancelAnimationFrame(raf);
  }, [showSelectionTaskPanel, clampSelectionTaskPanelPos]);

  useEffect(() => {
    if (!showSelectionTaskPanel) return;
    const onResize = () => {
      window.requestAnimationFrame(() => {
        setSelectionTaskPanelPos((prev) => (prev ? clampSelectionTaskPanelPos(prev) : prev));
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [showSelectionTaskPanel, clampSelectionTaskPanelPos]);

  const handleSelectionTaskPanelPointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const pos = selectionTaskPanelPos;
    if (!pos) return;
    selectionTaskPanelDragRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: pos.x,
      originY: pos.y,
    };
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {}
    e.preventDefault();
  }, [selectionTaskPanelPos]);

  const handleSelectionTaskPanelPointerMove = useCallback((e: React.PointerEvent) => {
    const drag = selectionTaskPanelDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startClientX;
    const dy = e.clientY - drag.startClientY;
    const next = clampSelectionTaskPanelPos({ x: drag.originX + dx, y: drag.originY + dy });
    setSelectionTaskPanelPos(next);
    e.preventDefault();
  }, [clampSelectionTaskPanelPos]);

  const handleSelectionTaskPanelPointerUp = useCallback((e: React.PointerEvent) => {
    const drag = selectionTaskPanelDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    selectionTaskPanelDragRef.current = null;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}
    e.preventDefault();
  }, []);

  useEffect(() => {
    if (!showSelectionTaskPanel || !currentStepId) return;

    if (!hasMaskSelections && activeSelectionTask === 'remove_background') {
      setStepInputValue(currentStepId, SELECTION_TASK_INPUT_KEY, 'custom');
    }

    const rawTask = String(stepInputsForCurrentStep[SELECTION_TASK_INPUT_KEY] || '').trim().toLowerCase();
    const hasStoredTask = rawTask === 'remove_background' || rawTask === 'remove_object' || rawTask === 'custom' || rawTask === 'upscale';

    if (rawTask === 'remove_object') {
      setStepInputValue(currentStepId, SELECTION_TASK_INPUT_KEY, 'custom');
    }

    if (!hasStoredTask) {
      setStepInputValue(currentStepId, SELECTION_TASK_INPUT_KEY, hasMaskSelections ? 'remove_background' : 'custom');
    }

    const promptRaw = stepInputsForCurrentStep[SELECTION_PROMPT_INPUT_KEY];
    if (promptRaw === undefined || promptRaw === null) {
      const seedTask: SelectionTaskOption = rawTask === 'upscale'
        ? 'upscale'
        : (rawTask === 'custom' ? 'custom' : (hasMaskSelections ? 'remove_background' : 'custom'));
      setStepInputValue(currentStepId, SELECTION_PROMPT_INPUT_KEY, getSelectionTaskDefaultPrompt(seedTask, editorPrompt));
    }
  }, [
    showSelectionTaskPanel,
    currentStepId,
    stepInputsForCurrentStep,
    setStepInputValue,
    editorPrompt,
    hasMaskSelections,
    activeSelectionTask,
    canUpscaleSelection,
  ]);

  useEffect(() => {
    if (!showSelectionTaskPanel || !currentStepId) return;
    fetchInpaintProviders().catch(() => {});
  }, [showSelectionTaskPanel, currentStepId, fetchInpaintProviders]);

  const compatibleSelectionProviders = useMemo(() => {
    const providers = Array.isArray(inpaintProviders) ? (inpaintProviders as any[]) : [];
    return providers
      .map((provider: any) => {
        const allModels = provider && Array.isArray(provider.models) ? provider.models : [];
        const models = allModels.filter((m: any) => {
          if (!m) return false;
          if (isUpscaleSelectionTask) return isUpscaleModel(m);
          if (isEditSelectionTask) return isEditModel(m);
          return true;
        });
        return {
          ...provider,
          models,
        };
      })
      .filter((provider: any) => Array.isArray(provider?.models) && provider.models.length > 0);
  }, [inpaintProviders, isUpscaleModel, isUpscaleSelectionTask, isEditSelectionTask, isEditModel]);

  const getPreferredSelectionProvider = useCallback((providers: any[], pid?: string) => {
    const list = Array.isArray(providers) ? providers : [];
    if (isUpscaleSelectionTask) {
      return list.find((p: any) => p && p.id === 'replicate')
        || list.find((p: any) => Array.isArray(p?.models) && p.models.some((m: any) => Array.isArray(m?.default_for) && m.default_for.includes('upscale')))
        || list[0]
        || null;
    }
    if (pid) {
      const found = list.find((p: any) => p && p.id === pid);
      if (found) return found;
    }
    return list.find((p: any) => p && p.id === 'replicate') || list[0] || null;
  }, [isUpscaleSelectionTask]);

  useEffect(() => {
    if (!showSelectionTaskPanel || !currentStepId) return;
    if (!isModelBackedSelectionTask) return;
    if (!Array.isArray(compatibleSelectionProviders) || compatibleSelectionProviders.length === 0) return;

    const preferredProvider = getPreferredSelectionProvider(compatibleSelectionProviders, selectionProviderId);
    if (!preferredProvider?.id) return;

    if (String(selectionProviderId || '').trim() !== String(preferredProvider.id)) {
      setStepInputValue(currentStepId, SELECTION_PROVIDER_INPUT_KEY, preferredProvider.id);
    }

    const models = Array.isArray(preferredProvider.models) ? preferredProvider.models : [];
    const selectedModelOk = models.some((m: any) => String(m?.id || '').trim() === String(selectionModelId || '').trim());
    if (!selectedModelOk) {
      const preferredModel = models.find((m: any) => Array.isArray(m?.default_for) && m.default_for.includes(isUpscaleSelectionTask ? 'upscale' : 'edit')) || models[0] || null;
      const nextModelId = String(preferredModel?.id || '').trim();
      if (nextModelId) {
        setStepInputValue(currentStepId, SELECTION_MODEL_INPUT_KEY, nextModelId);
      }
    }
  }, [
    showSelectionTaskPanel,
    currentStepId,
    isModelBackedSelectionTask,
    compatibleSelectionProviders,
    getPreferredSelectionProvider,
    selectionProviderId,
    selectionModelId,
    setStepInputValue,
    isUpscaleSelectionTask,
  ]);

  const selectedInpaintProvider = useMemo(() => {
    if (!Array.isArray(compatibleSelectionProviders) || compatibleSelectionProviders.length === 0) return null;
    return getPreferredSelectionProvider(compatibleSelectionProviders, selectionProviderId);
  }, [compatibleSelectionProviders, getPreferredSelectionProvider, selectionProviderId]);

  const selectedInpaintModels = useMemo(() => {
    const p: any = selectedInpaintProvider;
    return p && Array.isArray(p.models) ? p.models : [];
  }, [selectedInpaintProvider]);

  const handleSelectionProviderChange = useCallback((pid: string) => {
    if (!currentStepId) return;
    setStepInputValue(currentStepId, SELECTION_PROVIDER_INPUT_KEY, pid);
    try {
      const p: any = (Array.isArray(compatibleSelectionProviders) ? compatibleSelectionProviders : []).find((x: any) => x && x.id === pid);
      const models = p && Array.isArray(p.models) ? p.models : [];
      const chosen = (models[0] || null);
      if (chosen && chosen.id) {
        setStepInputValue(currentStepId, SELECTION_MODEL_INPUT_KEY, chosen.id);
      }
    } catch {}
  }, [currentStepId, compatibleSelectionProviders, setStepInputValue]);

  const handleSelectionModelChange = useCallback((mid: string) => {
    if (!currentStepId) return;
    setStepInputValue(currentStepId, SELECTION_MODEL_INPUT_KEY, mid);
  }, [currentStepId, setStepInputValue]);

  const handleSelectionTaskChange = useCallback((nextTaskRaw: string) => {
    if (!currentStepId) return;
    let nextTask: SelectionTaskOption =
      nextTaskRaw === 'upscale'
        ? 'upscale'
        : (nextTaskRaw === 'custom' || nextTaskRaw === 'remove_object' ? 'custom' : 'remove_background');

    if (!allowedSelectionTasks.includes(nextTask)) {
      nextTask = allowedSelectionTasks.includes('custom') ? 'custom' : (allowedSelectionTasks[0] || 'custom');
    }

    if (nextTask === 'remove_background' && !hasMaskSelections) nextTask = 'custom';

    const previousTask = activeSelectionTask;
    const previousDefault = getSelectionTaskDefaultPrompt(previousTask, editorPrompt).trim();
    const currentPromptTrimmed = String(selectionTaskPrompt || '').trim();

    setStepInputValue(currentStepId, SELECTION_TASK_INPUT_KEY, nextTask);

    if (nextTask === 'upscale') {
      setStepInputValue(currentStepId, SELECTION_PROMPT_INPUT_KEY, '');
      return;
    }

    if (!currentPromptTrimmed || currentPromptTrimmed === previousDefault) {
      setStepInputValue(currentStepId, SELECTION_PROMPT_INPUT_KEY, getSelectionTaskDefaultPrompt(nextTask, editorPrompt));
    }
  }, [
    currentStepId,
    activeSelectionTask,
    editorPrompt,
    selectionTaskPrompt,
    setStepInputValue,
    hasMaskSelections,
    canUpscaleSelection,
    allowedSelectionTasks,
  ]);

  const handleSelectionPromptChange = useCallback((nextPrompt: string) => {
    if (!currentStepId) return;
    setStepInputValue(currentStepId, SELECTION_PROMPT_INPUT_KEY, nextPrompt);
  }, [currentStepId, setStepInputValue]);

  const handleApplyCrop = useCallback(async () => {
    try {
      if (!currentMedia?.id) return;
      if (!cropRect || cropRect.width <= 0 || cropRect.height <= 0) {
        setError('No crop area selected');
        return;
      }

      const imagePath = String(currentMedia?.serverFilePath || '').trim() || toServerPath(currentMedia?.url || currentMedia?.file_path || '');
      if (!imagePath) {
        setError('Missing image path');
        return;
      }

      setIsLoading(true);
      setError(null);
      ensureMediaVersionStack(currentMedia);

      const stamp = Date.now();
      const rand = Math.random().toString(36).slice(2, 8);
      const outputUri = `static://processed/editor/${stamp}_${rand}_cropped.png`;

      const resp = await fetch('/api/image/crop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          image_path: imagePath,
          output_uri: outputUri,
          x: cropRect.x,
          y: cropRect.y,
          width: cropRect.width,
          height: cropRect.height,
          workflow_id: workflowId || null,
          step_id: currentStepId || null,
        }),
      });

      const data = await resp.json().catch(() => ({} as any));
      if (!resp.ok || !data?.success) {
        const msg = data?.error || data?.detail || data?.message || 'Failed to crop image';
        throw new Error(msg);
      }

      const outPath = String(data?.output_path || '').trim();
      if (!outPath) throw new Error('Crop completed but no output was returned');

      pushMediaVersion(currentMedia.id, {
        url: outPath,
        file_path: outPath,
        serverFilePath: toServerPath(outPath),
        source: 'crop',
      });
      setActiveSelection(null);
    } catch (e: any) {
      setError(toFriendlyEditorErrorMessage(e));
    } finally {
      setIsLoading(false);
    }
  }, [cropRect, currentMedia, currentStepId, ensureMediaVersionStack, pushMediaVersion, setActiveSelection, toServerPath, workflowId]);

  const handleRunSelectionAction = useCallback(async () => {
    try {
      if (!currentMedia?.id) return;

      const imagePath = String(currentMedia?.serverFilePath || '').trim() || toServerPath(currentMedia?.url || currentMedia?.file_path || '');
      if (!imagePath) {
        setError('Missing image path');
        return;
      }

      const maskItems = (selections || [])
        .map((sel: any) => {
          const md = sel?.mask_data || sel?.selection_data?.mask_data;
          const mu = sel?.selection_data?.binary_mask_path || sel?.binary_mask_path || sel?.mask_path || sel?.path || sel?.uri;
          const item: any = {};
          if (md && typeof md === 'object') item.mask_data = md;
          if (typeof mu === 'string' && String(mu).trim().length > 0) item.mask_uri = toServerPath(String(mu));
          return Object.keys(item).length ? item : null;
        })
        .filter(Boolean);

      const rawMaskPaths = (selections || [])
        .map((sel: any) => (sel?.selection_data?.binary_mask_path || sel?.binary_mask_path || sel?.mask_path || sel?.path || sel?.uri) as string)
        .filter((p: any) => typeof p === 'string' && String(p).trim().length > 0)
        .map((p: string) => toServerPath(p));

      const maskPaths = Array.from(new Set(rawMaskPaths));

      const boxes = (selections || [])
        .filter((sel: any) => isBoxSelectionType(sel?.type))
        .map((sel: any) => {
          const x = Math.max(0, Math.floor(Number(sel?.x ?? 0)));
          const y = Math.max(0, Math.floor(Number(sel?.y ?? 0)));
          const w = Math.max(1, Math.floor(Number(sel?.width ?? 0)));
          const h = Math.max(1, Math.floor(Number(sel?.height ?? 0)));
          const label = typeof sel?.label === 'string' && sel.label.trim().length > 0 ? sel.label.trim() : undefined;
          return { x, y, width: w, height: h, label };
        })
        .filter((b: any) => Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.width) && Number.isFinite(b.height));

      if (activeSelectionTask === 'remove_background') {
        if (!isWholeImageToolActive && maskPaths.length === 0 && maskItems.length === 0) {
          setError('No mask data found for this selection');
          return;
        }
      } else if (activeSelectionTask === 'upscale') {
        if (!effectiveUpscaleSelection) {
          setError('Image dimensions are not available for upscaling yet');
          return;
        }
      } else {
        if (!isSelectionOptionalEditModel && maskPaths.length === 0 && maskItems.length === 0 && boxes.length === 0) {
          setError('No selection data found for this edit');
          return;
        }
      }

      setIsLoading(true);
      setError(null);

      ensureMediaVersionStack(currentMedia);

      if (activeSelectionTask === 'remove_background') {
        if (isWholeImageToolActive && isSelectionOptionalEditModel) {
          const stamp = Date.now();
          const rand = Math.random().toString(36).slice(2, 8);
          const outputUri = `/static/processed/editor/${stamp}_${rand}_background_removed.png`;
          const providerId = selectionProviderId || 'replicate';
          const modelId = selectionModelId || '851-labs/background-remover';

          const resp = await fetch('/api/image/inpaint', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              provider_id: providerId,
              model_id: modelId,
              prompt: String(selectionTaskPrompt || '').trim() || undefined,
              items: [
                {
                  image_uri: imagePath,
                  output_uri: outputUri,
                },
              ],
              workflow_id: workflowId || null,
              step_id: currentStepId || null,
            }),
          });

          const data = await resp.json().catch(() => ({} as any));
          if (!resp.ok || !data?.success) {
            const msg = data?.error || data?.detail || data?.message || 'Failed to remove background';
            throw new Error(msg);
          }

          const outPath = String((Array.isArray(data?.output_paths) ? data.output_paths[0] : '') || data?.output_path || outputUri).trim();
          if (!outPath) throw new Error('Background removal completed but no output was returned');

          pushMediaVersion(currentMedia.id, {
            url: outPath,
            file_path: outPath,
            serverFilePath: toServerPath(outPath),
            source: 'remove_background',
          });
          return;
        }

        const resp = await fetch('/api/editing/cutout-by-mask', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            image_path: imagePath,
            mask_paths: maskPaths,
            mask_items: maskItems,
            keep_selection: true,
            workflow_id: workflowId || null,
            step_id: currentStepId || null,
          }),
        });

        const data = await resp.json().catch(() => ({} as any));
        if (!resp.ok || !data?.success) {
          const msg = data?.error || data?.detail || data?.message || 'Failed to remove background';
          throw new Error(msg);
        }

        const outPath = String(data?.output_path || (Array.isArray(data?.output_paths) ? data.output_paths[0] : '') || '').trim();
        if (!outPath) throw new Error('Cutout completed but no output was returned');

        pushMediaVersion(currentMedia.id, {
          url: outPath,
          file_path: outPath,
          serverFilePath: toServerPath(outPath),
          source: 'remove_background',
        });
      } else if (activeSelectionTask === 'upscale') {
        const regionX = Math.max(0, Math.floor(Number(effectiveUpscaleSelection?.x ?? 0)));
        const regionY = Math.max(0, Math.floor(Number(effectiveUpscaleSelection?.y ?? 0)));
        const regionWidth = Math.max(1, Math.floor(Number(effectiveUpscaleSelection?.width ?? 0)));
        const regionHeight = Math.max(1, Math.floor(Number(effectiveUpscaleSelection?.height ?? 0)));
        const stamp = Date.now();
        const rand = Math.random().toString(36).slice(2, 8);
        const providerId = selectionProviderId || 'replicate';
        const modelId = selectionModelId || 'philz1337x/clarity-upscaler';
        const isFullImageUpscale = isWholeImageToolActive;
        const upscaledPatchOutputUri = `static://processed/editor/${stamp}_${rand}_${isFullImageUpscale ? 'full' : 'selection'}_upscaled_patch.png`;

        let croppedImagePath = imagePath;

        if (!isFullImageUpscale) {
          const cropOutputUri = `static://processed/editor/${stamp}_${rand}_selection_crop.png`;

          const cropResp = await fetch('/api/image/crop', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              image_path: imagePath,
              output_uri: cropOutputUri,
              x: regionX,
              y: regionY,
              width: regionWidth,
              height: regionHeight,
              workflow_id: workflowId || null,
              step_id: currentStepId || null,
            }),
          });

          const cropData = await cropResp.json().catch(() => ({} as any));
          if (!cropResp.ok || !cropData?.success) {
            const msg = cropData?.error || cropData?.detail || cropData?.message || 'Failed to crop selection for upscaling';
            throw new Error(msg);
          }

          croppedImagePath = String(cropData?.output_path || cropData?.output_uri || '').trim();
          if (!croppedImagePath) throw new Error('Selection crop completed but no cropped image was returned');
        }

        const upscaleResp = await fetch('/api/image/upscale', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider_id: providerId,
            model_id: modelId,
            items: [
              {
                image_uri: croppedImagePath,
                output_uri: upscaledPatchOutputUri,
              },
            ],
            workflow_id: workflowId || null,
            step_id: currentStepId || null,
          }),
        });

        const initialUpscaleData = await upscaleResp.json().catch(() => ({} as any));
        const queuedTaskId = typeof initialUpscaleData?.task_id === 'string' ? initialUpscaleData.task_id.trim() : '';
        const upscaleData = (!upscaleResp.ok || !initialUpscaleData?.success) && queuedTaskId
          ? await pollTaskResult(queuedTaskId)
          : initialUpscaleData;
        if (!upscaleData?.success) {
          const msg = upscaleData?.error || upscaleData?.detail || upscaleData?.message || 'Failed to upscale selection';
          throw new Error(msg);
        }

        const upscaledPatchPath = String((Array.isArray(upscaleData?.output_paths) ? upscaleData.output_paths[0] : '') || upscaleData?.output_path || '').trim();
        if (!upscaledPatchPath) throw new Error('Selection upscale completed but no output was returned');

        if (isFullImageUpscale) {
          pushMediaVersion(currentMedia.id, {
            url: upscaledPatchPath,
            file_path: upscaledPatchPath,
            serverFilePath: toServerPath(upscaledPatchPath),
            source: 'upscale',
          });
          return;
        }

        const compositeOutputUri = `static://processed/editor/${stamp}_${rand}_selection_upscaled_full.png`;
        const compositeResp = await fetch('/api/image/composite-region', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            base_image_path: imagePath,
            region_image_path: toServerPath(upscaledPatchPath),
            output_uri: compositeOutputUri,
            x: regionX,
            y: regionY,
            width: regionWidth,
            height: regionHeight,
            workflow_id: workflowId || null,
            step_id: currentStepId || null,
          }),
        });

        const compositeData = await compositeResp.json().catch(() => ({} as any));
        if (!compositeResp.ok || !compositeData?.success) {
          const msg = compositeData?.error || compositeData?.detail || compositeData?.message || 'Failed to merge upscaled selection back into image';
          throw new Error(msg);
        }

        const outPath = String(compositeData?.output_path || '').trim();
        if (!outPath) throw new Error('Selection upscale merge completed but no output was returned');

        pushMediaVersion(currentMedia.id, {
          url: outPath,
          file_path: outPath,
          serverFilePath: toServerPath(outPath),
          source: 'upscale',
        });
      } else {
        const stamp = Date.now();
        const rand = Math.random().toString(36).slice(2, 8);
        const outputUri = `/static/processed/editor/${stamp}_${rand}_filled.png`;

        const providerId = selectionProviderId || 'replicate';
        const modelId = selectionModelId || 'bytedance/seededit-3.0';

        const resp = await fetch('/api/image/inpaint', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider_id: providerId,
            model_id: modelId,
            prompt: String(selectionTaskPrompt || '').trim() || undefined,
            use_annotated_image: true,
            annotate_draw_mask_overlay: false,
            items: [
              {
                image_uri: imagePath,
                mask_uris: maskPaths,
                mask_items: maskItems,
                boxes,
                output_uri: outputUri,
              },
            ],
            workflow_id: workflowId || null,
            step_id: currentStepId || null,
          }),
        });

        const data = await resp.json().catch(() => ({} as any));
        if (!resp.ok || !data?.success) {
          const msg = data?.error || data?.detail || data?.message || 'Failed to run edit';
          throw new Error(msg);
        }

        const outPath = String((Array.isArray(data?.output_paths) ? data.output_paths[0] : '') || outputUri).trim();
        if (!outPath) throw new Error('Edit completed but no output was returned');

        pushMediaVersion(currentMedia.id, {
          url: outPath,
          file_path: outPath,
          serverFilePath: toServerPath(outPath),
          source: activeSelectionTask,
        });
      }
    } catch (e: any) {
      setError(toFriendlyEditorErrorMessage(e));
    } finally {
      setIsLoading(false);
    }
  }, [
    currentMedia,
    selections,
    activeSelectionTask,
    selectionProviderId,
    selectionModelId,
    isSelectionOptionalEditModel,
    selectionTaskPrompt,
    activeBoxSelection,
    effectiveUpscaleSelection,
    isWholeImageToolActive,
    ensureMediaVersionStack,
    pushMediaVersion,
    toServerPath,
    workflowId,
    currentStepId,
  ]);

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

  const hasAnyVideoClips = useMemo(() => {
    const tl: any = timeline;
    if (!tl || !Array.isArray(tl.tracks)) return false;
    const tracks = tl.tracks as any[];
    for (const track of tracks) {
      const clips = Array.isArray((track as any)?.clips) ? (track as any).clips : [];
      if (clips.length > 0) {
        return true;
      }
    }
    return false;
  }, [timeline]);

  const hasAnyVisualClips = useMemo(() => {
    const tl: any = timeline;
    if (!tl || !Array.isArray(tl.tracks)) return false;
    const tracks = tl.tracks as any[];
    for (const track of tracks) {
      const id = String((track as any)?.id ?? '').toLowerCase();
      if (id === 'video' || id === 'image' || id === 'images') {
        const clips = Array.isArray((track as any)?.clips) ? (track as any).clips : [];
        if (clips.length > 0) {
          return true;
        }
      }
    }
    return false;
  }, [timeline]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  // Find any clip (video/image/audio) at a given time, with priority: video > image > audio
  const findActiveClipForTime = useCallback(
    (time: number): { trackId: string; clipId: string; clipStart: number; clipEnd: number; url?: string; volume?: number; mediaOffset?: number; speed?: number; mediaType: 'video' | 'image' | 'audio' } | null => {
      const tl: any = timeline;
      if (!tl || !Array.isArray(tl.tracks)) return null;
      const tracks = tl.tracks as any[];

      const searchTracks = (
        predicate: (trackId: string) => boolean,
        mediaType: 'video' | 'image' | 'audio',
      ) => {
        for (const track of tracks) {
          const trackId = String(track.id).toLowerCase();
          if (!predicate(trackId)) continue;
          if (!Array.isArray(track.clips)) continue;
          const clips = [...track.clips].sort((a: any, b: any) => Number(a?.startTime ?? 0) - Number(b?.startTime ?? 0));
          for (const clip of clips) {
            const start = Number(clip?.startTime ?? 0);
            const baseDur =
              typeof clip?.duration === 'number' && isFinite(clip.duration) && clip.duration > 0
                ? clip.duration
                : (Number(clip?.endTime ?? 0) - Number(clip?.startTime ?? 0)) || 0;
            const end = Number(clip?.endTime ?? (start + baseDur));
            if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
            const vol =
              typeof clip?.volume === 'number' && isFinite(clip.volume) && clip.volume >= 0 && clip.volume <= 1
                ? clip.volume
                : undefined;
            const mediaOffset =
              typeof (clip as any).mediaOffset === 'number' && isFinite((clip as any).mediaOffset) && (clip as any).mediaOffset >= 0
                ? (clip as any).mediaOffset
                : 0;
            const speed =
              typeof (clip as any).speed === 'number' && isFinite((clip as any).speed) && (clip as any).speed > 0
                ? (clip as any).speed
                : 1.0;

            if (time >= start && time < end) {
              return {
                trackId: String(track.id),
                clipId: String(clip.id),
                clipStart: start,
                clipEnd: end,
                url: clip.url || clip.uri || clip.sourceUrl || undefined,
                volume: vol,
                mediaOffset,
                speed,
                mediaType,
              };
            }
          }
        }
        return null;
      };

      const videoHit = searchTracks(id => id === 'video', 'video');
      if (videoHit) return videoHit;
      const imageHit = searchTracks(id => id === 'image' || id === 'images', 'image');
      if (imageHit) return imageHit;
      const audioHit = searchTracks(id => id === 'audio', 'audio');
      if (audioHit) return audioHit;

      return null;
    },
    [timeline],
  );

  const findTimelineVolumeClipBySelection = useCallback(
    (selection: { trackId: string; clipId: string } | null): TimelineVolumeClip | null => {
      if (!selection) return null;
      const tl: any = timeline;
      if (!tl || !Array.isArray(tl.tracks)) return null;
      const tracks = tl.tracks as any[];
      const targetTrackId = String(selection.trackId).toLowerCase();
      const track = tracks.find((entry: any) => String(entry?.id).toLowerCase() === targetTrackId);
      if (!track || !Array.isArray(track.clips)) return null;

      const normalizedTrackId = String(track.id).toLowerCase();
      const mediaType = normalizedTrackId === 'video' ? 'video' : normalizedTrackId === 'audio' ? 'audio' : null;
      if (!mediaType) return null;

      const clip = track.clips.find((entry: any) => String(entry?.id) === String(selection.clipId));
      if (!clip) return null;

      const start = Number(clip?.startTime ?? 0);
      const baseDur =
        typeof clip?.duration === 'number' && isFinite(clip.duration) && clip.duration > 0
          ? clip.duration
          : (Number(clip?.endTime ?? 0) - Number(clip?.startTime ?? 0)) || 0;
      const end = Number(clip?.endTime ?? (start + baseDur));
      if (!Number.isFinite(start) || !Number.isFinite(end)) return null;

      const volume =
        typeof clip?.volume === 'number' && isFinite(clip.volume) && clip.volume >= 0 && clip.volume <= 1
          ? clip.volume
          : undefined;
      const mediaOffset =
        typeof clip?.mediaOffset === 'number' && isFinite(clip.mediaOffset) && clip.mediaOffset >= 0
          ? clip.mediaOffset
          : 0;
      const speed =
        typeof clip?.speed === 'number' && isFinite(clip.speed) && clip.speed > 0
          ? clip.speed
          : 1.0;

      return {
        trackId: String(track.id),
        clipId: String(clip.id),
        clipStart: start,
        clipEnd: end,
        url: clip.url || clip.uri || clip.sourceUrl || undefined,
        volume,
        mediaOffset,
        speed,
        mediaType,
      };
    },
    [timeline],
  );

  const volumeControlClip = useMemo<TimelineVolumeClip | null>(() => {
    const selectedTimelineClip = findTimelineVolumeClipBySelection(selectedClip);
    if (selectedTimelineClip) return selectedTimelineClip;
    if (activeVideoClip) return { ...activeVideoClip, mediaType: 'video' };
    if (activeAudioClip) return { ...activeAudioClip, mediaType: 'audio' };
    return null;
  }, [selectedClip, findTimelineVolumeClipBySelection, activeVideoClip, activeAudioClip]);

  const getActiveVisualTransitionPreview = useCallback(
    (time: number): ActiveVisualTransitionPreview | null => {
      const tl: any = timeline;
      if (!tl || !Array.isArray(tl.tracks)) return null;
      const tracks = tl.tracks as any[];
      const trackPriority = ['video', 'image', 'images'];

      for (const trackKey of trackPriority) {
        const track = tracks.find((entry: any) => String(entry?.id || '').toLowerCase() === trackKey);
        if (!track || !Array.isArray(track.clips) || track.clips.length < 2) continue;

        const mediaType: 'video' | 'image' = trackKey === 'video' ? 'video' : 'image';
        const clips = [...track.clips].sort((a: any, b: any) => Number(a?.startTime ?? 0) - Number(b?.startTime ?? 0));

        for (let index = 1; index < clips.length; index += 1) {
          const previous = clips[index - 1];
          const current = clips[index];
          const overlapStart = Math.max(Number(previous?.startTime ?? 0), Number(current?.startTime ?? 0));
          const overlapEnd = Math.min(Number(previous?.endTime ?? 0), Number(current?.endTime ?? 0));
          const overlapDuration = overlapEnd - overlapStart;
          if (!Number.isFinite(overlapDuration) || overlapDuration <= 0.01) continue;
          if (!(time >= overlapStart && time < overlapEnd)) continue;

          const transition = current?.transition && typeof current.transition === 'object' ? current.transition : null;
          const transitionType = String(transition?.type || 'none').trim().toLowerCase();
          const previousClipId = String(transition?.previousClipId || '');
          if (!transition || transitionType === 'none' || previousClipId !== String(previous?.id || '')) continue;

          const mapClip = (clip: any): TimelinePreviewClip => ({
            trackId: String(track.id),
            clipId: String(clip?.id || ''),
            clipStart: Number(clip?.startTime ?? 0),
            clipEnd: Number(clip?.endTime ?? 0),
            url: clip?.url || clip?.uri || clip?.sourceUrl || undefined,
            volume:
              typeof clip?.volume === 'number' && isFinite(clip.volume) && clip.volume >= 0 && clip.volume <= 1
                ? clip.volume
                : undefined,
            mediaOffset:
              typeof clip?.mediaOffset === 'number' && isFinite(clip.mediaOffset) && clip.mediaOffset >= 0
                ? clip.mediaOffset
                : 0,
            speed:
              typeof clip?.speed === 'number' && isFinite(clip.speed) && clip.speed > 0
                ? clip.speed
                : 1.0,
            mediaType,
          });

          return {
            type: transitionType,
            progress: Math.min(1, Math.max(0, (time - overlapStart) / overlapDuration)),
            outgoing: mapClip(previous),
            incoming: mapClip(current),
          };
        }
      }

      return null;
    },
    [timeline],
  );

  const getVideoTrackBounds = useCallback((): { start: number; end: number } | null => {
    const tl: any = timeline;
    if (!tl || !Array.isArray(tl.tracks)) return null;
    const tracks = tl.tracks as any[];
    const videoTrack = tracks.find(t => String(t.id).toLowerCase() === 'video');
    if (!videoTrack || !Array.isArray(videoTrack.clips) || videoTrack.clips.length === 0) return null;
    const clips = videoTrack.clips as any[];
    let maxEnd = 0;
    for (const clip of clips) {
      const start = Number(clip?.startTime ?? 0);
      const baseDur =
        typeof clip?.duration === 'number' && isFinite(clip.duration) && clip.duration > 0
          ? clip.duration
          : (Number(clip?.endTime ?? 0) - Number(clip?.startTime ?? 0)) || 0;
      const end = Number(clip?.endTime ?? (start + baseDur));
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      if (end > maxEnd) maxEnd = end;
    }
    if (!Number.isFinite(maxEnd) || maxEnd <= 0) return null;
    return { start: 0, end: maxEnd };
  }, [timeline]);

  const getTimelineBounds = useCallback((): { start: number; end: number } | null => {
    const tl: any = timeline;
    if (!tl || !Array.isArray(tl.tracks)) return null;
    const tracks = tl.tracks as any[];

    let visualMaxEnd = 0;
    let audioMaxEnd = 0;

    for (const track of tracks) {
      const id = String((track as any)?.id ?? '').toLowerCase();
      const clips = Array.isArray((track as any)?.clips) ? (track as any).clips : [];
      for (const clip of clips as any[]) {
        const start = Number(clip?.startTime ?? 0);
        const baseDur =
          typeof clip?.duration === 'number' && isFinite(clip.duration) && clip.duration > 0
            ? clip.duration
            : (Number(clip?.endTime ?? 0) - Number(clip?.startTime ?? 0)) || 0;
        const end = Number(clip?.endTime ?? (start + baseDur));
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= 0) continue;
        if (id === 'audio') {
          if (end > audioMaxEnd) audioMaxEnd = end;
        } else if (id === 'video' || id === 'image' || id === 'images') {
          if (end > visualMaxEnd) visualMaxEnd = end;
        }
      }
    }

    const maxEnd = Math.max(visualMaxEnd, audioMaxEnd);
    if (!Number.isFinite(maxEnd) || maxEnd <= 0) return null;
    return { start: 0, end: maxEnd };
  }, [timeline]);

  useEffect(() => {
    if (!isPlaying) {
      if (timelineRafIdRef.current !== null) {
        cancelAnimationFrame(timelineRafIdRef.current);
        timelineRafIdRef.current = null;
      }
      lastTimelineTickRef.current = null;
      return;
    }

    const tick = (timestamp: number) => {
      if (!isPlayingRef.current) {
        return;
      }

      if (lastTimelineTickRef.current == null) {
        lastTimelineTickRef.current = timestamp;
      }
      const deltaMs = timestamp - lastTimelineTickRef.current;
      lastTimelineTickRef.current = timestamp;
      const deltaSeconds = deltaMs / 1000;

      let reachedEnd = false;

      setCurrentTime(prev => {
        const bounds = getTimelineBounds();
        const end = bounds && typeof bounds.end === 'number' && Number.isFinite(bounds.end) ? bounds.end : undefined;
        if (!end || end <= 0) {
          return prev;
        }
        const next = prev + deltaSeconds;
        if (next >= end) {
          reachedEnd = true;
          return end;
        }
        return next;
      });

      if (reachedEnd) {
        setIsPlaying(false);
        return;
      }

      timelineRafIdRef.current = requestAnimationFrame(tick);
    };

    timelineRafIdRef.current = requestAnimationFrame(tick);

    return () => {
      if (timelineRafIdRef.current !== null) {
        cancelAnimationFrame(timelineRafIdRef.current);
        timelineRafIdRef.current = null;
      }
      lastTimelineTickRef.current = null;
    };
  }, [isPlaying, getTimelineBounds]);

  const findActiveVideoClipForTime = useCallback(
    (time: number) => {
      const tl: any = timeline;
      if (!tl || !Array.isArray(tl.tracks)) return null;
      const tracks = tl.tracks as any[];
      const videoTrack = tracks.find(t => String(t.id).toLowerCase() === 'video');
      if (!videoTrack || !Array.isArray(videoTrack.clips)) return null;
      const clips = [...videoTrack.clips].sort((a: any, b: any) => Number(a?.startTime ?? 0) - Number(b?.startTime ?? 0)) as any[];
      for (const clip of clips) {
        const start = Number(clip?.startTime ?? 0);
        const baseDur =
          typeof clip?.duration === 'number' && isFinite(clip.duration) && clip.duration > 0
            ? clip.duration
            : (Number(clip?.endTime ?? 0) - Number(clip?.startTime ?? 0)) || 0;
        const end = Number(clip?.endTime ?? (start + baseDur));
        if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
        if (time >= start && time < end) {
          const vol =
            typeof clip?.volume === 'number' && isFinite(clip.volume) && clip.volume >= 0 && clip.volume <= 1
              ? clip.volume
              : undefined;
          const mediaOffset =
            typeof (clip as any).mediaOffset === 'number' && isFinite((clip as any).mediaOffset) && (clip as any).mediaOffset >= 0
              ? (clip as any).mediaOffset
              : 0;
          const speed =
            typeof (clip as any).speed === 'number' && isFinite((clip as any).speed) && (clip as any).speed > 0
              ? (clip as any).speed
              : 1.0;
          return {
            trackId: String(videoTrack.id),
            clipId: String(clip.id),
            clipStart: start,
            clipEnd: end,
            url: clip.url || clip.uri || clip.sourceUrl || undefined,
            volume: vol,
            mediaOffset,
            speed,
          };
        }
      }
      return null;
    },
    [timeline],
  );

  const findActiveAudioClipForTime = useCallback(
    (time: number) => {
      const tl: any = timeline;
      if (!tl || !Array.isArray(tl.tracks)) return null;
      const tracks = tl.tracks as any[];
      const audioTrack = tracks.find(t => String(t.id).toLowerCase() === 'audio');
      if (!audioTrack || !Array.isArray(audioTrack.clips)) return null;
      const clips = audioTrack.clips as any[];
      for (const clip of clips) {
        const start = Number(clip?.startTime ?? 0);
        const baseDur =
          typeof clip?.duration === 'number' && isFinite(clip.duration) && clip.duration > 0
            ? clip.duration
            : (Number(clip?.endTime ?? 0) - Number(clip?.startTime ?? 0)) || 0;
        const end = Number(clip?.endTime ?? (start + baseDur));
        if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
        if (time >= start && time < end) {
          const vol =
            typeof clip?.volume === 'number' && isFinite(clip.volume) && clip.volume >= 0 && clip.volume <= 1
              ? clip.volume
              : undefined;
          const mediaOffset =
            typeof (clip as any).mediaOffset === 'number' && isFinite((clip as any).mediaOffset) && (clip as any).mediaOffset >= 0
              ? (clip as any).mediaOffset
              : 0;
          const speed =
            typeof (clip as any).speed === 'number' && isFinite((clip as any).speed) && (clip as any).speed > 0
              ? (clip as any).speed
              : 1.0;
          return {
            trackId: String(audioTrack.id),
            clipId: String(clip.id),
            clipStart: start,
            clipEnd: end,
            url: clip.url || clip.uri || clip.sourceUrl || undefined,
            volume: vol,
            mediaOffset,
            speed,
          };
        }
      }
      return null;
    },
    [timeline],
  );

  const findClipByUrl = useCallback(
    (videoUrl: string | undefined) => {
      if (!videoUrl) return null;
      const tl: any = timeline;
      if (!tl || !Array.isArray(tl.tracks)) return null;
      const tracks = tl.tracks as any[];
      const videoTrack = tracks.find(t => String(t.id).toLowerCase() === 'video');
      if (!videoTrack || !Array.isArray(videoTrack.clips)) return null;
      const clips = videoTrack.clips as any[];
      for (const clip of clips) {
        const clipUrl = clip.url || clip.uri || clip.sourceUrl || '';
        if (clipUrl === videoUrl || (clipUrl && videoUrl && clipUrl.includes(videoUrl.split('/').pop() || '___'))) {
          const start = Number(clip?.startTime ?? 0);
          const baseDur =
            typeof clip?.duration === 'number' && isFinite(clip.duration) && clip.duration > 0
              ? clip.duration
              : (Number(clip?.endTime ?? 0) - Number(clip?.startTime ?? 0)) || 3;
          const end = Number(clip?.endTime ?? (start + baseDur));
          const mediaOffset =
            typeof (clip as any).mediaOffset === 'number' && isFinite((clip as any).mediaOffset) && (clip as any).mediaOffset >= 0
              ? (clip as any).mediaOffset
              : 0;
          const speed =
            typeof (clip as any).speed === 'number' && isFinite((clip as any).speed) && (clip as any).speed > 0
              ? (clip as any).speed
              : 1.0;
          return {
            trackId: String(videoTrack.id),
            clipId: String(clip.id),
            clipStart: start,
            clipEnd: end,
            url: clipUrl,
            mediaOffset,
            speed,
          };
        }
      }
      return null;
    },
    [timeline],
  );

  const selectMediaFromStep = useCallback((stepIdForFile: string, selectedMediaFile: UploadedMediaFile) => {
    if (!selectedMediaFile) return;

    const previousMediaId = currentMedia?.id;
    const rawType = selectedMediaFile.type || '';
    const isVideo = typeof rawType === 'string' && rawType.toLowerCase().startsWith('video');
    const fileType: MediaFile['file_type'] = isVideo ? 'video' : 'image';

    const mediaFileForEditor: MediaFile = {
      id: selectedMediaFile.id,
      url: selectedMediaFile.url,
      file_path: selectedMediaFile.serverFilePath || selectedMediaFile.url,
      filename: selectedMediaFile.serverFileId || selectedMediaFile.id,
      original_filename: selectedMediaFile.name,
      file_type: fileType,
      mime_type: selectedMediaFile.type,
      metadata: (selectedMediaFile.metadata && (selectedMediaFile.metadata.width !== undefined || selectedMediaFile.metadata.height !== undefined || selectedMediaFile.metadata.duration !== undefined))
        ? {
            width: selectedMediaFile.metadata.width!,
            height: selectedMediaFile.metadata.height!,
            duration: selectedMediaFile.metadata.duration,
          }
        : undefined,
    };

    if (previousMediaId && previousMediaId !== selectedMediaFile.id) {
      try {
        const selState = useSelectionStore.getState();
        const prevSelections = selState.getSelectionsForMedia(previousMediaId) as SelectionArea[];
        if (prevSelections && prevSelections.length > 0 && currentStepId) {
          const wfState = useWorkflowStore.getState();
          const storeSteps = wfState.steps || [];
          const idx = storeSteps.findIndex(s => s.id === currentStepId);
          if (idx !== -1) {
            const step = storeSteps[idx];
            const existing = Array.isArray(step.selections) ? step.selections : [];
            const others = existing.filter(sel => sel.mediaId !== previousMediaId);
            const merged = [...others, ...prevSelections.map(s => ({ ...s, mediaId: previousMediaId }))];
            const updatedStep: Step = { ...step, selections: merged };
            const newSteps: Step[] = storeSteps.map(s => s.id === step.id ? updatedStep : s);
            wfState.setSteps(newSteps);
          }
        }
      } catch {}

      clearSelectionsForMedia(previousMediaId);
    }

    setCurrentMedia(mediaFileForEditor);
    try {
      const wf = useWorkflowStore.getState();
      if (wf && typeof wf.setActiveMedia === 'function') {
        wf.setActiveMedia(stepIdForFile, selectedMediaFile.id);
      }
    } catch {}

    const selState = useSelectionStore.getState() as any;
    const existingInStore: SelectionArea[] = selState.getSelectionsForMedia ? selState.getSelectionsForMedia(selectedMediaFile.id) : [];
    const isDirty = selState.isMediaDirty ? selState.isMediaDirty(selectedMediaFile.id) : false;
    if ((existingInStore && existingInStore.length > 0) || isDirty) {
      return;
    }

    let selectionsForMedia: SelectionArea[] = [];
    let foundSelections = false;
    for (const step of steps) {
      if (step.selections && step.selections.length > 0) {
        const stepSelectionsForMedia = (step.selections || []).filter((sel: SelectionArea) => sel.mediaId === selectedMediaFile.id);
        if (stepSelectionsForMedia.length > 0) {
          selectionsForMedia = stepSelectionsForMedia;
          foundSelections = true;
          break;
        }
      }
    }

    if (foundSelections && selectionsForMedia.length > 0) {
      useSelectionStore.getState().setSelectionsForMedia(selectionsForMedia, selectedMediaFile.id);
    } else {
      useSelectionStore.getState().clearSelectionsForMedia(selectedMediaFile.id);
    }
  }, [steps, setCurrentMedia, currentMedia?.id, clearSelectionsForMedia, currentStepId]);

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

  useEffect(() => {
    const el = editorContainerRef.current;
    if (el && typeof el.focus === 'function') {
      try { el.focus({ preventScroll: true } as any); } catch { try { el.focus(); } catch {} }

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
  }, [currentMedia?.id]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if ((e.metaKey || e.ctrlKey) && String(e.key || '').toLowerCase() === 'z') {
        e.preventDefault();
        handleUndoVersion();
        return;
      }
      if (e.key === 'ArrowLeft') { e.preventDefault(); navigateMedia('prev'); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); navigateMedia('next'); }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true } as any);
  }, [navigateMedia, handleUndoVersion]);

  useEffect(() => {
    if (currentMedia?.file_type === 'video') {
      const videoUrl = currentMedia.url || currentMedia.file_path;
      setVideoSrc(videoUrl);
      const matchingClip = findClipByUrl(videoUrl);
      if (matchingClip) {
        setActiveVideoClip(matchingClip);
        setCurrentTime(matchingClip.clipStart);
        if (videoRef.current) {
          try {
            videoRef.current.currentTime = 0;
          } catch {}
        }
      } else {
        setActiveVideoClip(null);
        setCurrentTime(0);
        if (videoRef.current) {
          try {
            videoRef.current.currentTime = 0;
          } catch {}
        }
      }
    } else {
      setVideoSrc(undefined);
      setActiveVideoClip(null);
      setCurrentTime(0);
    }
  }, [currentMedia?.id, currentMedia?.file_type, currentMedia?.url, findClipByUrl]);

  useEffect(() => {
    const clip = findActiveClipForTime(currentTime);
    setActiveClipAtPlayhead(clip);

    if (clip && clip.mediaType === 'video' && clip.url) {
      setActiveVideoClip({
        trackId: clip.trackId,
        clipId: clip.clipId,
        clipStart: clip.clipStart,
        clipEnd: clip.clipEnd,
        url: clip.url,
        volume: clip.volume,
        mediaOffset: clip.mediaOffset,
        speed: clip.speed,
      });
      setVideoSrc(clip.url);
    } else if (!clip || clip.mediaType !== 'video') {
      setActiveVideoClip(null);
    }
  }, [currentTime, findActiveClipForTime]);

  useEffect(() => {
    const clip = findActiveAudioClipForTime(currentTime);
    if (clip && clip.url) {
      setActiveAudioClip(clip);
    } else if (activeAudioClip) {
      setActiveAudioClip(null);
    }
  }, [currentTime, findActiveAudioClipForTime]);

  const activeVisualTransitionPreview = useMemo(
    () => getActiveVisualTransitionPreview(currentTime),
    [currentTime, getActiveVisualTransitionPreview],
  );

  const transitionPreviewStyles = useMemo(() => {
    if (!activeVisualTransitionPreview) return null;

    const progress = activeVisualTransitionPreview.progress;
    const outgoingStyle: React.CSSProperties = {};
    const incomingStyle: React.CSSProperties = {};
    const blackoutStyle: React.CSSProperties = {};

    if (activeVisualTransitionPreview.type === 'crossfade') {
      outgoingStyle.opacity = Math.max(0, 1 - progress);
      incomingStyle.opacity = Math.max(0, Math.min(1, progress));
    } else if (activeVisualTransitionPreview.type === 'wipe_left') {
      incomingStyle.clipPath = `inset(0 ${Math.max(0, 100 - progress * 100)}% 0 0)`;
    } else if (activeVisualTransitionPreview.type === 'slide_left') {
      outgoingStyle.transform = `translateX(${-18 * progress}%)`;
      incomingStyle.transform = `translateX(${(1 - progress) * 100}%)`;
    } else if (activeVisualTransitionPreview.type === 'dip_to_black') {
      const blackout = progress < 0.5 ? progress * 2 : (1 - progress) * 2;
      outgoingStyle.opacity = progress < 0.5 ? 1 - progress * 2 : 0;
      incomingStyle.opacity = progress < 0.5 ? 0 : (progress - 0.5) * 2;
      blackoutStyle.opacity = Math.max(0, Math.min(1, blackout));
    } else {
      incomingStyle.opacity = Math.max(0, Math.min(1, progress));
    }

    return { outgoingStyle, incomingStyle, blackoutStyle };
  }, [activeVisualTransitionPreview]);

  useEffect(() => {
    const node = videoRef.current;
    if (!node) return;

    if (!activeVideoClip || !activeVideoClip.url || !isPlaying) {
      try {
        node.pause();
      } catch {}
      return;
    }

    try {
      const playPromise = node.play?.();
      if (playPromise && typeof (playPromise as any).catch === 'function') {
        (playPromise as any).catch(() => {});
      }
    } catch {}
  }, [isPlaying, activeVideoClip?.clipId, activeVideoClip?.url]);

  useEffect(() => {
    const node = videoRef.current;
    if (!node) return;
    const vol =
      activeVideoClip && typeof activeVideoClip.volume === 'number' && isFinite(activeVideoClip.volume)
        ? Math.min(1, Math.max(0, activeVideoClip.volume))
        : 1;
    const rate =
      activeVideoClip && typeof activeVideoClip.speed === 'number' && isFinite(activeVideoClip.speed)
        ? activeVideoClip.speed
        : 1.0;
    try {
      node.volume = vol;
      if (node.playbackRate !== rate) {
        node.playbackRate = rate;
      }
    } catch {}
  }, [activeVideoClip?.clipId, activeVideoClip?.volume, activeVideoClip?.speed]);

  useEffect(() => {
    const node = videoRef.current;
    if (!node) return;
    if (!activeVideoClip || !activeVideoClip.url) return;

    const duration = Number(node.duration ?? 0);
    if (!Number.isFinite(duration) || duration <= 0) return;

    const offset =
      typeof activeVideoClip.mediaOffset === 'number' && isFinite(activeVideoClip.mediaOffset)
        ? Math.max(0, activeVideoClip.mediaOffset)
        : 0;
    const speed =
      typeof activeVideoClip.speed === 'number' && isFinite(activeVideoClip.speed) && activeVideoClip.speed > 0
        ? activeVideoClip.speed
        : 1.0;

    const delta = currentTime - activeVideoClip.clipStart;
    const localTime = Math.max(0, Math.min(duration, offset + delta * speed));

    try {
      if (Math.abs(node.currentTime - localTime) > 0.1) {
        node.currentTime = localTime;
      }
    } catch {}
  }, [currentTime, activeVideoClip?.clipId, activeVideoClip?.url, activeVideoClip?.mediaOffset, activeVideoClip?.speed]);

  useEffect(() => {
    const node = transitionVideoRef.current;
    if (!node) return;
    const transitionPreview = activeVisualTransitionPreview;
    if (!transitionPreview || transitionPreview.incoming.mediaType !== 'video' || !transitionPreview.incoming.url) {
      try {
        node.pause();
      } catch {}
      return;
    }

    const rate =
      typeof transitionPreview.incoming.speed === 'number' && isFinite(transitionPreview.incoming.speed) && transitionPreview.incoming.speed > 0
        ? transitionPreview.incoming.speed
        : 1.0;
    const offset =
      typeof transitionPreview.incoming.mediaOffset === 'number' && isFinite(transitionPreview.incoming.mediaOffset)
        ? Math.max(0, transitionPreview.incoming.mediaOffset)
        : 0;
    const localTime = Math.max(0, offset + (currentTime - transitionPreview.incoming.clipStart) * rate);

    try {
      node.muted = true;
      node.volume = 0;
      if (node.playbackRate !== rate) {
        node.playbackRate = rate;
      }
      if (Math.abs(node.currentTime - localTime) > 0.1) {
        node.currentTime = localTime;
      }
      if (isPlaying) {
        const playPromise = node.play?.();
        if (playPromise && typeof (playPromise as any).catch === 'function') {
          (playPromise as any).catch(() => {});
        }
      } else {
        node.pause();
      }
    } catch {}
  }, [activeVisualTransitionPreview, currentTime, isPlaying]);

  useEffect(() => {
    const node = audioRef.current;
    if (!node) return;

    if (!activeAudioClip || !activeAudioClip.url) {
      try {
        node.pause();
      } catch {}
      return;
    }

    if (node.src !== activeAudioClip.url) {
      try {
        node.src = activeAudioClip.url;
      } catch {}
    }

    const vol =
      typeof activeAudioClip.volume === 'number' && isFinite(activeAudioClip.volume)
        ? Math.min(1, Math.max(0, activeAudioClip.volume))
        : 1;
    const rate =
      typeof activeAudioClip.speed === 'number' && isFinite(activeAudioClip.speed)
        ? activeAudioClip.speed
        : 1.0;
    try {
      node.volume = vol;
      if (node.playbackRate !== rate) {
        node.playbackRate = rate;
      }
    } catch {}

    const offset = typeof activeAudioClip.mediaOffset === 'number' && isFinite(activeAudioClip.mediaOffset)
      ? Math.max(0, activeAudioClip.mediaOffset)
      : 0;
    const localTime = Math.max(0, offset + (currentTime - activeAudioClip.clipStart) * rate);

    try {
      if (Math.abs(node.currentTime - localTime) > 0.5) {
        node.currentTime = localTime;
      }
    } catch {}

    if (isPlaying) {
      try {
        const playPromise = node.play?.();
        if (playPromise && typeof (playPromise as any).catch === 'function') {
          (playPromise as any).catch(() => {});
        }
      } catch {}
    } else {
      try {
        node.pause();
      } catch {}
    }
  }, [activeAudioClip?.clipId, activeAudioClip?.url, activeAudioClip?.volume, activeAudioClip?.speed, currentTime, isPlaying]);

  const handleSeek = useCallback(
    (time: number) => {
      if (typeof time !== 'number' || !Number.isFinite(time)) return;
      const safeTime = Math.max(0, time);
      setCurrentTime(safeTime);
      const clip = findActiveVideoClipForTime(safeTime);
      if (clip && clip.url) {
        setActiveVideoClip(clip);
        setVideoSrc(clip.url);
      } else {
        setActiveVideoClip(null);
      }
    },
    [findActiveVideoClipForTime],
  );

  const handleTogglePlay = useCallback(() => {
    const node = videoRef.current;

    if (isPlaying) {
      setIsPlaying(false);
      if (node) {
        try {
          node.pause();
        } catch {}
      }
      return;
    }

    const bounds = getTimelineBounds();
    if (!bounds || !Number.isFinite(bounds.end) || bounds.end <= 0) {
      return;
    }

    const { start, end } = bounds;
    const atEnd = currentTime >= end - 0.01;

    let startTime = currentTime;
    if (!Number.isFinite(startTime) || startTime < start || atEnd) {
      startTime = start;
    }

    setCurrentTime(startTime);

    const clipAtTime = findActiveVideoClipForTime(startTime);
    if (clipAtTime && clipAtTime.url) {
      setActiveVideoClip(clipAtTime);
      setVideoSrc(clipAtTime.url);
    } else {
      setActiveVideoClip(null);
    }

    setIsPlaying(true);
  }, [isPlaying, currentTime, getTimelineBounds, findActiveVideoClipForTime]);

  const handleVolumeChange = useCallback(
    (value: number) => {
      if (!onTimelineChange || !volumeControlClip) return;
      const vol = Math.min(1, Math.max(0, value));
      const targetClip = volumeControlClip;

      onTimelineChange(prev => {
        const tl: any = prev || {};
        const tracks = Array.isArray(tl.tracks) ? tl.tracks.slice() : [];
        const targetTrackId = String(targetClip.trackId).toLowerCase();
        const tIndex = tracks.findIndex((t: any) => String(t.id).toLowerCase() === targetTrackId);
        if (tIndex === -1) return prev;
        const track = tracks[tIndex];
        const clips = Array.isArray(track.clips) ? track.clips.slice() : [];
        const cIndex = clips.findIndex((c: any) => String(c.id) === String(targetClip.clipId));
        if (cIndex === -1) return prev;
        const clip = clips[cIndex];
        const nextClip = { ...clip, volume: vol };
        const nextTrack = { ...track, clips: clips.map((c: any, i: number) => (i === cIndex ? nextClip : c)) };
        const nextTracks = tracks.map((t: any, i: number) => (i === tIndex ? nextTrack : t));
        return { ...tl, tracks: nextTracks };
      });

      const isActiveVideoTarget =
        targetClip.mediaType === 'video' &&
        !!activeVideoClip &&
        String(activeVideoClip.trackId) === String(targetClip.trackId) &&
        String(activeVideoClip.clipId) === String(targetClip.clipId);
      const isActiveAudioTarget =
        targetClip.mediaType === 'audio' &&
        !!activeAudioClip &&
        String(activeAudioClip.trackId) === String(targetClip.trackId) &&
        String(activeAudioClip.clipId) === String(targetClip.clipId);

      if (isActiveVideoTarget) {
        setActiveVideoClip(prev => (prev ? { ...prev, volume: vol } : prev));
      }
      if (isActiveAudioTarget) {
        setActiveAudioClip(prev => (prev ? { ...prev, volume: vol } : prev));
      }

      const videoNode = videoRef.current;
      if (isActiveVideoTarget && videoNode) {
        try {
          videoNode.volume = vol;
        } catch {}
      }

      const audioNode = audioRef.current;
      if (isActiveAudioTarget && audioNode) {
        try {
          audioNode.volume = vol;
        } catch {}
      }
    },
    [onTimelineChange, volumeControlClip, activeVideoClip, activeAudioClip],
  );



  // Export timeline handler
  const [showExportModal, setShowExportModal] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportResolution, setExportResolution] = useState<'match_first' | 'v_1080x1920' | 'h_1920x1080'>('match_first');
  const [exportFps, setExportFps] = useState<24 | 30 | 60>(30);

  // Split state from TimelineEditor
  const [canSplit, setCanSplit] = useState(false);
  const splitFnRef = useRef<(() => void) | null>(null);

  const handleSplitStateChange = useCallback((canSplitNow: boolean, splitFn: (() => void) | null) => {
    setCanSplit(canSplitNow);
    splitFnRef.current = splitFn;
  }, []);

  const handleSelectionChange = useCallback((clip: { trackId: string; clipId: string } | null) => {
    setSelectedClip(clip);
  }, []);

  const handleSpeedToggle = useCallback(() => {
    if (!selectedClip || !onTimelineChange) return;
    const { trackId, clipId } = selectedClip;

    onTimelineChange(prev => {
      const tl: any = prev || {};
      const tracks = Array.isArray(tl.tracks) ? tl.tracks.slice() : [];
      const tIndex = tracks.findIndex((t: any) => String(t.id) === trackId);
      if (tIndex === -1) return prev;
      
      const track = tracks[tIndex];
      const clips = Array.isArray(track.clips) ? track.clips.slice() : [];
      const cIndex = clips.findIndex((c: any) => String(c.id) === clipId);
      if (cIndex === -1) return prev;
      
      const clip = clips[cIndex];
      let currentSpeed = typeof clip.speed === 'number' && isFinite(clip.speed) ? clip.speed : 1.0;

      // Normalize to the nearest 0.1 step within [0.5, 3.0]
      if (!Number.isFinite(currentSpeed)) currentSpeed = 1.0;
      if (currentSpeed < 0.5) currentSpeed = 0.5;
      if (currentSpeed > 3.0) currentSpeed = 3.0;
      currentSpeed = Math.round(currentSpeed * 10) / 10;

      // Cycle speed in 0.1x increments: 0.5 -> 0.6 -> ... -> 3.0 -> 0.5
      let nextSpeed = currentSpeed + 0.1;
      if (nextSpeed > 3.0) nextSpeed = 0.5;
      nextSpeed = Math.round(nextSpeed * 100) / 100;
      
      // Adjust duration to keep source content length constant
      // SourceDuration = Duration * Speed
      // NewDuration = SourceDuration / NewSpeed
      const currentDuration = typeof clip.duration === 'number' ? clip.duration : 0;
      const sourceDuration = currentDuration * currentSpeed;
      const nextDuration = sourceDuration / nextSpeed;
      
      const nextClip = { 
        ...clip, 
        speed: nextSpeed,
        duration: nextDuration,
        endTime: (clip.startTime || 0) + nextDuration
      };
      
      clips[cIndex] = nextClip;
      
      // Need to shift subsequent clips? TimelineEditor assumes normalized track (no overlaps usually),
      // but simple replacement works if we don't enforce magnetic timeline here.
      // However, TimelineEditor.tsx normalizeTrack sorts by startTime.
      // If we change duration, we might overlap the next clip.
      // For now, let's just update the clip. The user can move things if they overlap.
      
      const nextTrack = { ...track, clips };
      const nextTracks = tracks.map((t: any, i: number) => (i === tIndex ? nextTrack : t));
      return { ...tl, tracks: nextTracks };
    });
  }, [selectedClip, onTimelineChange]);

  const handleSplit = useCallback(() => {
    splitFnRef.current?.();
  }, []);

  const handleExport = useCallback(() => {
    setShowExportModal(true);
  }, []);

  const publishTimelineExportResult = useCallback(
    (outputUrl: string) => {
      const resolvedOutputUrl = (() => {
        try {
          return new URL(String(outputUrl), window.location.origin).toString();
        } catch {
          return String(outputUrl);
        }
      })();
      const normalizedUrl = (() => {
        try {
          return String(resolvedOutputUrl).split('?', 1)[0].split('#', 1)[0];
        } catch {
          return String(resolvedOutputUrl || '');
        }
      })();
      const nowIso = new Date().toISOString();

      const store = useWorkflowStore.getState() as any;
      const currentSteps = Array.isArray(store?.steps) ? (store.steps as Step[]) : [];
      const nextSteps = currentSteps.map((step) => {
        if (step.id !== currentStepId) return step;

        const existingMedia = Array.isArray((step as any).media) ? ([...(step as any).media] as any[]) : [];
        const alreadyExists = existingMedia.some((mediaItem: any) => {
          try {
            const mediaUrl = String(mediaItem?.url || '').split('?', 1)[0].split('#', 1)[0];
            return Boolean(mediaUrl && normalizedUrl && mediaUrl === normalizedUrl);
          } catch {
            return false;
          }
        });
        if (alreadyExists) {
          return step;
        }

        const nextMediaItem = {
          id: `editor_output:${currentStepId}:timeline_export:${Date.now()}`,
          name: basenameFromUrl(resolvedOutputUrl),
          type: guessMimeTypeFromUrl(resolvedOutputUrl),
          url: resolvedOutputUrl,
          serverFilePath: toServerPath(resolvedOutputUrl) || resolvedOutputUrl,
          metadata: {
            step_id: currentStepId,
            editor_output: true,
            editor_source_media_id: currentMedia?.id || mediaFile?.id || null,
            created_at: nowIso,
            source: 'timeline_export',
          },
        };

        return {
          ...step,
          media: [...existingMedia, nextMediaItem],
        } as Step;
      });

      if (typeof store?.setSteps === 'function') {
        store.setSteps(nextSteps);
      } else {
        useWorkflowStore.setState({ steps: nextSteps, hasUnsavedChanges: true } as any);
      }
    },
    [currentStepId, currentMedia?.id, mediaFile?.id, toServerPath],
  );

  const handleExportTimeline = useCallback(async (format: 'json' | 'video') => {
    if (format === 'json') {
      // Export timeline data as JSON
      const exportData = {
        timeline: timeline,
        exportedAt: new Date().toISOString(),
        version: '1.0',
      };
      const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `timeline-export-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setShowExportModal(false);
    } else if (format === 'video') {
      setIsExporting(true);
      try {
        const tl: any = timeline;
        if (!tl || !Array.isArray(tl.tracks)) {
          throw new Error('No timeline tracks to export');
        }

        // Build tracks payload for the API
        const tracks = tl.tracks.map((track: any) => ({
          id: String(track.id),
          clips: (track.clips || []).map((clip: any) => {
            const startTime = Number(clip.startTime ?? 0);
            const endTime = Number(clip.endTime ?? 0);
            const diff = endTime - startTime;
            const duration = diff > 0 && Number.isFinite(diff)
              ? diff
              : Number(clip.duration ?? 0) || 0;

            return {
              id: String(clip.id),
              url: clip.url || clip.uri || clip.sourceUrl || '',
              startTime,
              endTime,
              duration,
              mediaOffset: Number(clip.mediaOffset ?? 0),
              volume: clip.volume !== undefined ? Number(clip.volume) : 1.0,
              speed: clip.speed !== undefined ? Number(clip.speed) : 1.0,
              transition:
                clip.transition && typeof clip.transition === 'object'
                  ? {
                      type: String(clip.transition.type || 'none'),
                      duration: Number(clip.transition.duration || 0),
                      previousClipId: clip.transition.previousClipId ? String(clip.transition.previousClipId) : undefined,
                    }
                  : undefined,
            };
          }),
        }));

        // Require at least one visual clip (video or image) before exporting.
        const hasVisualClips = tracks.some((t: any) => {
          const id = String(t.id || '').toLowerCase();
          if (id === 'video' || id === 'image' || id === 'images') {
            return Array.isArray(t.clips) && t.clips.length > 0;
          }
          return false;
        });
        if (!hasVisualClips) {
          throw new Error('No visual clips (video or images) to export');
        }

        let width: number | undefined;
        let height: number | undefined;
        if (exportResolution === 'v_1080x1920') {
          width = 1080;
          height = 1920;
        } else if (exportResolution === 'h_1920x1080') {
          width = 1920;
          height = 1080;
        } else {
          width = undefined;
          height = undefined;
        }

        const fps = exportFps || undefined;

        const resp = await fetch('/api/video/export-timeline', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tracks,
            format: 'mp4',
            workflow_id: workflowId || undefined,
            width,
            height,
            fps,
          }),
        });

        const result = await resp.json();

        if (!resp.ok || !result.success) {
          throw new Error(result.error || result.message || 'Export failed');
        }

        if (result.output_url && typeof result.output_url === 'string') {
          publishTimelineExportResult(String(result.output_url));
        } else {
          console.warn('[Video Export] No output_url in response', result);
          throw new Error('Export finished, but no result URL was returned.');
        }

        setShowExportModal(false);
      } catch (err: any) {
        console.error('Export error:', err);
        alert(`Export failed: ${err.message || 'Unknown error'}`);
      } finally {
        setIsExporting(false);
      }
    }
  }, [timeline, workflowId, exportResolution, exportFps, publishTimelineExportResult]);

  const handleSelectionCreated = useCallback(
    (selection: SelectionArea) => {
      const targetMediaId = String(selection?.mediaId || currentMedia?.id || '').trim();
      const targetMediaVersionKey = String((selection as any)?.mediaVersionKey || currentMediaVersionKey || '').trim();
      if (!targetMediaId) {
        console.error('Cannot create selection without currentMedia or media id.');
        return;
      }

      // Strip any existing id/mediaId from the canvas payload; the store will
      // assign its own id and enforce the correct mediaId.
      const { id: _ignoredId, mediaId: _ignoredMediaId, ...rest } = selection;
      addSelection({ ...(rest as any), mediaVersionKey: targetMediaVersionKey || undefined } as Omit<SelectionArea, 'id' | 'mediaId'>, targetMediaId);
    },
    [addSelection, currentMedia?.id, currentMediaVersionKey],
  );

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
    const sourceMedia = currentMedia;
    const sourceMediaId = String(sourceMedia?.id || selection?.mediaId || '').trim();
    if (!sourceMediaId || !sourceMedia?.file_path || !selection?.id || selection.type !== 'object') {
      console.error('Cannot regenerate mask: invalid media or selection state.');
      return;
    }
    const selectionId = selection.id;
    console.log(`[ModernEditor] Regenerating mask for selection ${selectionId}`);
    setSelectionMaskStale(selectionId, true, sourceMediaId);

    const onMaskDataFetchedCallback = (
      fetchedSelectionId: string,
      maskData: MaskData | undefined,
      selectionData: Partial<SelectionArea> | undefined,
      _binaryMaskPath?: string,
    ) => {
      if (fetchedSelectionId === selectionId) {
        // Update mask RLE + selection metadata only; do NOT change binary_mask_path here.
        // We want to preserve the original path so the executor can overwrite it in place.
        updateSelectionMask(selectionId, maskData, sourceMediaId, selectionData);
      }
    };

    try {
      handleSelectionProcessingChange(true, sourceMediaId);
      await fetchAndApplyMaskForSelection(sourceMedia, selection, onMaskDataFetchedCallback, workflowId ?? undefined, currentStepId);
    } catch (error) {
      console.error(`Error during mask regeneration for ${selectionId}:`, error);
      // Intentionally keep maskStale=true on errors/aborts. It will be set to false
      // only upon successful mask application via updateSelectionMask().
    } finally {
      handleSelectionProcessingChange(false, sourceMediaId);
    }
  };

  const handleMaskDataFetched = (
    selectionId: string,
    maskData: MaskData | undefined,
    selectionData?: Partial<SelectionArea>,
    _binaryMaskPath?: string,
    mediaId?: string,
  ) => {
    const targetMediaId = String(mediaId || currentMedia?.id || '').trim();
    if (targetMediaId) {
      // Do not overwrite binary_mask_path during editing; persist only mask_data/selection_data.
      updateSelectionMask(selectionId, maskData, targetMediaId, selectionData);
    }
  };

  const handleSelectionProcessingChange = useCallback((processing: boolean, mediaId?: string) => {
    const targetMediaId = String(mediaId || currentMedia?.id || '').trim();
    if (!targetMediaId) return;

    setSelectionProcessingCountsByMediaId((prev) => {
      const currentCount = prev[targetMediaId] || 0;
      const nextCount = processing ? currentCount + 1 : Math.max(0, currentCount - 1);

      if (nextCount <= 0) {
        if (!(targetMediaId in prev)) return prev;
        const { [targetMediaId]: _removed, ...rest } = prev;
        return rest;
      }

      return { ...prev, [targetMediaId]: nextCount };
    });
  }, [currentMedia?.id]);

  const handleClearSelections = () => {
    if (currentMedia?.id) {
      clearSelectionsForMedia(currentMedia.id);
    }
  };

  const handleConfirmClick = async () => {
    if (confirmAction === 'runSelection') {
      await handleRunSelectionAction();
      return;
    }
    onConfirm();
  };

  const handleCancelClick = () => onCancel();

  const confirmButtonDisabled = confirmAction === 'runSelection'
    ? isLoading || !canRunCurrentSelectionAction
    : false;

  const confirmButtonText = confirmAction === 'runSelection' && isLoading ? 'Running...' : confirmLabel;

  const videoBounds = getVideoTrackBounds();
  const timelineBounds = getTimelineBounds();
  const inVideoTimelineRange =
    !!videoBounds &&
    typeof currentTime === 'number' &&
    Number.isFinite(currentTime) &&
    currentTime >= videoBounds.start &&
    currentTime < videoBounds.end;
  const inTimelineRange =
    !!timelineBounds &&
    typeof currentTime === 'number' &&
    Number.isFinite(currentTime) &&
    currentTime >= timelineBounds.start &&
    currentTime < timelineBounds.end;

  return (
    <div className="flex h-full w-full min-w-0 relative" style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}>
      <div className="flex flex-1 min-w-0 overflow-x-hidden overflow-y-auto">
        <div className="w-16 border-r flex-shrink-0" style={{ background: 'var(--editor-bg-secondary)', borderColor: 'var(--editor-border)' }}>
          <Toolbar 
            activeTool={currentActiveTool} 
            onToolChange={handleToolChange}
            visibleTools={visibleEditorTools}
            // onToggleMediaPanel={() => {}} 
            disabled={false} 
          />
        </div>
        <div
          ref={editorContainerRef}
          className="flex-1 min-w-0 flex"
          style={{ background: 'var(--editor-bg-primary)' }}
          tabIndex={0}
          onKeyDown={(e) => {
            const target = e.target as HTMLElement | null;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
            if (e.key === 'ArrowLeft') { e.preventDefault(); navigateMedia('prev'); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); navigateMedia('next'); }
          }}
        >
          <div className="flex-1 min-w-0 w-full h-full flex flex-col min-h-0">
            {onTimelineChange && (
              <div className="flex items-center justify-between px-3 pt-3 pb-1">
                <div className="inline-flex rounded-full p-0.5 text-[11px]" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
                  <button
                    type="button"
                    onClick={() => setActiveEditorTab('canvas')}
                    className={`px-3 py-1.5 rounded-full font-medium transition-colors ${
                      activeEditorTab === 'canvas'
                        ? 'editor-glass-accent text-white shadow-sm'
                        : 'hover:bg-black/5 dark:hover:bg-white/[0.05]'
                    }`}
                    style={activeEditorTab === 'canvas' ? undefined : { color: 'var(--editor-text-secondary)' }}
                  >
                    Selections
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveEditorTab('timeline')}
                    className={`px-3 py-1.5 rounded-full font-medium transition-colors ${
                      activeEditorTab === 'timeline'
                        ? 'editor-glass-accent text-white shadow-sm'
                        : 'hover:bg-black/5 dark:hover:bg-white/[0.05]'
                    }`}
                    style={activeEditorTab === 'timeline' ? undefined : { color: 'var(--editor-text-secondary)' }}
                  >
                    Timeline
                  </button>
                </div>
              </div>
            )}
            <div ref={canvasContainerRef} className="relative flex-1 w-full min-h-0 overflow-hidden rounded-xl m-2" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
              {(isLoading || isSelectionProcessing) && (
                <div className="absolute inset-0 pointer-events-none backdrop-blur-sm flex flex-col items-center justify-center z-50 rounded-xl" style={{ background: 'var(--editor-overlay)' }}>
                  <div className="text-2xl font-semibold" style={{ color: 'var(--editor-accent-text)' }}>Processing...</div>
                  <div className="mt-2" style={{ color: 'rgba(255,255,255,0.8)' }}>This may take a moment.</div>
                </div>
              )}
              {error && (
                <div className="absolute top-4 left-4 bg-red-500/90 backdrop-blur-sm text-white p-3 rounded-lg z-50 shadow-lg border border-red-400/50">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <p className="font-semibold">Edit couldn&apos;t be completed</p>
                      <p className="mt-1 text-sm text-white/90">{error}</p>
                    </div>
                    <button onClick={() => setError(null)} className="ml-4 font-bold text-lg">&times;</button>
                  </div>
                </div>
              )}
              {activeEditorTab === 'canvas' || !onTimelineChange ? (
                isVideoMedia && onTimelineChange ? (
                  <div className="flex items-center justify-center w-full h-full text-sm" style={{ color: 'var(--editor-text-secondary)' }}>
                    <div className="text-center max-w-sm px-4">
                      <div className="text-base mb-2" style={{ color: 'var(--editor-text-primary)' }}>Video editing uses the Timeline tab</div>
                      <div className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                        Switch to the Timeline tab to trim, sequence, and preview video clips. Selections are available for images only.
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    <ImageEditor
                      mediaFile={currentMedia ?? mediaFile}
                      activeTool={currentActiveTool === 'crop' ? 'select' : currentActiveTool}
                      selections={selections}
                      activeSelection={activeSelection}
                      onSelectionCreated={handleSelectionCreated}
                      onSelectionClick={handleSelectionClick}
                      onSelectionDelete={handleSelectionDelete}
                      onSelectionResized={handleSelectionResized}
                      onResizeStart={handleResizeStart}
                      onMaskDataFetched={handleMaskDataFetched}
                      onRegenerateMaskRequest={handleRegenerateMaskRequest}
                      workflowId={workflowId || undefined}
                      stepId={currentStepId}
                      showOverlays={showOverlays}
                      onSelectionProcessingChange={handleSelectionProcessingChange}
                    />
                    {isCropToolActive && cropRect && cropImageSize.width > 0 && cropImageSize.height > 0 && (
                      <CropOverlay
                        imageWidth={cropImageSize.width}
                        imageHeight={cropImageSize.height}
                        cropRect={cropRect}
                        preset={cropPreset}
                        onCropRectChange={setCropRect}
                      />
                    )}
                    {isCropToolActive && (
                      <div className="pointer-events-none absolute inset-0 z-30">
                        <div className="pointer-events-auto absolute left-4 top-4 w-72 rounded-[26px] p-2 shadow-2xl backdrop-blur-sm" style={{ border: '1px solid var(--editor-border)', background: 'color-mix(in srgb, var(--editor-bg-elevated) 92%, transparent)' }}>
                          {showCropOptions && (
                            <div className="space-y-1">
                              {CROP_PRESET_OPTIONS.map((option) => (
                                <button
                                  key={option.id}
                                  type="button"
                                  onClick={() => {
                                    setCropPreset(option.id);
                                    setShowCropOptions(false);
                                  }}
                                  className={`flex w-full items-center justify-between rounded-2xl px-3 py-3 text-left transition-all ${
                                    cropPreset === option.id
                                      ? 'bg-white/[0.08] text-white'
                                      : 'hover:bg-black/5 dark:hover:bg-white/[0.04]'
                                  }`}
                                  style={cropPreset === option.id ? undefined : { color: 'var(--editor-text-secondary)' }}
                                >
                                  <span className="text-sm font-medium">{option.label}</span>
                                  <span className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>{option.subtitle}</span>
                                </button>
                              ))}
                            </div>
                          )}
                          <div className={`flex items-center justify-between gap-2 px-1 ${showCropOptions ? 'mt-3 pt-3' : ''}`} style={showCropOptions ? { borderTop: '1px solid var(--editor-border)' } : undefined}>
                            <button
                              type="button"
                              onClick={() => {
                                if (!cropImageSize.width || !cropImageSize.height) return;
                                setCropRect(makeCropRectForPreset(cropImageSize.width, cropImageSize.height, cropPreset));
                              }}
                              className="px-3 py-2 text-xs font-medium rounded-xl transition-all border hover:bg-black/5 dark:hover:bg-white/[0.08]"
                              style={{ color: 'var(--editor-text-secondary)', background: 'var(--editor-bg-secondary)', borderColor: 'var(--editor-border)' }}
                            >
                              Reset
                            </button>
                            <button
                              type="button"
                              onClick={handleApplyCrop}
                              disabled={isLoading || !cropRect}
                              className="px-3 py-2 text-xs font-medium text-white editor-glass-accent rounded-xl transition-all shadow-lg disabled:opacity-60"
                            >
                              {isLoading ? 'Applying...' : 'Apply crop'}
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                    {showSelectionTaskPanel && (
                      <div className="pointer-events-none absolute inset-0 z-30">
                        <div
                          className="pointer-events-auto absolute"
                          style={
                            selectionTaskPanelPos
                              ? { left: `${selectionTaskPanelPos.x}px`, top: `${selectionTaskPanelPos.y}px` }
                              : { left: '50%', bottom: '16px', transform: 'translateX(-50%)' }
                          }
                        >
                          <div
                            ref={selectionTaskPanelRef}
                            className="rounded-xl p-2.5 shadow-2xl backdrop-blur-sm"
                            style={{ width: '42rem', maxWidth: 'calc(100vw - 2rem)', border: '1px solid var(--editor-border)', background: 'color-mix(in srgb, var(--editor-bg-elevated) 94%, transparent)' }}
                          >
                            <div
                              onPointerDown={handleSelectionTaskPanelPointerDown}
                              onPointerMove={handleSelectionTaskPanelPointerMove}
                              onPointerUp={handleSelectionTaskPanelPointerUp}
                              onPointerCancel={handleSelectionTaskPanelPointerUp}
                              className="mb-2 flex items-center justify-center rounded-lg px-2 py-1 text-[11px] cursor-move select-none"
                              style={{ touchAction: 'none', border: '1px solid var(--editor-border)', background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-muted)' }}
                            >
                              Drag to move
                            </div>
                          <div className="mb-2 flex items-center justify-between gap-3">
                            <div className="text-xs font-medium tracking-wide" style={{ color: 'var(--editor-text-primary)' }}>Selection action</div>
                            <div className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>{selections.length} selection{selections.length === 1 ? '' : 's'}</div>
                          </div>
                          <div className="mb-2 grid grid-cols-1 md:grid-cols-4 gap-2 items-center">
                            <div className="md:col-span-1">
                              <select
                                value={activeSelectionTask}
                                onChange={(e) => handleSelectionTaskChange(e.target.value)}
                                className="editor-select focus:outline-none"
                              >
                                {allowedSelectionTasks.includes('remove_background') && (
                                  <option value="remove_background" disabled={!hasMaskSelections}>Remove background</option>
                                )}
                                {allowedSelectionTasks.includes('upscale') && (
                                  <option value="upscale" disabled={!canUpscaleSelection}>Upscale</option>
                                )}
                                {allowedSelectionTasks.includes('custom') && (
                                  <option value="custom">Custom</option>
                                )}
                              </select>
                            </div>
                            <div className="md:col-span-1">
                              <select
                                value={selectionProviderId}
                                onChange={(e) => handleSelectionProviderChange(e.target.value)}
                                disabled={activeSelectionTask === 'remove_background' || isUpscaleSelectionTask}
                                className="editor-select focus:outline-none disabled:opacity-50"
                              >
                                <option value="" disabled>Provider</option>
                                {(Array.isArray(compatibleSelectionProviders) ? compatibleSelectionProviders : []).map((p: any) => (
                                  <option key={p.id} value={p.id}>{p.name || p.id}</option>
                                ))}
                              </select>
                            </div>
                            <div className="md:col-span-1">
                              <select
                                value={selectionModelId}
                                onChange={(e) => handleSelectionModelChange(e.target.value)}
                                disabled={activeSelectionTask === 'remove_background'}
                                className="editor-select focus:outline-none disabled:opacity-50"
                              >
                                <option value="" disabled>Model</option>
                                {(Array.isArray(selectedInpaintModels) ? selectedInpaintModels : []).map((m: any) => (
                                  <option key={m.id} value={m.id}>{m.name || m.id}</option>
                                ))}
                              </select>
                            </div>
                            <div className="md:col-span-1 flex justify-end">
                              <button
                                type="button"
                                onClick={handleRunSelectionAction}
                                disabled={isLoading || (isUpscaleSelectionTask && !canUpscaleSelection)}
                                className="w-full md:w-auto px-3 py-2 text-sm font-medium text-white editor-glass-accent rounded-md transition-all shadow-lg disabled:opacity-60"
                              >
                                {isLoading ? 'Running...' : 'Run'}
                              </button>
                            </div>
                          </div>
                          {activeSelectionTask === 'custom' && (
                            <textarea
                              value={selectionTaskPrompt}
                              onChange={(e) => handleSelectionPromptChange(e.target.value)}
                              rows={2}
                              placeholder="Tell the editor what to do with the selected area"
                              className="editor-input w-full resize-y placeholder:text-[var(--editor-text-muted)] focus:outline-none"
                            />
                          )}
                          </div>
                        </div>
                      </div>
                    )}
                  </>
                )
              ) : (
              <>
                {(() => {
                  if (activeVisualTransitionPreview && transitionPreviewStyles) {
                    const renderPreviewLayer = (
                      clip: TimelinePreviewClip,
                      style?: React.CSSProperties,
                      ref?: React.RefObject<HTMLVideoElement | null>,
                    ) => {
                      if (!clip.url) return null;
                      if (clip.mediaType === 'image') {
                        return (
                          <img
                            src={clip.url}
                            alt={clip.url.split('/').pop() || 'Transition clip'}
                            className="absolute inset-0 block w-full h-full object-contain"
                            style={style}
                          />
                        );
                      }
                      return (
                        <video
                          ref={ref}
                          src={clip.url}
                          className="absolute inset-0 block w-full h-full object-contain"
                          style={style}
                          muted
                          playsInline
                          onLoadedMetadata={event => {
                            const duration = event.currentTarget.duration;
                            if (!Number.isFinite(duration) || duration <= 0) return;
                            const offset =
                              typeof clip.mediaOffset === 'number' && isFinite(clip.mediaOffset)
                                ? Math.max(0, clip.mediaOffset)
                                : 0;
                            const rate =
                              typeof clip.speed === 'number' && isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1.0;
                            const local = Math.max(0, Math.min(duration, offset + (currentTime - clip.clipStart) * rate));
                            try {
                              event.currentTarget.currentTime = local;
                              event.currentTarget.playbackRate = rate;
                            } catch {}
                          }}
                        />
                      );
                    };

                    return (
                      <div className="absolute inset-0 flex items-center justify-center w-full h-full bg-black overflow-hidden">
                        {renderPreviewLayer(activeVisualTransitionPreview.outgoing, transitionPreviewStyles.outgoingStyle, videoRef)}
                        {Object.keys(transitionPreviewStyles.blackoutStyle).length > 0 && (
                          <div className="absolute inset-0 bg-black pointer-events-none" style={transitionPreviewStyles.blackoutStyle} />
                        )}
                        {renderPreviewLayer(activeVisualTransitionPreview.incoming, transitionPreviewStyles.incomingStyle, transitionVideoRef)}
                        <div className="absolute left-4 top-4 rounded-full px-3 py-1 text-[10px] uppercase tracking-[0.18em] backdrop-blur-sm" style={{ border: '1px solid color-mix(in srgb, var(--editor-accent) 40%, transparent)', background: 'color-mix(in srgb, var(--editor-bg-primary) 65%, transparent)', color: 'color-mix(in srgb, var(--editor-accent) 70%, white)' }}>
                          {formatTransitionPreviewLabel(activeVisualTransitionPreview.type)}
                        </div>
                      </div>
                    );
                  }

                  if (activeClipAtPlayhead) {
                    if (activeClipAtPlayhead.mediaType === 'image') {
                      if (activeClipAtPlayhead.url) {
                        return (
                          <div className="absolute inset-0 flex items-center justify-center w-full h-full bg-black overflow-hidden">
                            <img
                              src={activeClipAtPlayhead.url}
                              alt={activeClipAtPlayhead.url.split('/').pop() || 'Image clip'}
                              className="block w-full h-full object-contain"
                            />
                          </div>
                        );
                      }
                      return (
                        <div className="flex items-center justify-center w-full h-full text-sm" style={{ color: 'var(--editor-text-muted)' }}>
                          <div className="text-center">
                            <div className="text-lg mb-2">Image clip has no URL</div>
                          </div>
                        </div>
                      );
                    }

                    if (activeClipAtPlayhead.mediaType === 'video') {
                      return (
                        <div className="absolute inset-0 flex items-center justify-center w-full h-full bg-black overflow-hidden">
                          <video
                            ref={videoRef}
                            src={videoSrc || activeClipAtPlayhead.url}
                            className="block w-full h-full object-contain"
                            playsInline
                            onLoadedMetadata={e => {
                              const dur = e.currentTarget.duration;
                              if (!Number.isFinite(dur) || dur <= 0) return;
                              if (activeVideoClip) {
                                const offset =
                                  typeof activeVideoClip.mediaOffset === 'number' && isFinite(activeVideoClip.mediaOffset)
                                    ? Math.max(0, activeVideoClip.mediaOffset)
                                    : 0;
                                const local = Math.max(
                                  0,
                                  Math.min(dur, currentTime - activeVideoClip.clipStart + offset)
                                );
                                try {
                                  e.currentTarget.currentTime = local;
                                  if (
                                    activeVideoClip.speed &&
                                    e.currentTarget.playbackRate !== activeVideoClip.speed
                                  ) {
                                    e.currentTarget.playbackRate = activeVideoClip.speed;
                                  }
                                } catch {}
                              }
                            }}
                            onCanPlay={e => {
                              // Enforce playback rate on start/resume
                              if (
                                activeVideoClip?.speed &&
                                e.currentTarget.playbackRate !== activeVideoClip.speed
                              ) {
                                e.currentTarget.playbackRate = activeVideoClip.speed;
                              }
                            }}
                            onEnded={() => {
                              if (!activeVideoClip) return;
                              setActiveVideoClip(null);
                            }}
                          />
                        </div>
                      );
                    }

                    if (activeClipAtPlayhead.mediaType === 'audio') {
                      return (
                        <div className="absolute inset-0 flex items-center justify-center w-full h-full bg-black" />
                      );
                    }

                    return null;
                  }

                  if (hasAnyVisualClips && inTimelineRange) {
                    return (
                      <div className="absolute inset-0 flex items-center justify-center w-full h-full bg-black" />
                    );
                  }

                  return (
                    <div className="flex items-center justify-center w-full h-full text-sm" style={{ color: 'var(--editor-text-muted)' }}>
                      <div className="text-center">
                        <div className="text-lg mb-2">No media at playhead</div>
                        <div className="text-xs">
                          Move playhead to a clip on the timeline or drag media to the timeline
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </>
            )}
          </div>
          {activeEditorTab === 'timeline' && onTimelineChange && (
            <div className="flex-shrink-0 h-58 min-w-0 mt-1 mx-2 flex flex-col">
              <div className="mb-1 px-1 text-xs min-w-0" style={{ color: 'var(--editor-text-secondary)' }}>
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="px-2 py-1 rounded border hover:bg-black/5 dark:hover:bg-white/[0.08] disabled:opacity-40 text-[11px]"
                    style={{ borderColor: 'var(--editor-border)', background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                    onClick={handleTogglePlay}
                    disabled={!hasAnyVideoClips}
                  >
                    {isPlaying ? '⏸ Pause' : '▶ Play'}
                  </button>
                  {volumeControlClip && (
                    <div className="flex items-center gap-1 text-[10px]" style={{ color: 'var(--editor-text-muted)' }}>
                      <span>Vol</span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={
                          volumeControlClip && typeof volumeControlClip.volume === 'number'
                            ? Math.min(1, Math.max(0, volumeControlClip.volume))
                            : 1
                        }
                        onChange={e => handleVolumeChange(parseFloat(e.target.value))}
                        className="w-20 accent-amber-400"
                      />
                    </div>
                  )}
                  <div className="w-px h-4 mx-1 hidden sm:block" style={{ background: 'var(--editor-border)' }} />
                  <span className="text-[10px]" style={{ color: 'var(--editor-text-muted)' }}>{Math.max(0, currentTime).toFixed(1)}s</span>
                  <div className="w-px h-4 mx-1 hidden lg:block" style={{ background: 'var(--editor-border)' }} />
                  <div className="flex items-center gap-2 min-w-[170px]">
                    <span className="text-[10px] uppercase tracking-[0.18em]" style={{ color: 'var(--editor-text-muted)' }}>Zoom</span>
                    <input
                      type="range"
                      min={1}
                      max={6}
                      step={0.25}
                      value={timelineZoom}
                      onChange={event => setTimelineZoom(parseFloat(event.target.value))}
                      className="w-24"
                      style={{ accentColor: 'var(--editor-accent-muted)' }}
                    />
                    <span className="text-[10px] min-w-[38px]" style={{ color: 'var(--editor-text-secondary)' }}>{timelineZoom.toFixed(2)}x</span>
                  </div>
                  <span className="hidden xl:inline text-[10px]" style={{ color: 'var(--editor-text-muted)' }}>Space: play/pause • S: split • Del: delete</span>
                  </div>
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className={`px-2 py-1 rounded text-[11px] ${
                        selectedClip
                          ? 'border hover:bg-black/5 dark:hover:bg-white/[0.08]'
                          : 'border cursor-not-allowed'
                      }`}
                      style={selectedClip ? { borderColor: 'var(--editor-border)', background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' } : { borderColor: 'var(--editor-border)', background: 'color-mix(in srgb, var(--editor-bg-secondary) 70%, transparent)', color: 'var(--editor-text-muted)' }}
                      onClick={handleSpeedToggle}
                      disabled={!selectedClip}
                      title="Cycle playback speed (0.5x - 3.0x)"
                    >
                      ⚡ Speed {(() => {
                        if (!selectedClip || !timeline?.tracks) return '';
                        const t = timeline.tracks.find((tr: any) => String(tr.id) === selectedClip.trackId);
                        const c = t?.clips?.find((cl: any) => String(cl.id) === selectedClip.clipId);
                        const s = c?.speed || 1.0;
                        return s === 1.0 ? '' : `${formatSpeedMultiplier(s)}x`;
                      })()}
                    </button>
                    <button
                      type="button"
                      className={`px-2 py-1 rounded text-[11px] ${
                        canSplit
                          ? 'border hover:bg-black/5 dark:hover:bg-white/[0.08]'
                          : 'border cursor-not-allowed'
                      }`}
                      style={canSplit ? { borderColor: 'var(--editor-border)', background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' } : { borderColor: 'var(--editor-border)', background: 'color-mix(in srgb, var(--editor-bg-secondary) 70%, transparent)', color: 'var(--editor-text-muted)' }}
                      onClick={handleSplit}
                      disabled={!canSplit}
                      title="Split selected clip at playhead (S)"
                    >
                      ✂ Split
                    </button>
                    <button
                      type="button"
                      className="px-3 py-1 rounded text-[11px] border border-green-500/40 text-green-300 bg-green-500/10 hover:bg-green-500/20"
                      onClick={handleExport}
                    >
                      📤 Export
                    </button>
                  </div>
                </div>
                <div className="flex-1 min-w-0">
                  <TimelineEditor
                    timeline={timeline || { tracks: [] }}
                    onTimelineChange={onTimelineChange}
                    currentTime={currentTime}
                    onSeek={handleSeek}
                    isPlaying={isPlaying}
                    onTogglePlay={handleTogglePlay}
                    onExport={handleExport}
                    onSplitStateChange={handleSplitStateChange}
                    selectedClip={selectedClip}
                    onSelectionChange={handleSelectionChange}
                    zoom={timelineZoom}
                    onZoomChange={setTimelineZoom}
                  />
                </div>
              </div>
            </div>
            )}
          </div>
          <div className="absolute top-4 right-4 z-20 flex space-x-3">
            <button 
              onClick={handleCancelClick}
              className="px-5 py-2.5 text-sm font-medium rounded-lg transition-all border hover:bg-black/5 dark:hover:bg-white/[0.1]"
              style={{ color: 'var(--editor-text-secondary)', background: 'color-mix(in srgb, var(--editor-bg-elevated) 88%, transparent)', borderColor: 'var(--editor-border)' }}
            >
              {cancelLabel}
            </button>
            <button 
              onClick={handleConfirmClick}
              disabled={confirmButtonDisabled}
              className="px-5 py-2.5 text-sm font-medium text-white editor-glass-accent rounded-lg transition-all shadow-lg disabled:opacity-60"
            >
              {confirmButtonText}
            </button>
          </div>
        </div>
      </div>
      {/* Hidden audio element for timeline audio playback */}
      <audio ref={audioRef} className="hidden" />

      {/* Export Modal */}
      {showExportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="border rounded-xl p-6 w-[420px] shadow-2xl" style={{ background: 'var(--editor-bg-elevated)', borderColor: 'var(--editor-border)', color: 'var(--editor-text-primary)' }}>
            <h2 className="text-lg font-semibold mb-2" style={{ color: 'var(--editor-text-primary)' }}>Export Timeline</h2>
            <p className="text-sm mb-4" style={{ color: 'var(--editor-text-secondary)' }}>
              Choose export settings for your final video.
            </p>

            <div className="space-y-4 mb-4">
              <div>
                <div className="text-xs font-medium mb-1" style={{ color: 'var(--editor-text-secondary)' }}>Resolution</div>
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setExportResolution('match_first')}
                    className={`px-2 py-2 rounded border text-left transition-all ${
                      exportResolution === 'match_first'
                        ? 'editor-glass-accent-soft text-white'
                        : 'hover:bg-black/5 dark:hover:bg-white/[0.06]'
                    }`}
                    style={exportResolution === 'match_first' ? undefined : { borderColor: 'var(--editor-border)', background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-secondary)' }}
                  >
                    <div className="font-medium">Match first</div>
                    <div className="text-[10px]" style={{ color: 'var(--editor-text-muted)' }}>Use first clip size</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setExportResolution('v_1080x1920')}
                    className={`px-2 py-2 rounded border text-left transition-all ${
                      exportResolution === 'v_1080x1920'
                        ? 'editor-glass-accent-soft text-white'
                        : 'hover:bg-black/5 dark:hover:bg-white/[0.06]'
                    }`}
                    style={exportResolution === 'v_1080x1920' ? undefined : { borderColor: 'var(--editor-border)', background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-secondary)' }}
                  >
                    <div className="font-medium">1080×1920</div>
                    <div className="text-[10px]" style={{ color: 'var(--editor-text-muted)' }}>Vertical</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setExportResolution('h_1920x1080')}
                    className={`px-2 py-2 rounded border text-left transition-all ${
                      exportResolution === 'h_1920x1080'
                        ? 'editor-glass-accent-soft text-white'
                        : 'hover:bg-black/5 dark:hover:bg-white/[0.06]'
                    }`}
                    style={exportResolution === 'h_1920x1080' ? undefined : { borderColor: 'var(--editor-border)', background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-secondary)' }}
                  >
                    <div className="font-medium">1920×1080</div>
                    <div className="text-[10px]" style={{ color: 'var(--editor-text-muted)' }}>Horizontal</div>
                  </button>
                </div>
              </div>

              <div>
                <div className="text-xs font-medium mb-1" style={{ color: 'var(--editor-text-secondary)' }}>Frame rate</div>
                <div className="grid grid-cols-3 gap-2 text-xs">
                  {[24, 30, 60].map(fps => (
                    <button
                      key={fps}
                      type="button"
                      onClick={() => setExportFps(fps as 24 | 30 | 60)}
                      className={`px-2 py-2 rounded border transition-all ${
                        exportFps === fps
                          ? 'editor-glass-accent-soft text-white'
                          : 'hover:bg-black/5 dark:hover:bg-white/[0.06]'
                      }`}
                      style={exportFps === fps ? undefined : { borderColor: 'var(--editor-border)', background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-secondary)' }}
                    >
                      <div className="font-medium">{fps} fps</div>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <button
                onClick={() => handleExportTimeline('video')}
                disabled={isExporting}
                className="w-full px-4 py-3 rounded-lg border border-green-500/30 bg-green-500/10 hover:bg-green-500/20 text-left transition-all disabled:opacity-50"
              >
                <div className="font-medium text-green-300">
                  {isExporting ? '⏳ Rendering...' : '🎬 Export as Video'}
                </div>
                <div className="text-xs mt-1" style={{ color: 'var(--editor-text-muted)' }}>Render and download final MP4 video</div>
              </button>
            </div>
            <button
              onClick={() => setShowExportModal(false)}
              className="mt-4 w-full px-4 py-2 rounded-lg border hover:bg-black/5 dark:hover:bg-white/[0.05] transition-all"
              style={{ borderColor: 'var(--editor-border)', color: 'var(--editor-text-secondary)' }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default ModernEditor;
