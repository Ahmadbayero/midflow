'use client';

import React from 'react';
import { useWorkflowStore, useMediaStore, useSelectionStore } from '@/stores'; // Added useSelectionStore
import { UploadedMediaFile, MediaFile, SelectionArea } from '@/types/media'; // Added SelectionArea
import { Step } from '@/types/workflow';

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
  currentEditorStepId, // Keep for now, might be used for other logic or removed later
  activeMedia, // Will be derived from useMediaStore.currentMedia in WorkflowPage
}) => {
  const stepsWithMedia = steps.filter(step => 
    stepUploadedMediaFiles[step.id] && 
    Object.keys(stepUploadedMediaFiles[step.id]).length > 0
  );

  if (stepsWithMedia.length === 0) {
    return (
      <div className="p-4">
        <p className="text-gray-400">No media has been uploaded in this workflow yet.</p>
      </div>
    );
  }

  const handleMediaSelect = (selectedMediaFile: UploadedMediaFile, stepId: string) => {
    const mediaFileForEditor: MediaFile = {
      id: selectedMediaFile.id, // This is UploadedMediaFile.id, typically serverFileId (UUID)
      url: selectedMediaFile.url,
      file_path: selectedMediaFile.serverFilePath || selectedMediaFile.url, // Prefer serverFilePath
      filename: selectedMediaFile.serverFileId || selectedMediaFile.id, // MUST be the server-assigned UUID
      original_filename: selectedMediaFile.name, // Original filename from user
      file_type: 'image',
      mime_type: selectedMediaFile.type, // Populate the mime_type field
      metadata: (selectedMediaFile.metadata && (selectedMediaFile.metadata.width !== undefined || selectedMediaFile.metadata.height !== undefined || selectedMediaFile.metadata.duration !== undefined))
        ? {
            width: selectedMediaFile.metadata.width!,
            height: selectedMediaFile.metadata.height!,
            duration: selectedMediaFile.metadata.duration,
          }
        : undefined,
    };
    
    // Set the current media in the media store
    useMediaStore.getState().setCurrentMedia(mediaFileForEditor);
    
    // Prefer existing selection store state if present or marked dirty (unsaved manual edits)
    const selState = useSelectionStore.getState() as any;
    const existingInStore: SelectionArea[] = selState.getSelectionsForMedia ? selState.getSelectionsForMedia(selectedMediaFile.id) : [];
    const isDirty = selState.isMediaDirty ? selState.isMediaDirty(selectedMediaFile.id) : false;

    if ((existingInStore && existingInStore.length > 0) || isDirty) {
      console.log(`[MediaLibraryPanel] Preserving existing selections in store for media ${selectedMediaFile.id} (dirty=${isDirty}).`);
      // Do nothing to avoid overwriting with step data; ModernEditor handles persisting on switch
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

    // Load or clear selections based on what we found
    if (foundSelections && selectionsForMedia.length > 0) {
      console.log(`[MediaLibraryPanel] Loading ${selectionsForMedia.length} selections for media ${selectedMediaFile.id}`);
      useSelectionStore.getState().setSelectionsForMedia(selectionsForMedia, selectedMediaFile.id);
    } else {
      // Clear selections if there are none for this media
      console.log(`[MediaLibraryPanel] No selections found for media ${selectedMediaFile.id}, clearing selections`);
      useSelectionStore.getState().clearSelectionsForMedia(selectedMediaFile.id);
    }
  };

  return (
    <div className="h-full overflow-y-auto scrollbar-thin scrollbar-thumb-gray-600 scrollbar-track-gray-800">
      {stepsWithMedia.map((step, stepIndex) => {
        const mediaInStep = Object.values(stepUploadedMediaFiles[step.id] || {});
        if (mediaInStep.length === 0) return null;

        return (
          <div key={step.id} className="mb-6">
            <h4 className="text-sm font-semibold text-gray-300 mb-2 px-1 sticky top-0 bg-gray-800 dark:bg-gray-900 py-2 z-10">
              {step.title || `Step ${steps.findIndex(s => s.id === step.id) + 1}`}
            </h4>
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-3 gap-2 px-1">
              {mediaInStep.map((media) => {
                // 'media' here is an UploadedMediaFile object
                const isCurrentlyActive = activeMedia?.stepId === step.id && activeMedia?.mediaId === media.id;
                return (
                  <div
                    key={media.id} // media.id is UploadedMediaFile.id
                    className={`aspect-square rounded-md border-2 overflow-hidden cursor-pointer 
                                bg-gray-700 hover:opacity-80 transition-opacity
                                ${isCurrentlyActive
                                  ? 'border-blue-500 shadow-lg ring-2 ring-blue-500 ring-offset-2 ring-offset-gray-800'
                                  : 'border-transparent hover:border-gray-500'}`}
                    onClick={(e) => {
                      e.preventDefault();
                      const selectedFile = stepUploadedMediaFiles[step.id]?.[media.id];
                      if (selectedFile) {
                        handleMediaSelect(selectedFile, step.id);
                      }
                      // Don't let this thumbnail steal focus - blur it immediately
                      (e.currentTarget as HTMLElement).blur();
                    }}
                    onKeyDown={(e: React.KeyboardEvent) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        const selectedFile = stepUploadedMediaFiles[step.id]?.[media.id];
                        if (selectedFile) {
                          handleMediaSelect(selectedFile, step.id);
                        }
                        // Don't let this thumbnail steal focus
                        (e.currentTarget as HTMLElement).blur();
                      }
                    }}
                    tabIndex={-1}
                    role="button"
                    aria-label={`Select media: ${media.name} from step ${step.title}`}
                    title={media.name}
                  >
                    <img src={media.url} alt={media.name} className="w-full h-full object-cover" />
                  </div>
                );
              })}
            </div>
            {stepIndex < stepsWithMedia.length - 1 && (
              <hr className="my-4 border-gray-600 dark:border-gray-700" />
            )}
          </div>
        );
      })}
    </div>
  );
};

export default MediaLibraryPanel;
