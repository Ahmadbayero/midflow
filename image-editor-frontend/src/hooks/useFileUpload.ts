import { useState, useCallback } from 'react';
import { uploadFile } from '@/services/workflowService';
import { UploadedMediaFile } from '@/types/media';
import { Step } from '@/types/workflow';
import { useSelectionStore } from '@/stores/selectionStore';
import { clearMaskCacheForMedia } from '@/components/canvas/CanvasSelections';

interface FileUploadResponse {
  success: boolean;
  file_id?: string;
  file_path?: string;
  storage_ref?: { bucket: string; key: string };
  original_filename?: string;
  message?: string;
  metadata?: any;
}

type UploadErrorResult = { error: true; message: string; originalFile: File };

function isUploadError(result: FileUploadResponse | UploadErrorResult): result is UploadErrorResult {
  return (result as UploadErrorResult).error === true;
}

interface UseFileUploadOptions {
  workflowId: string | null;
  isAutoSaving: boolean;
  isAnonymous: boolean;
  stepUploadedMediaFiles: Record<string, Record<string, UploadedMediaFile>>;
  steps: Step[];
  onUploadSuccess: (stepId: string, files: UploadedMediaFile[]) => void;
  onSetActiveMedia: (stepId: string, mediaId: string) => void;
  onPersistUploads?: (stepId: string) => Promise<void> | void;
  onShowQuotaModal: (config: {
    visible: boolean;
    title: string;
    message: string;
    showSignIn: boolean;
    showBuy: boolean;
  }) => void;
}

interface UseFileUploadReturn {
  uploadingStates: Record<string, boolean>;
  uploadErrors: Record<string, string | null>;
  handleFilesChange: (stepId: string, files: File[]) => Promise<void>;
}

