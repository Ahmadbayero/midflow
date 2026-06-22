import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Step } from '../../types/workflow';
import { UploadedMediaFile } from '../../types/media'; // Assuming path to UploadedMediaFile
import { useInpaint } from '../../hooks/useInpaint';
import { useWorkflowStore } from '../../stores/workflowStore';
import { listTtsVoices, type ElevenVoice } from '../../services/workflowService';
import { getEditorCtaLabel, normalizeStepDescription, normalizeStepTitle } from '@/lib/workflowStepPresentation';
import { getTtsProviderCapabilities, getTtsVoiceCatalogKind } from '@/lib/tts/provider';
import { StepCardRichSelect as RichSelect, type RichSelectGroup, type RichSelectOption } from './StepCardRichSelect';
import { StepCardDock } from './StepCardDock';
import { StepCardUpload } from './StepCardUpload';
import { StepCardEditorInput } from './StepCardEditorInput';
import { StepCardDownload } from './StepCardDownload';
import { StepCardButtonAction } from './StepCardButtonAction';
import { StepCardChatAgent } from './StepCardChatAgent';
import { StepCardInputText } from './StepCardInputText';
import { StepCardDisplayInfo } from './StepCardDisplayInfo';

const SOFT_PROMPT_NEWLINE = '\u23CE';
type TypeAMultiImageMode = 'reference_images_only' | 'first_last_only' | 'first_last_and_reference_images';

function normalizeTypeAMultiImageMode(
  modelId: string | null | undefined,
  rawMode: string | null | undefined,
): TypeAMultiImageMode {
  const mode = (rawMode || '').trim();
  if (mode === 'reference_images_only') return 'reference_images_only';
  if (mode === 'first_last_and_reference_images') return 'first_last_and_reference_images';
  return 'first_last_only';
}

type VideoStylePlanResult = {
  ok: boolean;
  error: string | null;
  summary: string;
};

function planVideoStyleExecutionClient(
  styleTypeRaw: string | null | undefined,
  numImages: number,
  numPrompts: number,
  chainPrompts: boolean,
  typeAMultiImageMode: TypeAMultiImageMode | null | undefined,
): VideoStylePlanResult {
  const t = (styleTypeRaw || '').toUpperCase();
  const k = numImages > 0 ? numImages : 0;
  const m = numPrompts > 0 ? numPrompts : 0;
  const typeAMode = typeAMultiImageMode || 'first_last_only';
  const result: VideoStylePlanResult = {
    ok: false,
    error: null,
    summary: '',
  };
  if (t !== 'A' && t !== 'B' && t !== 'C') {
    result.error = 'Unsupported video style type';
    return result;
  }
  if (m <= 0) {
    result.error = 'Prompt is required';
    return result;
  }

  let summary = '';

  if (t === 'A') {
    if (chainPrompts) {
      if (k <= 0) {
        summary = `Will generate ${m} chained videos from prompts only.`;
      } else if (k === 1) {
        summary = `Will generate ${m} chained videos starting from image 1.`;
      } else {
        // Multi-image chained prompts for Type A models that accept
        // first/last frames. We allow either the same number of
        // prompts as images, or one fewer prompt than images, so we
        // can connect adjacent images as keyframes.
        if (!(m === k || m === k - 1)) {
          result.error =
            'For this model, chain prompts with multiple images requires either the same number of prompts as images, or one fewer prompt than images.';
          return result;
        }

        if (k === m + 1) {
          summary = `Will generate ${m} chained videos by connecting adjacent images using each prompt.`;
        } else {
          // k === m
          summary = `Will generate ${m} chained videos using the selected images as keyframes in order.`;
        }
      }
    } else {
      if (k <= 0) {
        summary = `Will generate ${m} videos from prompts only.`;
      } else if (k === 1) {
        summary = `Will generate ${m} videos from image 1 and prompts.`;
      } else if (k === 2) {
        summary = `Will generate ${m} videos using image 1 as first frame and image 2 as last frame.`;
      } else {
        if (typeAMode === 'reference_images_only') {
          summary = `Will generate ${m} videos using the selected images as reference images (no fixed first/last frame).`;
        } else if (typeAMode === 'first_last_and_reference_images') {
          summary = `Will generate ${m} videos using image 1 as first frame, image 2 as last frame, and the rest as reference images.`;
        } else {
          summary = `Will generate ${m} videos using image 1 as first frame and image 2 as last frame; additional selected images will not be used.`;
        }
      }
    }
  } else if (t === 'B') {
    if (chainPrompts) {
      if (k > 1) {
        result.error = 'Chain prompts is only supported with zero or one image';
        return result;
      }
      if (k <= 0) {
        summary = `Will generate ${m} chained videos from prompts only.`;
      } else {
        summary = `Will generate ${m} chained videos starting from image 1.`;
      }
    } else {
      if (k <= 0) {
        summary = `Will generate ${m} videos from prompts only.`;
      } else {
        if (m === 1) {
          summary = `Will generate ${k} videos, one per image, using the same prompt.`;
        } else if (m === k) {
          summary = `Will generate ${k} videos, matching each image to its corresponding prompt.`;
        } else {
          result.error = 'For this model, either use a single prompt for all images or provide one prompt per image.';
          return result;
        }
      }
    }
  } else {
    if (k > 0) {
      result.error = 'This model does not support image input for video style.';
      return result;
    }
    if (chainPrompts) {
      summary = `Will generate ${m} chained videos from prompts only.`;
    } else {
      summary = `Will generate ${m} videos from prompts only.`;
    }
  }

  result.ok = true;
  result.summary = summary;
  return result;
}

const ELEVEN_V3_VOICE_META: Record<string, { label: string }> = {
  '21m00Tcm4TlvDq8ikWAM': { label: 'Rachel – Conversational (Eleven v3)' },
  '29vD33N1CtxCmqQRPOHJ': { label: 'Drew – News Anchor (Eleven v3)' },
  '2EiwWnXF2V4jndOJ75FP': { label: 'Clyde – Video Game (Eleven v3)' },
  '5Q0t7uMc9ZUB5b96409y': { label: 'Paul – Reading (Eleven v3)' },
  '9F4KAnw3Yv9f97902467': { label: 'Aria – Expressive (Eleven v3)' },
  'AZnzlk1XvdvUeBnXmlld': { label: 'Domi – Conversational (Eleven v3)' },
  'CYw3kZ02Hs0563khs1Fj': { label: 'Dave – Conversational (Eleven v3)' },
  'CwhThb5708g6Sg097M8a': { label: 'Roger – Deep Male (Eleven v3)' },
  'D38z5qC7E9q3498897p2': { label: 'Fin – Video Game (Eleven v3)' },
  'EXAVITQu4vr4xnSDxMaL': { label: 'Sarah – Expressive (Eleven v3)' },
  'GBv7mTt0atIp3u8bY699': { label: 'James – Deep Male (Eleven v3)' },
  'RILOU7YmBhvwJGDGjNmP': { label: 'Jane – Professional Audiobook Reader (Eleven v3)' },
  'Juniper': { label: 'Juniper – Expressive (Eleven v3)' },
  'Arabella': { label: 'Arabella – Expressive (Eleven v3)' },
  'tnSpp4vdxKPjI9w0GnoV': { label: 'Hope – Upbeat and Clear (Eleven v3)' },
  'Bradford': { label: 'Bradford – Expressive (Eleven v3)' },
  'Reginald': { label: 'Reginald – Expressive (Eleven v3)' },
  'Gaming': { label: 'Gaming – Energetic (Eleven v3)' },
  'Bj9UqZbhQsanLzgalpEG': { label: 'Austin – Deep, Raspy and Authentic (Eleven v3)' },
  'Kuon': { label: 'Kuon – Expressive (Eleven v3)' },
  'exsUS4vynmxd379XN4yO': { label: 'Blondie – Eleven v3' },
  'BpjGufoPiobT79j2vtj4': { label: 'Priyanka – Calm, Neutral and Relaxed (Eleven v3)' },
  'Alexandra': { label: 'Alexandra – Expressive (Eleven v3)' },
  'Monika': { label: 'Monika – Expressive (Eleven v3)' },
  'Mark': { label: 'Mark – Expressive (Eleven v3)' },
  'Grimblewood': { label: 'Grimblewood – Expressive (Eleven v3)' },
};

const ELEVEN_V3_VOICE_IDS = new Set<string>(Object.keys(ELEVEN_V3_VOICE_META));

export interface StepCardProps {
  step: Step;
  stepNumber: number;
  isEditing: boolean;
  onEdit: () => void;
  onSave: (id: string, title: string, desc: string) => void;
  onDelete: () => void;
  // Optional: change step type locally (planner will reconcile)
  onChangeType?: (newType: Step["component_type"]) => void;
  inputValues: Record<string, string>;
  onInputChange: (parameterKey: string, value: string) => void;
  mediaFilesForStep?: UploadedMediaFile[]; // Media files for this specific step (outputs)
  activeMediaFileForStep?: UploadedMediaFile | null; // The active media file for this step
  onSetActiveMediaForStep?: (mediaId: string) => void; // Action to set active media for this step
  // Input media from previous steps (for processing steps to show what they'll process)
  inputMediaForStep?: UploadedMediaFile[];
  excludedInputMediaIds?: Set<string>; // Media IDs excluded from processing
  onToggleInputMediaExclusion?: (mediaId: string) => void; // Toggle exclusion of input media
  onReorderInputMedia?: (newOrderIds: string[]) => void;
  // Prompt-line selection for multi-line prompts
  excludedPromptLineIndexes?: Set<number>; // Prompt line indexes excluded from processing
  onTogglePromptLineExclusion?: (promptIndex: number) => void;
  onFilesChange: (files: File[]) => void; // For new uploads
  onFileDelete?: (fileId: string) => void; // To delete an uploaded file
  onMediaToggleSelection?: (mediaId: string) => void; // Toggle selection state for Fill outputs
  onActionClick: () => void;
  onCancelExecution?: () => void;
  onOpenEditor?: () => void;
  onManualMaskCreation?: () => void; // For manual mask creation option
  validationError?: string; 
  isEditorOpen?: boolean;
  refiningStepId?: string | null;
  allSteps?: Step[];
  isStepDisabledByUpload?: boolean;
  // Per-step action state for long-running operations
  isActionLoading?: boolean;
  actionError?: string | null;
  executionStatus?: 'running' | 'success' | 'error' | null;
  /** When true, hides the Before/After preview section (for 3-column layout) */
  hidePreview?: boolean;
  /** Effective right-side results panel column count (0-3) */
  resultsPanelColumnCount?: number;
  /** Index of the prompt line currently being hovered in results panel */
  hoveredPromptIndex?: number | null;
  /** Analysis prompts from video clone analysis step (shown for user to copy) */
  analysisPrompts?: { imagePrompts: string[]; videoPrompts: string[] };
  /** When true, renders as a compact horizontal bottom dock instead of a vertical card */
  dockMode?: boolean;
  onChatAgentSubmit?: (message: string) => void;
  onChatAgentApply?: () => void;
  onChatAgentDiscard?: () => void;
  chatAgentLoading?: boolean;
  chatAgentError?: string | null;
}

