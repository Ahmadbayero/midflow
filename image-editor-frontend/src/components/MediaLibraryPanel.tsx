'use client';

import React from 'react';
import { useWorkflowStore, useMediaStore, useSelectionStore } from '@/stores'; // Added useSelectionStore
import { UploadedMediaFile, MediaFile, SelectionArea } from '@/types/media'; // Added SelectionArea
import { Step } from '@/types/workflow';
import { clearMaskCacheForMedia } from '@/components/canvas/CanvasSelections';

interface MediaLibraryPanelProps {
  steps: Step[];
  stepUploadedMediaFiles: Record<string, Record<string, UploadedMediaFile>>;
  currentEditorStepId: string; // To know which step the editor is currently open for. May become redundant or change purpose.
  // onMediaSelect prop is removed
  activeMedia?: { stepId: string; mediaId: string | null } | null; // This will be driven by useMediaStore.currentMedia
}

const MediaLibraryPanel: React.FC<MediaLibraryPanelProps> = ({
  steps,
  stepUploadedMediaFiles,
  currentEditorStepId, // Used to filter steps - only show media from steps BEFORE the editor
  activeMedia, // Will be derived from useMediaStore.currentMedia in WorkflowPage
}) => {
  // Find the index of the current editor step
  const editorStepIndex = steps.findIndex(s => s.id === currentEditorStepId);
  
  // Only include steps BEFORE the current editor step (not the editor itself or steps after)
  const stepsBeforeEditor = editorStepIndex >= 0 
    ? steps.slice(0, editorStepIndex + 1) 
    : steps; // Fallback to all steps if editor step not found
  
  // Check for both uploaded media (stepUploadedMediaFiles) AND generated media (step.media)
  const stepsWithMedia = stepsBeforeEditor.filter(step => {
    const hasUploadedMedia = stepUploadedMediaFiles[step.id] && Object.keys(stepUploadedMediaFiles[step.id]).length > 0;
    const hasGeneratedMedia = Array.isArray((step as any).media) && (step as any).media.length > 0;
    return hasUploadedMedia || hasGeneratedMedia;
  });

  const handleDragStart = (e: React.DragEvent<HTMLDivElement>, media: UploadedMediaFile, stepId: string) => {
    try {
      const kind = detectMediaKind(media);

      const payload = {
        source: 'media-library',
        mediaId: media.id,
        stepId,
        name: media.name,
        url: media.url,
        metadata: media.metadata || {},
        kind,
      };
      e.dataTransfer.setData('application/x-media-item', JSON.stringify(payload));
      e.dataTransfer.effectAllowed = 'copy';
    } catch {}
  };

  if (stepsWithMedia.length === 0) {
    return (
      <div className="p-4">
        <p style={{ color: 'var(--editor-text-muted)' }}>No media available from previous steps.</p>
      </div>
    );
  }

  const handleMediaSelect = (selectedMediaFile: UploadedMediaFile, stepId: string) => {
    const inferredMime = inferMimeType(selectedMediaFile);
    const lower = typeof inferredMime === 'string' ? inferredMime.toLowerCase() : '';
    const isVideo = lower.startsWith('video');
    const fileType: MediaFile['file_type'] = isVideo ? 'video' : 'image';

    const mediaFileForEditor: MediaFile = {
      id: selectedMediaFile.id, // This is UploadedMediaFile.id, typically serverFileId (UUID)
      url: selectedMediaFile.url,
      file_path: selectedMediaFile.serverFilePath || selectedMediaFile.url, // Prefer serverFilePath
      serverFilePath: selectedMediaFile.serverFilePath, // Explicitly pass serverFilePath
      filename: selectedMediaFile.serverFileId || selectedMediaFile.id, // MUST be the server-assigned UUID
      original_filename: selectedMediaFile.name, // Original filename from user
      file_type: fileType,
      mime_type: inferredMime, // Populate the mime_type field based on URL/extension
      metadata: (selectedMediaFile.metadata && (selectedMediaFile.metadata.width !== undefined || selectedMediaFile.metadata.height !== undefined || selectedMediaFile.metadata.duration !== undefined))
        ? {
            width: selectedMediaFile.metadata.width!,
            height: selectedMediaFile.metadata.height!,
            duration: selectedMediaFile.metadata.duration,
          }
        : undefined,
    };
    
    const selState = useSelectionStore.getState() as any;
    const currentMedia = useMediaStore.getState().currentMedia;
    const previousMediaId = currentMedia?.id;
    
    // When switching media, we do NOT clear selections for the old media anymore.
    // Selections are stored per-mediaId in the store, so switching media should just
    // show the correct selections for each media. The filtering happens in ModernCanvas.
    // We only need to clear the mask cache to prevent stale visual masks from appearing.
    if (previousMediaId && previousMediaId !== selectedMediaFile.id) {
      console.log(`[MediaLibraryPanel] Switching from media ${previousMediaId} to ${selectedMediaFile.id}`);
      // Clear the visual mask cache for the new media to prevent stale masks from appearing
      clearMaskCacheForMedia(selectedMediaFile.id);
      // Note: We preserve selections in the store - they'll be loaded when user switches back
    }
    
    // Set the current media in the media store
    useMediaStore.getState().setCurrentMedia(mediaFileForEditor);
    
    // Check if the new media has existing selections in store (from previous edits)
    const existingInStore: SelectionArea[] = selState.getSelectionsForMedia ? selState.getSelectionsForMedia(selectedMediaFile.id) : [];
    const isDirty = selState.isMediaDirty ? selState.isMediaDirty(selectedMediaFile.id) : false;

    if ((existingInStore && existingInStore.length > 0) || isDirty) {
      console.log(`[MediaLibraryPanel] Loading existing selections from store for media ${selectedMediaFile.id} (count=${existingInStore.length}, dirty=${isDirty}).`);
      // Explicitly set the selections for this media to ensure the editor shows them
      if (existingInStore.length > 0) {
        selState.setSelectionsForMedia(existingInStore, selectedMediaFile.id);
      }
      return;
    }

    // Search for selections for this media across ALL steps, not just the current step
    // This is important because selections might be stored in a different step (e.g., step_5_verify_selections)
    let selectionsForMedia: SelectionArea[] = [];
    let foundSelections = false;
    for (const step of steps) {
      if (step.selections && step.selections.length > 0) {
        const stepSelectionsForMedia = (step.selections || []).filter(
          (sel: SelectionArea) => sel.mediaId === selectedMediaFile.id
        );
        if (stepSelectionsForMedia.length > 0) {
          selectionsForMedia = stepSelectionsForMedia;
          foundSelections = true;
          console.log(`[MediaLibraryPanel] Found ${stepSelectionsForMedia.length} selections for media ${selectedMediaFile.id} in step ${step.id}`);
          break; // Use the first step that has selections for this media
        }
      }
    }

    // Load selections for the new media, or ensure selections are cleared
    if (foundSelections && selectionsForMedia.length > 0) {
      console.log(`[MediaLibraryPanel] Loading ${selectionsForMedia.length} selections for media ${selectedMediaFile.id}`);
      useSelectionStore.getState().setSelectionsForMedia(selectionsForMedia, selectedMediaFile.id);
    } else {
      // No selections for this media - ensure store is clear for this media
      console.log(`[MediaLibraryPanel] No selections found for media ${selectedMediaFile.id}`);
      useSelectionStore.getState().clearSelectionsForMedia(selectedMediaFile.id);
    }
  };

  function inferMimeType(m: any): string {
    const rawPath = String(m?.serverFilePath || m?.uri || m?.url || '').toLowerCase();
    // Strip query string and hash to correctly detect extension (e.g., .mp4?token=... -> .mp4)
    let path = rawPath;
    try {
      const qIdx = path.indexOf('?');
      const hIdx = path.indexOf('#');
      const cutIdx = qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx >= 0 ? qIdx : hIdx;
      if (cutIdx > 0) path = path.slice(0, cutIdx);
    } catch {}
    // Prefer extension-based detection so mis-labeled types (e.g. image/png for .mp4) are corrected
    if (path.endsWith('.mp4') || path.endsWith('.mov') || path.endsWith('.m4v') || path.endsWith('.webm')) return 'video/mp4';
    if (path.endsWith('.mp3')) return 'audio/mpeg';
    if (path.endsWith('.m4a') || path.endsWith('.aac')) return 'audio/mp4';
    if (path.endsWith('.wav')) return 'audio/wav';
    if (path.endsWith('.ogg')) return 'audio/ogg';
    if (path.endsWith('.flac')) return 'audio/flac';
    if (path.endsWith('.webp')) return 'image/webp';
    if (path.endsWith('.jpg') || path.endsWith('.jpeg')) return 'image/jpeg';
    if (path.endsWith('.png')) return 'image/png';

    const raw = (m && (m.type || m.mime_type)) as string | undefined;
    if (raw && typeof raw === 'string' && raw.trim().length > 0) return raw;
    return 'image/png';
  }

  function detectMediaKind(media: UploadedMediaFile): 'video' | 'audio' | 'image' {
    try {
      const mime = inferMimeType(media);
      const lower = typeof mime === 'string' ? mime.toLowerCase() : '';
      if (lower.startsWith('video')) return 'video';
      if (lower.startsWith('audio')) return 'audio';
    } catch {}
    return 'image';
  }

  const buildMediaKey = (m: UploadedMediaFile): string => {
    if (!m) return '';
    const anyM: any = m as any;
    const storageRefKey = anyM?.storage_ref?.key || anyM?.metadata?.storage_ref?.key;
    if (storageRefKey) return `storage:${String(storageRefKey)}`;
    const serverPath = typeof m.serverFilePath === 'string' ? m.serverFilePath : '';
    if (serverPath) return `server:${serverPath}`;
    const rawUrl = typeof m.url === 'string' ? m.url : '';
    if (rawUrl) {
      try {
        if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
          const u = new URL(rawUrl);
          return `url:${u.origin}${u.pathname}`;
        }
      } catch {
        // fall back to raw url below
      }
      return `url:${rawUrl}`;
    }
    const id = m.id ? String(m.id) : '';
    if (id) return `id:${id}`;
    return '';
  };

  return (
    <div className="h-full overflow-x-auto overflow-y-hidden lg:overflow-x-hidden lg:overflow-y-auto scrollbar-thin scrollbar-thumb-white/10 scrollbar-track-transparent p-3 md:p-4">
      <div className="flex min-w-max gap-4 lg:block lg:min-w-0">
      {stepsWithMedia.map((step, stepIndex) => {
        // Combine uploaded media and generated media, deduplicating by underlying asset
        const uploadedMedia = Object.values(stepUploadedMediaFiles[step.id] || {});
        const uploadedMediaIds = new Set(uploadedMedia.map(m => m.id));

        const generatedMedia: UploadedMediaFile[] = (Array.isArray((step as any).media) ? (step as any).media : [])
          .map((m: any, idx: number) => ({
            id: m.id || m.media_id || `${step.id}_gen_${idx}`,
            name: m.name || m.filename || 'Generated',
            type: inferMimeType(m),
            url: m.url || m.preview || '',
            serverFilePath: m.serverFilePath || m.uri || '',
            preview: m.url || m.preview || '',
            status: 'uploaded' as const,
            metadata: m.metadata,
          }))
          .filter((m: UploadedMediaFile) => m.url && !uploadedMediaIds.has(m.id)); // Filter valid URLs and skip duplicates vs uploads

        // Merge and dedupe by stable media identity so we don't show duplicates per step
        const allMediaMerged: UploadedMediaFile[] = [...uploadedMedia, ...generatedMedia];
        const seenKeys = new Set<string>();
        const allMediaInStep = allMediaMerged.filter((m: UploadedMediaFile) => {
          const k = buildMediaKey(m);
          if (!k || seenKeys.has(k)) return false;
          seenKeys.add(k);
          return true;
        });

        if (allMediaInStep.length === 0) return null;

        return (
          <div key={step.id} className="mb-0 min-w-[12rem] shrink-0 lg:mb-4 lg:min-w-0 lg:shrink">
            <h4 className="text-sm font-semibold mb-2 px-3 py-2 z-10 border-b lg:sticky lg:top-0 lg:backdrop-blur-sm" style={{ color: 'var(--editor-text-primary)', background: 'color-mix(in srgb, var(--editor-bg-primary) 95%, transparent)', borderColor: 'var(--editor-border)' }}>
              {step.title || `Step ${steps.findIndex(s => s.id === step.id) + 1}`}
            </h4>
            <div className="grid grid-flow-col auto-cols-[4.75rem] gap-3 px-3 sm:auto-cols-[5.5rem] lg:grid-cols-2 lg:grid-flow-row lg:auto-cols-auto">
              {allMediaInStep.map((media) => {
                // 'media' here is an UploadedMediaFile object (from upload or converted from generated)
                const isCurrentlyActive = activeMedia?.stepId === step.id && activeMedia?.mediaId === media.id;
                
                // Count selections/masks for this media (from store and from any step's persisted selections)
                const selState = useSelectionStore.getState();
                let selectionCount = 0;
                // Check store first
                const storeSelections = selState.getSelectionsForMedia ? selState.getSelectionsForMedia(media.id) : [];
                if (storeSelections && storeSelections.length > 0) {
                  selectionCount = storeSelections.length;
                } else {
                  // Check persisted selections in steps
                  for (const s of steps) {
                    if (s.selections && s.selections.length > 0) {
                      const count = s.selections.filter((sel: SelectionArea) => sel.mediaId === media.id).length;
                      if (count > 0) {
                        selectionCount = count;
                        break;
                      }
                    }
                  }
                }
                
                const mediaKind = detectMediaKind(media);
                const isVideo = mediaKind === 'video';
                const isAudio = mediaKind === 'audio';

                return (
                  <div
                    key={media.id}
                    className={`relative aspect-square rounded-xl border-2 overflow-hidden cursor-pointer shadow-sm transition-all
                                ${isCurrentlyActive
                                  ? 'border-white/10'
                                  : 'hover:shadow-md'}`}
                    style={isCurrentlyActive ? { background: 'var(--editor-bg-secondary)', boxShadow: '0 0 0 1px color-mix(in srgb, var(--editor-accent-muted) 24%, var(--editor-border-hover)), 0 16px 32px rgba(0, 0, 0, 0.22)' } : { background: 'var(--editor-bg-secondary)', borderColor: 'var(--editor-border)' }}
                    draggable
                    onDragStart={(e) => handleDragStart(e, media, step.id)}
                    onClick={(e) => {
                      e.preventDefault();
                      // Check uploaded media first, then use the media object directly (for generated)
                      const selectedFile = stepUploadedMediaFiles[step.id]?.[media.id] || media;
                      if (selectedFile) {
                        handleMediaSelect(selectedFile, step.id);
                      }
                      (e.currentTarget as HTMLElement).blur();
                    }}
                    onKeyDown={(e: React.KeyboardEvent) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        const selectedFile = stepUploadedMediaFiles[step.id]?.[media.id] || media;
                        if (selectedFile) {
                          handleMediaSelect(selectedFile, step.id);
                        }
                        (e.currentTarget as HTMLElement).blur();
                      }
                    }}
                    tabIndex={-1}
                    role="button"
                    aria-label={`Select media: ${media.name} from step ${step.title}${selectionCount > 0 ? ` (${selectionCount} selection${selectionCount > 1 ? 's' : ''})` : ''}`}
                    title={`${media.name}${selectionCount > 0 ? ` - ${selectionCount} selection${selectionCount > 1 ? 's' : ''}` : ''}`}
                  >
                    {isVideo ? (
                      /* Video: show actual video thumbnail with play overlay */
                      <div className="relative w-full h-full bg-black">
                        <video
                          src={media.url}
                          className="w-full h-full object-cover"
                          muted
                          playsInline
                          preload="metadata"
                          onLoadedData={(e) => {
                            // Seek to first frame for thumbnail
                            const vid = e.currentTarget;
                            if (vid.duration > 0) {
                              vid.currentTime = 0.1;
                            }
                          }}
                        />
                        {/* Play icon overlay */}
                        <div className="absolute inset-0 flex items-center justify-center bg-black/30 pointer-events-none">
                          <div className="w-10 h-10 rounded-full bg-white/20 backdrop-blur-sm flex items-center justify-center">
                            <svg className="w-5 h-5 text-white ml-0.5" fill="currentColor" viewBox="0 0 24 24">
                              <path d="M8 5v14l11-7z"/>
                            </svg>
                          </div>
                        </div>
                        {/* Filename at bottom */}
                        <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/80 to-transparent p-2">
                          <span className="truncate block w-full text-[10px] text-white/90">{media.name || 'Video'}</span>
                        </div>
                      </div>
                    ) : isAudio ? (
                      /* Audio: show waveform icon with filename */
                      <div className="w-full h-full flex flex-col items-center justify-center px-3 text-center gap-2" style={{ background: 'linear-gradient(135deg, color-mix(in srgb, var(--editor-bg-tertiary) 95%, transparent) 0%, color-mix(in srgb, var(--editor-bg-secondary) 100%, black) 100%)', color: 'var(--editor-text-primary)' }}>
                        {/* Audio waveform icon */}
                        <div className="flex items-end gap-[3px] h-8">
                          <div className="w-1 bg-emerald-400 rounded-full animate-pulse" style={{ height: '40%', animationDelay: '0ms' }} />
                          <div className="w-1 bg-emerald-400 rounded-full animate-pulse" style={{ height: '70%', animationDelay: '150ms' }} />
                          <div className="w-1 bg-emerald-400 rounded-full animate-pulse" style={{ height: '100%', animationDelay: '300ms' }} />
                          <div className="w-1 bg-emerald-400 rounded-full animate-pulse" style={{ height: '60%', animationDelay: '450ms' }} />
                          <div className="w-1 bg-emerald-400 rounded-full animate-pulse" style={{ height: '80%', animationDelay: '600ms' }} />
                          <div className="w-1 bg-emerald-400 rounded-full animate-pulse" style={{ height: '50%', animationDelay: '750ms' }} />
                          <div className="w-1 bg-emerald-400 rounded-full animate-pulse" style={{ height: '90%', animationDelay: '900ms' }} />
                        </div>
                        <span className="truncate w-full text-[10px]" style={{ color: 'var(--editor-text-secondary)' }}>{media.name || 'Audio'}</span>
                      </div>
                    ) : (
                      <img src={media.url} alt={media.name} className="w-full h-full object-cover" />
                    )}
                    {/* Selection count badge */}
                    {selectionCount > 0 && (
                      <div className="absolute top-1.5 right-1.5 editor-glass-accent-soft text-white text-xs font-bold rounded-full w-5 h-5 flex items-center justify-center shadow-md">
                        {selectionCount}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {stepIndex < stepsWithMedia.length - 1 && (
              <hr className="my-4 hidden lg:block" style={{ borderColor: 'var(--editor-border)' }} />
            )}
          </div>
        );
      })}
      </div>
    </div>
  );
};

export default MediaLibraryPanel;
