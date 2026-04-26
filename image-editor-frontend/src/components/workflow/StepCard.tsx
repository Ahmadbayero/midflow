import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Step } from '../../types/workflow';
import { UploadedMediaFile } from '../../types/media'; // Assuming path to UploadedMediaFile
import { useInpaint } from '../../hooks/useInpaint';
import { useWorkflowStore } from '../../stores/workflowStore';
import { listElevenVoices, type ElevenVoice } from '../../services/workflowService';
import { GlowingEffect } from '@/components/ui/glowing-effect';
import { cn } from '@/lib/utils';
import { normalizeStepDescription, normalizeStepTitle } from '@/lib/workflowStepPresentation';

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

type RichSelectOption = {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
};

type RichSelectGroup = {
  key: string;
  label: string;
  items: RichSelectOption[];
};

type RichSelectProps = {
  id?: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  options?: RichSelectOption[];
  groups?: RichSelectGroup[];
  disabled?: boolean;
  className?: string;
  dense?: boolean;
};

function RichSelect({
  id,
  value,
  placeholder,
  onChange,
  options,
  groups,
  disabled = false,
  className,
  dense = false,
}: RichSelectProps): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const flatOptions = useMemo(() => {
    if (Array.isArray(groups) && groups.length > 0) {
      return groups.flatMap((group) => group.items);
    }
    return Array.isArray(options) ? options : [];
  }, [groups, options]);

  const selectedOption = useMemo(() => {
    return flatOptions.find((option) => option.value === value) || null;
  }, [flatOptions, value]);

  const updateMenuPosition = useCallback(() => {
    if (typeof window === 'undefined') return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;

    const viewportPadding = 12;
    const menuGap = 6;
    const preferredWidth = Math.max(rect.width, dense ? 260 : 520);
    const width = Math.min(preferredWidth, window.innerWidth - viewportPadding * 2);
    const left = Math.min(Math.max(viewportPadding, rect.left), window.innerWidth - width - viewportPadding);

    const preferredMaxHeight = dense ? 360 : 440;
    const minVisibleHeight = dense ? 160 : 220;
    const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - menuGap - viewportPadding);
    const spaceAbove = Math.max(0, rect.top - menuGap - viewportPadding);
    const openBelow = spaceBelow >= minVisibleHeight || spaceBelow >= spaceAbove;

    const maxHeight = Math.max(
      120,
      Math.min(preferredMaxHeight, openBelow ? spaceBelow : spaceAbove),
    );
    const top = openBelow
      ? rect.bottom + menuGap
      : Math.max(viewportPadding, rect.top - menuGap - maxHeight);

    setMenuStyle({
      position: 'fixed',
      top,
      left,
      width,
      maxHeight,
      overflowY: 'auto',
    });
  }, [dense]);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;

    updateMenuPosition();

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    const handleViewportChange = () => updateMenuPosition();

    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);

    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [open, updateMenuPosition]);

  return (
    <>
      <button
        id={id}
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
        }}
        className={cn(
          'w-full text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50',
          'min-h-[50px] px-3 py-2',
          'focus:outline-none focus:ring-2 focus:ring-violet-400/60',
          className,
        )}
        style={{
          background: 'var(--editor-bg-secondary)',
        }}
      >
        <span className={cn('flex min-h-[44px] items-center gap-3', dense ? 'justify-between' : '')}>
          <span className={cn('min-w-0 flex-1', dense ? 'flex items-center' : '')}>
            <span
              className={cn(dense ? 'text-[15px]' : 'text-[15px]', 'block truncate font-medium')}
              style={{ color: selectedOption ? 'var(--editor-text-primary)' : 'var(--editor-text-muted)' }}
            >
              {selectedOption?.label || placeholder}
            </span>
            {!dense && selectedOption?.description ? (
              <span className="mt-0.5 block truncate text-xs" style={{ color: 'var(--editor-text-muted)' }}>{selectedOption.description}</span>
            ) : !dense ? (
              <span className="mt-0.5 block truncate text-xs text-transparent select-none">.</span>
            ) : null}
          </span>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={cn('shrink-0 transition-transform', open ? 'rotate-180' : 'rotate-0')}
            style={{ color: 'var(--editor-text-secondary)' }}
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>
      {mounted && open && createPortal(
        <div
          ref={menuRef}
          className="overflow-y-auto overscroll-contain rounded-2xl shadow-2xl backdrop-blur-md"
          style={{
            ...menuStyle,
            zIndex: 80,
            background: 'var(--editor-bg-elevated)',
            color: 'var(--editor-text-primary)',
          }}
        >
          <div className="px-1 py-1.5">
            {(Array.isArray(groups) && groups.length > 0 ? groups : [{ key: 'default', label: '', items: flatOptions }]).map((group) => (
              <div key={group.key} className="pb-1 last:pb-0">
                {group.label ? (
                  <div className="px-3 pb-1.5 pt-2 text-[11px] font-medium uppercase tracking-[0.12em]" style={{ color: 'var(--editor-text-muted)' }}>
                    {group.label}
                  </div>
                ) : null}
                <div className="space-y-0.5">
                  {group.items.map((option) => {
                    const isSelected = option.value === value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        disabled={option.disabled}
                        onClick={() => {
                          if (option.disabled) return;
                          onChange(option.value);
                          setOpen(false);
                        }}
                        className={cn(
                          'flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-colors',
                          option.disabled ? 'cursor-not-allowed opacity-45' : '',
                        )}
                        style={{
                          background: isSelected
                            ? 'var(--editor-accent-subtle)'
                            : 'transparent',
                        }}
                        onMouseEnter={(event) => {
                          if (option.disabled || isSelected) return;
                          event.currentTarget.style.background = 'var(--editor-bg-tertiary)';
                        }}
                        onMouseLeave={(event) => {
                          if (option.disabled) return;
                          event.currentTarget.style.background = isSelected ? 'var(--editor-accent-subtle)' : 'transparent';
                        }}
                      >
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className={cn(dense ? 'text-[15px]' : 'text-[15px]', 'font-medium break-words leading-5')} style={{ color: 'var(--editor-text-primary)' }}>
                            {option.label}
                          </span>
                          {!dense && option.description ? (
                            <span className="mt-0.5 break-words text-xs leading-4" style={{ color: 'var(--editor-text-muted)' }}>{option.description}</span>
                          ) : null}
                        </span>
                        <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center" style={{ color: 'var(--editor-text-secondary)' }}>
                          {isSelected ? (
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M20 6 9 17l-5-5" />
                            </svg>
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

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
  // Ellen - Serious, Direct and Confident
  'BIvP0GN1cAtSRTxNHnWS': {
    label: 'Ellen – Serious, Direct and Confident (Eleven v3)',
  },
  // Jane - Professional Audiobook Reader
  'RILOU7YmBhvwJGDGjNmP': {
    label: 'Jane – Professional Audiobook Reader (Eleven v3)',
  },
  // Hope - upbeat and clear
  'tnSpp4vdxKPjI9w0GnoV': {
    label: 'Hope – Upbeat and Clear (Eleven v3)',
  },
  // Austin - Deep, Raspy and Authentic
  'Bj9UqZbhQsanLzgalpEG': {
    label: 'Austin – Deep, Raspy and Authentic (Eleven v3)',
  },
  // Blonde
  'exsUS4vynmxd379XN4yO': {
    label: 'Blondie – Eleven v3 voice',
  },
  // Priyanka - Calm, Neutral and Relaxed
  'BpjGufoPiobT79j2vtj4': {
    label: 'Priyanka – Calm, Neutral and Relaxed (Eleven v3)',
  },
  // Adeline - Feminine and Conversation
  '5l5f8iK3YPeGga21rQIX': {
    label: 'Adeline – Feminine and Conversational (Eleven v3)',
  },
  // Sam - support agent
  'scOwDtmlUjD3prqpp97I': {
    label: 'Sam – Support Agent (Eleven v3)',
  },
  // British Football anouncer
  'gU0LNdkMOQCOrPrwtbee': {
    label: 'British Football Announcer (Eleven v3)',
  },
  // Nathan Fence - v3 Agent Audiobook and Radio Host
  'x70vRnQBMBu4FAYhjJbO': {
    label: 'Nathan Fence – Agent Audiobook and Radio Host (Eleven v3)',
  },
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
  }, [providers, isUpscaleStep, isKlingCharacterReplaceStep, isVideoLipsyncStep]);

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
      return true;
    });
  }, [advancedParams, aspectRatioParam, durationParam, durationParamKeys, outputQualityParam, outputQualityParamKeys, resolutionParam, resolutionParamKeys]);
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
  }, [nonV3Voices, v3Voices]);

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
        const voices = await listElevenVoices();
        if (!cancelled) {
          const enriched = ensureV3VoicesPresent(voices || []);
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
  }, [isTtsStep]);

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
    let entry = providerEntries.find((candidate: any) => String((candidate.provider as any)?.id || '') === currentProviderId) || providerEntries[0] || null;
    if (!entry) return;
    if (shouldRestrictChainPromptModels && entry.compatibleModels.length === 0 && firstCompatibleEntry) {
      entry = firstCompatibleEntry;
    }
    const providerId = String((entry.provider as any).id || '');
    const models = entry.models;
    const compatibleModels = entry.compatibleModels;
    const firstModel = compatibleModels[0] || models[0] || null;

    if (!currentProviderId || currentProviderId !== providerId) {
      onInputChange('provider_id', providerId);
      onInputChange('model_id', firstModel ? String((firstModel as any).id || '') : '');
      return;
    }

    if (models.length === 0) return;
    const currentModel = models.find((model: any) => model && model.id === currentModelId) || null;
    const modelAllowed = currentModel ? !isModelDisabledForCurrentContext(currentModel) : false;
    if (!currentModelId || !currentModel || !modelAllowed) {
      onInputChange('model_id', firstModel ? String((firstModel as any).id || '') : '');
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
  const requiresEditor = step.requires_editor_input;
  const editorPrompt = step.editor_prompt;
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
                boxShadow: '0 -8px 32px rgba(0, 0, 0, 0.4)',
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
    switch (step.component_type) {
      case 'upload':
        return (
          <div className="mt-4">

            {/* Hidden file input, targeted by labels below */}
            <input
              id={`file-upload-input-${step.id}`}
              type="file"
              className="hidden"
              onChange={handleFileUpload}
              multiple={!step.max_files || step.max_files > 1}
              disabled={isStepDisabled}
              accept={step.allowed_file_types ? step.allowed_file_types.map(type => `${type}/*`).join(',') : '*'}
            />

            {/* Display restrictions to the user */}
            <p className="text-xs mb-3" style={{ color: 'var(--editor-text-muted)' }}>
              {step.allowed_file_types ? `Allowed types: ${step.allowed_file_types.join(', ')}. ` : ''}
              {step.max_files ? `Max files: ${step.max_files}.` : ''}
            </p>

            {(!mediaFilesForStep || mediaFilesForStep.length === 0) ? (
              // Initial large dropzone if no files are uploaded
              <label
                htmlFor={`file-upload-input-${step.id}`}
                className={`flex flex-col items-center justify-center w-full h-36 rounded-xl transition-all duration-200 ${isStepDisabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:opacity-80'}`}
                style={{ background: 'var(--editor-bg-tertiary)' }}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
              >
                <div className="flex flex-col items-center justify-center py-6">
                  <div className="w-12 h-12 mb-3 rounded-full flex items-center justify-center" style={{ background: 'var(--editor-bg-secondary)' }}>
                    <svg className="w-6 h-6" style={{ color: isStepDisabled ? 'var(--editor-text-muted)' : 'var(--editor-accent)' }} aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 20 16">
                      <path stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 13h3a3 3 0 010 6h-.025A5.56 5.56 0 0 00 16 6.5 5.5 5.5 0 0 0 5.207 5.021C5.137 5.017 5.071 5 5 5a4 4 0 0 0 0 8h2.167M10 15V6m0 0L8 8m2-2 2 2"/>
                    </svg>
                  </div>
                  <p className="mb-1 text-sm" style={{ color: 'var(--editor-text-secondary)' }}>
                    <span className="font-medium" style={{ color: 'var(--editor-text-primary)' }}>Click to upload</span> or drag and drop
                  </p>
                  <p className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                    Images or documents
                  </p>
                </div>
              </label>
            ) : (
              // Previews and 'Add More Files' button if files are already uploaded
              <div>
                <h4 className="section-header">Uploaded Media</h4>
                {mediaFilesForStep && mediaFilesForStep.length > 0 && (
                  <div className="flex flex-wrap gap-3 mb-4">
                    {mediaFilesForStep.map((mediaFile) => {
                      const tRaw = mediaFile.type || '';
                      const t = String(tRaw || '').toLowerCase();
                      const pathLower = String(mediaFile.serverFilePath || mediaFile.url || mediaFile.name || '').toLowerCase();
                      const looksVideoByExt = pathLower.endsWith('.mp4') || pathLower.endsWith('.webm') || pathLower.endsWith('.mov');
                      const looksAudioByExt = pathLower.endsWith('.mp3') || pathLower.endsWith('.wav') || pathLower.endsWith('.m4a') || pathLower.endsWith('.ogg');
                      const isVideoItem = t.startsWith('video') || looksVideoByExt;
                      const isAudioItem = t.startsWith('audio') || looksAudioByExt;
                      const src = resolveMediaUrl(preferredMediaSrc(mediaFile as any));

                      return (
                        <div 
                          key={mediaFile.id} 
                          className={`media-thumb w-24 h-24 group ${activeMediaFileForStep?.id === mediaFile.id ? 'media-thumb-selected' : ''}`}
                          onClick={() => !isStepDisabled && onSetActiveMediaForStep && onSetActiveMediaForStep(mediaFile.id)}
                        >
                          {onFileDelete && (
                            <button 
                              onClick={(e) => { 
                                e.stopPropagation(); 
                                onFileDelete(mediaFile.id); 
                              }} 
                              className="absolute -top-2 -right-2 z-10 p-1 rounded-full opacity-0 group-hover:opacity-100 transition-all duration-200"
                              style={{ background: 'var(--editor-text-muted)', color: 'var(--editor-bg-primary)' }}
                              aria-label="Delete file"
                            >
                              <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                              </svg>
                            </button>
                          )}
                          {isVideoItem ? (
                            <video
                              src={src}
                              className="w-full h-full object-cover"
                              playsInline
                              muted
                              loop
                              onError={handleMediaLoadError}
                            />
                          ) : isAudioItem ? (
                            <div className="w-full h-full flex items-center justify-center px-1">
                              <audio
                                src={src}
                                className="w-full"
                                controls
                                onError={handleMediaLoadError}
                              />
                            </div>
                          ) : (
                            <img 
                              src={src}
                              alt={mediaFile.name || `Uploaded file ${mediaFile.id}`}
                              title={mediaFile.name}
                              className="w-full h-full object-cover"
                              onError={handleMediaLoadError}
                            />
                          )}
                          {activeMediaFileForStep?.id === mediaFile.id && (
                            <div className="absolute inset-0 flex items-center justify-center rounded-lg" style={{ background: 'var(--editor-accent-subtle)' }}>
                              <svg xmlns="http://www.w3.org/2000/svg" className="h-7 w-7" style={{ color: 'var(--editor-text-primary)' }} viewBox="0 0 20 20" fill="currentColor">
                                <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                              </svg>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="flex justify-start">
                  {(!step.max_files || (mediaFilesForStep && mediaFilesForStep.length < step.max_files)) && (
                    <label 
                      htmlFor={`file-upload-input-${step.id}`}
                      className={`editor-btn-secondary text-xs ${isStepDisabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                      </svg>
                      {step.max_files === 1 ? 'Change Upload' : 'Add More Files'}
                    </label>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      case 'editor_input':
        // Editor-only step: UI to open the editor is rendered below based on requires_editor_input
        // Return null here to avoid the 'Unknown component type' warning block
        return null;
      case 'download':
        return (
          <div className="mt-3">
            {mediaFilesForStep && mediaFilesForStep.length > 0 ? (
              <div className="flex flex-wrap gap-3">
                {mediaFilesForStep.map((mediaFile) => {
                  const isVideoDownloadItem = String(mediaFile.type || '').toLowerCase().startsWith('video');
                  const src = resolveMediaUrl(preferredMediaSrc(mediaFile as any));
                  return (
                  <button
                    key={mediaFile.id}
                    onClick={async () => {
                      try {
                        // Fetch the file and create a blob URL to force download
                        const response = await fetch(mediaFile.url);
                        const blob = await response.blob();
                        const blobUrl = URL.createObjectURL(blob);
                        const link = document.createElement('a');
                        link.href = blobUrl;

                        // Extract filename and extension from URL, with sensible defaults.
                        const defaultExt = isVideoDownloadItem ? '.mp4' : '.png';
                        const urlParts = mediaFile.url.split('/');
                        let urlFilename = urlParts[urlParts.length - 1] || '';
                        // Strip query/hash
                        urlFilename = urlFilename.split('?')[0].split('#')[0];

                        let ext = '';
                        const lastDotInUrl = urlFilename.lastIndexOf('.');
                        if (lastDotInUrl > 0 && lastDotInUrl < urlFilename.length - 1) {
                          ext = urlFilename.slice(lastDotInUrl);
                        }
                        if (!ext) {
                          ext = defaultExt;
                        }

                        // Prefer mediaFile.name for the base, but ensure the extension
                        // matches the detected or default extension (so videos use .mp4).
                        let baseName = mediaFile.name || urlFilename || `output_${mediaFile.id}`;
                        baseName = baseName.split('?')[0].split('#')[0];
                        const lastDotInBase = baseName.lastIndexOf('.');
                        if (lastDotInBase > 0) {
                          baseName = baseName.slice(0, lastDotInBase);
                        }
                        if (!baseName) {
                          baseName = `output_${mediaFile.id}`;
                        }

                        const filename = `${baseName}${ext}`;
                        link.download = filename;
                        document.body.appendChild(link);
                        link.click();
                        document.body.removeChild(link);
                        URL.revokeObjectURL(blobUrl);
                      } catch (err) {
                        console.error('Download failed:', err);
                        // Fallback: open in new tab
                        window.open(mediaFile.url, '_blank');
                      }
                    }}
                    className="relative aspect-square w-24 h-24 rounded-md transition-all cursor-pointer group"
                    title={`Download ${mediaFile.name || (isVideoDownloadItem ? 'video' : 'image')}`}
                  >
                    {isVideoDownloadItem ? (
                      <video
                        src={src}
                        className="w-full h-full object-cover rounded-md"
                        playsInline
                        muted
                        onError={handleMediaLoadError}
                      />
                    ) : (
                      <img
                        src={src}
                        alt={mediaFile.name || `Output file ${mediaFile.id}`}
                        className="w-full h-full object-cover rounded-md"
                        onError={handleMediaLoadError}
                      />
                    )}
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-all rounded-md flex items-center justify-center">
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8 text-white opacity-0 group-hover:opacity-100 transition-opacity" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 010 6h10a3 3 0 010 6v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                      </svg>
                    </div>
                  </button>
                );})}
              </div>
            ) : (
              <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>No output files generated yet. Run the workflow to generate images.</p>
            )}
          </div>
        );
      case 'button_action':
        if (requiresEditor && onOpenEditor) {
          return (
            <div className="mt-4">
              <button
                onClick={onOpenEditor} 
                className="w-full editor-btn-success"
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                </svg>
                {editorPrompt || normalizedTitle || 'Open Editor'}
              </button>
            </div>
          );
        }

        if (onManualMaskCreation && (step.supports_manual_mask_creation || isGenerateSelectionsHeuristic)) {
          return (
            <div className="mt-4">
              <button
                onClick={onManualMaskCreation}
                disabled={isStepDisabled || !!isActionLoading || executionStatus === 'running'}
                className="w-full editor-btn-secondary"
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6zM16 13a1 1 0 011-1h2a1 1 0 011 1v6a1 1 0 01-1 1h-2a1 1 0 01-1-1v-6z" />
                </svg>
                Create Selections Manually
              </button>
            </div>
          );
        }

        if (isTtsStep) {
          return (
            <div className="mt-4 space-y-4">
              {inputMediaForStep && inputMediaForStep.length > 0 && (
                <div className="mb-5 p-4 rounded-lg" style={{ background: 'var(--editor-bg-tertiary)' }}>
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="section-header mb-0">
                      Input Media ({inputMediaForStep.filter(m => !excludedInputMediaIds?.has(m.id)).length} of {inputMediaForStep.length} selected)
                    </h4>
                    <span className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>Click to exclude from voice changing</span>
                  </div>
                  <div className="flex flex-wrap gap-3">
                    {inputMediaForStep.map((mediaFile) => {
                      const isExcluded = excludedInputMediaIds?.has(mediaFile.id);
                      const tRaw = mediaFile.type || '';
                      const t = String(tRaw || '').toLowerCase();
                      const pathLower = String(mediaFile.serverFilePath || mediaFile.url || mediaFile.name || '').toLowerCase();
                      const looksVideoByExt = pathLower.endsWith('.mp4') || pathLower.endsWith('.webm') || pathLower.endsWith('.mov');
                      const looksAudioByExt = pathLower.endsWith('.mp3') || pathLower.endsWith('.wav') || pathLower.endsWith('.m4a') || pathLower.endsWith('.ogg');
                      const isVideoItem = t.startsWith('video') || looksVideoByExt;
                      const isAudioItem = t.startsWith('audio') || looksAudioByExt;
                      const src = resolveMediaUrl(preferredMediaSrc(mediaFile as any));

                      return (
                        <div
                          key={mediaFile.id}
                          className={`media-thumb w-20 h-20 ${
                            isExcluded ? 'media-thumb-excluded' : ''
                          }`}
                          draggable={!!onReorderInputMedia}
                          onDragStart={() => handleInputMediaDragStart(mediaFile.id)}
                          onDragOver={(e) => {
                            if (!draggingInputMediaId) return;
                            e.preventDefault();
                          }}
                          onDrop={() => handleInputMediaDropOn(mediaFile.id)}
                          onDragEnd={handleInputMediaDragEnd}
                          onClick={() => onToggleInputMediaExclusion && onToggleInputMediaExclusion(mediaFile.id)}
                          title={isExcluded ? 'Click to include in voice changing' : 'Click to exclude from voice changing'}
                        >
                          {isVideoItem ? (
                            <video
                              src={src}
                              className="w-full h-full object-cover"
                              playsInline
                              muted
                              loop
                              onError={handleMediaLoadError}
                            />
                          ) : isAudioItem ? (
                            <div className="w-full h-full flex items-center justify-center px-1">
                              <audio
                                src={src}
                                className="w-full"
                                controls
                                onError={handleMediaLoadError}
                              />
                            </div>
                          ) : (
                            <img
                              src={src}
                              alt={mediaFile.name || `Input file ${mediaFile.id}`}
                              className="w-full h-full object-cover"
                              onError={handleMediaLoadError}
                            />
                          )}
                          {isExcluded && (
                            <div className="absolute inset-0 flex items-center justify-center bg-red-500/40 rounded-lg">
                              <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 text-red-400" viewBox="0 0 20 20" fill="currentColor">
                                <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                              </svg>
                            </div>
                          )}
                          {!isExcluded && (
                            <div className="absolute top-1.5 right-1.5 rounded-full p-0.5 opacity-0 group-hover:opacity-100 transition-opacity" style={{ background: 'var(--editor-text-muted)', color: 'var(--editor-bg-primary)' }}>
                              <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor">
                                <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                              </svg>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                {/* <label className="editor-label" htmlFor={`voice-${step.id}`}>Voice</label> */}
                <div className="flex items-center gap-2">
                  <RichSelect
                    id={`voice-${step.id}`}
                    value={inputValues['voice_id'] || ''}
                    onChange={(nextValue) => onInputChange('voice_id', nextValue)}
                    className="editor-select flex-1"
                    disabled={isLoadingVoices}
                    groups={voiceDropdownGroups}
                    placeholder={isLoadingVoices ? 'Loading voices…' : 'Select a voice'}
                  />
                </div>
                {voiceError && (
                  <p className="mt-1 text-xs text-red-400">{voiceError}</p>
                )}
              </div>
              <div>
                <label className="editor-label" htmlFor={`tts-text-${step.id}`}>Script</label>
                <textarea
                  id={`tts-text-${step.id}`}
                  value={inputValues['text'] || ''}
                  onChange={(e) => onInputChange('text', e.target.value)}
                  placeholder="Enter the text you want to synthesize into speech"
                  className="editor-textarea"
                  rows={6}
                />
                <p className="mt-1 text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                  Use tags like [laughs], [excited] with a v3 voice for more expressive delivery.
                </p>
              </div>

              {renderActionDock(
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    disabled={isStepDisabled || !!isActionLoading || executionStatus === 'running' || !hasSelectedInputMedia}
                    title={!hasSelectedInputMedia ? 'Select at least one input media item to change its voice.' : undefined}
                    onClick={() => {
                      if (isStepDisabled || isActionLoading || executionStatus === 'running' || !hasSelectedInputMedia) return;
                      // Switch to voice changer mode
                      if (inputValues['voice_change_mode'] !== 'true') {
                        onInputChange('voice_change_mode', 'true');
                        setGraphDirty(true);
                      }
                      // Small timeout to allow state to settle before action (optional, but safer if state update is async)
                      setTimeout(() => onActionClick(), 0);
                    }}
                    className="editor-btn-secondary text-xs px-3 py-1.5"
                  >
                    {executionStatus === 'running' ? 'Changing voice…' : 'Change Input Voice to Selected Voice'}
                  </button>
                  <button
                    onClick={() => {
                      // Switch to normal TTS mode
                      if (inputValues['voice_change_mode'] === 'true') {
                        onInputChange('voice_change_mode', 'false');
                        setGraphDirty(true);
                      }
                      setTimeout(() => onActionClick(), 0);
                    }}
                    disabled={isStepDisabled || !!isActionLoading || executionStatus === 'running' || hasSelectedInputMedia}
                    title={hasSelectedInputMedia ? 'To generate voice, deselect all input media.' : undefined}
                    className={`flex-1 text-center text-white font-semibold transition-all duration-200 disabled:cursor-not-allowed 
                  ${executionStatus === 'success' ? 'editor-btn-success' : ''}
                  ${executionStatus === 'error' ? 'editor-btn-danger' : ''}
                  ${!executionStatus || executionStatus === 'running' ? 'editor-btn-primary' : ''}
                  ${executionStatus === 'running' || isActionLoading ? 'loading-pulse opacity-90' : ''}`
                    }
                  >
                    {isActionLoading || executionStatus === 'running' ? (
                      <span className="flex items-center justify-center gap-2">
                        <svg className="animate-spin h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path>
                        </svg>
                        <span>{normalizedTitle}...</span>
                      </span>
                    ) : executionStatus === 'success' ? (
                      <span className="flex items-center justify-center gap-2">
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                          <path fillRule="evenodd" d="M4 4a1 1 0 011 1v3a1 1 0 102 0V6.414l2.293 2.293a1 1 0 001.414-1.414L8.414 5H10a1 1 0 100-2H5a1 1 0 00-1 1zm12 12a1 1 0 01-1 1h-5a1 1 0 110-2h1.586l-2.293-2.293a1 1 0 011.414-1.414L14 13.586V12a1 1 0 112 0v4z" clipRule="evenodd" />
                        </svg>
                        <span>Generate Again</span>
                      </span>
                    ) : executionStatus === 'error' ? (
                      <span className="flex items-center justify-center gap-2">
                         <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                           <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                         </svg>
                        <span>Something went wrong - Retry?</span>
                      </span>
                    ) : (
                      <span>{normalizedTitle}</span>
                    )}
                  </button>
                </div>
              )}
            </div>
          );
        }

        // Heuristic: treat pure text-to-image "Generate Images" steps as not
        // consuming input media, even if uploads exist earlier in the workflow.
        // Only style/processing steps should show the generic Input Media list.
        const isManualStyleStepForInputMedia = (() => {
          const title = String(step.title || '').toLowerCase();
          const desc = String(step.description || '').toLowerCase();
          const idLower = String(step.id || '').toLowerCase();

          // Avoid treating generic phrasing like "UGC-style" in generate
          // steps as a true style operation. We only want real
          // style/stylization steps (e.g. "Apply Styles", "Style Video").
          const containsUgcStyleToken =
            title.includes('ugc-style') ||
            desc.includes('ugc-style') ||
            idLower.includes('ugc-style');

          const looksLikeStyle = !containsUgcStyleToken && (
            title.includes('apply styles') ||
            title.includes('style') ||
            title.includes('stylize') ||
            title.includes('blend') ||
            title.includes('composite') ||
            desc.includes('style') ||
            desc.includes('stylize') ||
            desc.includes('blend') ||
            desc.includes('composite') ||
            idLower.includes('style') ||
            idLower.includes('stylize') ||
            idLower.includes('blend') ||
            idLower.includes('composite')
          );

          // Allow both manually created and arranger-generated style steps
          // to surface the Input Media list as long as they clearly look
          // like style/stylization operations.
          return step.component_type === 'button_action' && looksLikeStyle;
        })();

        const isCharacterReplacementStep = (() => {
          const title = String(step.title || '').toLowerCase();
          const desc = String(step.description || '').toLowerCase();
          const idLower = String(step.id || '').toLowerCase();
          return (
            title.includes('character replacement') ||
            desc.includes('character replacement') ||
            idLower.includes('video_character_replace')
          );
        })();

        const _isGenerateLikeForInputMedia = isManualStyleStepForInputMedia || isCharacterReplacementStep || isVideoLipsyncStep || isAutoCaptionStep || isAnalysisStep;

        const showInputMediaList = isManualStyleStepForInputMedia || isCharacterReplacementStep || isVideoLipsyncStep || isAutoCaptionStep || isAnalysisStep;

        return (
          <div className="mt-4">
            {/* Input Media Preview - show media this step will process */}
            {inputMediaForStep && inputMediaForStep.length > 0 && showInputMediaList && (
              <div className="mb-5 p-4 rounded-lg" style={{ background: 'var(--editor-bg-tertiary)' }}>
                <div className="flex items-center justify-between mb-3">
                  <h4 className="section-header mb-0">
                    Input Media ({inputMediaForStep.filter(m => !excludedInputMediaIds?.has(m.id)).length} of {inputMediaForStep.length} selected)
                  </h4>
                  {/* <span className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>Click to exclude from processing</span> */}
                </div>
                <div className="flex flex-wrap gap-3">
                  {inputMediaForStep.map((mediaFile) => {
                    const isExcluded = excludedInputMediaIds?.has(mediaFile.id);
                    const tRaw = mediaFile.type || '';
                    const t = String(tRaw || '').toLowerCase();
                    const pathLower = String(mediaFile.serverFilePath || mediaFile.url || mediaFile.name || '').toLowerCase();
                    const looksVideoByExt = pathLower.endsWith('.mp4') || pathLower.endsWith('.webm') || pathLower.endsWith('.mov');
                    const looksAudioByExt = pathLower.endsWith('.mp3') || pathLower.endsWith('.wav') || pathLower.endsWith('.m4a') || pathLower.endsWith('.ogg');
                    const isVideoItem = t.startsWith('video') || looksVideoByExt;
                    const isAudioItem = t.startsWith('audio') || looksAudioByExt;
                    const src = resolveMediaUrl(preferredMediaSrc(mediaFile as any));

                    return (
                      <div
                        key={mediaFile.id}
                        className={`media-thumb w-20 h-20 ${
                          isExcluded ? 'media-thumb-excluded' : ''
                        }`}
                        draggable={!!onReorderInputMedia}
                        onDragStart={() => handleInputMediaDragStart(mediaFile.id)}
                        onDragOver={(e) => {
                          if (!draggingInputMediaId) return;
                          e.preventDefault();
                        }}
                        onDrop={() => handleInputMediaDropOn(mediaFile.id)}
                        onDragEnd={handleInputMediaDragEnd}
                        onClick={() => onToggleInputMediaExclusion && onToggleInputMediaExclusion(mediaFile.id)}
                        title={isExcluded ? 'Click to include in processing' : 'Click to exclude from processing'}
                      >
                        {isVideoItem ? (
                          <video
                            src={src}
                            className="w-full h-full object-cover"
                            playsInline
                            muted
                            loop
                            onError={handleMediaLoadError}
                          />
                        ) : isAudioItem ? (
                          <div className="w-full h-full flex items-center justify-center px-1">
                            <audio
                              src={src}
                              className="w-full"
                              controls
                              onError={handleMediaLoadError}
                            />
                          </div>
                        ) : (
                          <img
                            src={src}
                            alt={mediaFile.name || `Input file ${mediaFile.id}`}
                            className="w-full h-full object-cover"
                            onError={handleMediaLoadError}
                          />
                        )}
                        {isExcluded && (
                          <div className="absolute inset-0 flex items-center justify-center bg-red-500/40 rounded-lg">
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 text-red-400" viewBox="0 0 20 20" fill="currentColor">
                              <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                            </svg>
                          </div>
                        )}
                        {!isExcluded && (
                          <div className="absolute top-1.5 right-1.5 rounded-full p-0.5 opacity-0 group-hover:opacity-100 transition-opacity" style={{ background: 'var(--editor-text-muted)', color: 'var(--editor-bg-primary)' }}>
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor">
                              <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                            </svg>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            {showModelPicker && (
              <>
              <div ref={topControlsContainerRef} className="mb-4 grid grid-cols-1 gap-3">
                <div className="grid grid-cols-[minmax(8rem,0.42fr)_minmax(0,1fr)] items-start gap-3">
                  <div>
                    {/* <label htmlFor={`provider-${step.id}`} className="editor-label">Provider</label> */}
                    <RichSelect
                      id={`provider-${step.id}`}
                      value={inputValues['provider_id'] || ''}
                      onChange={(pid) => {
                        onInputChange('provider_id', pid);
                        try {
                          const p = (selectableProviders || []).find((x: any) => x.id === pid) || null;
                          const allModels = (p && Array.isArray(p.models)) ? p.models : [];
                          const chosen = allModels.find((m: any) => !isModelDisabledForCurrentContext(m)) || null;
                          onInputChange('model_id', chosen ? chosen.id : '');
                        } catch {}
                      }}
                      options={providerDropdownOptions}
                      placeholder="Select a provider"
                      dense
                    />
                  </div>
                  <div>
                    {/* <label htmlFor={`model-${step.id}`} className="editor-label">Model</label> */}
                    <div className="flex items-stretch gap-2 min-w-0">
                      <div className="flex-1 min-w-0">
                        <RichSelect
                          id={`model-${step.id}`}
                          value={inputValues['model_id'] || ''}
                          onChange={(newModelId) => {
                            const prevModelId = inputValues['model_id'] || '';

                            if (prevModelId && prevModelId !== newModelId && Array.isArray(advancedParams)) {
                              for (const param of advancedParams as any[]) {
                                if (!param) continue;
                                const key = String((param as any).key || '').trim();
                                if (!key) continue;
                                const curVal = inputValues[key];
                                if (curVal !== undefined && curVal !== '') {
                                  onInputChange(key, '');
                                }
                              }
                            }

                            onInputChange('model_id', newModelId);
                          }}
                          groups={modelDropdownGroups}
                          placeholder="Select a model"
                          className="min-w-0"
                        />
                      </div>
                      {!shouldSplitTopControlRows && aspectRatioOptions.length > 0 && (
                        <div className="shrink-0" style={{ width: '5.5rem' }}>
                          <RichSelect
                          id={`aspect-ratio-${step.id}`}
                          value={selectedAspectRatioValue}
                          onChange={(nextValue) => onInputChange('aspect_ratio', nextValue)}
                          options={aspectRatioDropdownOptions}
                          placeholder="Aspect ratio"
                          dense={true}
                        />
                        </div>
                      )}
                      {!shouldSplitTopControlRows && durationParam && durationOptions.length > 0 && (
                        <div className="shrink-0" style={{ width: '5rem' }}>
                          <RichSelect
                          id={`duration-${step.id}`}
                          value={selectedDurationValue}
                          onChange={(nextValue) => onInputChange(String((durationParam as any).key || 'duration'), nextValue)}
                          options={durationDropdownOptions}
                          placeholder="Duration"
                          dense={true}
                        />
                        </div>
                      )}
                      {!shouldSplitTopControlRows && resolutionParam && resolutionOptions.length > 0 && (
                        <div className="shrink-0" style={{ width: resolutionControlWidth }}>
                          <RichSelect
                          id={`resolution-${step.id}`}
                          value={selectedResolutionValue}
                          onChange={(nextValue) => onInputChange(String((resolutionParam as any).key || 'resolution'), nextValue)}
                          options={resolutionDropdownOptions}
                          placeholder={resolutionControlTitle}
                          dense={true}
                        />
                        </div>
                      )}
                      {!shouldSplitTopControlRows && resolutionParam && resolutionOptions.length === 0 && selectedResolutionValue && (
                        <div className="shrink-0" style={{ width: resolutionControlWidth }}>
                          <input
                            id={`resolution-${step.id}`}
                            type="text"
                            value={selectedResolutionValue}
                            onChange={(e) => onInputChange(String((resolutionParam as any).key || 'resolution'), e.target.value)}
                            placeholder={resolutionControlTitle}
                            className="w-full min-h-[50px] rounded-2xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400/60"
                            style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                          />
                        </div>
                      )}
                      {!shouldSplitTopControlRows && outputQualityParam && outputQualityOptions.length > 0 && selectedOutputQualityValue && (
                        <div className="shrink-0" style={{ width: outputQualityControlWidth }}>
                          <RichSelect
                          id={`output-quality-${step.id}`}
                          value={selectedOutputQualityValue}
                          onChange={(nextValue) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), nextValue)}
                          options={outputQualityDropdownOptions}
                          placeholder="Quality"
                          dense={true}
                        />
                        </div>
                      )}
                      {!shouldSplitTopControlRows && outputQualityParam && outputQualityOptions.length === 0 && selectedOutputQualityValue && (
                        <div className="shrink-0" style={{ width: outputQualityControlWidth }}>
                          <input
                            id={`output-quality-${step.id}`}
                            type="number"
                            value={selectedOutputQualityValue}
                            min={typeof (outputQualityParam as any)?.minimum === 'number' ? (outputQualityParam as any).minimum : undefined}
                            max={typeof (outputQualityParam as any)?.maximum === 'number' ? (outputQualityParam as any).maximum : undefined}
                            onChange={(e) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), e.target.value)}
                            placeholder="Quality"
                            className="h-[50px] w-full rounded-2xl px-3 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400/60"
                            style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                          />
                        </div>
                      )}
                      {!shouldSplitTopControlRows && shouldShowAdvancedButton && (
                        <button
                          type="button"
                          onClick={() => setIsAdvancedOpen(true)}
                          className="editor-btn-secondary text-xs shrink-0 flex items-center justify-center"
                          style={{ width: '2.75rem', padding: 0, background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                          title="Advanced settings"
                        >
                          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                {shouldSplitTopControlRows && (aspectRatioOptions.length > 0 || (durationParam && durationOptions.length > 0) || (resolutionParam && (resolutionOptions.length > 0 || selectedResolutionValue)) || (outputQualityParam && selectedOutputQualityValue) || shouldShowAdvancedButton) && (
                  shouldSplitTopControlRows ? (
                  <div className="flex flex-wrap items-stretch gap-2">
                    {aspectRatioOptions.length > 0 && (
                      <div className="flex-1 min-w-[5.5rem]">
                        <RichSelect
                        id={`aspect-ratio-${step.id}`}
                        value={selectedAspectRatioValue}
                        onChange={(nextValue) => onInputChange('aspect_ratio', nextValue)}
                        options={aspectRatioDropdownOptions}
                        placeholder="Aspect ratio"
                        dense={true}
                      />
                      </div>
                    )}
                    {durationParam && durationOptions.length > 0 && (
                      <div className="flex-1 min-w-[5rem]">
                        <RichSelect
                        id={`duration-${step.id}`}
                        value={selectedDurationValue}
                        onChange={(nextValue) => onInputChange(String((durationParam as any).key || 'duration'), nextValue)}
                        options={durationDropdownOptions}
                        placeholder="Duration"
                        dense={true}
                      />
                      </div>
                    )}
                    {resolutionParam && resolutionOptions.length > 0 && (
                      <div className="flex-1" style={{ minWidth: resolutionControlWidth }}>
                        <RichSelect
                        id={`resolution-${step.id}`}
                        value={selectedResolutionValue}
                        onChange={(nextValue) => onInputChange(String((resolutionParam as any).key || 'resolution'), nextValue)}
                        options={resolutionDropdownOptions}
                        placeholder={resolutionControlTitle}
                        dense={true}
                      />
                      </div>
                    )}
                    {resolutionParam && resolutionOptions.length === 0 && selectedResolutionValue && (
                      <div className="flex-1" style={{ minWidth: resolutionControlWidth }}>
                        <input
                          id={`resolution-${step.id}`}
                          type="text"
                          value={selectedResolutionValue}
                          onChange={(e) => onInputChange(String((resolutionParam as any).key || 'resolution'), e.target.value)}
                          placeholder={resolutionControlTitle}
                          className="w-full min-h-[50px] rounded-2xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400/60"
                          style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                        />
                      </div>
                    )}
                    {outputQualityParam && outputQualityOptions.length > 0 && selectedOutputQualityValue && (
                      <div className="flex-1" style={{ minWidth: outputQualityControlWidth }}>
                        <RichSelect
                        id={`output-quality-${step.id}`}
                        value={selectedOutputQualityValue}
                        onChange={(nextValue) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), nextValue)}
                        options={outputQualityDropdownOptions}
                        placeholder="Quality"
                        dense={true}
                      />
                      </div>
                    )}
                    {outputQualityParam && outputQualityOptions.length === 0 && selectedOutputQualityValue && (
                      <div className="flex-1" style={{ minWidth: outputQualityControlWidth }}>
                        <input
                          id={`output-quality-${step.id}`}
                          type="number"
                          value={selectedOutputQualityValue}
                          min={typeof (outputQualityParam as any)?.minimum === 'number' ? (outputQualityParam as any).minimum : undefined}
                          max={typeof (outputQualityParam as any)?.maximum === 'number' ? (outputQualityParam as any).maximum : undefined}
                          onChange={(e) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), e.target.value)}
                          placeholder="Quality"
                          className="h-[50px] w-full rounded-2xl px-3 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400/60"
                          style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                        />
                      </div>
                    )}
                    {shouldShowAdvancedButton && (
                      <div className="flex-1 min-w-[2.75rem]">
                        <button
                          type="button"
                          onClick={() => setIsAdvancedOpen(true)}
                          className="editor-btn-secondary text-xs flex h-full min-h-[50px] w-full items-center justify-center"
                          style={{ padding: 0, background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                          title="Advanced settings"
                        >
                          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>
                        </button>
                      </div>
                    )}
                  </div>
                  ) : (
                  <div className="flex items-stretch gap-2 min-w-0">
                    {aspectRatioOptions.length > 0 && (
                      <div className="shrink-0" style={{ width: '5.5rem' }}>
                        <RichSelect
                        id={`aspect-ratio-${step.id}`}
                        value={selectedAspectRatioValue}
                        onChange={(nextValue) => onInputChange('aspect_ratio', nextValue)}
                        options={aspectRatioDropdownOptions}
                        placeholder="Aspect ratio"
                        dense={true}
                      />
                      </div>
                    )}
                    {durationParam && durationOptions.length > 0 && (
                      <div className="flex-1 min-w-[5rem]">
                        <RichSelect
                        id={`duration-${step.id}`}
                        value={selectedDurationValue}
                        onChange={(nextValue) => onInputChange(String((durationParam as any).key || 'duration'), nextValue)}
                        options={durationDropdownOptions}
                        placeholder="Duration"
                        dense={true}
                      />
                      </div>
                    )}
                    {resolutionParam && resolutionOptions.length > 0 && (
                      <div className="flex-1" style={{ minWidth: resolutionControlWidth }}>
                        <RichSelect
                        id={`resolution-${step.id}`}
                        value={selectedResolutionValue}
                        onChange={(nextValue) => onInputChange(String((resolutionParam as any).key || 'resolution'), nextValue)}
                        options={resolutionDropdownOptions}
                        placeholder={resolutionControlTitle}
                        dense={true}
                      />
                      </div>
                    )}
                    {resolutionParam && resolutionOptions.length === 0 && selectedResolutionValue && (
                      <div className="flex-1" style={{ minWidth: resolutionControlWidth }}>
                        <input
                          id={`resolution-${step.id}`}
                          type="text"
                          value={selectedResolutionValue}
                          onChange={(e) => onInputChange(String((resolutionParam as any).key || 'resolution'), e.target.value)}
                          placeholder={resolutionControlTitle}
                          className="w-full min-h-[50px] rounded-2xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400/60"
                          style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                        />
                      </div>
                    )}
                    {outputQualityParam && outputQualityOptions.length > 0 && selectedOutputQualityValue && (
                      <div className="flex-1" style={{ minWidth: outputQualityControlWidth }}>
                        <RichSelect
                        id={`output-quality-${step.id}`}
                        value={selectedOutputQualityValue}
                        onChange={(nextValue) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), nextValue)}
                        options={outputQualityDropdownOptions}
                        placeholder="Quality"
                        dense={true}
                      />
                      </div>
                    )}
                    {outputQualityParam && outputQualityOptions.length === 0 && selectedOutputQualityValue && (
                      <div className="flex-1" style={{ minWidth: outputQualityControlWidth }}>
                        <input
                          id={`output-quality-${step.id}`}
                          type="number"
                          value={selectedOutputQualityValue}
                          min={typeof (outputQualityParam as any)?.minimum === 'number' ? (outputQualityParam as any).minimum : undefined}
                          max={typeof (outputQualityParam as any)?.maximum === 'number' ? (outputQualityParam as any).maximum : undefined}
                          onChange={(e) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), e.target.value)}
                          placeholder="Quality"
                          className="h-[50px] w-full rounded-2xl px-3 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400/60"
                          style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                        />
                      </div>
                    )}
                    {shouldShowAdvancedButton && (
                      <button
                        type="button"
                        onClick={() => setIsAdvancedOpen(true)}
                        className="editor-btn-secondary text-xs shrink-0 flex items-center justify-center"
                        style={{ width: '2.75rem', padding: 0, background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                        title="Advanced settings"
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>
                      </button>
                    )}
                  </div>
                  )
                )}
              </div>
              {!isVideoLipsyncStep && wantsPrompt && promptParamKeys.length > 0 && (
                <div className="space-y-4 mt-4">
                  {promptParamKeys.map((paramKey) => {
                    const params = Array.isArray(step.required_parameters) ? (step.required_parameters as any[]) : [];
                    const meta = params.find((p: any) => String((p?.key ?? '') as string) === paramKey) as any;
                    const label = (meta?.label as string) || 'Prompt';
                    const id = `${step.id}-${paramKey}`;
                    const placeholder = meta?.default_value
                      ? String(meta.default_value)
                      : 'Describe what to generate or the operation to perform';

                    const isStyleStep = (() => {
                      const title = String(step.title || '').toLowerCase();
                      const desc = String(step.description || '').toLowerCase();
                      const idLower = String(step.id || '').toLowerCase();
                      const looksLikeStyle =
                        title.includes('apply styles') ||
                        title.includes('style') ||
                        desc.includes('style') ||
                        idLower.includes('style');

                      // Treat as a style step when it clearly looks like a style/apply-styles
                      // operation and it is a processing (button_action) step, excluding
                      // video-style steps (which use media_type="video").
                      return step.component_type === 'button_action' && looksLikeStyle && !isVideoStep;
                    })();

                    const isGenerateStep = (() => {
                      const title = String(step.title || '').toLowerCase();
                      const desc = String(step.description || '').toLowerCase();
                      const idLower = String(step.id || '').toLowerCase();
                      const looksLikeGenerate =
                        title.includes('generate images') ||
                        title === 'generate' ||
                        title.includes('generate images') ||
                        desc.includes('generate images') ||
                        (idLower.includes('generate') && !idLower.includes('video'));
                      return step.component_type === 'button_action' && looksLikeGenerate && !isVideoStep;
                    })();

                    const chainFlagKey = 'chain_prompts';
                    const chainEnabled = inputValues[chainFlagKey] === 'true';

                    const blendFlagKey = `blend_images_${step.id}`;
                    const blendEnabledRaw = inputValues[blendFlagKey];
                    const blendEnabled = blendEnabledRaw === 'true';

                    const effectiveInputCount = (inputMediaForStep || []).filter(m => !excludedInputMediaIds?.has(m.id)).length;
                    const canBlend = isStyleStep && effectiveInputCount >= 2;

                    const showChainToggle = (isStyleStep || isGenerateStep || isVideoStyleStep);
                    const showBlendToggle = isStyleStep;

                    const handleToggleChain = () => {
                      const nextVal = chainEnabled ? 'false' : 'true';
                      if (!chainEnabled && blendEnabled) {
                        onInputChange(blendFlagKey, 'false');
                      }
                      onInputChange(chainFlagKey, nextVal);
                      setGraphDirty(true);
                    };

                    const handleToggleBlend = () => {
                      if (!canBlend) return;
                      const nextVal = blendEnabled ? 'false' : 'true';
                      if (!blendEnabled && chainEnabled) {
                        onInputChange(chainFlagKey, 'false');
                      }
                      onInputChange(blendFlagKey, nextVal);
                      setGraphDirty(true);
                    };

                    return (
                      <div key={paramKey}>
                        <div className="flex items-center justify-between mb-1">
                          <label htmlFor={id} className="editor-label mb-0">{label}</label>
                          {showChainToggle && (
                            <div className="flex items-center gap-2 ml-2">
                              <button
                                type="button"
                                onClick={handleToggleChain}
                                className="inline-flex items-center text-xs px-2 py-1 rounded-full transition-colors"
                                title={chainEnabled
                                  ? 'Generate each prompt sequentially, using the previous image as the starting point for the next.'
                                  : 'Turn on to chain prompts so each new style builds on the previous image instead of starting from scratch.'}
                                style={{ background: chainEnabled ? 'var(--editor-accent-subtle)' : 'var(--editor-bg-tertiary)', color: 'var(--editor-text-secondary)' }}
                              >
                                <span
                                  className="mr-1 inline-flex h-3 w-6 rounded-full transition-colors relative"
                                  style={{ background: chainEnabled ? 'var(--editor-text-muted)' : 'var(--editor-bg-secondary)' }}
                                >
                                  <span
                                    className={`absolute top-0.5 h-2 w-2 rounded-full bg-white transform transition-transform
                                      ${chainEnabled ? 'translate-x-3' : 'translate-x-0.5'}`}
                                  />
                                </span>
                                Chain prompts
                              </button>
                              {showBlendToggle && (
                                <button
                                  type="button"
                                  onClick={handleToggleBlend}
                                  disabled={!canBlend}
                                  className="inline-flex items-center text-xs px-2 py-1 rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                  style={{ background: blendEnabled ? 'var(--editor-accent-subtle)' : 'var(--editor-bg-tertiary)', color: 'var(--editor-text-secondary)' }}
                                  title={canBlend
                                    ? 'Blend all selected input images into a single composite result using a multi-image model.'
                                    : 'Add at least two input images (and don\'t exclude them) to enable blending.'}
                                >
                                  <span
                                    className="mr-1 inline-flex h-3 w-6 rounded-full transition-colors relative"
                                    style={{ background: blendEnabled ? 'var(--editor-text-muted)' : 'var(--editor-bg-secondary)' }}
                                  >
                                    <span
                                      className={`absolute top-0.5 h-2 w-2 rounded-full bg-white transform transition-transform
                                        ${blendEnabled ? 'translate-x-3' : 'translate-x-0.5'}`}
                                    />
                                  </span>
                                  Blend images
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        {/* Multi-prompt input: each line is a separate bordered input */}
                        {(() => {
                          const rawValue = inputValues[paramKey] || '';
                          const lines = rawValue ? rawValue.split('\n') : [''];

                          let _videoStyleSummary: string | null = null;
                          let _videoStyleError: string | null = null;
                          if (isVideoStyleStep) {
                            const providerId = inputValues['provider_id'];
                            const modelId = inputValues['model_id'];
                            let styleType: string | null = null;
                            const allProviders = Array.isArray(providers) ? (providers as any[]) : [];
                            const provider = allProviders.find((x: any) => x && x.id === providerId) || allProviders[0];
                            const models = provider && Array.isArray((provider as any).models) ? (provider as any).models : [];
                            const modelMeta = models.find((m: any) => m && m.id === modelId);
                            if (modelMeta && typeof (modelMeta as any).video_style_type === 'string') {
                              styleType = String((modelMeta as any).video_style_type);
                            }
                            let typeAMultiImageMode: TypeAMultiImageMode | null = null;
                            if (modelMeta && typeof (modelMeta as any).type_a_multi_image_mode === 'string') {
                              typeAMultiImageMode = normalizeTypeAMultiImageMode(
                                modelId,
                                String((modelMeta as any).type_a_multi_image_mode),
                              );
                            }

                            const mediaForStep = Array.isArray(inputMediaForStep) ? (inputMediaForStep as any[]) : [];
                            const imageExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
                            let imageCount = 0;
                            for (const m of mediaForStep) {
                              if (!m || !m.url) continue;
                              const url = String(m.url as any);
                              const idx = url.lastIndexOf('.');
                              const ext = idx >= 0 ? url.slice(idx).toLowerCase() : '';
                              if (imageExts.has(ext) && !(excludedInputMediaIds && excludedInputMediaIds.has(m.id))) {
                                imageCount += 1;
                              }
                            }

                            // Compute the effective prompt count, treating deselected prompts
                            // the same as deleted prompts for the video style summary.
                            const nonEmptyLines = lines
                              .map((l, idx) => ({
                                idx,
                                text: l.replace(new RegExp(SOFT_PROMPT_NEWLINE, 'g'), '').trim(),
                              }))
                              .filter(({ text }) => text.length > 0);

                            const effectivePromptLines = nonEmptyLines.filter(({ idx }) => {
                              return !(excludedPromptLineIndexes && excludedPromptLineIndexes.has(idx));
                            });

                            const promptCount = effectivePromptLines.length;
                            if (styleType) {
                              const plan = planVideoStyleExecutionClient(styleType, imageCount, promptCount, chainEnabled, typeAMultiImageMode);
                              if (plan.ok) {
                                _videoStyleSummary = plan.summary;
                              } else if (plan.error) {
                                _videoStyleError = plan.error;
                              }
                            }
                          }

                          const updateLine = (index: number, newValue: string) => {
                            // Store "soft" newlines inside a single prompt using a
                            // placeholder character so backend still treats real '\n'
                            // as the delimiter between prompts.
                            const safeVal = newValue.replace(/\n/g, SOFT_PROMPT_NEWLINE);
                            const updated = [...lines];
                            updated[index] = safeVal;
                            onInputChange(paramKey, updated.join('\n'));
                          };

                          const addLine = () => {
                            const updated = [...lines, ''];
                            onInputChange(paramKey, updated.join('\n'));
                          };
                          
                          const removeLine = (index: number) => {
                            if (lines.length <= 1) return;
                            const updated = lines.filter((_, i) => i !== index);
                            onInputChange(paramKey, updated.join('\n'));
                          };

                          return (
                            <div className="space-y-2">
                              {lines.map((line, idx) => {
                                const isHighlighted = hoveredPromptIndex === idx;
                                const isExcluded = excludedPromptLineIndexes ? excludedPromptLineIndexes.has(idx) : false;
                                console.log('[StepCard] Rendering prompt line:', { idx, isExcluded, hasCallback: typeof onTogglePromptLineExclusion === 'function' });
                                return (
                                  <div
                                    key={idx}
                                    className="rounded-lg transition-all duration-200"
                                    style={{
                                      background: isHighlighted
                                        ? 'var(--editor-accent-subtle)'
                                        : isExcluded
                                          ? 'var(--editor-bg-secondary)'
                                          : 'var(--editor-bg-tertiary)',
                                      opacity: isExcluded ? 0.7 : 1,
                                      boxShadow: isHighlighted ? '0 0 0 1px rgba(167, 139, 250, 0.35), 0 0 0 4px rgba(167, 139, 250, 0.12)' : 'none',
                                      transform: isHighlighted ? 'translateY(-1px)' : 'translateY(0)',
                                    }}
                                  >
                                    {/* Header with number badge and control buttons */}
                                    <div className="flex items-center justify-between px-3 pt-2 pb-1">
                                      <span
                                        className="flex-shrink-0 w-6 h-6 flex items-center justify-center rounded-full text-xs font-medium"
                                        style={{
                                          background: isHighlighted ? 'var(--editor-text-primary)' : 'var(--editor-bg-secondary)',
                                          color: isHighlighted ? 'var(--editor-bg-primary)' : 'var(--editor-text-muted)',
                                        }}
                                      >
                                        {idx + 1}
                                      </span>
                                      <div className="flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            console.log('[StepCard] Toggle prompt exclusion clicked:', { idx, isExcluded, hasCallback: typeof onTogglePromptLineExclusion === 'function' });
                                            if (typeof onTogglePromptLineExclusion === 'function') {
                                              onTogglePromptLineExclusion(idx);
                                            } else {
                                              console.log('[StepCard] onTogglePromptLineExclusion is not a function');
                                            }
                                          }}
                                          className="w-6 h-6 flex items-center justify-center rounded-md transition-all hover:scale-110"
                                          title={isExcluded ? 'Excluded from processing – click to include this prompt again' : 'Included in processing – click to exclude this prompt'}
                                          style={{
                                            background: isExcluded ? '#fee2e2' : '#d1fae5',
                                            color: isExcluded ? '#ef4444' : '#10b981',
                                          }}
                                        >
                                          {isExcluded ? (
                                            <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor">
                                              <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                                            </svg>
                                          ) : (
                                            <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor">
                                              <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                                            </svg>
                                          )}
                                        </button>
                                        {lines.length > 1 && (
                                          <button
                                            type="button"
                                            onClick={() => removeLine(idx)}
                                            className="w-6 h-6 flex items-center justify-center rounded-md hover:text-red-400 hover:bg-red-500/10 transition-all hover:scale-110"
                                            style={{ color: 'var(--editor-text-muted)' }}
                                            title="Remove this prompt"
                                          >
                                            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                              <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                                            </svg>
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                    {/* Textarea content */}
                                    <div className="px-3 pb-3">
                                      <textarea
                                        id={idx === 0 ? id : `${id}-${idx}`}
                                        value={line.split(SOFT_PROMPT_NEWLINE).join('\n')}
                                        onChange={(e) => updateLine(idx, e.target.value)}
                                        placeholder={idx === 0 ? placeholder : `Prompt ${idx + 1}...`}
                                        className="w-full bg-transparent border-none outline-none text-sm resize-y min-h-[80px] scrollbar-auto-hide"
                                        style={{ color: 'var(--editor-text-primary)' }}
                                        rows={4}
                                        onKeyDown={(e) => {
                                          // Bare Enter adds a new prompt line; Shift+Enter
                                          // should behave like a normal newline within this
                                          // textarea so users can format a single prompt.
                                          if (e.key === 'Enter' && !e.shiftKey) {
                                            e.preventDefault();
                                            addLine();
                                          }
                                        }}
                                      />
                                    </div>
                                  </div>
                                );
                              })}
                              <button
                                type="button"
                                onClick={addLine}
                                className="w-full py-2 px-3 rounded-lg text-sm hover:opacity-80 transition-colors flex items-center justify-center gap-2"
                                style={{ color: 'var(--editor-text-muted)' }}
                              >
                                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                  <path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" />
                                </svg>
                                Add another prompt
                              </button>
                              {isVideoStyleStep && videoStyleClientPlan && (
                                <div
                                  className="mt-1 text-xs rounded-md px-2 py-1"
                                  style={{
                                    background: 'var(--editor-bg-tertiary)',
                                    color: videoStyleClientPlan.error
                                      ? '#fca5a5'
                                      : 'var(--editor-text-muted)',
                                  }}
                                >
                                  {videoStyleClientPlan.error
                                    ? `Video style: ${videoStyleClientPlan.error}`
                                    : videoStyleClientPlan.summary}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    );
                  })}
                </div>
              )}
              </>
              )}
            {renderActionDock(
              <>
                {(isActionLoading || executionStatus === 'running') ? (
                  <div className="flex gap-1.5 w-full">
                    <button
                      disabled
                      className="flex-1 text-white font-semibold transition-all duration-200 editor-btn-primary loading-pulse opacity-90 disabled:cursor-not-allowed rounded-l-lg rounded-r-none"
                    >
                      <span className="flex items-center justify-center gap-2">
                        <svg className="animate-spin h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path>
                        </svg>
                        <span>{normalizedTitle}...</span>
                      </span>
                    </button>
                    {onCancelExecution && (
                      <button
                        onClick={(e) => { e.stopPropagation(); onCancelExecution(); }}
                        className="px-3 text-white font-semibold transition-all duration-200 rounded-r-lg rounded-l-none hover:brightness-110"
                        style={{ background: 'var(--editor-error, #ef4444)' }}
                        title="Cancel execution (1 credit fee)"
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                          <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                        </svg>
                      </button>
                    )}
                  </div>
                ) : (
                  <button
                    onClick={() => {
                      const plan: any = videoStyleClientPlan;
                      const hasPlanError =
                        isVideoStyleStep && plan && plan.ok === false && typeof plan.error === 'string' && plan.error.length > 0;
                      if (hasPlanError) {
                        return;
                      }

                      const isComplexVideoStyle =
                        isVideoStyleStep &&
                        plan &&
                        plan.ok &&
                        typeof plan.promptCount === 'number' &&
                        typeof plan.imageCount === 'number' &&
                        plan.promptCount > 1 &&
                        plan.imageCount > 1;

                      if (isComplexVideoStyle) {
                        setIsVideoStyleConfirmOpen(true);
                        return;
                      }

                      onActionClick();
                    }}
                    disabled={
                      isStepDisabled ||
                      !!isActionLoading ||
                      (isVideoStyleStep && videoStyleClientPlan !== null && videoStyleClientPlan.ok === false)
                    }
                    className={`w-full text-white font-semibold transition-all duration-200 disabled:cursor-not-allowed 
                      ${executionStatus === 'success' ? 'editor-btn-success' : ''}
                      ${executionStatus === 'error' ? 'editor-btn-danger' : ''}
                      ${!executionStatus ? 'editor-btn-primary' : ''}`
                    }
                  >
                    {executionStatus === 'success' ? (
                      <span className="flex items-center justify-center gap-2">
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                          <path fillRule="evenodd" d="M4 4a1 1 0 011 1v3a1 1 0 102 0V6.414l2.293 2.293a1 1 0 001.414-1.414L8.414 5H10a1 1 0 100-2H5a1 1 0 00-1 1zm12 12a1 1 0 01-1 1h-5a1 1 0 110-2h1.586l-2.293-2.293a1 1 0 011.414-1.414L14 13.586V12a1 1 0 112 0v4z" clipRule="evenodd" />
                        </svg>
                        <span>Generate Again</span>
                      </span>
                    ) : executionStatus === 'error' ? (
                      <span className="flex items-center justify-center gap-2">
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                          <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                        </svg>
                        <span>Something went wrong - Retry?</span>
                      </span>
                    ) : (
                      <span>{normalizedTitle}</span>
                    )}
                  </button>
                )}
                {(isActionLoading || executionStatus === 'running') && (
                  <p className="mt-2 text-xs" style={{ color: 'var(--editor-text-muted)' }}>Executing action. This may take a moment...</p>
                )}
              </>,
              true
            )}

            {analysisPrompts && (analysisPrompts.imagePrompts.length > 0 || analysisPrompts.videoPrompts.length > 0) && (
              <div className="mt-6 p-4 rounded-lg" style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}>
                <h4 className="text-sm font-medium mb-3" style={{ color: 'var(--editor-text-primary)' }}>
                  Analysis Results — Copy prompts below
                </h4>
                {analysisPrompts.imagePrompts.length > 0 && (
                  <div className="mb-4">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-medium" style={{ color: 'var(--editor-text-secondary)' }}>Image Prompts</span>
                      <button
                        type="button"
                        onClick={() => {
                          const text = analysisPrompts.imagePrompts.join('\n');
                          navigator.clipboard.writeText(text);
                        }}
                        className="text-xs px-2 py-1 rounded transition-colors hover:opacity-80"
                        style={{ background: 'var(--editor-accent-subtle)', color: 'var(--editor-accent)' }}
                      >
                        Copy all
                      </button>
                    </div>
                    <div className="space-y-2">
                      {analysisPrompts.imagePrompts.map((prompt, idx) => (
                        <div
                          key={idx}
                          className="group flex items-start gap-2 p-2 rounded text-sm"
                          style={{ background: 'var(--editor-bg-secondary)' }}
                        >
                          <span className="flex-shrink-0 w-5 h-5 flex items-center justify-center rounded-full text-xs font-medium" style={{ background: 'var(--editor-accent-subtle)', color: 'var(--editor-accent)' }}>
                            {idx + 1}
                          </span>
                          <p className="flex-1 text-xs" style={{ color: 'var(--editor-text-primary)' }}>{prompt}</p>
                          <button
                            type="button"
                            onClick={() => navigator.clipboard.writeText(prompt)}
                            className="flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded"
                            style={{ color: 'var(--editor-text-muted)' }}
                            title="Copy prompt"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                              <path d="M8 3a1 1 0 011-1h2a1 1 0 110 2H9a1 1 0 01-1-1z" />
                              <path d="M6 3a2 2 0 00-2 2v11a2 2 0 002 2h8a2 2 0 002-2V5a2 2 0 00-2-2 3 3 0 01-3 3H9a3 3 0 01-3-3z" />
                            </svg>
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {analysisPrompts.videoPrompts.length > 0 && (
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-medium" style={{ color: 'var(--editor-text-secondary)' }}>Video Prompts</span>
                      <button
                        type="button"
                        onClick={() => {
                          const text = analysisPrompts.videoPrompts.join('\n');
                          navigator.clipboard.writeText(text);
                        }}
                        className="text-xs px-2 py-1 rounded transition-colors hover:opacity-80"
                        style={{ background: 'var(--editor-accent-subtle)', color: 'var(--editor-accent)' }}
                      >
                        Copy all
                      </button>
                    </div>
                    <div className="space-y-2">
                      {analysisPrompts.videoPrompts.map((prompt, idx) => (
                        <div
                          key={idx}
                          className="group flex items-start gap-2 p-2 rounded text-sm"
                          style={{ background: 'var(--editor-bg-secondary)' }}
                        >
                          <span className="flex-shrink-0 w-5 h-5 flex items-center justify-center rounded-full text-xs font-medium" style={{ background: 'var(--editor-accent-subtle)', color: 'var(--editor-accent)' }}>
                            {idx + 1}
                          </span>
                          <p className="flex-1 text-xs" style={{ color: 'var(--editor-text-primary)' }}>{prompt}</p>
                          <button
                            type="button"
                            onClick={() => navigator.clipboard.writeText(prompt)}
                            className="flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded"
                            style={{ color: 'var(--editor-text-muted)' }}
                            title="Copy prompt"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                              <path d="M8 3a1 1 0 011-1h2a1 1 0 110 2H9a1 1 0 01-1-1z" />
                              <path d="M6 3a2 2 0 00-2 2v11a2 2 0 002 2h8a2 2 0 002-2V5a2 2 0 00-2-2 3 3 0 01-3 3H9a3 3 0 01-3-3z" />
                            </svg>
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Before/After preview for AI Fill, grouped by generation rows */}
            {!hidePreview && previewGroups.length > 0 && (
              <div className="mt-5">
                <div className="flex items-center justify-between mb-2">
                  <h4 className="text-sm font-medium" style={{ color: 'var(--editor-text-primary)' }}>Results</h4>
                  {(() => {
                    const allItems = previewGroups.flatMap(([_, items]) => items);
                    const selectedCount = allItems.filter((m: any) => (m as any)?.selected).length;
                    const totalCount = allItems.length;
                    const firstItem: any = allItems[0] || null;
                    const meta: any = firstItem && (firstItem as any).metadata ? (firstItem as any).metadata : {};
                    const metaModelId: string = (meta && meta.model_id) || '';
                    const modelIdRaw: string = String(metaModelId || '').trim();
                    const modelLabel: string = modelIdRaw ? (modelIdRaw.split('/').pop() || modelIdRaw) : '';

                    const rightLabel = selectedCount > 0
                      ? `${selectedCount} of ${totalCount} selected`
                      : (totalCount > 0 ? 'Select images to continue' : '');

                    if (!rightLabel && !modelLabel) return null;

                    return (
                      <div className="flex flex-col items-end gap-1 text-right">
                        {rightLabel && (
                          <span
                            className={`text-xs px-2 py-1 rounded-full ${
                              selectedCount > 0
                                ? 'bg-gray-800 text-gray-300 font-medium'
                                : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400'
                            }`}
                          >
                            {rightLabel}
                          </span>
                        )}
                        
                      </div>
                    );
                  })()}
                </div>
                <div className="space-y-4">
                  {previewGroups.map(([gkey, items], gi) => {
                    const firstItem = items[0];
                    const meta = (firstItem as any)?.metadata;
                    return (
                    <div key={gkey} className="space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-2">
                          <span>Generation {gi + 1}</span>
                          {meta && meta.model_id && (
                            <span className="text-gray-400 dark:text-gray-500">·</span>
                          )}
                          {meta && meta.model_id && (
                            <span className="font-medium">{meta.model_id.split('/').pop() || meta.model_id}</span>
                          )}
                        </div>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {items.map((m: any, i: number) => {
                          const typeLower = String((m as any)?.type || '').toLowerCase();
                          const isVideoItem = isVideoStep || typeLower.startsWith('video');
                          const isAudioItem = isAudioStep || typeLower.startsWith('audio');
                          return (
                          <div
                            key={m.id}
                            className="relative rounded-xl overflow-hidden group"
                            style={{ background: 'var(--editor-bg-tertiary)' }}
                          >
                            {(m as any)?.selected && (
                              <div className="absolute top-2 right-2 z-20 rounded-full p-1" style={{ background: 'var(--editor-text-muted)', color: 'var(--editor-bg-primary)' }}>
                                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                  <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                                </svg>
                              </div>
                            )}
                            <div className="absolute inset-0 bg-black/70 backdrop-blur-sm opacity-0 group-hover:opacity-100 transition-all z-10 flex items-center justify-center gap-3">
                              <button
                                onClick={() => { setPreviewGroupKey(String(gkey)); setPreviewIndex(i); setIsPreviewOpen(true); }}
                                className="px-3 py-2 bg-white/10 hover:bg-white/20 text-white rounded-lg text-sm font-medium flex items-center gap-1.5 transition-all"
                              >
                                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                  <path d="M10 12a2 2 0 100-4 2 2 0 000 4z" />
                                  <path fillRule="evenodd" d="M.458 10C1.732 5.943 5.522 3 10 3s8.268 2.943 9.542 7c-1.274 4.057-5.064 7-9.542 7S1.732 14.057.458 10zM14 10a4 4 0 11-8 0 4 4 0 018 0z" clipRule="evenodd" />
                                </svg>
                                Preview
                              </button>
                              {onMediaToggleSelection && (
                                <button
                                  onClick={() => onMediaToggleSelection(m.id)}
                                  className="px-3 py-2 rounded-lg text-sm font-medium flex items-center gap-1.5 transition-all"
                                  style={(m as any)?.selected 
                                    ? { background: 'var(--editor-text-primary)', color: 'var(--editor-bg-primary)' }
                                    : { background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-secondary)' }
                                  }
                                >
                                  {(m as any)?.selected ? (
                                    <>
                                      <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                        <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                                      </svg>
                                      Selected
                                    </>
                                  ) : (
                                    <>
                                      <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                        <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-11a1 1 0 10-2 0v3.586L7.707 9.293a1 1 0 00-1.414 1.414l3 3a1 1 0 001.414 0l3-3a1 1 0 00-1.414-1.414L11 10.586V7z" clipRule="evenodd" />
                                      </svg>
                                      Select
                                    </>
                                  )}
                                </button>
                              )}
                              {onFileDelete && (
                                <button
                                  onClick={(e) => { e.stopPropagation(); onFileDelete(String(m.id)); }}
                                  className="px-3 py-2 rounded-lg text-sm font-medium flex items-center gap-1.5 bg-red-600/80 hover:bg-red-700 text-white transition-all"
                                >
                                  <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                    <path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2h.293l.853 9.447A2 2 0 007.14 17h5.72a2 2 0 001.994-1.553L15.707 6H16a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zm-1 6a1 1 0 112 0v6a1 1 0 11-2 0V8zm4 0a1 1 0 112 0v6a1 1 0 11-2 0V8z" clipRule="evenodd" />
                                  </svg>
                                  Delete
                                </button>
                              )}
                            </div>
                            <div
                              className={`grid grid-cols-1 ${((m as any)?.before_url ? 'md:grid-cols-2' : 'md:grid-cols-1')} cursor-pointer`}
                              onClick={() => { setPreviewGroupKey(String(gkey)); setPreviewIndex(i); setIsPreviewOpen(true); }}
                            >
                              {((m as any)?.before_url) && (
                                <div className="p-2" data-before-col>
                                  <img
                                    src={resolveMediaUrl(m.before_url)}
                                    alt="Before"
                                    className="w-full h-40 object-cover rounded-lg"
                                    onError={(e) => {
                                      try {
                                        const container = (e.currentTarget as HTMLImageElement).closest('[data-before-col]') as HTMLElement | null;
                                        if (container) {
                                          container.style.display = 'none';
                                          const grid = container.parentElement as HTMLElement | null;
                                          if (grid) {
                                            grid.classList.remove('md:grid-cols-2');
                                            grid.classList.add('md:grid-cols-1');
                                          }
                                        }
                                      } catch {
                                        // no-op
                                      }
                                    }}
                                  />
                                </div>
                              )}
                              <div className="p-2">
                                {isVideoItem ? (
                                  <video
                                    src={resolveMediaUrl(preferredMediaSrc(m))}
                                    className="w-full h-40 object-cover rounded-lg"
                                    controls
                                    playsInline
                                    muted
                                    loop
                                  />
                                ) : isAudioItem ? (
                                  <div className="w-full flex flex-col items-start justify-center gap-2">
                                    <audio
                                      src={resolveMediaUrl(preferredMediaSrc(m))}
                                      className="w-full"
                                      controls
                                    />
                                    {m.name && (
                                      <div className="text-xs text-gray-500 truncate" title={m.name}>{m.name}</div>
                                    )}
                                  </div>
                                ) : (
                                  <img src={resolveMediaUrl(preferredMediaSrc(m))} alt="After" className="w-full h-40 object-cover rounded-lg" />
                                )}
                              </div>
                            </div>
                          </div>
                        );})}
                      </div>
                    </div>
                  );})}
                </div>
                {mounted && isPreviewOpen && previewMediaGroup.length > 0 &&
                  createPortal(
                    <div className="fixed inset-0 z-50">
                      <div className="absolute inset-0 bg-black/90 backdrop-blur-sm" onClick={() => setIsPreviewOpen(false)} />
                      <div className="absolute inset-0 flex items-center justify-center p-1 md:p-2">
                        <div className="relative w-[96vw] max-w-[2000px] h-[94vh]">
                          <div className={`relative grid grid-cols-1 ${((previewMediaGroup[previewIndex] as any)?.before_url ? 'md:grid-cols-2' : 'md:grid-cols-1')} gap-4 h-full min-h-0 rounded-2xl p-4 md:p-6`} style={{ background: '#050507', border: '1px solid var(--editor-border)' }}>
                            {((previewMediaGroup[previewIndex] as any)?.before_url) && (
                              <div className="relative w-full h-full min-h-0 rounded-xl overflow-hidden" style={{ background: 'transparent' }} data-before-col>
                                <img
                                  src={resolveMediaUrl((previewMediaGroup[previewIndex] as any)?.before_url)}
                                  alt="Before"
                                  className="absolute inset-0 w-full h-full object-contain"
                                  onError={(e) => {
                                    try {
                                      const container = (e.currentTarget as HTMLImageElement).closest('[data-before-col]') as HTMLElement | null;
                                      if (container) {
                                        container.style.display = 'none';
                                        const grid = container.parentElement as HTMLElement | null;
                                        if (grid) {
                                          grid.classList.remove('md:grid-cols-2');
                                          grid.classList.add('md:grid-cols-1');
                                        }
                                      }
                                    } catch {
                                      // no-op
                                    }
                                  }}
                                />
                              </div>
                            )}
                            <div className="relative w-full h-full min-h-0 rounded-xl overflow-hidden" style={{ background: 'transparent' }}>
                              <div className="absolute top-3 left-3 z-10 flex items-center gap-2">
                                {onFileDelete && (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const current = previewMediaGroup[previewIndex] as any;
                                      if (current && current.id) {
                                        onFileDelete(String(current.id));
                                      }
                                      setIsPreviewOpen(false);
                                    }}
                                    className="text-xs px-2.5 py-1.5 rounded-full bg-red-600/80 hover:bg-red-700 text-white border border-red-500/80"
                                  >
                                    Delete
                                  </button>
                                )}
                              </div>
                              {(() => {
                                const current: any = previewMediaGroup[previewIndex] as any;
                                const tLower = String(current?.type || '').toLowerCase();
                                const isVideoPreviewItem = isVideoStep || tLower.startsWith('video');
                                const isAudioPreviewItem = isAudioStep || tLower.startsWith('audio');
                                if (isVideoPreviewItem) {
                                  return (
                                    <video
                                      src={resolveMediaUrl(preferredMediaSrc(current))}
                                      className="absolute inset-0 w-full h-full object-contain"
                                      controls
                                      playsInline
                                      autoPlay
                                      muted
                                      loop
                                    />
                                  );
                                }
                                if (isAudioPreviewItem) {
                                  return (
                                    <div className="absolute inset-0 w-full h-full flex flex-col items-center justify-center gap-4">
                                      <audio
                                        src={resolveMediaUrl(preferredMediaSrc(current))}
                                        className="w-full max-w-xl"
                                        controls
                                        autoPlay
                                      />
                                      {current?.name && (
                                        <div className="text-xs text-gray-400 truncate max-w-xl" title={current.name}>{current.name}</div>
                                      )}
                                    </div>
                                  );
                                }
                                return (
                                  <img
                                    src={resolveMediaUrl(preferredMediaSrc(current))}
                                    alt="After"
                                    className="absolute inset-0 w-full h-full object-contain"
                                  />
                                );
                              })()}
                            </div>
                          </div>
                          <button
                            className="absolute left-4 top-1/2 -translate-y-1/2 p-3 bg-white/10 hover:bg-white/20 text-white rounded-full backdrop-blur-sm border border-white/10 transition-all"
                            onClick={(e) => { e.stopPropagation(); const len = previewMediaGroup.length; if (len) setPreviewIndex((i) => (i - 1 + len) % len); }}
                            aria-label="Previous"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
                          </button>
                          <button
                            className="absolute right-4 top-1/2 -translate-y-1/2 p-3 bg-white/10 hover:bg-white/20 text-white rounded-full backdrop-blur-sm border border-white/10 transition-all"
                            onClick={(e) => { e.stopPropagation(); const len = previewMediaGroup.length; if (len) setPreviewIndex((i) => (i + 1) % len); }}
                            aria-label="Next"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                          </button>
                          <button
                            className="absolute top-4 right-4 p-2.5 bg-white/10 hover:bg-white/20 text-white rounded-full backdrop-blur-sm border border-white/10 transition-all"
                            onClick={() => setIsPreviewOpen(false)}
                            aria-label="Close"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
                          </button>
                        </div>
                      </div>
                    </div>,
                    typeof document !== 'undefined' ? document.body : (null as any)
                  )
                }
              </div>
            )}
          </div>
        );
      case 'input_text':
        return (
          <div className="space-y-4 mt-4">
            {showModelPicker && (
              <div ref={topControlsContainerRef} className="space-y-4">
                <div className="grid grid-cols-[minmax(8rem,0.42fr)_minmax(0,1fr)] items-start gap-3">
                  <div>
                    <label htmlFor={`provider-${step.id}`} className="editor-label">Provider</label>
                    <RichSelect
                      id={`provider-${step.id}`}
                      value={inputValues['provider_id'] || ''}
                      onChange={(pid) => {
                        onInputChange('provider_id', pid);
                        try {
                          const p = (selectableProviders || []).find((x: any) => x.id === pid) || null;
                          const allModels = (p && Array.isArray(p.models)) ? p.models : [];
                          const chosen = allModels.find((m: any) => !isModelDisabledForCurrentContext(m)) || null;
                          onInputChange('model_id', chosen ? chosen.id : '');
                        } catch {}
                      }}
                      options={providerDropdownOptions}
                      placeholder="Select a provider"
                      dense
                    />
                  </div>
                  <div>
                    <label htmlFor={`model-${step.id}`} className="editor-label">Model</label>
                    <div className="flex items-stretch gap-2 min-w-0">
                      <div className="flex-1 min-w-0">
                        <RichSelect
                          id={`model-${step.id}`}
                          value={inputValues['model_id'] || ''}
                          onChange={(newModelId) => {
                            const prevModelId = inputValues['model_id'] || '';

                            if (prevModelId && prevModelId !== newModelId && Array.isArray(advancedParams)) {
                              for (const param of advancedParams as any[]) {
                                if (!param) continue;
                                const key = String((param as any).key || '').trim();
                                if (!key) continue;
                                const curVal = inputValues[key];
                                if (curVal !== undefined && curVal !== '') {
                                  onInputChange(key, '');
                                }
                              }
                            }

                            onInputChange('model_id', newModelId);
                          }}
                          groups={modelDropdownGroups}
                          placeholder="Select a model"
                          className="min-w-0"
                          dense={isVideoLipsyncStep}
                        />
                      </div>
                      {!shouldSplitTopControlRows && aspectRatioOptions.length > 0 && (
                        <div className="shrink-0" style={{ width: '5.5rem' }}>
                          <RichSelect
                          id={`aspect-ratio-${step.id}`}
                          value={selectedAspectRatioValue}
                          onChange={(nextValue) => onInputChange('aspect_ratio', nextValue)}
                          options={aspectRatioDropdownOptions}
                          placeholder="Aspect ratio"
                          dense={true}
                        />
                        </div>
                      )}
                      {!shouldSplitTopControlRows && durationParam && durationOptions.length > 0 && (
                        <div className="shrink-0" style={{ width: '5rem' }}>
                          <RichSelect
                          id={`duration-${step.id}`}
                          value={selectedDurationValue}
                          onChange={(nextValue) => onInputChange(String((durationParam as any).key || 'duration'), nextValue)}
                          options={durationDropdownOptions}
                          placeholder="Duration"
                          dense={true}
                        />
                        </div>
                      )}
                      {!shouldSplitTopControlRows && resolutionParam && resolutionOptions.length > 0 && (
                        <div className="shrink-0" style={{ width: resolutionControlWidth }}>
                          <RichSelect
                          id={`resolution-${step.id}`}
                          value={selectedResolutionValue}
                          onChange={(nextValue) => onInputChange(String((resolutionParam as any).key || 'resolution'), nextValue)}
                          options={resolutionDropdownOptions}
                          placeholder={resolutionControlTitle}
                          dense={true}
                        />
                        </div>
                      )}
                      {!shouldSplitTopControlRows && resolutionParam && resolutionOptions.length === 0 && selectedResolutionValue && (
                        <div className="shrink-0" style={{ width: resolutionControlWidth }}>
                          <input
                            id={`resolution-${step.id}`}
                            type="text"
                            value={selectedResolutionValue}
                            onChange={(e) => onInputChange(String((resolutionParam as any).key || 'resolution'), e.target.value)}
                            placeholder={resolutionControlTitle}
                            className="w-full min-h-[50px] rounded-2xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400/60"
                            style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                          />
                        </div>
                      )}
                      {!shouldSplitTopControlRows && outputQualityParam && outputQualityOptions.length > 0 && selectedOutputQualityValue && (
                        <div className="shrink-0" style={{ width: outputQualityControlWidth }}>
                          <RichSelect
                          id={`output-quality-${step.id}`}
                          value={selectedOutputQualityValue}
                          onChange={(nextValue) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), nextValue)}
                          options={outputQualityDropdownOptions}
                          placeholder="Quality"
                          dense={true}
                        />
                        </div>
                      )}
                      {!shouldSplitTopControlRows && outputQualityParam && outputQualityOptions.length === 0 && selectedOutputQualityValue && (
                        <div className="shrink-0" style={{ width: outputQualityControlWidth }}>
                          <input
                            id={`output-quality-${step.id}`}
                            type="number"
                            value={selectedOutputQualityValue}
                            min={typeof (outputQualityParam as any)?.minimum === 'number' ? (outputQualityParam as any).minimum : undefined}
                            max={typeof (outputQualityParam as any)?.maximum === 'number' ? (outputQualityParam as any).maximum : undefined}
                            onChange={(e) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), e.target.value)}
                            placeholder="Quality"
                            className="h-[50px] w-full rounded-2xl px-3 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400/60"
                            style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                          />
                        </div>
                      )}
                      {!shouldSplitTopControlRows && shouldShowAdvancedButton && (
                        <button
                          type="button"
                          onClick={() => setIsAdvancedOpen(true)}
                          className="editor-btn-secondary text-xs shrink-0 flex items-center justify-center"
                          style={{ width: '2.75rem', padding: 0, background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                          title="Advanced settings"
                        >
                          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                {shouldSplitTopControlRows && (aspectRatioOptions.length > 0 || (durationParam && durationOptions.length > 0) || (resolutionParam && (resolutionOptions.length > 0 || selectedResolutionValue)) || (outputQualityParam && selectedOutputQualityValue) || shouldShowAdvancedButton) && (
                  <div className="flex flex-wrap items-stretch gap-2">
                    {aspectRatioOptions.length > 0 && (
                      <div className="flex-1 min-w-[5.5rem]">
                        <RichSelect
                        id={`aspect-ratio-${step.id}`}
                        value={selectedAspectRatioValue}
                        onChange={(nextValue) => onInputChange('aspect_ratio', nextValue)}
                        options={aspectRatioDropdownOptions}
                        placeholder="Aspect ratio"
                        dense={true}
                      />
                      </div>
                    )}
                    {durationParam && durationOptions.length > 0 && (
                      <div className="shrink-0" style={{ width: '5rem' }}>
                        <RichSelect
                        id={`duration-${step.id}`}
                        value={selectedDurationValue}
                        onChange={(nextValue) => onInputChange(String((durationParam as any).key || 'duration'), nextValue)}
                        options={durationDropdownOptions}
                        placeholder="Duration"
                        dense={true}
                      />
                      </div>
                    )}
                    {resolutionParam && resolutionOptions.length > 0 && (
                      <div className="shrink-0" style={{ width: resolutionControlWidth }}>
                        <RichSelect
                        id={`resolution-${step.id}`}
                        value={selectedResolutionValue}
                        onChange={(nextValue) => onInputChange(String((resolutionParam as any).key || 'resolution'), nextValue)}
                        options={resolutionDropdownOptions}
                        placeholder={resolutionControlTitle}
                        dense={true}
                      />
                      </div>
                    )}
                    {resolutionParam && resolutionOptions.length === 0 && selectedResolutionValue && (
                      <div className="shrink-0" style={{ width: resolutionControlWidth }}>
                        <input
                          id={`resolution-${step.id}`}
                          type="text"
                          value={selectedResolutionValue}
                          onChange={(e) => onInputChange(String((resolutionParam as any).key || 'resolution'), e.target.value)}
                          placeholder={resolutionControlTitle}
                          className="w-full min-h-[50px] rounded-2xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400/60"
                          style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                        />
                      </div>
                    )}
                    {outputQualityParam && outputQualityOptions.length > 0 && selectedOutputQualityValue && (
                      <div className="shrink-0" style={{ width: outputQualityControlWidth }}>
                        <RichSelect
                        id={`output-quality-${step.id}`}
                        value={selectedOutputQualityValue}
                        onChange={(nextValue) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), nextValue)}
                        options={outputQualityDropdownOptions}
                        placeholder="Quality"
                        dense={true}
                      />
                      </div>
                    )}
                    {outputQualityParam && outputQualityOptions.length === 0 && selectedOutputQualityValue && (
                      <div className="shrink-0" style={{ width: outputQualityControlWidth }}>
                        <input
                          id={`output-quality-${step.id}`}
                          type="number"
                          value={selectedOutputQualityValue}
                          min={typeof (outputQualityParam as any)?.minimum === 'number' ? (outputQualityParam as any).minimum : undefined}
                          max={typeof (outputQualityParam as any)?.maximum === 'number' ? (outputQualityParam as any).maximum : undefined}
                          onChange={(e) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), e.target.value)}
                          placeholder="Quality"
                          className="h-[50px] w-full rounded-2xl px-3 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400/60"
                          style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                        />
                      </div>
                    )}
                    {shouldShowAdvancedButton && (
                      <div className="flex-1 min-w-[2.75rem]">
                        <button
                          type="button"
                          onClick={() => setIsAdvancedOpen(true)}
                          className="editor-btn-secondary text-xs flex h-full min-h-[50px] w-full items-center justify-center"
                          style={{ padding: 0, background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                          title="Advanced settings"
                        >
                          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>
                        </button>
                      </div>
                    )}
                  </div>
                )}
                <div>
                  <label htmlFor={`prompt-${step.id}`} className="editor-label">Prompt</label>
                  <textarea
                    id={`prompt-${step.id}`}
                    value={inputValues['prompt'] || ''}
                    onChange={(e) => onInputChange('prompt', e.target.value)}
                    placeholder="Enter prompt (one line per output)"
                    className="editor-textarea"
                  />

                  {(() => {
                    const raw = (inputValues['prompt'] || '').trim();
                    const lines = raw
                      .split(/\r?\n/)
                      .map(s => s.trim())
                      .filter(s => s.length > 0);
                    const canToggle = typeof onTogglePromptLineExclusion === 'function';
                    if (!canToggle) return null;
                    if (!lines || lines.length <= 1) return null;

                    return (
                      <div className="mt-3 rounded-lg bg-white/[0.02] p-3">
                        <div className="text-xs font-semibold text-gray-300">Prompt Lines</div>
                        <div className="mt-2 space-y-2">
                          {lines.map((ln, idx) => {
                            const isExcluded = excludedPromptLineIndexes ? excludedPromptLineIndexes.has(idx) : false;
                            return (
                              <button
                                key={`${step.id}-prompt-line-${idx}`}
                                type="button"
                                onClick={() => onTogglePromptLineExclusion(idx)}
                                className={`w-full flex items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${isExcluded ? 'bg-white/[0.03] opacity-60' : 'bg-white/[0.06] hover:bg-white/[0.10]'} `}
                                title={isExcluded ? 'Excluded from processing' : 'Included in processing'}
                              >
                                <div className={`mt-0.5 h-4 w-4 rounded ${isExcluded ? 'bg-transparent' : 'bg-emerald-400/20'}`} />
                                <div className="min-w-0">
                                  <div className="text-xs text-gray-200 truncate">
                                    {`#${idx + 1}: ${ln}`}
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                        <div className="mt-2 text-[11px] text-gray-500">
                          Toggle lines to include/exclude them from the next run.
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>
            )}
            {(step.required_parameters || [])
              .filter(p => {
                const k = String((p as any)?.key || '');
                // Filter out standard excluded keys AND any keys that appear in advancedParams
                // (to prevent double-rendering if we persist advanced settings into required_parameters)
                if (['provider_id', 'model_id', 'prompt'].includes(k)) return false;
                if (advancedParams.some((ap: any) => String(ap?.key || '') === k)) return false;
                return true;
              })
              .map((parameter) => (
              <div key={parameter.key}>
                <label htmlFor={parameter.key} className="editor-label">
                  {parameter.label}
                </label>
                <input
                  type="text"
                  id={parameter.key}
                  name={parameter.key}
                  value={inputValues[parameter.key] || ''}
                  onChange={(e) => onInputChange(parameter.key, e.target.value)}
                  placeholder={`Enter ${parameter.label.toLowerCase()}`}
                  className="editor-input"
                />
              </div>
            ))}
          </div>
        );
      case 'display_info':
        return (
          <div className="mt-3 p-3 bg-gray-50 dark:bg-gray-700 rounded-md">
            <h4 className="text-md font-semibold text-gray-800 dark:text-gray-200">{normalizedTitle}</h4>
            <p className="text-sm text-gray-600 dark:text-gray-400">{normalizedDescription}</p>
          </div>
        );
      default:
        return (
          <div className="mt-3 p-3 bg-yellow-50 dark:bg-yellow-700 rounded-md">
            <p className="text-sm text-yellow-700 dark:text-yellow-200">Unknown component type: {step.component_type}</p>
          </div>
        );
    }
  };

  return (
    <div className={`relative editor-card step-card--borderless-children w-full max-w-none ${isStepDisabled ? 'opacity-50' : ''}`}>
      <GlowingEffect
        spread={30}
        proximity={78}
        inactiveZone={0.18}
        borderWidth={1.5}
        movementDuration={0.22}
      />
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
                      className="w-full px-4 py-2 bg-green-500 hover:bg-green-600 text-white font-semibold rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-green-400 focus:ring-offset-2 dark:focus:ring-offset-gray-800 transition-colors duration-150 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {editorPrompt || 'Provide Input'}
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
                <GlowingEffect
                  spread={28}
                  proximity={86}
                  inactiveZone={0.16}
                  borderWidth={2}
                  movementDuration={0.22}
                />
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
                <GlowingEffect
                  spread={28}
                  proximity={90}
                  inactiveZone={0.16}
                  borderWidth={2}
                  movementDuration={0.22}
                />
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

