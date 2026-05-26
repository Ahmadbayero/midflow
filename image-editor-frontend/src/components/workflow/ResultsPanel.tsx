"use client";

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Step } from '../../types/workflow';
import { UploadedMediaFile } from '../../types/media';
import { inferWorkflowDisplayStepKind } from '../../lib/workflowStepPresentation';

const AUDIO_VISUAL_BARS = [0.45, 0.72, 0.56, 0.82, 0.38];

export interface ResultsPanelProps {
  step: Step | null;
  mediaFilesForStep?: UploadedMediaFile[];
  onMediaToggleSelection?: (mediaId: string) => void;
  onFileDelete?: (fileId: string) => void;
  onRegenerateMedia?: (mediaId: string) => void;
  onHoverPromptIndex?: (index: number | null) => void;
  onResultsCountChange?: (count: number) => void;
}

export function ResultsPanel({
  step,
  mediaFilesForStep,
  onMediaToggleSelection,
  onFileDelete,
  onRegenerateMedia,
  onHoverPromptIndex,
  onResultsCountChange,
}: ResultsPanelProps): React.ReactElement {
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [mounted, setMounted] = useState(false);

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

  const formatModelBadge = (rawModelId: unknown): string => {
    if (typeof rawModelId !== 'string') return '';
    const base = rawModelId.split(':', 1)[0].trim();
    if (!base) return '';

    const parts = base.split('/').filter(Boolean);
    if (!parts.length) return base;

    const tail = parts[parts.length - 1] || '';
    const prev = parts.length >= 2 ? (parts[parts.length - 2] || tail) : tail;
    const modeTagByTail: Record<string, string> = {
      'image-to-video': 'I2V',
      'text-to-video': 'T2V',
      'video-to-video': 'V2V',
      'image-to-image': 'I2I',
      'text-to-image': 'T2I',
    };

    const modeTag = modeTagByTail[tail.toLowerCase()];
    if (modeTag) {
      return `${prev} (${modeTag})`;
    }
    return tail;
  };

  const handleMediaLoadError = (e: React.SyntheticEvent<HTMLImageElement | HTMLVideoElement | HTMLAudioElement>) => {
    try {
      if (typeof window === 'undefined') return;
      const isEditorLike = (() => {
        try {
          if (!step) return false;
          if ((step as any)?.requires_editor_input || (step as any)?.editor_mode) return true;
          const media = (step as any)?.media;
          if (Array.isArray(media) && media.some((m: any) => m?.metadata?.editor_output === true)) return true;
          return false;
        } catch {
          return false;
        }
      })();
      if (isEditorLike) return;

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

  useEffect(() => {
    setMounted(true);
  }, []);

  const isVideoStep = (step as any)?.media_type === 'video';
  const isAudioStep = (step as any)?.media_type === 'audio';
  const isUploadStep = (step as any)?.component_type === 'upload';
  const isDownloadStep = (step as any)?.component_type === 'download';
  const isUpscaleStep = useMemo(() => inferWorkflowDisplayStepKind(step) === 'upscale', [step]);
  const isEditorLikeStep = useMemo(() => {
    try {
      if (!step) return false;
      if ((step as any)?.requires_editor_input || (step as any)?.editor_mode) return true;
      const media = (step as any)?.media;
      if (Array.isArray(media) && media.some((m: any) => m?.metadata?.editor_output === true)) return true;
      return false;
    } catch {
      return false;
    }
  }, [step]);

  const showBeforePreview = !isEditorLikeStep;

  // Group media by generation key for Fill step comparisons
  const previewGroups = useMemo(() => {
    if (!step) return [];
    const componentType = (step as any)?.component_type;
    const isDownloadStepPreview = componentType === 'download';
    // Only show media that were produced by this step (metadata.step_id matches)
    const raw = (Array.isArray((step as any)?.media) && ((step as any).media as any[]).length > 0)
      ? ((step as any).media as any[])
      : (Array.isArray(mediaFilesForStep) ? mediaFilesForStep : []);
    const previewSourceRaw = isDownloadStepPreview
      ? raw
      : raw.filter((m: any) => {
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

  // Derive an "effective" column count (0-3) based on the
  // total number of items across all generations. This is
  // used by the parent layout to size the Results panel so
  // it only takes as much width as needed for 1, 2, or 3
  // preview tiles per row.
  const { effectiveColumnCount, hasAnyResults } = useMemo(() => {
    if (!previewGroups || previewGroups.length === 0) {
      return { effectiveColumnCount: 0, hasAnyResults: false };
    }
    const totalCount = previewGroups.reduce((sum, [, items]) => {
      const len = Array.isArray(items) ? items.length : 0;
      return sum + len;
    }, 0);
    if (!totalCount || totalCount <= 0) {
      return { effectiveColumnCount: 0, hasAnyResults: false };
    }
    return {
      effectiveColumnCount: Math.min(3, totalCount),
      hasAnyResults: true,
    };
  }, [previewGroups]);

  // Notify parent: 0 = no results yet, 1/2/3 = number of
  // columns we want to reserve space for.
  useEffect(() => {
    if (!onResultsCountChange) return;
    if (!hasAnyResults) {
      onResultsCountChange(0);
    } else {
      onResultsCountChange(effectiveColumnCount || 1);
    }
  }, [effectiveColumnCount, hasAnyResults, onResultsCountChange]);

  const gridColumnsClass = useMemo(() => {
    return 'grid-cols-1 justify-start';
  }, []);

  const gridStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (effectiveColumnCount <= 1) {
      return undefined;
    }
    return {
      gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 15rem), 15rem))',
    };
  }, [effectiveColumnCount]);

  const previewItems = useMemo(() => { 
    return previewGroups.flatMap(([gkey, items], groupIndex) => {
      const firstItem = items[0];
      const groupMeta = (firstItem as any)?.metadata;
      return items.map((media: any, itemIndex: number) => ({
        groupKey: String(gkey),
        groupIndex,
        itemIndex,
        media,
        groupMeta,
      }));
    });
  }, [previewGroups]);

  const currentPreviewEntry = useMemo(() => {
    return previewItems[previewIndex] ?? null;
  }, [previewIndex, previewItems]);

  const currentPreviewItem = currentPreviewEntry?.media ?? null;

  useEffect(() => {
    if (previewItems.length === 0) {
      if (isPreviewOpen) {
        setIsPreviewOpen(false);
      }
      if (previewIndex !== 0) {
        setPreviewIndex(0);
      }
      return;
    }

    if (previewIndex >= previewItems.length) {
      setPreviewIndex(0);
    }
  }, [isPreviewOpen, previewIndex, previewItems.length]);

  const openPreviewAtIndex = (index: number) => {
    if (index < 0 || index >= previewItems.length) return;
    setPreviewIndex(index);
    setIsPreviewOpen(true);
  };

  const goToPreviousPreview = useCallback(() => {
    const len = previewItems.length;
    if (len === 0) return;
    setPreviewIndex((i) => (i - 1 + len) % len);
  }, [previewItems.length]);

  const goToNextPreview = useCallback(() => {
    const len = previewItems.length;
    if (len === 0) return;
    setPreviewIndex((i) => (i + 1) % len);
  }, [previewItems.length]);

  const handleDownloadMedia = useCallback(async (media: any) => {
    try {
      const downloadUrl = resolveMediaUrl(preferredMediaSrc(media));
      if (!downloadUrl) return;

      const typeLower = String(media?.type || '').toLowerCase();
      const pathLower = String(media?.serverFilePath || media?.uri || media?.url || media?.name || '').toLowerCase();
      const looksVideoByExt = pathLower.endsWith('.mp4') || pathLower.endsWith('.webm') || pathLower.endsWith('.mov');
      const isVideoItem = isVideoStep || typeLower.startsWith('video') || looksVideoByExt;

      const response = await fetch(downloadUrl);
      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;

      const defaultExt = isVideoItem ? '.mp4' : '.png';
      const urlParts = downloadUrl.split('/');
      let urlFilename = urlParts[urlParts.length - 1] || '';
      urlFilename = urlFilename.split('?')[0].split('#')[0];

      let ext = '';
      const lastDotInUrl = urlFilename.lastIndexOf('.');
      if (lastDotInUrl > 0 && lastDotInUrl < urlFilename.length - 1) {
        ext = urlFilename.slice(lastDotInUrl);
      }
      if (!ext) {
        ext = defaultExt;
      }

      let baseName = media?.name || urlFilename || `output_${media?.id || 'file'}`;
      baseName = String(baseName).split('?')[0].split('#')[0];
      const lastDotInBase = baseName.lastIndexOf('.');
      if (lastDotInBase > 0) {
        baseName = baseName.slice(0, lastDotInBase);
      }
      if (!baseName) {
        baseName = `output_${media?.id || 'file'}`;
      }

      link.download = `${baseName}${ext}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      console.error('Download failed:', err);
      const fallbackUrl = resolveMediaUrl(preferredMediaSrc(media));
      if (fallbackUrl) {
        window.open(fallbackUrl, '_blank');
      }
    }
  }, [isVideoStep]);

  const allItems = useMemo(() => {
    return previewItems.map((entry) => entry.media);
  }, [previewItems]);

  const totalPreviewItems = previewItems.length;

  const currentPreviewPosition = totalPreviewItems > 0 ? previewIndex + 1 : 0;

  const currentPreviewModelBadge = useMemo(() => {
    if (!currentPreviewItem) return '';
    return formatModelBadge((currentPreviewItem as any)?.metadata?.model_id || (currentPreviewEntry as any)?.groupMeta?.model_id);
  }, [currentPreviewEntry, currentPreviewItem]);

  const currentPreviewKind = useMemo(() => {
    const current = currentPreviewItem as any;
    if (!current) {
      return { isVideo: false, isAudio: false };
    }

    const typeLower = String(current?.type || '').toLowerCase();
    const pathLower = String(current?.serverFilePath || current?.uri || current?.url || current?.name || '').toLowerCase();
    const looksVideoByExt = pathLower.endsWith('.mp4') || pathLower.endsWith('.webm') || pathLower.endsWith('.mov');
    const looksAudioByExt = pathLower.endsWith('.mp3') || pathLower.endsWith('.wav') || pathLower.endsWith('.m4a') || pathLower.endsWith('.ogg');

    return {
      isVideo: isVideoStep || typeLower.startsWith('video') || looksVideoByExt,
      isAudio: isAudioStep || typeLower.startsWith('audio') || looksAudioByExt,
    };
  }, [currentPreviewItem, isAudioStep, isVideoStep]);

  useEffect(() => {
    if (!isPreviewOpen) return;
    const onKey = (e: any) => {
      const len = previewItems.length;
      if (len === 0) return;
      if (e.key === 'ArrowRight') {
        goToNextPreview();
      } else if (e.key === 'ArrowLeft') {
        goToPreviousPreview();
      } else if (e.key === 'Escape') {
        setIsPreviewOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goToNextPreview, goToPreviousPreview, isPreviewOpen, previewItems.length]);

  if (!step) {
    return (
      <div className="h-full flex items-center justify-center text-gray-500">
        <div className="text-center p-6">
          <svg xmlns="http://www.w3.org/2000/svg" className="h-12 w-12 mx-auto mb-3 text-gray-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
          <p className="text-sm">Select a step to view results</p>
        </div>
      </div>
    );
  }

  if (previewGroups.length === 0) {
    if (isUploadStep || isDownloadStep) {
      return <div className="h-full w-full" />;
    }
    return (
      <div className="h-full w-full flex items-center justify-center" style={{ color: 'var(--editor-text-muted)' }}>
        <div className="text-center p-6">
          <svg xmlns="http://www.w3.org/2000/svg" className="h-12 w-12 mx-auto mb-3" style={{ color: 'var(--editor-text-muted)' }} fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
          <p className="text-sm font-medium mb-1">No results yet</p>
          <p className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>Execute the step to see results here</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full w-full scrollbar-hide flex flex-col">
      <div className="px-4 py-1">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold" style={{ color: 'var(--editor-text-primary)' }}>Results</h3>
          {(() => {
            const selectedCount = allItems.filter((m: any) => (m as any)?.selected).length;
            const totalCount = allItems.length;
            if (selectedCount > 0) {
              return (
                <span 
                  className="text-xs px-2 rounded-full font-medium"
                  style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-secondary)' }}
                >
                  {selectedCount} of {totalCount} selected
                </span>
              );
            }
            return null;
          })()}
        </div>
      </div>
      
      <div className="flex-1 overflow-y-auto scrollbar-hide">
        <div className={`grid ${gridColumnsClass} content-start items-start`} style={gridStyle}>
          {previewItems.map((entry, globalIndex) => {
            const { groupKey: gkey, groupIndex: gi, media: m, itemIndex: i, groupMeta } = entry;
              const modelBadge = formatModelBadge((m as any)?.metadata?.model_id || (groupMeta as any)?.model_id);
              const typeLower = String((m as any)?.type || '').toLowerCase();
              const pathLower = String((m as any)?.serverFilePath || (m as any)?.uri || (m as any)?.url || (m as any)?.name || '').toLowerCase();
              const looksVideoByExt = pathLower.endsWith('.mp4') || pathLower.endsWith('.webm') || pathLower.endsWith('.mov');
              const looksAudioByExt = pathLower.endsWith('.mp3') || pathLower.endsWith('.wav') || pathLower.endsWith('.m4a') || pathLower.endsWith('.ogg');
              const isVideoItem = isVideoStep || typeLower.startsWith('video') || looksVideoByExt;
              const isAudioItem = isAudioStep || typeLower.startsWith('audio') || looksAudioByExt;
              const isEditorOutputItem = isEditorLikeStep || (m as any)?.metadata?.editor_output === true;
              const canRegenerate = !!onRegenerateMedia && !isDownloadStep && !isUpscaleStep && !isVideoItem && !isAudioItem && !isEditorOutputItem && (step as any)?.component_type !== 'upload';
              const baseKey = String((m as any)?.url || (m as any)?.serverFilePath || (m as any)?.id || gkey || 'item');
              const itemKey = `${baseKey}__${gi}_${i}`;
              return (
                <div key={itemKey} className="flex items-start justify-start">
                  <div 
                    className="relative group aspect-square w-full max-w-[18rem] rounded-xl overflow-hidden"
                    style={{ background: 'transparent' }}
                    onMouseEnter={() => {
                      const promptIdx = (m as any)?.metadata?.t2i_prompt_index ?? (m as any)?.metadata?.t2i_item_index;
                      if (typeof promptIdx === 'number' && onHoverPromptIndex) {
                        onHoverPromptIndex(promptIdx);
                      }
                    }}
                    onMouseLeave={() => onHoverPromptIndex?.(null)}
                  >
                    {(m as any)?.selected && (
                      <div className="absolute top-2 right-2 z-20 editor-glass-accent-soft text-white rounded-full">
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                          <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                        </svg>
                      </div>
                    )}
                    <div className="absolute inset-0 z-10 flex flex-col justify-end bg-gradient-to-t from-black/80 via-black/40 to-transparent opacity-0 transition-all duration-200 group-hover:opacity-100">
                      <div className="absolute top-2 left-2 right-2 flex items-start justify-between text-[10px]" style={{ color: 'var(--editor-text-muted)' }}>
                        <span className="rounded-md bg-black/50 px-1.5 py-0.5 backdrop-blur-sm">Gen {gi + 1}</span>
                        {modelBadge && (
                          <span className="max-w-[55%] truncate rounded-md bg-black/50 px-1.5 py-0.5 text-white/70 backdrop-blur-sm">{modelBadge}</span>
                        )}
                      </div>
                      <div className="flex items-center justify-center gap-1.5 px-2 pb-2">
                        <button
                          onClick={() => openPreviewAtIndex(globalIndex)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/15 text-white backdrop-blur-sm transition-all hover:bg-white/25"
                          title="View"
                        >
                          <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor">
                            <path d="M10 12a2 2 0 100-4 2 2 0 000 4z" />
                            <path fillRule="evenodd" d="M.458 10C1.732 5.943 5.522 3 10 3s8.268 2.943 9.542 7c-1.274 4.057-5.064 7-9.542 7S1.732 14.057.458 10zM14 10a4 4 0 11-8 0 4 4 0 018 0z" />
                          </svg>
                        </button>
                        {isDownloadStep && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDownloadMedia(m);
                            }}
                            className="inline-flex h-7 items-center justify-center gap-1 rounded-lg bg-white/15 px-2.5 text-[11px] font-medium text-white backdrop-blur-sm transition-all hover:bg-white/25"
                            title="Download"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor">
                              <path fillRule="evenodd" d="M3 14a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm7-12a1 1 0 011 1v6.586l1.293-1.293a1 1 0 111.414 1.414l-3 3a1 1 0 01-1.414 0l-3-3a1 1 0 111.414-1.414L9 9.586V3a1 1 0 011-1z" clipRule="evenodd" />
                            </svg>
                            <span>Download</span>
                          </button>
                        )}
                        {!isDownloadStep && onMediaToggleSelection && (
                          <button
                            onClick={() => onMediaToggleSelection(m.id)}
                            className={`flex h-7 w-7 items-center justify-center rounded-lg backdrop-blur-sm transition-all ${
                              (m as any)?.selected 
                                ? 'editor-glass-accent-soft text-white' 
                                : 'bg-white/15 text-white hover:bg-white/25'
                            }`}
                            title={(m as any)?.selected ? 'Selected' : 'Select'}
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor">
                              <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                            </svg>
                          </button>
                        )}
                        {canRegenerate && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              if (onRegenerateMedia) {
                                onRegenerateMedia(String(m.id));
                              }
                            }}
                            className="inline-flex h-7 items-center justify-center gap-1 rounded-lg editor-glass-accent px-2.5 text-[11px] font-medium text-white transition-all"
                            title="Regenerate"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor">
                              <path fillRule="evenodd" d="M4 4a1 1 0 011-1h5a5 5 0 014.546 7.032 1 1 0 11-1.832-.804A3 3 0 0010 5H6v2a1 1 0 01-2 0V4zm.454 5.968a1 1 0 011.832.804A3 3 0 0010 15h4v-2a1 1 0 112 0v3a1 1 0 01-1 1h-5a5 5 0 01-4.546-7.032z" clipRule="evenodd" />
                            </svg>
                            <span>Regenerate</span>
                          </button>
                        )}
                        {!isDownloadStep && onFileDelete && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              const deleteId = String(
                                (m as any)?.id
                                || (m as any)?.media_id
                                || (m as any)?.mediaId
                                || (m as any)?.serverFileId
                                || (m as any)?.serverFilePath
                                || (m as any)?.url
                                || (m as any)?.uri
                                || ''
                              );
                              if (deleteId) onFileDelete(deleteId);
                            }}
                            className="flex h-7 w-7 items-center justify-center rounded-lg bg-red-500/70 text-white backdrop-blur-sm transition-all hover:bg-red-500"
                            title="Delete"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor">
                              <path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2h.293l.853 9.447A2 2 0 007.14 17h5.72a2 2 0 001.994-1.553L15.707 6H16a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zm-1 6a1 1 0 112 0v6a1 1 0 11-2 0V8zm4 0a1 1 0 112 0v6a1 1 0 11-2 0V8z" clipRule="evenodd" />
                            </svg>
                          </button>
                        )}
                      </div>
                    </div>

                    <div
                      className={`grid h-full grid-cols-1 ${(showBeforePreview && (m as any)?.before_url) ? 'md:grid-cols-2' : 'md:grid-cols-1'} cursor-pointer`}
                      onClick={() => openPreviewAtIndex(globalIndex)}
                    >
                      {(showBeforePreview && (m as any)?.before_url) && (
                        <div className="p-1 h-full" style={{ background: 'transparent' }} data-before-col>
                          <img
                            src={resolveMediaUrl((m as any).before_url)}
                            alt="Before"
                            className="w-full h-full object-cover rounded-lg"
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
                      <div className="p-1 h-full min-h-0" style={{ background: 'transparent' }}>
                        {isVideoItem ? (
                          <video
                            src={resolveMediaUrl(preferredMediaSrc(m))}
                            className="w-full h-full object-cover rounded-lg"
                            controls
                            playsInline
                            muted
                            loop
                            onError={handleMediaLoadError}
                          />
                        ) : isAudioItem ? (
                          <div className="w-full h-full min-h-0">
                            <div className="editor-audio-card">
                              <div className="editor-audio-card__glow" />
                              <div className="editor-audio-card__header">
                                <div className="editor-audio-card__icon">
                                  <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                                    <path d="M14 3.23v17.54a3.5 3.5 0 1 1-2-3.15V6.5l8-2v9.77a3.5 3.5 0 1 1-2-3.15V5.06l-4 1v11.56a3.5 3.5 0 1 1-2-3.15V3.73l2-.5Z" />
                                  </svg>
                                </div>
                                <div className="editor-audio-card__meta">
                                  <span className="editor-audio-card__eyebrow">Audio preview</span>
                                  <span className="editor-audio-card__title" title={m.name || 'Audio result'}>{m.name || 'Generated audio'}</span>
                                  <span className="editor-audio-card__hint">Play, inspect, and keep the takes you want.</span>
                                </div>
                              </div>
                              <div className="editor-audio-card__visual" aria-hidden="true">
                                {AUDIO_VISUAL_BARS.map((height, index) => (
                                  <span
                                    key={index}
                                    className="editor-audio-card__bar"
                                    style={{ height: `${Math.round(height * 100)}%` }}
                                  />
                                ))}
                              </div>
                              <audio
                                src={resolveMediaUrl(preferredMediaSrc(m))}
                                className="w-full"
                                controls
                                onError={handleMediaLoadError}
                              />
                            </div>
                          </div>
                        ) : (
                          <img
                            src={resolveMediaUrl(preferredMediaSrc(m))}
                            alt="After"
                            className="w-full h-full object-cover rounded-lg"
                            onError={handleMediaLoadError}
                          />
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
        </div>
      </div>

      {/* Fullscreen preview modal */}
      {mounted && isPreviewOpen && currentPreviewItem &&
        createPortal(
          <div className="fixed inset-0 z-50">
            <div className="absolute inset-0 bg-black/90 backdrop-blur-sm" onClick={() => setIsPreviewOpen(false)} />
            <div className="absolute inset-0 flex items-center justify-center p-1 md:p-2">
              <div className="relative w-[96vw] max-w-[2000px] h-[94vh]">
                <div 
                  className={`relative overflow-hidden grid grid-cols-1 ${(showBeforePreview && ((currentPreviewItem as any)?.before_url)) ? 'md:grid-cols-2' : 'md:grid-cols-1'} gap-4 h-full min-h-0 rounded-2xl p-4 md:p-6`}
                  style={{ background: '#050507', border: '1px solid var(--editor-border)' }}
                >
                  {(showBeforePreview && ((currentPreviewItem as any)?.before_url)) && (
                    <div className="relative w-full h-full min-h-0 rounded-xl overflow-hidden" style={{ background: 'transparent' }} data-before-col>
                      <img
                        src={resolveMediaUrl((currentPreviewItem as any)?.before_url)}
                        alt="Before"
                        className="w-full h-full object-contain"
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
                    <div className="absolute top-3 left-3 z-10 flex items-center gap-2 flex-wrap">
                      <span className="text-xs px-3 py-1.5 rounded-full bg-black/35 backdrop-blur-sm text-white/80 font-medium">{currentPreviewPosition} / {totalPreviewItems}</span>
                      <span className="text-xs px-3 py-1.5 rounded-full bg-black/35 backdrop-blur-sm text-white/80 font-medium">Gen {(currentPreviewEntry?.groupIndex ?? 0) + 1}</span>
                      {currentPreviewModelBadge && (
                        <span className="max-w-[60vw] truncate text-xs px-3 py-1.5 rounded-full bg-black/35 backdrop-blur-sm text-white/80 font-medium">{currentPreviewModelBadge}</span>
                      )}
                    </div>
                    <div className="absolute top-14 left-3 z-10 flex items-center gap-2">
                      <span className="text-xs px-3 py-1.5 rounded-full editor-glass-accent-soft text-white font-medium">After</span>
                    </div>
                    {(() => {
                      const current: any = currentPreviewItem as any;
                      if (currentPreviewKind.isVideo) {
                        return (
                          <video
                            src={resolveMediaUrl(preferredMediaSrc(current))}
                            className="absolute inset-0 w-full h-full object-contain"
                            controls
                            playsInline
                            autoPlay
                            muted
                            loop
                            onError={handleMediaLoadError}
                          />
                        );
                      }
                      if (currentPreviewKind.isAudio) {
                        return (
                          <div className="absolute inset-0 w-full h-full flex items-center justify-center p-6">
                            <div className="w-full max-w-2xl">
                              <div className="editor-audio-card">
                                <div className="editor-audio-card__glow" />
                                <div className="editor-audio-card__header">
                                  <div className="editor-audio-card__icon">
                                    <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                                      <path d="M14 3.23v17.54a3.5 3.5 0 1 1-2-3.15V6.5l8-2v9.77a3.5 3.5 0 1 1-2-3.15V5.06l-4 1v11.56a3.5 3.5 0 1 1-2-3.15V3.73l2-.5Z" />
                                    </svg>
                                  </div>
                                  <div className="editor-audio-card__meta">
                                    <span className="editor-audio-card__eyebrow">Audio preview</span>
                                    <span className="editor-audio-card__title" title={current?.name || 'Audio result'}>{current?.name || 'Generated audio'}</span>
                                    <span className="editor-audio-card__hint">Review the waveform-style card and play back this result in full.</span>
                                  </div>
                                </div>
                                <div className="editor-audio-card__visual" aria-hidden="true">
                                  {AUDIO_VISUAL_BARS.map((height, index) => (
                                    <span
                                      key={index}
                                      className="editor-audio-card__bar"
                                      style={{ height: `${Math.round(height * 100)}%` }}
                                    />
                                  ))}
                                </div>
                                <audio
                                  src={resolveMediaUrl(preferredMediaSrc(current))}
                                  className="w-full"
                                  controls
                                  autoPlay
                                  onError={handleMediaLoadError}
                                />
                              </div>
                            </div>
                          </div>
                        );
                      }
                      return (
                        <img
                          src={resolveMediaUrl(preferredMediaSrc(current))}
                          alt="After"
                          className="absolute inset-0 w-full h-full object-contain"
                          onError={handleMediaLoadError}
                        />
                      );
                    })()}
                  </div>
                </div>
                <button
                  className="absolute left-4 top-1/2 -translate-y-1/2 p-3 bg-white/10 hover:bg-white/20 text-white rounded-full backdrop-blur-sm border border-white/10 transition-all"
                  onClick={(e) => { e.stopPropagation(); goToPreviousPreview(); }}
                  aria-label="Previous"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
                </button>
                <button
                  className="absolute right-4 top-1/2 -translate-y-1/2 p-3 bg-white/10 hover:bg-white/20 text-white rounded-full backdrop-blur-sm border border-white/10 transition-all"
                  onClick={(e) => { e.stopPropagation(); goToNextPreview(); }}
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
  );
}