export function StepCard({
  step,
  stepNumber,
  isEditing,
  onEdit,
  onSave,
  onDelete,
  onChangeType: _onChangeType,
  onActionClick,
  onCancelExecution,
  onOpenEditor,
  onManualMaskCreation,
  onFilesChange,
  onFileDelete,
  onMediaToggleSelection,
  onSetActiveMediaForStep,
  mediaFilesForStep,
  activeMediaFileForStep,
  inputMediaForStep,
  excludedInputMediaIds,
  onToggleInputMediaExclusion,
  onReorderInputMedia,
  excludedPromptLineIndexes,
  onTogglePromptLineExclusion,
  inputValues,
  onInputChange,
  validationError,
  isEditorOpen: _isEditorOpen,
  refiningStepId: _refiningStepId,
  allSteps: _allSteps,
  isStepDisabledByUpload: _isStepDisabledByUpload,
  isActionLoading,
  actionError: _actionError,
  executionStatus,
  hidePreview = false,
  resultsPanelColumnCount = 0,
  hoveredPromptIndex,
  analysisPrompts,
  dockMode = false,
  onChatAgentSubmit,
  onChatAgentApply,
  onChatAgentDiscard,
  chatAgentLoading = false,
  chatAgentError = null,
}: StepCardProps): React.ReactElement {
  const _typeOptions = useMemo(() => (
    [
      { value: 'upload', label: 'Upload' },
      { value: 'input_text', label: 'Input' },
      { value: 'button_action', label: 'Action' },
      { value: 'display_info', label: 'Info' },
      { value: 'download', label: 'Download' },
    ]
  ), []);
  const [title, setTitle] = useState(normalizeStepTitle(step));
  const [description, setDescription] = useState(normalizeStepDescription(step));
  // const [uploadedPreviews, setUploadedPreviews] = useState<string[]>([]); // Removed, will use allUploadedMediaFiles directly
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const topControlsContainerRef = useRef<HTMLDivElement | null>(null);
  const [topControlsWidth, setTopControlsWidth] = useState(0);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [previewGroupKey, setPreviewGroupKey] = useState<string | null>(null);
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [draggingInputMediaId, setDraggingInputMediaId] = useState<string | null>(null);
  const [isVideoStyleConfirmOpen, setIsVideoStyleConfirmOpen] = useState(false);

  const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const supabaseBase = process.env.NEXT_PUBLIC_SUPABASE_URL || '';

  const resolveMediaUrl = (p?: string): string => {
    if (!p) return '';
    try {
      if (p.startsWith('http://') || p.startsWith('https://')) return p;
      if (supabaseBase && (p.startsWith('/storage/v1/') || p.startsWith('storage/v1/'))) {
        const rel = p.startsWith('/') ? p : `/${p}`;
        return `${supabaseBase.replace(/\/$/, '')}${rel}`;
      }
      if (p.startsWith('static://')) return `${apiBase}/static/${p.slice('static://'.length)}`;
      if (p.startsWith('/static/')) return `${apiBase}${p}`;
      if (p.startsWith('static/')) return `${apiBase}/static/${p.slice('static/'.length)}`;
      return p;
    } catch {
      return p;
    }
  };

  const preferredMediaSrc = (m: any): string => {
    const candidates = [m?.url, m?.serverFilePath, m?.uri].filter((v: any) => typeof v === 'string' && !!v);
    const abs = candidates.find((v: string) => v.startsWith('http://') || v.startsWith('https://'));
    if (abs) return abs;
    const storage = candidates.find((v: string) => v.startsWith('/storage/v1/') || v.startsWith('storage/v1/'));
    if (storage) return storage;
    return candidates[0] || '';
  };

  const isEditorLikeStep = useMemo(() => {
    try {
      if ((step as any)?.requires_editor_input || (step as any)?.editor_mode) return true;
      const media = (step as any)?.media;
      if (Array.isArray(media) && media.some((m: any) => m?.metadata?.editor_output === true)) return true;
      return false;
    } catch {
      return false;
    }
  }, [step]);

  const normalizedTitle = useMemo(() => normalizeStepTitle(step), [step]);
  const normalizedDescription = useMemo(() => normalizeStepDescription(step), [step]);

  const showBeforePreview = !isEditorLikeStep;

  const handleMediaLoadError = (e: React.SyntheticEvent<HTMLImageElement | HTMLVideoElement | HTMLAudioElement>) => {
    try {
      if (typeof window === 'undefined') return;
      if (!showBeforePreview) return;

      const src = String((e as any)?.currentTarget?.currentSrc || (e as any)?.currentTarget?.src || '');
      const looksSigned = src.includes('/storage/v1/') || src.includes('/object/sign/') || src.includes('token=') || src.includes('X-Amz-Algorithm=');
      if (!looksSigned) return;

      const w = window as any;
      const suppressUntil = Number(w.__midflowSuppressMediaErrorUntil || 0);
      if (suppressUntil && Date.now() < suppressUntil) return;
      if (w.__midflowMediaErrorHandled) return;
      w.__midflowMediaErrorHandled = true;
      const shouldReload = window.confirm(
        'Some media previews failed to load. This often happens if links expired after the page was open for a long time. Refresh the page to reload your workflow and media?'
      );
      if (shouldReload) {
        window.location.reload();
      } else {
        try {
          (window as any).__midflowSuppressMediaErrorUntil = Date.now() + 5 * 60 * 1000;
          (window as any).__midflowMediaErrorHandled = false;
        } catch {}
      }
    } catch {
      // no-op
    }
  };
  // Group media by generation key for Fill step comparisons
  const previewGroups = useMemo(() => {
    // Only show media that were produced by this step (metadata.step_id matches)
    const raw = (Array.isArray((step as any)?.media) && ((step as any).media as any[]).length > 0)
      ? ((step as any).media as any[])
      : (Array.isArray(mediaFilesForStep) ? mediaFilesForStep : []);
    const previewSourceRaw = raw.filter((m: any) => {
      const mdStep = (m as any)?.metadata?.step_id || (m as any)?.metadata?.target_step_id;
      return !mdStep || String(mdStep) === String(step.id);
    });
    const items = previewSourceRaw.filter((m: any) => {
      const afterSrc = preferredMediaSrc(m);
      if (afterSrc) return true;
      if (showBeforePreview && (m as any)?.before_url) return true;
      return false;
    });
    const groups: Record<string, any[]> = {};
    for (const it of items) {
      const key = String((it as any)?.gen_group ?? '0');
      if (!groups[key]) groups[key] = [];
      groups[key].push(it);
    }
    const entries = Object.entries(groups).sort((a, b) => {
      const an = Number(a[0]);
      const bn = Number(b[0]);
      if (!Number.isNaN(an) && !Number.isNaN(bn)) return bn - an;
      return String(b[0]).localeCompare(String(a[0]));
    });
    return entries;
  }, [mediaFilesForStep, step, showBeforePreview]);
  const previewMediaGroup = useMemo(() => {
    const found = previewGroups.find(([k]) => k === previewGroupKey);
    return found ? (found[1] || []) : [];
  }, [previewGroups, previewGroupKey]);

  useEffect(() => {
    setMounted(true);
  }, []);

  const handleInputMediaDragStart = (id: string) => {
    setDraggingInputMediaId(id);
  };

  const handleInputMediaDropOn = (targetId: string) => {
    if (!draggingInputMediaId || !inputMediaForStep || !onReorderInputMedia) {
      setDraggingInputMediaId(null);
      return;
    }
    if (draggingInputMediaId === targetId) {
      setDraggingInputMediaId(null);
      return;
    }
    const ids = inputMediaForStep.map(m => m.id);
    const fromIndex = ids.indexOf(draggingInputMediaId);
    const toIndex = ids.indexOf(targetId);
    if (fromIndex === -1 || toIndex === -1) {
      setDraggingInputMediaId(null);
      return;
    }
    const nextOrder = [...ids];
    const [moved] = nextOrder.splice(fromIndex, 1);
    nextOrder.splice(toIndex, 0, moved);
    onReorderInputMedia(nextOrder);
    setDraggingInputMediaId(null);
  };

  const handleInputMediaDragEnd = () => {
    setDraggingInputMediaId(null);
  };

  const requiredKeys = useMemo(
    () => new Set((Array.isArray(step.required_parameters) ? step.required_parameters : []).map(p => String((p as any)?.key || ''))),
    [step.required_parameters]
  );

  // Detect TTS steps based on required_parameters (voice_id + text)
  const isTtsStep = useMemo(() => {
    if (step.component_type !== 'button_action') return false;
    const params = Array.isArray(step.required_parameters)
      ? (step.required_parameters as any[])
      : [];
    const keys = params.map((p: any) => String((p?.key ?? '') as string));
    return keys.includes('voice_id') && keys.includes('text');
  }, [step.component_type, step.required_parameters]);

  const hasSelectedInputMedia = useMemo(() => {
    if (!Array.isArray(inputMediaForStep) || inputMediaForStep.length === 0) return false;
    const selectedCount = inputMediaForStep.filter(m => !excludedInputMediaIds?.has(m.id)).length;
    return selectedCount > 0;
  }, [inputMediaForStep, excludedInputMediaIds]);

  const promptParamKeys = useMemo(() => {
    const params = Array.isArray(step.required_parameters) ? (step.required_parameters as any[]) : [];
    const out: string[] = [];
    for (const p of params) {
      const rawKey = (p as any)?.key;
      const key = String(rawKey ?? '').trim();
      const keyLower = key.toLowerCase();
      const labelLower = String((p as any)?.label ?? '').toLowerCase();
      if (!keyLower) continue;
      if (keyLower === 'provider_id' || keyLower === 'model_id') continue;
      // Do not treat chain_prompts as a text prompt field; it's controlled by the
      // dedicated "Chain prompts" toggle UI instead.
      if (keyLower === 'chain_prompts') continue;
      if (keyLower === 'prompt' || keyLower === 'prompts') {
        out.push(key);
        continue;
      }
      if (keyLower.endsWith('_prompt') || keyLower.includes('prompt') || labelLower.includes('prompt')) {
        out.push(key);
      }
    }
    return out;
  }, [step.required_parameters]);

  const wantsProviderModel = useMemo(
    () => (requiredKeys.has('provider_id') || requiredKeys.has('model_id')),
    [requiredKeys]
  );
  const wantsPrompt = useMemo(() => promptParamKeys.length > 0, [promptParamKeys]);
  const showModelPicker = useMemo(
    () => (['button_action','input_text'].includes(step.component_type) && wantsProviderModel && !isTtsStep),
    [step.component_type, wantsProviderModel, isTtsStep]
  );

  // Track if the action button is out of viewport and the original dock bounds.
  const actionButtonRef = useRef<HTMLDivElement>(null);
  const [isButtonOutOfView, setIsButtonOutOfView] = useState(false);
  const [actionDockBounds, setActionDockBounds] = useState<{ left: number; width: number } | null>(null);

  useEffect(() => {
    if (step.component_type !== 'button_action') {
      setIsButtonOutOfView(false);
      setActionDockBounds(null);
      return;
    }

    const el = actionButtonRef.current;
    if (!el) {
      setIsButtonOutOfView(false);
      setActionDockBounds(null);
      return;
    }

    let frameId: number | null = null;

    const updateActionDockState = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) {
        setActionDockBounds({ left: rect.left, width: rect.width });
      }
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
      const isVisible = rect.bottom > 0 && rect.top < viewportHeight;
      setIsButtonOutOfView(!isVisible);
    };

    const scheduleActionDockUpdate = () => {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        updateActionDockState();
      });
    };

    updateActionDockState();
    scheduleActionDockUpdate();

    const observer = new IntersectionObserver(
      () => {
        scheduleActionDockUpdate();
      },
      { threshold: [0, 0.01, 0.1] }
    );

    observer.observe(el);

    const resizeObserver = new ResizeObserver(() => {
      scheduleActionDockUpdate();
    });
    resizeObserver.observe(el);
    if (el.parentElement) {
      resizeObserver.observe(el.parentElement);
    }

    window.addEventListener('resize', scheduleActionDockUpdate);
    window.addEventListener('scroll', scheduleActionDockUpdate, true);

    return () => {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      observer.disconnect();
      resizeObserver.disconnect();
      window.removeEventListener('resize', scheduleActionDockUpdate);
      window.removeEventListener('scroll', scheduleActionDockUpdate, true);
    };
  }, [step.id, step.component_type]);
  useEffect(() => {
    if (!showModelPicker) {
      setTopControlsWidth(0);
      return;
    }

    const el = topControlsContainerRef.current;
    if (!el) {
      return;
    }

    let frameId: number | null = null;

    const updateTopControlsWidth = () => {
      const nextWidth = el.getBoundingClientRect().width;
      if (nextWidth > 0) {
        setTopControlsWidth((prev) => (Math.abs(prev - nextWidth) < 1 ? prev : nextWidth));
      }
    };

    const scheduleTopControlsWidthUpdate = () => {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        updateTopControlsWidth();
      });
    };

    updateTopControlsWidth();
    scheduleTopControlsWidthUpdate();

    const resizeObserver = new ResizeObserver(() => {
      scheduleTopControlsWidthUpdate();
    });
    resizeObserver.observe(el);
    if (el.parentElement) {
      resizeObserver.observe(el.parentElement);
    }

    window.addEventListener('resize', scheduleTopControlsWidthUpdate);

    return () => {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      resizeObserver.disconnect();
      window.removeEventListener('resize', scheduleTopControlsWidthUpdate);
    };
  }, [showModelPicker, step.id, step.component_type]);
  const isVideoStep = (step as any)?.media_type === 'video';
  const isAudioStep = (step as any)?.media_type === 'audio';

  const isKlingCharacterReplaceStep = useMemo(() => {
    try {
      const title = String(step.title || '').toLowerCase();
      const idLower = String(step.id || '').toLowerCase();
      const descLower = String(step.description || '').toLowerCase();
      if (title.includes('character replacement') || idLower.includes('video_character_replace')) {
        return true;
      }
      if (descLower.includes('character replacement')) return true;
    } catch {
      // best-effort only
    }
    return false;
  }, [step]);

  const isAutoCaptionStep = useMemo(() => {
    try {
      const title = String(step.title || '').toLowerCase();
      const desc = String(step.description || '').toLowerCase();
      if (step.component_type !== 'button_action') return false;
      return (
        title.includes('auto caption') ||
        title.includes('auto-caption') ||
        title.includes('subtitles') ||
        title.includes('subtitle') ||
        desc.includes('auto caption') ||
        desc.includes('auto-caption') ||
        desc.includes('subtitles') ||
        desc.includes('subtitle')
      );
    } catch {
      return false;
    }
  }, [step]);

  const isAnalysisStep = useMemo(() => {
    try {
      if (step.component_type !== 'button_action') return false;
      const req = Array.isArray(step.required_parameters) ? (step.required_parameters as any[]) : [];
      const keys = new Set(req.map((p: any) => String(p?.key || '')).filter(Boolean));
      return keys.has('max_scenes') && (keys.has('brand_description') || keys.has('target_audience'));
    } catch {
      return false;
    }
  }, [step]);

  const isVideoLipsyncStep = useMemo(() => {
    try {
      const title = String(step.title || '').toLowerCase();
      const idLower = String(step.id || '').toLowerCase();
      const descLower = String(step.description || '').toLowerCase();
      if (title.includes('lip sync') || title.includes('lipsync')) return true;
      if (descLower.includes('lip sync') || descLower.includes('lipsync')) return true;
      if (idLower.includes('video_lipsync')) return true;
      const params = Array.isArray(step.required_parameters) ? (step.required_parameters as any[]) : [];
      const modelParam = params.find((p: any) => String((p?.key ?? '') as string) === 'model_id');
      const defVal = String((modelParam?.default_value ?? '') as string).toLowerCase();
      if (defVal === 'kwaivgi/kling-lip-sync' || defVal === 'sync/lipsync-2-pro' || defVal === 'veed/fabric-1.0') return true;
    } catch {
      // best-effort only
    }
    return false;
  }, [step]);

  const isVideoStyleStep = useMemo(() => {
    const title = String(step.title || '').toLowerCase();
    const desc = String(step.description || '').toLowerCase();
    const idLower = String(step.id || '').toLowerCase();
    const looksLikeStyleVideo =
      title.includes('style video') ||
      title.includes('stylize') ||
      desc.includes('style video') ||
      desc.includes('stylize') ||
      idLower.includes('video_style');
    if (!isVideoStep) return false;
    if (isKlingCharacterReplaceStep) return false;
    if (isVideoLipsyncStep) return false;
    return looksLikeStyleVideo;
  }, [step, isVideoStep, isKlingCharacterReplaceStep, isVideoLipsyncStep]);

  const isGenerateImageStep = useMemo(() => {
    try {
      const title = String(step.title || '').toLowerCase();
      const desc = String(step.description || '').toLowerCase();
      const idLower = String(step.id || '').toLowerCase();
      const looksLikeGenerate =
        title.includes('generate images') ||
        title === 'generate' ||
        desc.includes('generate images') ||
        (idLower.includes('generate') && !idLower.includes('video'));
      return step.component_type === 'button_action' && looksLikeGenerate && !isVideoStep;
    } catch {
      return false;
    }
  }, [step, isVideoStep]);

  const { providers, fetchProviders } = useInpaint(isVideoStep ? 'video' : 'image');

  const chainPromptsEnabled = useMemo(
    () => String(inputValues['chain_prompts'] || '').toLowerCase() === 'true',
    [inputValues]
  );

  const shouldRestrictChainPromptModels = useMemo(
    () => showModelPicker && isGenerateImageStep && !isVideoStep && chainPromptsEnabled,
    [showModelPicker, isGenerateImageStep, isVideoStep, chainPromptsEnabled]
  );

  const getModelDisabledReasonForCurrentContext = useCallback((model: any): string => {
    if (!shouldRestrictChainPromptModels) return '';
    const imageInput = String((model as any)?.image_input || '').toLowerCase();
    if (imageInput === 'optional') return '';
    if (imageInput === 'required') return 'requires an input image on the first prompt';
    if (imageInput === 'none') return 'does not accept chained image input';
    return 'is incompatible with chain prompts';
  }, [shouldRestrictChainPromptModels]);

  const isModelDisabledForCurrentContext = useCallback((model: any): boolean => {
    return getModelDisabledReasonForCurrentContext(model).length > 0;
  }, [getModelDisabledReasonForCurrentContext]);

  // Helper to detect whether the current step is a dedicated upscale step.
  // We rely on the step's title/description/id heuristics for now, since the
  // underlying PlanV2 tool name (image.gen.upscale) is not directly exposed
  // on the Step object in the editor. This is intentionally narrow so we
  // don't accidentally classify general generate/edit steps as upscalers.
  const isUpscaleStep = useMemo(() => {
    try {
      if (!step || step.component_type !== 'button_action') return false;
      const title = String(step.title || '').toLowerCase();
      const desc = String(step.description || '').toLowerCase();
      const idLower = String(step.id || '').toLowerCase();

      // Obvious upscale naming
      if (title.includes('upscale') || desc.includes('upscale')) return true;
      if (idLower.includes('upscale')) return true;

      // Also treat clearly labeled super-resolution/super-res steps as upscale.
      if (title.includes('super resolution') || title.includes('super-resolution') || title.includes('super res')) return true;
      if (desc.includes('super resolution') || desc.includes('super-resolution') || desc.includes('super res')) return true;
      if (idLower.includes('super_resolution') || idLower.includes('super-resolution') || idLower.includes('super_res')) return true;
    } catch {
      // best-effort only
    }
    return false;
  }, [step]);

  const selectableProviders = useMemo(() => {
    try {
      const provList = Array.isArray(providers) ? (providers as any[]) : [];
      return provList
        .filter((provider: any) => {
          if (!provider) return false;
          if (isVideoLipsyncStep) return String((provider as any).id || '') === 'replicate';
          if (isAutoCaptionStep) return String((provider as any).id || '') === 'replicate';
          if (isUpscaleStep) return String((provider as any).id || '') === 'replicate';
          return true;
        })
        .map((provider: any) => {
          const allModels = Array.isArray((provider as any).models) ? ((provider as any).models as any[]) : [];
          let models: any[] = allModels;

          if (isKlingCharacterReplaceStep) {
            models = allModels.filter((m: any) => m && m.id === 'kwaivgi/kling-v2.6-motion-control');
          } else if (isVideoLipsyncStep && provider && (provider as any).id === 'replicate') {
            models = allModels.filter((m: any) => m && ['sync/lipsync-2-pro', 'veed/fabric-1.0'].includes(String(m.id || '')));
          } else if (isAutoCaptionStep && provider && (provider as any).id === 'replicate') {
            models = allModels.filter((m: any) => m && String(m.id || '').includes('tiktok-short-captions'));
          } else {
            models = allModels.filter((m: any) => {
              if (!m) return false;
              const modes = Array.isArray((m as any).modes) ? (m as any).modes : [];
              if (!modes.length) return !isUpscaleStep;

              const normalized = modes.map((modeRaw: any) => String(modeRaw || '').toLowerCase()).filter(Boolean);
              const allUpscaleLike = normalized.length > 0 && normalized.every((mode: string) => (
                mode === 'upscale' ||
                mode === 'super_res' ||
                mode === 'super-resolution' ||
                mode.includes('upscale')
              ));

              if (isUpscaleStep) return allUpscaleLike;
              return !allUpscaleLike;
            });
          }

          return {
            ...provider,
            models,
          };
        })
        .filter((provider: any) => Array.isArray((provider as any).models) && (provider as any).models.length > 0);
    } catch {
      return [] as any[];
    }
  }, [providers, isUpscaleStep, isKlingCharacterReplaceStep, isVideoLipsyncStep, isAutoCaptionStep]);

  const selectedProviderForModelPicker = useMemo(() => {
    const pid = inputValues['provider_id'] || '';
    const provList = Array.isArray(selectableProviders) ? (selectableProviders as any[]) : [];
    return provList.find((x: any) => x && x.id === pid) || provList[0] || null;
  }, [selectableProviders, inputValues]);

  const selectedProviderModels = useMemo(() => {
    if (!selectedProviderForModelPicker || !Array.isArray((selectedProviderForModelPicker as any).models)) {
      return [] as any[];
    }
    return ((selectedProviderForModelPicker as any).models || []) as any[];
  }, [selectedProviderForModelPicker]);

  const effectiveVideoStyleInputCount = (() => {
    if (!isVideoStyleStep) return 0;
    const mediaForStep = Array.isArray(inputMediaForStep) ? inputMediaForStep : [];
    if (!mediaForStep.length) return 0;
    if (!excludedInputMediaIds || !(excludedInputMediaIds instanceof Set)) {
      return mediaForStep.length;
    }
    try {
      return mediaForStep.filter((m: any) => m && m.id && !excludedInputMediaIds.has(m.id)).length;
    } catch {
      return mediaForStep.length;
    }
  })();

  const videoStyleClientPlan = (() => {
    if (!isVideoStyleStep) return null;

    try {
      const providerId = inputValues['provider_id'];
      const modelId = inputValues['model_id'];
      const allProviders = Array.isArray(providers) ? (providers as any[]) : [];
      const provider = allProviders.find((x: any) => x && x.id === providerId) || allProviders[0];
      const models = provider && Array.isArray((provider as any).models) ? (provider as any).models : [];
      const modelMeta = models.find((m: any) => m && m.id === modelId);
      let styleType: string | null = null;
      let typeAMultiImageMode: TypeAMultiImageMode | null = null;
      if (modelMeta && typeof (modelMeta as any).video_style_type === 'string') {
        styleType = String((modelMeta as any).video_style_type);
      }
      if (modelMeta && typeof (modelMeta as any).type_a_multi_image_mode === 'string') {
        typeAMultiImageMode = normalizeTypeAMultiImageMode(
          modelId,
          String((modelMeta as any).type_a_multi_image_mode),
        );
      }
      if (!styleType) return null;

      const imageCount = effectiveVideoStyleInputCount;

      let promptCount = 0;
      let rawValue = '';
      const primaryPromptKey = promptParamKeys[0];
      if (primaryPromptKey) {
        rawValue = inputValues[primaryPromptKey] || '';
      }
      const lines = rawValue ? rawValue.split('\n') : [''];

      // Treat deselected prompt lines the same as deleted ones when
      // computing the effective prompt count for the plan.
      const nonEmptyLines = lines
        .map((l, idx) => ({
          idx,
          text: l.replace(new RegExp(SOFT_PROMPT_NEWLINE, 'g'), '').trim(),
        }))
        .filter(({ text }) => text.length > 0);

      const effectivePromptLines = nonEmptyLines.filter(({ idx }) => {
        return !(excludedPromptLineIndexes && excludedPromptLineIndexes.has(idx));
      });

      promptCount = effectivePromptLines.length;

      const chainEnabled = inputValues['chain_prompts'] === 'true';
      const plan = planVideoStyleExecutionClient(styleType, imageCount, promptCount, chainEnabled, typeAMultiImageMode);
      const extended = {
        ...plan,
        imageCount,
        promptCount,
        chainPrompts: chainEnabled,
      };
      return extended;
    } catch {
      return null;
    }
  })();

  const getModelModeTags = useCallback((model: any, provider: any): string[] => {
    const modes: string[] = Array.isArray(model?.modes) ? model.modes : [];
    const tagsSet = new Set<string>();

    modes.forEach((modeRaw: any) => {
      const mode = String(modeRaw || '').toLowerCase();
      if (!mode) return;
      if (
        mode.includes('text_to_image') ||
        mode.includes('txt2img') ||
        mode.includes('text2image')
      ) {
        tagsSet.add('T2I');
      }
      if (
        mode.includes('inpaint') ||
        mode.includes('image_to_image') ||
        mode.includes('i2i')
      ) {
        tagsSet.add('I2I');
      }
      if (
        mode.includes('text_to_video') ||
        mode.includes('txt2vid') ||
        mode.includes('txt2video')
      ) {
        tagsSet.add('T2V');
      }
      if (
        mode.includes('image_to_video') ||
        mode.includes('img2vid') ||
        mode.includes('i2v')
      ) {
        tagsSet.add('I2V');
      }
    });

    const imageInput = model?.image_input;
    if (imageInput && imageInput !== 'none') {
      tagsSet.add(isVideoStep ? 'I2V' : 'I2I');
    }

    const caps: string[] = Array.isArray(provider?.capabilities)
      ? provider.capabilities
      : [];
    if (caps.some((capability) => String(capability).toLowerCase().includes('audio'))) {
      tagsSet.add('audio');
    }

    return Array.from(tagsSet);
  }, [isVideoStep]);

  const formatCreditsLabel = useCallback((creditsRaw: any): string => {
    const creditsNumber = Number(creditsRaw);
    const credits = Number.isFinite(creditsNumber) && creditsNumber > 0
      ? Math.trunc(creditsNumber)
      : 2;
    return isVideoStep ? `${credits} credits / second` : `${credits} credits`;
  }, [isVideoStep]);

  const modelSupportsReferenceImages = useCallback((model: any): boolean => {
    if (!isVideoStep) return false;
    const styleType = String((model as any)?.video_style_type || '').toUpperCase();
    if (styleType !== 'A') return false;
    const rawMode = typeof (model as any)?.type_a_multi_image_mode === 'string'
      ? String((model as any).type_a_multi_image_mode)
      : '';
    const normalizedMode = normalizeTypeAMultiImageMode(String((model as any)?.id || ''), rawMode);
    return normalizedMode === 'reference_images_only' || normalizedMode === 'first_last_and_reference_images';
  }, [isVideoStep]);

  const getModelOptionDescription = useCallback((model: any, provider: any): string => {
    const tags = getModelModeTags(model, provider);
    const tagsStr = tags.length ? `[${tags.join(', ')}]` : '';
    const referenceImagesLabel = modelSupportsReferenceImages(model) ? '[reference images]' : '';
    const costLabel = formatCreditsLabel(model?.credits_per_generation);
    const disabledReason = isModelDisabledForCurrentContext(model)
      ? getModelDisabledReasonForCurrentContext(model)
      : '';
    const base = [tagsStr, referenceImagesLabel, costLabel].filter(Boolean).join(' ');
    return disabledReason ? `${base} · ${disabledReason}` : base;
  }, [formatCreditsLabel, getModelDisabledReasonForCurrentContext, getModelModeTags, isModelDisabledForCurrentContext, modelSupportsReferenceImages]);

  const getProviderOptionDescription = useCallback((provider: any): string => {
    const models = Array.isArray(provider?.models) ? provider.models : [];
    const aggregatedTags = new Set<string>();
    models.forEach((model: any) => {
      getModelModeTags(model, provider).forEach((tag) => aggregatedTags.add(tag));
    });
    const tags = Array.from(aggregatedTags).filter((tag) => tag !== 'audio');
    const tagsStr = tags.length ? `[${tags.join(', ')}]` : '';
    const modelCount = models.length;
    const countLabel = `${modelCount} model${modelCount === 1 ? '' : 's'}`;
    return [tagsStr, countLabel].filter(Boolean).join(' ');
  }, [getModelModeTags]);

  const getLipsyncModelInputHint = useCallback((model: any): string => {
    const modelId = String(model?.id || '').trim().toLowerCase();
    if (modelId === 'veed/fabric-1.0') return '[image, audio]';
    if (modelId === 'sync/lipsync-2-pro') return '[video, audio]';
    return '';
  }, []);

  const formatModelLabel = (model: any): string => {
    if (!model) return '';
    const modelId = String(model?.id || '').trim().toLowerCase();
    if (modelId === 'veed/fabric-1.0') return 'Fabric 1.0 (VEED)';
    if (modelId === 'sync/lipsync-2-pro') return 'Lipsync 2 Pro';
    return String(model.name || model.id || '').trim() || 'Model';
  };

  const groupModelsForDropdown = (models: any[]): { key: string; label: string; items: any[] }[] => {
    const all = Array.isArray(models) ? models : [];

    // Video: group by video_style_type A/B/C.
    if (isVideoStep) {
      const groups: { key: string; label: string; items: any[] }[] = [
        { key: 'A', label: 'Type A [first frame, last frame]', items: [] },
        { key: 'B', label: 'Type B [first frame]', items: [] },
        { key: 'C', label: 'Type C', items: [] },
        { key: 'other', label: 'Other', items: [] },
      ];
      for (const m of all) {
        const t = typeof (m as any)?.video_style_type === 'string' ? String((m as any).video_style_type).toUpperCase() : '';
        const g = groups.find((x) => x.key === t) || groups[3];
        g.items.push(m);
      }
      return groups.filter((g) => g.items.length > 0);
    }

    // Image: group by primary mode.
    const groups: { key: string; label: string; items: any[] }[] = [
      { key: 't2i', label: 'Generate', items: [] },
      { key: 'edit', label: 'Edit / Inpaint', items: [] },
      { key: 'upscale', label: 'Upscale', items: [] },
      { key: 'other', label: 'Other', items: [] },
    ];

    const isUpscaleLike = (mode: string) => {
      const m = String(mode || '').toLowerCase();
      return m === 'upscale' || m === 'super_res' || m === 'super-resolution' || m.includes('upscale');
    };

    for (const m of all) {
      const modes: string[] = Array.isArray((m as any)?.modes) ? (m as any).modes.map((x: any) => String(x || '').toLowerCase()) : [];
      const hasT2I = modes.some((x) => x === 'text_to_image' || x === 'txt2img' || x === 'text2image');
      const hasEdit = modes.some((x) => x === 'edit' || x === 'inpaint' || x === 'image_to_image' || x === 'i2i');
      const hasUpscale = modes.some((x) => isUpscaleLike(x));

      if (hasT2I) groups[0].items.push(m);
      else if (hasEdit) groups[1].items.push(m);
      else if (hasUpscale) groups[2].items.push(m);
      else groups[3].items.push(m);
    }

    return groups.filter((g) => g.items.length > 0);
  };

  const buildModelDropdownGroups = (models: any[], provider: any): RichSelectGroup[] => {
    const groups = groupModelsForDropdown(models);
    return groups.map((group) => ({
      key: `group-${group.key}`,
      label: group.label,
      items: group.items.map((model: any) => ({
        value: String(model?.id || ''),
        label: formatModelLabel(model),
        description: getLipsyncModelInputHint(model) || getModelOptionDescription(model, provider),
        disabled: isModelDisabledForCurrentContext(model),
      })),
    }));
  };
  const providerDropdownOptions = useMemo(() => {
    return (selectableProviders || []).map((provider: any) => ({
      value: String(provider?.id || ''),
      label: String(provider?.name || provider?.id || 'Provider'),
      description: getProviderOptionDescription(provider),
    }));
  }, [getProviderOptionDescription, selectableProviders]);
  const modelDropdownGroups = useMemo(() => {
    return buildModelDropdownGroups(selectedProviderModels, selectedProviderForModelPicker);
  }, [selectedProviderForModelPicker, selectedProviderModels, getModelOptionDescription, isModelDisabledForCurrentContext]);
  const advancedParams = useMemo(() => {
    try {
      if (!showModelPicker) return [] as any[];
      const mid = inputValues['model_id'] || '';
      if (!selectedProviderForModelPicker || selectedProviderModels.length === 0) return [] as any[];
      const m = selectedProviderModels.find((mm: any) => mm && mm.id === mid) || null;
      const adv = m && Array.isArray((m as any).advanced_params) ? (m as any).advanced_params : [];
      return adv as any[];
    } catch {
      return [] as any[];
    }
  }, [selectedProviderForModelPicker, selectedProviderModels, inputValues, showModelPicker]);
  const durationParamKeys = useMemo(() => new Set(['duration', 'seconds', 'duration_seconds', 'video_length']), []);
  const resolutionParamKeys = useMemo(() => new Set(['resolution', 'quality', 'size', 'image_size']), []);
  const outputQualityParamKeys = useMemo(() => new Set(['output_quality']), []);
  const videoDockAdvancedParamKeys = useMemo(() => new Set(['generate_audio', 'audio', 'sound', 'keep_original_sound']), []);
  const aspectRatioParam = useMemo(() => {
    return advancedParams.find((param: any) => {
      const key = String(param?.key || '').trim();
      return key === 'aspect_ratio' && Array.isArray(param?.enum) && (param.enum as any[]).length > 0;
    }) || null;
  }, [advancedParams]);
  const durationParam = useMemo(() => {
    return advancedParams.find((param: any) => {
      const key = String(param?.key || '').trim();
      return isVideoStep && durationParamKeys.has(key) && Array.isArray(param?.enum) && (param.enum as any[]).length > 0;
    }) || null;
  }, [advancedParams, durationParamKeys, isVideoStep]);
  const resolutionParam = useMemo(() => {
    return advancedParams.find((param: any) => {
      const key = String(param?.key || '').trim();
      const type = String(param?.type || '').toLowerCase();
      const hasEnum = Array.isArray(param?.enum) && (param.enum as any[]).length > 0;
      return resolutionParamKeys.has(key) && (hasEnum || type === 'string');
    }) || null;
  }, [advancedParams, resolutionParamKeys]);
  const outputQualityParam = useMemo(() => {
    return advancedParams.find((param: any) => {
      const key = String(param?.key || '').trim();
      const type = String(param?.type || '').toLowerCase();
      return outputQualityParamKeys.has(key) && (type === 'integer' || type === 'number' || type === 'string');
    }) || null;
  }, [advancedParams, outputQualityParamKeys]);
  const resolveInlineParamValue = useCallback((param: any, rawValue: any, options: string[] = []): string => {
    const normalize = (value: any): string => {
      if (value === undefined || value === null) return '';
      return String(value).trim();
    };

    const currentValue = normalize(rawValue);
    const currentLower = currentValue.toLowerCase();
    if (options.length > 0) {
      if (currentValue && currentLower !== 'default' && options.includes(currentValue)) return currentValue;
      const defaultValue = normalize(param?.default);
      const defaultLower = defaultValue.toLowerCase();
      if (defaultValue && defaultLower !== 'default' && options.includes(defaultValue)) return defaultValue;
      return options[0] || '';
    }

    if (currentValue && currentLower !== 'default') return currentValue;

    const defaultValue = normalize(param?.default);
    const defaultLower = defaultValue.toLowerCase();
    if (defaultValue && defaultLower !== 'default') return defaultValue;

    if ((String(param?.type || '').toLowerCase() === 'integer' || String(param?.type || '').toLowerCase() === 'number') && typeof param?.minimum === 'number') {
      return String(param.minimum);
    }

    return '';
  }, []);
  const inlineAdvancedParams = useMemo(() => {
    return advancedParams.filter((param: any) => {
      const key = String(param?.key || '').trim();
      if (aspectRatioParam && key === 'aspect_ratio') return false;
      if (durationParam && durationParamKeys.has(key)) return false;
      if (resolutionParam && resolutionParamKeys.has(key)) return false;
      if (outputQualityParam && outputQualityParamKeys.has(key)) return false;
      if (isVideoStep && videoDockAdvancedParamKeys.has(key)) return false;
      return true;
    });
  }, [advancedParams, aspectRatioParam, durationParam, durationParamKeys, isVideoStep, outputQualityParam, outputQualityParamKeys, resolutionParam, resolutionParamKeys, videoDockAdvancedParamKeys]);
  const aspectRatioOptions = useMemo(() => {
    if (!aspectRatioParam || !Array.isArray((aspectRatioParam as any).enum)) return [] as string[];
    return ((aspectRatioParam as any).enum as any[])
      .map((opt: any) => (typeof opt === 'string' || typeof opt === 'number' ? String(opt) : ''))
      .filter(Boolean);
  }, [aspectRatioParam]);
  const durationOptions = useMemo(() => {
    if (!durationParam || !Array.isArray((durationParam as any).enum)) return [] as string[];
    return ((durationParam as any).enum as any[])
      .map((opt: any) => (typeof opt === 'string' || typeof opt === 'number' ? String(opt) : ''))
      .filter(Boolean);
  }, [durationParam]);
  const resolutionOptions = useMemo(() => {
    if (!resolutionParam || !Array.isArray((resolutionParam as any).enum)) return [] as string[];
    return ((resolutionParam as any).enum as any[])
      .map((opt: any) => (typeof opt === 'string' || typeof opt === 'number' ? String(opt) : ''))
      .filter(Boolean);
  }, [resolutionParam]);
  const outputQualityOptions = useMemo(() => {
    if (!outputQualityParam || !Array.isArray((outputQualityParam as any).enum)) return [] as string[];
    return ((outputQualityParam as any).enum as any[])
      .map((opt: any) => (typeof opt === 'string' || typeof opt === 'number' ? String(opt) : ''))
      .filter(Boolean);
  }, [outputQualityParam]);
  const selectedAspectRatioValue = useMemo(() => {
    if (aspectRatioOptions.length === 0) return '';
    const rawValue = inputValues['aspect_ratio'];
    const currentValue = rawValue === undefined || rawValue === null ? '' : String(rawValue);
    if (currentValue && aspectRatioOptions.includes(currentValue)) return currentValue;
    return aspectRatioOptions[0];
  }, [aspectRatioOptions, inputValues]);
  const selectedDurationValue = useMemo(() => {
    if (!durationParam || durationOptions.length === 0) return '';
    const durationKey = String((durationParam as any)?.key || '').trim();
    const rawValue = durationKey ? inputValues[durationKey] : '';
    const currentValue = rawValue === undefined || rawValue === null ? '' : String(rawValue);
    if (currentValue && durationOptions.includes(currentValue)) return currentValue;
    const paramDefault = (durationParam as any)?.default;
    const defaultValue = paramDefault === undefined || paramDefault === null ? '' : String(paramDefault);
    if (defaultValue && durationOptions.includes(defaultValue)) return defaultValue;
    return durationOptions[0];
  }, [durationParam, durationOptions, inputValues]);
  const selectedResolutionValue = useMemo(() => {
    if (!resolutionParam) return '';
    const resolutionKey = String((resolutionParam as any)?.key || '').trim();
    return resolveInlineParamValue(resolutionParam, resolutionKey ? inputValues[resolutionKey] : '', resolutionOptions);
  }, [inputValues, resolutionOptions, resolutionParam, resolveInlineParamValue]);
  const selectedOutputQualityValue = useMemo(() => {
    if (!outputQualityParam) return '';
    const outputQualityKey = String((outputQualityParam as any)?.key || '').trim();
    return resolveInlineParamValue(outputQualityParam, outputQualityKey ? inputValues[outputQualityKey] : '', outputQualityOptions);
  }, [inputValues, outputQualityOptions, outputQualityParam, resolveInlineParamValue]);
  const resolutionControlTitle = useMemo(() => {
    const key = String((resolutionParam as any)?.key || '').trim();
    if (key === 'quality') return 'Quality';
    if (key === 'size') return 'Size';
    if (key === 'image_size') return 'Image size';
    return 'Resolution';
  }, [resolutionParam]);
  const resolutionControlWidth = useMemo(() => {
    const key = String((resolutionParam as any)?.key || '').trim();
    return key === 'size' ? '7.25rem' : '6rem';
  }, [resolutionParam]);
  const outputQualityControlWidth = useMemo(() => {
    return '5.5rem';
  }, []);
  const shouldShowAdvancedButton = useMemo(() => {
    return (isVideoLipsyncStep || !isVideoStep) && Array.isArray(inlineAdvancedParams) && inlineAdvancedParams.length > 0;
  }, [inlineAdvancedParams, isVideoLipsyncStep, isVideoStep]);
  const estimatedInlineTopControlsWidth = useMemo(() => {
    let width = 150 + 280;
    let extraControlCount = 0;

    if (aspectRatioOptions.length > 0) {
      width += 88;
      extraControlCount += 1;
    }
    if (durationParam && durationOptions.length > 0) {
      width += 80;
      extraControlCount += 1;
    }
    if (resolutionParam && (resolutionOptions.length > 0 || selectedResolutionValue)) {
      width += resolutionControlWidth === '7.25rem' ? 116 : 96;
      extraControlCount += 1;
    }
    if (outputQualityParam && selectedOutputQualityValue) {
      width += 88;
      extraControlCount += 1;
    }
    if (shouldShowAdvancedButton) {
      width += 44;
      extraControlCount += 1;
    }

    width += Math.max(2, extraControlCount + 1) * 8;

    return width + 24;
  }, [
    aspectRatioOptions,
    durationOptions,
    durationParam,
    outputQualityParam,
    resolutionOptions,
    resolutionParam,
    resolutionControlWidth,
    selectedOutputQualityValue,
    selectedResolutionValue,
    shouldShowAdvancedButton,
  ]);
  const shouldSplitTopControlRows = hidePreview && (
    resultsPanelColumnCount >= 2 ||
    (topControlsWidth > 0 && topControlsWidth < estimatedInlineTopControlsWidth)
  );
  const stepUploadedMediaFiles = useWorkflowStore(s => s.stepUploadedMediaFiles);
  const storeSteps = useWorkflowStore(s => s.steps);
  const setGraphDirty = useWorkflowStore(s => s.setGraphDirty);

  // Voice asset state for TTS steps
  const [voiceAssets, setVoiceAssets] = useState<ElevenVoice[]>([]);
  const [isLoadingVoices, setIsLoadingVoices] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const ttsSupportsVoiceChange = getTtsProviderCapabilities().supportsVoiceChange;
  const ttsModelId = String(inputValues['model_id'] || '');
  const ttsVoiceCatalogKind = getTtsVoiceCatalogKind(ttsModelId);

  const ensureV3VoicesPresent = (voices: ElevenVoice[]): ElevenVoice[] => {
    try {
      const existingIds = new Set((voices || []).map(v => v.voice_id));
      const curated: ElevenVoice[] = [];
      for (const [voiceId, meta] of Object.entries(ELEVEN_V3_VOICE_META)) {
        if (!existingIds.has(voiceId)) {
          curated.push({
            id: voiceId,
            voice_id: voiceId,
            name: meta.label || voiceId,
            category: 'eleven_v3',
            description: null,
            labels: null,
            preview_url: null,
          });
        }
      }
      if (curated.length === 0) return voices || [];
      return [...curated, ...(voices || [])];
    } catch {
      return voices || [];
    }
  };

  const v3Voices = useMemo(
    () => (voiceAssets || []).filter((v) => v && ELEVEN_V3_VOICE_IDS.has(v.voice_id)),
    [voiceAssets],
  );
  const nonV3Voices = useMemo(
    () => (voiceAssets || []).filter((v) => !ELEVEN_V3_VOICE_IDS.has(v.voice_id)),
    [voiceAssets],
  );
  const renderVoiceOptionLabel = (v: ElevenVoice): string => {
    const meta = ELEVEN_V3_VOICE_META[v.voice_id];
    if (meta && meta.label) return meta.label;
    return v.name || v.voice_id;
  };
  const voiceDropdownGroups = useMemo(() => {
    if (ttsVoiceCatalogKind !== 'eleven_v3') {
      if ((voiceAssets || []).length === 0) return [];
      return [{
        key: 'voices',
        label: 'Voices',
        items: (voiceAssets || []).map((voice) => ({
          value: String(voice.voice_id || ''),
          label: renderVoiceOptionLabel(voice),
        })),
      }];
    }
    const groups: RichSelectGroup[] = [];
    if (v3Voices.length > 0) {
      groups.push({
        key: 'v3',
        label: 'Eleven v3',
        items: v3Voices.map((voice) => ({
          value: String(voice.voice_id || ''),
          label: renderVoiceOptionLabel(voice),
        })),
      });
    }
    if (nonV3Voices.length > 0) {
      groups.push({
        key: 'other',
        label: 'Other voices',
        items: nonV3Voices.map((voice) => ({
          value: String(voice.voice_id || ''),
          label: renderVoiceOptionLabel(voice),
        })),
      });
    }
    return groups;
  }, [nonV3Voices, ttsVoiceCatalogKind, v3Voices, voiceAssets]);

  const aspectRatioDropdownOptions = useMemo(() => {
    return aspectRatioOptions.map((option) => ({
      value: option,
      label: option,
    }));
  }, [aspectRatioOptions]);
  const durationDropdownOptions = useMemo(() => {
    return durationOptions.map((option) => ({
      value: option,
      label: `${option}s`,
    }));
  }, [durationOptions]);
  const resolutionDropdownOptions = useMemo(() => {
    return resolutionOptions.map((option) => ({
      value: option,
      label: option
        .split(/[_-]/)
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' '),
    }));
  }, [resolutionOptions]);
  const outputQualityDropdownOptions = useMemo(() => {
    return outputQualityOptions.map((option) => ({
      value: option,
      label: option
        .split(/[_-]/)
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' '),
    }));
  }, [outputQualityOptions]);

  useEffect(() => {
    if (!isTtsStep) return;
    let cancelled = false;
    const loadVoices = async () => {
      setIsLoadingVoices(true);
      setVoiceError(null);
      try {
        const voices = await listTtsVoices(ttsModelId);
        if (!cancelled) {
          const enriched = ttsVoiceCatalogKind === 'eleven_v3' ? ensureV3VoicesPresent(voices || []) : (voices || []);
          setVoiceAssets(enriched);
        }
      } catch (e: any) {
        if (!cancelled) {
          setVoiceError(e?.message || 'Failed to load voices');
        }
      } finally {
        if (!cancelled) {
          setIsLoadingVoices(false);
        }
      }
    };
    loadVoices();
    return () => {
      cancelled = true;
    };
  }, [isTtsStep, ttsModelId, ttsVoiceCatalogKind]);

  // Keep helper for upstream features; avoid title/ID heuristics
  const _getAllowedMediaIdsForStep = useMemo(() => {
    return (sId: string): Set<string> => {
      try {
        const direct = (stepUploadedMediaFiles || {})[sId] || {};
        const ids = Object.keys(direct || {});
        if (ids.length > 0) return new Set(ids);
        const list = Array.isArray(_allSteps) && _allSteps.length > 0 ? _allSteps : storeSteps;
        const idx = list.findIndex((s: any) => s.id === sId);
        if (idx > 0) {
          for (let i = idx - 1; i >= 0; i--) {
            const prev = list[i] as any;
            if (prev.component_type === 'upload') {
              const m = (stepUploadedMediaFiles || {})[prev.id] || {};
              const mids = Object.keys(m || {});
              if (mids.length > 0) return new Set(mids);
            }
          }
        }
      } catch {}
      return new Set<string>();
    };
  }, [_allSteps, storeSteps, stepUploadedMediaFiles]);
  useEffect(() => {
    if (showModelPicker) {
      fetchProviders().catch(() => {});
    }
  }, [showModelPicker, fetchProviders]);
  useEffect(() => {
    if (!showModelPicker) return;
    if (!Array.isArray(selectableProviders) || selectableProviders.length === 0) return;
    const currentProviderId = String(inputValues['provider_id'] || '');
    const currentModelId = String(inputValues['model_id'] || '');
    const providerEntries = selectableProviders.map((provider: any) => {
      const models = Array.isArray((provider as any)?.models) ? ((provider as any).models as any[]) : [];
      const compatibleModels = models.filter((model: any) => !isModelDisabledForCurrentContext(model));
      return { provider, models, compatibleModels };
    });
    const firstCompatibleEntry = providerEntries.find((entry: any) => entry.compatibleModels.length > 0) || null;
    const currentEntry = providerEntries.find((candidate: any) => String((candidate.provider as any)?.id || '') === currentProviderId) || null;
    const entry = currentEntry || firstCompatibleEntry || providerEntries[0] || null;
    if (!entry) return;
    const providerId = String((entry.provider as any).id || '');
    const models = entry.models;
    const compatibleModels = entry.compatibleModels;
    const firstModel = shouldRestrictChainPromptModels
      ? (compatibleModels[0] || null)
      : (compatibleModels[0] || models[0] || null);
    const nextModelId = firstModel ? String((firstModel as any).id || '') : '';

    if (!currentProviderId) {
      if (currentProviderId !== providerId) {
        onInputChange('provider_id', providerId);
      }
      if (currentModelId !== nextModelId) {
        onInputChange('model_id', nextModelId);
      }
      return;
    }

    if (!currentEntry) {
      if (currentProviderId !== providerId) {
        onInputChange('provider_id', providerId);
      }
      if (currentModelId !== nextModelId) {
        onInputChange('model_id', nextModelId);
      }
      return;
    }

    if (models.length === 0) return;
    const currentModel = models.find((model: any) => model && model.id === currentModelId) || null;
    const modelAllowed = currentModel ? !isModelDisabledForCurrentContext(currentModel) : false;
    if (!currentModelId || !currentModel || !modelAllowed) {
      if (currentModelId !== nextModelId) {
        onInputChange('model_id', nextModelId);
      }
    }
  }, [selectableProviders, showModelPicker, inputValues, onInputChange, shouldRestrictChainPromptModels, isModelDisabledForCurrentContext]);
  useEffect(() => {
    if (!showModelPicker) return;
    const currentValue = inputValues['aspect_ratio'] === undefined || inputValues['aspect_ratio'] === null
      ? ''
      : String(inputValues['aspect_ratio']);

    if (aspectRatioOptions.length === 0) {
      if (currentValue) onInputChange('aspect_ratio', '');
      return;
    }

    const nextValue = aspectRatioOptions.includes(currentValue) ? currentValue : aspectRatioOptions[0];
    if (currentValue !== nextValue) {
      onInputChange('aspect_ratio', nextValue);
    }
  }, [aspectRatioOptions, showModelPicker, inputValues, onInputChange]);
  useEffect(() => {
    if (!showModelPicker || !durationParam) return;
    const durationKey = String((durationParam as any)?.key || '').trim();
    if (!durationKey) return;
    const currentValue = inputValues[durationKey] === undefined || inputValues[durationKey] === null
      ? ''
      : String(inputValues[durationKey]);

    if (durationOptions.length === 0) {
      if (currentValue) onInputChange(durationKey, '');
      return;
    }

    const paramDefault = (durationParam as any)?.default;
    const defaultValue = paramDefault === undefined || paramDefault === null ? '' : String(paramDefault);
    const fallbackValue = defaultValue && durationOptions.includes(defaultValue) ? defaultValue : durationOptions[0];
    const nextValue = durationOptions.includes(currentValue) ? currentValue : fallbackValue;
    if (currentValue !== nextValue) {
      onInputChange(durationKey, nextValue);
    }
  }, [durationOptions, durationParam, showModelPicker, inputValues, onInputChange]);
  useEffect(() => {
    if (!showModelPicker || !resolutionParam) return;
    const resolutionKey = String((resolutionParam as any)?.key || '').trim();
    if (!resolutionKey) return;
    const currentValue = inputValues[resolutionKey] === undefined || inputValues[resolutionKey] === null
      ? ''
      : String(inputValues[resolutionKey]);

    const nextValue = selectedResolutionValue;
    if (currentValue !== nextValue) {
      onInputChange(resolutionKey, nextValue);
    }
  }, [inputValues, onInputChange, resolutionParam, selectedResolutionValue, showModelPicker]);
  useEffect(() => {
    if (!showModelPicker || !outputQualityParam) return;
    const outputQualityKey = String((outputQualityParam as any)?.key || '').trim();
    if (!outputQualityKey) return;
    const currentValue = inputValues[outputQualityKey] === undefined || inputValues[outputQualityKey] === null
      ? ''
      : String(inputValues[outputQualityKey]);

    const nextValue = selectedOutputQualityValue;
    if (nextValue && currentValue !== nextValue) {
      onInputChange(outputQualityKey, nextValue);
    }
  }, [inputValues, onInputChange, outputQualityParam, selectedOutputQualityValue, showModelPicker]);
  useEffect(() => {
    if (!showModelPicker || !isVideoStep || !Array.isArray(advancedParams) || advancedParams.length === 0) return;
    for (const param of advancedParams) {
      const key = String((param as any)?.key || '').trim();
      const type = String((param as any)?.type || '').toLowerCase();
      if (!videoDockAdvancedParamKeys.has(key) || type !== 'boolean') continue;

      const currentValue = inputValues[key];
      const hasCurrentValue = !(currentValue === undefined || currentValue === null || String(currentValue).trim() === '');
      if (hasCurrentValue) continue;

      const defaultValue = (param as any)?.default;
      if (typeof defaultValue === 'boolean') {
        onInputChange(key, defaultValue ? 'true' : 'false');
        continue;
      }

      if (typeof defaultValue === 'string') {
        const normalizedDefault = defaultValue.trim().toLowerCase();
        if (normalizedDefault === 'true' || normalizedDefault === 'false') {
          onInputChange(key, normalizedDefault);
        }
      }
    }
  }, [advancedParams, inputValues, isVideoStep, onInputChange, showModelPicker, videoDockAdvancedParamKeys]);

  const isStepDisabled = useMemo(() => {
    // Short-circuit: for now, do not disable any steps based on editor, upload, or refinement state.
    return false;

    // if (isEditorOpen || isStepDisabledByUpload) return true;
    // if (refiningStepId && allSteps && allSteps.length > 0) {
    //   const refiningStepIndex = allSteps.findIndex(s => s.id === refiningStepId);
    //   const currentStepIndex = allSteps.findIndex(s => s.id === step.id);
    //   if (refiningStepIndex !== -1 && currentStepIndex !== -1 && currentStepIndex > refiningStepIndex) {
    //     return true;
    //   }
    // }
    return false;
  }, []);

  // Log received step prop
  // console.log(`StepCard [${step.id} - ${step.title}]: Received step props:`, JSON.stringify(step, null, 2));
  const requiresEditor = isEditorLikeStep;
  const editorPrompt = step.editor_prompt;
  const editorCtaLabel = getEditorCtaLabel(step);
  // Heuristic: identify 'Generate Selections' type steps even if the planner didn't set supports_manual_mask_creation
  const isGenerateSelectionsHeuristic = false;
  if (step.component_type === 'button_action') {
    
  }

  useEffect(() => {
    setTitle(normalizedTitle);
    setDescription(normalizedDescription);
    // Logic for uploadedPreviews removed as we now use allUploadedMediaFiles directly for previews
  }, [step, isEditing, normalizedDescription, normalizedTitle]);

  useEffect(() => {
    if (!isPreviewOpen) return;
    const onKey = (e: any) => {
      const len = previewMediaGroup.length;
      if (len === 0) return;
      if (e.key === 'ArrowRight') {
        setPreviewIndex((i) => (i + 1) % len);
      } else if (e.key === 'ArrowLeft') {
        setPreviewIndex((i) => (i - 1 + len) % len);
      } else if (e.key === 'Escape') {
        setIsPreviewOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isPreviewOpen, previewMediaGroup.length]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      let filesArray = Array.from(e.target.files);
      if (step.max_files && filesArray.length > step.max_files) {
        // Optionally, alert the user or handle the error more gracefully
        alert(`You can only upload a maximum of ${step.max_files} file(s).`);
        filesArray = filesArray.slice(0, step.max_files);
      }
      onFilesChange(filesArray);
    }
  };

  // Drag and drop state and handlers
  const [isDragOver, setIsDragOver] = useState(false);

  const handleDragOver = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isStepDisabled) {
      setIsDragOver(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (isStepDisabled) return;
    
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      let filesArray = Array.from(files);
      if (step.max_files && filesArray.length > step.max_files) {
        alert(`You can only upload a maximum of ${step.max_files} file(s).`);
        filesArray = filesArray.slice(0, step.max_files);
      }
      onFilesChange(filesArray);
    }
  };

  const handleSave = () => {
    onSave(step.id, title, description);
  };

  const renderActionDock = (content: React.ReactNode, renderFixedDock?: boolean): React.ReactElement => {
    const actionErrorMessage = typeof _actionError === 'string' ? _actionError.trim() : '';
    return (
      <>
        {/* Original button position - tracked by IntersectionObserver */}
        <div ref={actionButtonRef} className="mt-4 flex-shrink-0">
          {content}
          {executionStatus === 'error' && actionErrorMessage && (
            <p className="mt-2 text-xs text-red-400">{actionErrorMessage}</p>
          )}
        </div>
        
        {/* Fixed dock at bottom of viewport when button scrolls out of view */}
        {renderFixedDock && isButtonOutOfView && mounted && actionDockBounds && createPortal(
          <div 
            className="fixed bottom-1 z-50 pointer-events-auto"
            style={{
              left: actionDockBounds.left,
              width: actionDockBounds.width,
            }}
          >
            <div
              className="rounded-2xl p-3 backdrop-blur-xl"
              style={{
                background: 'var(--editor-bg-secondary)',
              }}
            >
              {content}
              {executionStatus === 'error' && actionErrorMessage && (
                <p className="mt-2 text-xs text-red-400">{actionErrorMessage}</p>
              )}
            </div>
          </div>,
          document.body
        )}
      </>
    );
  };

  const renderComponentByType = (): React.ReactElement | null => {
    if (step.component_type === 'upload') {
      return (
        <StepCardUpload
          step={step}
          mediaFilesForStep={mediaFilesForStep}
          activeMediaFileForStep={activeMediaFileForStep}
          isStepDisabled={isStepDisabled}
          handleFileUpload={handleFileUpload}
          handleDragOver={handleDragOver}
          handleDragLeave={handleDragLeave}
          handleDrop={handleDrop}
          resolveMediaUrl={resolveMediaUrl}
          preferredMediaSrc={preferredMediaSrc}
          onSetActiveMediaForStep={onSetActiveMediaForStep}
          onFileDelete={onFileDelete}
          handleMediaLoadError={handleMediaLoadError}
        />
      );
    }

    if (step.component_type === 'editor_input') {
      return (
        <StepCardEditorInput
          step={step}
          onOpenEditor={onOpenEditor}
          isStepDisabled={isStepDisabled}
        />
      );
    }

    if (step.component_type === 'download') {
      return (
        <StepCardDownload
          mediaFilesForStep={mediaFilesForStep}
          resolveMediaUrl={resolveMediaUrl}
          preferredMediaSrc={preferredMediaSrc}
          handleMediaLoadError={handleMediaLoadError}
        />
      );
    }

    if (step.component_type === 'chat_agent') {
      return (
        <StepCardChatAgent
          step={step}
          isBusy={chatAgentLoading}
          error={chatAgentError}
          onSubmitMessage={(message) => onChatAgentSubmit && onChatAgentSubmit(message)}
          onApplyDraft={() => onChatAgentApply && onChatAgentApply()}
          onDiscardDraft={() => onChatAgentDiscard && onChatAgentDiscard()}
        />
      );
    }

    if (step.component_type === 'button_action') {
      return (
        <StepCardButtonAction
          step={step}
          normalizedTitle={normalizedTitle}
          editorPrompt={editorPrompt}
          requiresEditor={requiresEditor}
          onOpenEditor={onOpenEditor}
          onManualMaskCreation={onManualMaskCreation}
          isGenerateSelectionsHeuristic={isGenerateSelectionsHeuristic}
          isStepDisabled={isStepDisabled}
          isActionLoading={isActionLoading}
          executionStatus={executionStatus}
          isTtsStep={isTtsStep}
          ttsSupportsVoiceChange={ttsSupportsVoiceChange}
          inputMediaForStep={inputMediaForStep}
          excludedInputMediaIds={excludedInputMediaIds}
          onToggleInputMediaExclusion={onToggleInputMediaExclusion}
          onReorderInputMedia={onReorderInputMedia}
          handleInputMediaDragStart={handleInputMediaDragStart}
          handleInputMediaDropOn={handleInputMediaDropOn}
          handleInputMediaDragEnd={handleInputMediaDragEnd}
          draggingInputMediaId={draggingInputMediaId}
          resolveMediaUrl={resolveMediaUrl}
          preferredMediaSrc={preferredMediaSrc}
          handleMediaLoadError={handleMediaLoadError}
          voiceDropdownGroups={voiceDropdownGroups}
          inputValues={inputValues}
          onInputChange={onInputChange}
          isLoadingVoices={isLoadingVoices}
          voiceError={voiceError}
          hasSelectedInputMedia={hasSelectedInputMedia}
          setGraphDirty={setGraphDirty}
          onActionClick={onActionClick}
          renderActionDock={renderActionDock}
          onCancelExecution={onCancelExecution}
          showModelPicker={showModelPicker}
          topControlsContainerRef={topControlsContainerRef}
          selectableProviders={selectableProviders}
          providerDropdownOptions={providerDropdownOptions}
          modelDropdownGroups={modelDropdownGroups}
          advancedParams={advancedParams}
          isModelDisabledForCurrentContext={isModelDisabledForCurrentContext}
          shouldSplitTopControlRows={shouldSplitTopControlRows}
          aspectRatioOptions={aspectRatioOptions}
          aspectRatioDropdownOptions={aspectRatioDropdownOptions}
          selectedAspectRatioValue={selectedAspectRatioValue}
          durationParam={durationParam}
          durationOptions={durationOptions}
          durationDropdownOptions={durationDropdownOptions}
          selectedDurationValue={selectedDurationValue}
          resolutionParam={resolutionParam}
          resolutionOptions={resolutionOptions}
          resolutionDropdownOptions={resolutionDropdownOptions}
          selectedResolutionValue={selectedResolutionValue}
          resolutionControlTitle={resolutionControlTitle}
          resolutionControlWidth={resolutionControlWidth}
          outputQualityParam={outputQualityParam}
          outputQualityOptions={outputQualityOptions}
          outputQualityDropdownOptions={outputQualityDropdownOptions}
          selectedOutputQualityValue={selectedOutputQualityValue}
          outputQualityControlWidth={outputQualityControlWidth}
          shouldShowAdvancedButton={shouldShowAdvancedButton}
          setIsAdvancedOpen={setIsAdvancedOpen}
          isVideoLipsyncStep={isVideoLipsyncStep}
          isAutoCaptionStep={isAutoCaptionStep}
          isAnalysisStep={isAnalysisStep}
          wantsPrompt={wantsPrompt}
          promptParamKeys={promptParamKeys}
          requiredParameters={Array.isArray(step.required_parameters) ? (step.required_parameters as any[]) : []}
          excludedPromptLineIndexes={excludedPromptLineIndexes}
          onTogglePromptLineExclusion={onTogglePromptLineExclusion}
          hoveredPromptIndex={hoveredPromptIndex}
          isVideoStyleStep={isVideoStyleStep}
          isVideoStep={isVideoStep}
          videoStyleClientPlan={videoStyleClientPlan}
          setIsVideoStyleConfirmOpen={setIsVideoStyleConfirmOpen}
          analysisPrompts={analysisPrompts}
          hidePreview={hidePreview}
          previewGroups={previewGroups}
          previewMediaGroup={previewMediaGroup}
          previewIndex={previewIndex}
          setPreviewIndex={setPreviewIndex}
          setPreviewGroupKey={setPreviewGroupKey}
          setIsPreviewOpen={setIsPreviewOpen}
          isPreviewOpen={isPreviewOpen}
          mounted={mounted}
          isAudioStep={isAudioStep}
          onMediaToggleSelection={onMediaToggleSelection}
          onFileDelete={onFileDelete}
          softPromptNewline={SOFT_PROMPT_NEWLINE}
          ttsVoiceCatalogKind={ttsVoiceCatalogKind}
        />
      );
    }

    if (step.component_type === 'input_text') {
      return (
        <StepCardInputText
          step={step}
          showModelPicker={showModelPicker}
          topControlsContainerRef={topControlsContainerRef}
          inputValues={inputValues}
          onInputChange={onInputChange}
          selectableProviders={selectableProviders}
          providerDropdownOptions={providerDropdownOptions}
          modelDropdownGroups={modelDropdownGroups}
          isModelDisabledForCurrentContext={isModelDisabledForCurrentContext}
          advancedParams={advancedParams}
          isVideoLipsyncStep={isVideoLipsyncStep}
          shouldSplitTopControlRows={shouldSplitTopControlRows}
          aspectRatioOptions={aspectRatioOptions}
          aspectRatioDropdownOptions={aspectRatioDropdownOptions}
          selectedAspectRatioValue={selectedAspectRatioValue}
          durationParam={durationParam}
          durationOptions={durationOptions}
          durationDropdownOptions={durationDropdownOptions}
          selectedDurationValue={selectedDurationValue}
          resolutionParam={resolutionParam}
          resolutionOptions={resolutionOptions}
          resolutionDropdownOptions={resolutionDropdownOptions}
          selectedResolutionValue={selectedResolutionValue}
          resolutionControlTitle={resolutionControlTitle}
          resolutionControlWidth={resolutionControlWidth}
          outputQualityParam={outputQualityParam}
          outputQualityOptions={outputQualityOptions}
          outputQualityDropdownOptions={outputQualityDropdownOptions}
          selectedOutputQualityValue={selectedOutputQualityValue}
          outputQualityControlWidth={outputQualityControlWidth}
          shouldShowAdvancedButton={shouldShowAdvancedButton}
          setIsAdvancedOpen={setIsAdvancedOpen}
          excludedPromptLineIndexes={excludedPromptLineIndexes}
          onTogglePromptLineExclusion={onTogglePromptLineExclusion}
          requiredParameters={Array.isArray(step.required_parameters) ? (step.required_parameters as any[]) : []}
        />
      );
    }

    if (step.component_type === 'display_info') {
      return (
        <StepCardDisplayInfo
          normalizedTitle={normalizedTitle}
          normalizedDescription={normalizedDescription}
        />
      );
    }

    return (
      <div className="mt-3 p-3 bg-yellow-50 dark:bg-yellow-700 rounded-md">
        <p className="text-sm text-yellow-700 dark:text-yellow-200">Unknown component type: {step.component_type}</p>
      </div>
    );
  };

  // ── Dock mode: compact horizontal bottom bar ──────────────────────────
  if (step.component_type === 'chat_agent') {
    return (
      // <div className={`relative editor-card step-card--borderless-children w-full max-w-none ${isStepDisabled ? 'opacity-50' : ''}`}>
        <div className="relative z-10 p-5 h-full flex flex-col">
          <StepCardChatAgent
            step={step}
            isBusy={chatAgentLoading}
            error={chatAgentError}
            onSubmitMessage={(message) => onChatAgentSubmit && onChatAgentSubmit(message)}
            onApplyDraft={() => onChatAgentApply && onChatAgentApply()}
            onDiscardDraft={() => onChatAgentDiscard && onChatAgentDiscard()}
          />
        </div>
      // </div>
    );
  }

  if (dockMode) {
    return (
      <StepCardDock
        step={step}
        normalizedTitle={normalizedTitle}
        normalizedDescription={normalizedDescription}
        mediaFilesForStep={mediaFilesForStep}
        inputMediaForStep={inputMediaForStep}
        excludedInputMediaIds={excludedInputMediaIds}
        onToggleInputMediaExclusion={onToggleInputMediaExclusion}
        onReorderInputMedia={onReorderInputMedia}
        handleInputMediaDragStart={handleInputMediaDragStart}
        handleInputMediaDropOn={handleInputMediaDropOn}
        handleInputMediaDragEnd={handleInputMediaDragEnd}
        draggingInputMediaId={draggingInputMediaId}
        excludedPromptLineIndexes={excludedPromptLineIndexes}
        onTogglePromptLineExclusion={onTogglePromptLineExclusion}
        inputValues={inputValues}
        onInputChange={onInputChange}
        isStepDisabled={isStepDisabled}
        hasSelectedInputMedia={hasSelectedInputMedia}
        isActionLoading={isActionLoading}
        actionError={_actionError}
        executionStatus={executionStatus}
        promptParamKeys={promptParamKeys}
        wantsPrompt={wantsPrompt}
        showModelPicker={showModelPicker}
        selectableProviders={selectableProviders}
        providerDropdownOptions={providerDropdownOptions}
        modelDropdownGroups={modelDropdownGroups}
        advancedParams={advancedParams}
        isModelDisabledForCurrentContext={isModelDisabledForCurrentContext}
        aspectRatioOptions={aspectRatioOptions}
        aspectRatioDropdownOptions={aspectRatioDropdownOptions}
        selectedAspectRatioValue={selectedAspectRatioValue}
        durationParam={durationParam}
        durationOptions={durationOptions}
        durationDropdownOptions={durationDropdownOptions}
        selectedDurationValue={selectedDurationValue}
        resolutionParam={resolutionParam}
        resolutionOptions={resolutionOptions}
        resolutionDropdownOptions={resolutionDropdownOptions}
        selectedResolutionValue={selectedResolutionValue}
        resolutionControlWidth={resolutionControlWidth}
        resolutionControlTitle={resolutionControlTitle}
        shouldShowAdvancedButton={shouldShowAdvancedButton}
        mounted={mounted}
        isAdvancedOpen={isAdvancedOpen}
        setIsAdvancedOpen={setIsAdvancedOpen}
        inlineAdvancedParams={inlineAdvancedParams}
        onActionClick={onActionClick}
        onOpenEditor={onOpenEditor}
        onCancelExecution={onCancelExecution}
        handleFileUpload={handleFileUpload}
        resolveMediaUrl={resolveMediaUrl}
        preferredMediaSrc={preferredMediaSrc}
        isTtsStep={isTtsStep}
        ttsSupportsVoiceChange={ttsSupportsVoiceChange}
        isVideoLipsyncStep={isVideoLipsyncStep}
        isAutoCaptionStep={isAutoCaptionStep}
        isAnalysisStep={isAnalysisStep}
        isVideoStyleStep={isVideoStyleStep}
        isVideoStep={isVideoStep}
        isEditorLikeStep={isEditorLikeStep}
        voiceDropdownGroups={voiceDropdownGroups}
        isLoadingVoices={isLoadingVoices}
        voiceError={voiceError}
        setGraphDirty={setGraphDirty}
        ttsVoiceCatalogKind={ttsVoiceCatalogKind}
      />
    );
  }

  return (
    <div className={`relative editor-card step-card--borderless-children w-full max-w-none ${isStepDisabled ? 'opacity-50' : ''}`}>
      <div className="relative z-10">
        <div className="flex items-start p-5">
          <div className="step-badge mr-4 mt-0.5">
            <span>{stepNumber}</span>
          </div>
          <div className="flex-1">
            {isEditing ? (
              <div className="space-y-3">
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="editor-input"
                  placeholder="Step Title"
                />
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="editor-textarea"
                  placeholder="Step Description"
                />
                <div className="flex justify-end space-x-3">
                  <button
                    onClick={() => {
                      setTitle(normalizedTitle);
                      setDescription(normalizedDescription);
                      onEdit();
                    }}
                    className="editor-btn-secondary text-sm py-2"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSave}
                    className="editor-btn-primary text-sm py-2"
                  >
                    Save Changes
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <h3 className="text-lg font-semibold truncate" style={{ color: 'var(--editor-text-primary)' }}>{normalizedTitle}</h3>
                    <p className="mt-1.5 text-sm" style={{ color: 'var(--editor-text-muted)' }}>{normalizedDescription}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onDelete && onDelete()}
                    className="ml-3 text-gray-500 hover:text-red-400 p-1 hover:bg-red-500/10 rounded transition-colors flex-shrink-0"
                    aria-label={`Delete ${normalizedTitle || `Step ${stepNumber}`}`}
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                      <path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2h.293l.853 9.447A2 2 0 007.14 17h5.72a2 2 0 001.994-1.553L15.707 6H16a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zm-1 6a1 1 0 112 0v6a1 1 0 11-2 0V8zm4 0a1 1 0 112 0v6a1 1 0 11-2 0V8z" clipRule="evenodd" />
                    </svg>
                  </button>
                </div>
                {renderComponentByType()}
                {validationError && (
                  <div className="mt-3 p-2 bg-red-50 dark:bg-red-900/20 rounded-md">
                    <p className="text-sm text-red-600 dark:text-red-400 flex items-center">
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                      </svg>
                      {validationError}
                    </p>
                  </div>
                )}
                {requiresEditor && onOpenEditor && step.component_type !== 'button_action' && (
                  <div className="mt-4">
                    <button
                      onClick={onOpenEditor}
                      disabled={isStepDisabled}
                      className="w-full editor-btn-primary editor-glass-accent font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {editorCtaLabel || editorPrompt || 'Open Editor'}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {mounted && isVideoStyleConfirmOpen && isVideoStyleStep && videoStyleClientPlan && videoStyleClientPlan.ok &&
        createPortal(
          <div className="fixed inset-0 z-50">
            <div
              className="absolute inset-0 bg-black/70 backdrop-blur-sm"
              onClick={() => setIsVideoStyleConfirmOpen(false)}
            />
            <div className="absolute inset-0 flex items-center justify-center p-4">
              <div
                className="relative overflow-hidden w-full max-w-lg rounded-2xl"
                style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}
              >
                <div className="relative z-10 p-5 space-y-4">
                  <h3 className="text-sm font-semibold" style={{ color: 'var(--editor-text-primary)' }}>
                    Review video generation plan
                  </h3>
                  <p className="text-xs" style={{ color: 'var(--editor-text-secondary)' }}>
                    {videoStyleClientPlan.summary}
                  </p>
                  <div className="text-xs space-y-1" style={{ color: 'var(--editor-text-muted)' }}>
                    <p>
                      Prompts: <span className="font-semibold">{videoStyleClientPlan.promptCount}</span>
                    </p>
                    <p>
                      Selected images: <span className="font-semibold">{videoStyleClientPlan.imageCount}</span>
                    </p>
                    <p>
                      Chain prompts: <span className="font-semibold">{videoStyleClientPlan.chainPrompts ? 'On' : 'Off'}</span>
                    </p>
                  </div>
                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      className="px-3 py-1.5 rounded-lg text-xs editor-btn-secondary"
                      onClick={() => setIsVideoStyleConfirmOpen(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="px-3 py-1.5 rounded-lg text-xs editor-btn-primary"
                      onClick={() => {
                        setIsVideoStyleConfirmOpen(false);
                        onActionClick();
                      }}
                    >
                      Confirm &amp; Generate
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>,
          typeof document !== 'undefined' ? document.body : (null as any)
        )}

      {shouldShowAdvancedButton && mounted && isAdvancedOpen && Array.isArray(inlineAdvancedParams) && inlineAdvancedParams.length > 0 &&
        createPortal(
          <div className="fixed inset-0 z-50">
            <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={() => setIsAdvancedOpen(false)} />
            <div className="absolute inset-0 flex items-center justify-center p-4">
              <div className="relative overflow-hidden w-full max-w-lg max-h-[80vh] overflow-y-auto rounded-2xl backdrop-blur-md" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
                <div className="relative z-10 p-5">
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-sm font-semibold text-white">Advanced settings</h3>
                    <button
                      type="button"
                      onClick={() => setIsAdvancedOpen(false)}
                      className="text-gray-400 hover:text-white transition-colors"
                      aria-label="Close advanced settings"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                      </svg>
                    </button>
                  </div>
                  <p className="mb-4 text-xs text-gray-400">
                    These settings map directly to the selected model&apos;s advanced input parameters on Replicate. Leave fields blank to use the model defaults.
                  </p>
              <div className="space-y-3">
                {inlineAdvancedParams.map((param: any) => {
                  const key = String(param?.key || '').trim();
                  if (!key) return null;
                  const type = String(param?.type || '').toLowerCase();
                  const hasEnum = Array.isArray(param?.enum) && (param.enum as any[]).length > 0;
                  const value = inputValues[key] ?? param?.default ?? '';
                  const id = `${step.id}-adv-${key}`;
                  const label = key;
                  const desc: string | undefined = typeof param?.description === 'string' ? param.description : undefined;

                  // Boolean toggle
                  if (type === 'boolean') {
                    const checked = typeof value === 'boolean' ? value : String(value).toLowerCase() === 'true';
                    return (
                      <div key={key} className="flex items-center justify-between gap-2">
                        <div className="flex-1">
                          <label htmlFor={id} className="text-sm font-medium text-gray-200">
                            {label}
                          </label>
                          {desc && (
                            <p className="text-xs text-gray-400 mt-0.5">{desc}</p>
                          )}
                        </div>
                        <input
                          id={id}
                          type="checkbox"
                          className="h-4 w-4 rounded"
                          style={{ background: 'var(--editor-bg-tertiary)' }}
                          checked={checked}
                          onChange={(e) => onInputChange(key, e.target.checked ? 'true' : 'false')}
                        />
                      </div>
                    );
                  }

                  // Enum select
                  if (hasEnum) {
                    const options: any[] = param.enum as any[];
                    const enumDropdownOptions: RichSelectOption[] = [
                      { value: '', label: 'Default' },
                      ...options.map((opt: any) => {
                        const ov = typeof opt === 'string' || typeof opt === 'number' ? String(opt) : JSON.stringify(opt);
                        return { value: ov, label: ov };
                      }),
                    ];
                    return (
                      <div key={key}>
                        <label htmlFor={id} className="block text-sm font-medium text-gray-200 mb-1">
                          {label}
                        </label>
                        {desc && (
                          <p className="text-xs text-gray-400 mb-1">{desc}</p>
                        )}
                        <RichSelect
                          id={id}
                          value={value === undefined || value === null ? '' : String(value)}
                          onChange={(nextValue) => onInputChange(key, nextValue)}
                          options={enumDropdownOptions}
                          placeholder="Default"
                          dense={true}
                          className="w-full"
                        />
                      </div>
                    );
                  }

                  // Numeric input
                  if (type === 'integer' || type === 'number') {
                    const min = typeof param?.minimum === 'number' ? param.minimum : undefined;
                    const max = typeof param?.maximum === 'number' ? param.maximum : undefined;
                    return (
                      <div key={key}>
                        <label htmlFor={id} className="block text-sm font-medium text-gray-200 mb-1">
                          {label}
                        </label>
                        {desc && (
                          <p className="text-xs text-gray-400 mb-1">{desc}</p>
                        )}
                        <input
                          id={id}
                          type="number"
                          value={value === undefined || value === null ? '' : String(value)}
                          min={min !== undefined ? min : undefined}
                          max={max !== undefined ? max : undefined}
                          onChange={(e) => onInputChange(key, e.target.value)}
                          className="w-full px-3 py-2.5 rounded-lg text-sm"
                          style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-primary)' }}
                        />
                      </div>
                    );
                  }

                  // Fallback: simple text input
                  return (
                    <div key={key}>
                      <label htmlFor={id} className="block text-sm font-medium text-gray-200 mb-1">
                        {label}
                      </label>
                      {desc && (
                        <p className="text-xs text-gray-400 mb-1">{desc}</p>
                      )}
                      <input
                        id={id}
                        type="text"
                        value={value === undefined || value === null ? '' : String(value)}
                        onChange={(e) => onInputChange(key, e.target.value)}
                        className="w-full px-3 py-2.5 rounded-lg text-sm"
                        style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-primary)' }}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