export function useFileUpload({
  workflowId,
  isAutoSaving,
  isAnonymous,
  stepUploadedMediaFiles,
  steps,
  onUploadSuccess,
  onSetActiveMedia,
  onPersistUploads,
  onShowQuotaModal,
}: UseFileUploadOptions): UseFileUploadReturn {
  const [uploadingStates, setUploadingStates] = useState<Record<string, boolean>>({});
  const [uploadErrors, setUploadErrors] = useState<Record<string, string | null>>({});

  const handleFilesChange = useCallback(async (stepId: string, files: File[]) => {
    if (!files || files.length === 0) {
      console.warn('No files selected for upload.');
      return;
    }

    if (isAutoSaving) {
      setUploadErrors((prev) => ({ ...prev, [stepId]: 'Workflow is being saved. Please retry upload in a moment.' }));
      return;
    }

    if (!workflowId) {
      console.error('Cannot upload file: workflowId is missing.');
      setUploadErrors((prev) => ({ ...prev, [stepId]: 'Workflow ID is missing. Please create or load a workflow first.' }));
      return;
    }

    const filesArray = Array.from(files);
    setUploadingStates((prev: Record<string, boolean>) => ({ ...prev, [stepId]: true }));
    setUploadErrors((prev: Record<string, string | null>) => ({ ...prev, [stepId]: null }));

    const uploadPromises = filesArray.map(file =>
      uploadFile(file, workflowId, stepId)
        .then(response => response as FileUploadResponse)
    );

    try {
      const results: (FileUploadResponse | UploadErrorResult)[] = await Promise.all(uploadPromises);
      const successfulUploads: UploadedMediaFile[] = [];
      let localUploadErrors: string[] = [];
      let hitUnauthorized = false;
      let hitUploadLimit = false;

      results.forEach(result => {
        if (isUploadError(result)) {
          const msg = result.message || '';
          const upper = msg.toUpperCase();
          if (upper.includes('UNAUTHORIZED') || upper.includes('401')) hitUnauthorized = true;
          if (upper.includes('UPLOAD LIMIT') || upper.includes('CREDIT')) hitUploadLimit = true;
          localUploadErrors.push(msg);
          console.warn(`Upload failed for ${result.originalFile?.name || ''}: ${msg}`);
        } else if ((result as any)?.success === false) {
          const body: any = result as any;
          const msg = body.message || '';
          const code = body.code as string | undefined;
          const upper = msg.toUpperCase();
          const isLimit = code === 'UPLOAD_LIMIT' || upper.includes('UPLOAD LIMIT') || upper.includes('CREDIT');
          if (isLimit) hitUploadLimit = true;
          if (code === 'UNAUTHORIZED' || upper.includes('UNAUTHORIZED') || upper.includes('401')) hitUnauthorized = true;
          localUploadErrors.push(msg || 'Upload failed');
        } else if (result.success && result.file_path) {
          const originalFile = filesArray.find(f => f.name === result.original_filename || f.name === result.file_path?.split('/').pop());
          if (originalFile) {
            const fallbackId = (typeof crypto !== 'undefined' && (crypto as any).randomUUID)
              ? (crypto as any).randomUUID()
              : `tmp_${Date.now()}_${Math.random().toString(36).slice(2)}`;
            const newUploadedFile: UploadedMediaFile = {
              id: result.file_id || fallbackId,
              file: originalFile,
              url: result.file_path.startsWith('http') ? result.file_path : `${window.location.origin}${result.file_path}`,
              name: originalFile.name,
              type: originalFile.type,
              serverFilePath: result.file_path,
              serverFileId: result.file_id,
              storage_ref: result.storage_ref || result.metadata?.storage_ref,
              metadata: result.metadata || {}
            };
            successfulUploads.push(newUploadedFile);
          } else {
            const errMsg = `Could not find original file for a successful upload result: ${JSON.stringify(result)}`;
            console.warn(errMsg);
            localUploadErrors.push(errMsg);
          }
        } else {
          const errMsg = `Upload for a file was not successful or file_path missing: ${result.message || JSON.stringify(result)}`;
          console.warn(errMsg);
          localUploadErrors.push(result.message || 'Unknown upload issue');
        }
      });

      if (successfulUploads.length > 0) {
        // IMPORTANT: Clear selection store for each newly uploaded file to prevent
        // stale masks from previous media from appearing on new uploads.
        // This ensures each new upload gets a completely clean slate.
        const selectionStore = useSelectionStore.getState();
        for (const upload of successfulUploads) {
          if (upload.id) {
            console.log(`[useFileUpload] Clearing selection store for newly uploaded media: ${upload.id}`);
            // Clear any existing selections/masks for this media ID
            selectionStore.clearSelectionsForMedia(upload.id);
            // Also clear any DOM mask images that might be lingering
            clearMaskCacheForMedia(upload.id);
          }
        }
        
        onUploadSuccess(stepId, successfulUploads);
        const currentStepActiveMedia = stepUploadedMediaFiles[stepId] ? Object.keys(stepUploadedMediaFiles[stepId])[0] : null;
        if (successfulUploads[0] && !currentStepActiveMedia) {
          onSetActiveMedia(stepId, successfulUploads[0].id);
        }
        if (onPersistUploads) {
          Promise.resolve(onPersistUploads(stepId)).catch((persistError) => {
            console.warn('[useFileUpload] Failed to persist uploaded workflow media:', persistError);
          });
        }
      }

      if (localUploadErrors.length > 0) {
        setUploadErrors((prev: Record<string, string | null>) => ({ ...prev, [stepId]: localUploadErrors.join('; ') }));
      } else {
        setUploadErrors((prev: Record<string, string | null>) => ({ ...prev, [stepId]: null }));
      }

      if (hitUnauthorized || hitUploadLimit) {
        const title = hitUnauthorized ? 'Sign in required' : 'Upload limit reached';
        const message = hitUnauthorized
          ? 'Please sign in to continue uploading and manage your credits.'
          : 'You have reached your free upload limit. Purchase credits on your dashboard to continue.';
        onShowQuotaModal({
          visible: true,
          title,
          message,
          showSignIn: isAnonymous || hitUnauthorized,
          showBuy: !isAnonymous && !hitUnauthorized,
        });
      }

    } catch (error: any) {
      console.error('Error processing upload results:', error);
      const msg: string = error?.message || '';
      setUploadErrors((prev: Record<string, string | null>) => ({ ...prev, [stepId]: msg || 'An unexpected error occurred during uploads.' }));
      
      const upper = (msg || '').toUpperCase();
      const isUnauthorized = upper.includes('UNAUTHORIZED') || upper.includes('401') || (typeof error?.status === 'number' && error.status === 401);
      const isLimit = upper.includes('UPLOAD LIMIT') || upper.includes('CREDIT') || (typeof error?.status === 'number' && error.status === 403);
      
      if (isUnauthorized || isLimit) {
        const title = isUnauthorized ? 'Sign in required' : 'Upload limit reached';
        const message = isUnauthorized
          ? 'Please sign in to continue uploading and manage your credits.'
          : 'You have reached your free upload limit. Purchase credits on your dashboard to continue.';
        onShowQuotaModal({
          visible: true,
          title,
          message,
          showSignIn: isAnonymous || isUnauthorized,
          showBuy: !isAnonymous && !isUnauthorized,
        });
      }
    } finally {
      setUploadingStates((prev: Record<string, boolean>) => ({ ...prev, [stepId]: false }));
    }
  }, [workflowId, isAutoSaving, isAnonymous, stepUploadedMediaFiles, steps, onUploadSuccess, onSetActiveMedia, onPersistUploads, onShowQuotaModal]);

  return {
    uploadingStates,
    uploadErrors,
    handleFilesChange,
  };
}
