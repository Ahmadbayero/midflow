import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { MediaFile, ProcessingResult, SelectionArea, EditRequestPayload } from '@/types/media';
import { apiService } from '@/services/apiService';
import { v4 as uuidv4 } from 'uuid';
import { useProjectStore } from './projectStore';
import { useSelectionStore } from './selectionStore';

type MediaKind = 'image' | 'video' | 'audio' | 'unknown';

interface MediaVersion {
  url: string;
  file_path?: string;
  serverFilePath?: string;
  created_at: string;
  source: string;
}

interface MediaVersionStack {
  mediaId: string;
  mediaKind: MediaKind;
  versions: MediaVersion[];
  activeIndex: number;
}

const inferMediaKind = (media?: MediaFile | null): MediaKind => {
  try {
    const raw = String((media as any)?.mime_type || (media as any)?.type || (media as any)?.file_type || '').toLowerCase();
    if (raw.startsWith('image')) return 'image';
    if (raw.startsWith('video')) return 'video';
    if (raw.startsWith('audio')) return 'audio';
    if (raw === 'image' || raw === 'video' || raw === 'audio') return raw as any;
    return 'unknown';
  } catch {
    return 'unknown';
  }
};

interface MediaState {
  currentMedia: MediaFile | null;
  processingResults: ProcessingResult[];
  currentResult: ProcessingResult | null;
  imageHistory: ProcessingResult[];
  selectionHistory: Record<string, SelectionArea[]>;
  mediaVersionStacksById: Record<string, MediaVersionStack>;
  isUploading: boolean;
  isProcessing: boolean;
  error: string | null;
  selections: SelectionArea[];
}

interface MediaActions {
  uploadMedia: (file: File) => Promise<MediaFile>;
  setCurrentMedia: (media: MediaFile | null) => void;
  ensureMediaVersionStack: (media: MediaFile) => void;
  pushMediaVersion: (mediaId: string, version: Omit<MediaVersion, 'created_at'> & { created_at?: string }) => void;
  undoMediaVersion: (mediaId: string) => MediaVersion | null;
  getActiveMediaVersion: (mediaId: string) => MediaVersion | null;
  processMedia: (instruction: string, selections?: any[]) => Promise<ProcessingResult>;
  setCurrentResult: (result: ProcessingResult | null) => void;
  revertToResult: (resultId: string) => SelectionArea[];
  saveSelectionsWithResult: (resultId: string, selections: SelectionArea[]) => void;
  clearMedia: () => void;
}

export const useMediaStore = create<MediaState & MediaActions>()(
  immer((set, get) => ({
    // Initial state
    currentMedia: null,
    processingResults: [],
    currentResult: null,
    imageHistory: [],
    selectionHistory: {},
    mediaVersionStacksById: {},
    isUploading: false,
    isProcessing: false,
    error: null,
    selections: [],

    // Actions
    uploadMedia: async (file: File) => {
      set({ isUploading: true, error: null });
      try {
        const formData = new FormData();
        formData.append('file', file);

        const response = await fetch('/api/upload', {
          method: 'POST',
          body: formData,
        });

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(errorText || 'Failed to upload media');
        }

        const data = await response.json();
        const mediaFile: MediaFile = {
          id: uuidv4(),
          filename: data.filename,
          file_path: data.file_path,
          file_type: data.file_type || (file.type.startsWith('image/') ? 'image' : (file.type.startsWith('video/') ? 'video' : 'unknown')), // Prefer server's file_type
          mime_type: file.type, // Actual MIME type from the uploaded file
          original_filename: file.name,
          url: data.file_path, // URL for client-side display
          serverFilePath: data.serverFilePath, // Server-side filesystem path
          dimensions: {
            width: data.metadata?.width || 0,
            height: data.metadata?.height || 0,
          },
          metadata: {
            width: data.metadata?.width || 0,
            height: data.metadata?.height || 0,
            duration: data.metadata?.duration,
            fps: data.metadata?.fps,
            file_size: data.metadata?.file_size,
            format: data.metadata?.format, // For images
            mode: data.metadata?.mode,     // For images
            // Ensure any other relevant fields from data.metadata are mapped if MediaFile type supports them
          }
        };

        // Update project if one is active
        const currentProject = useProjectStore.getState().currentProject;
        if (currentProject) {
          useProjectStore.getState().updateProject({
            mediaFiles: [...currentProject.mediaFiles, mediaFile]
          });
        }

        set(state => {
          state.currentMedia = mediaFile;
          state.isUploading = false;
        });

        return mediaFile;
      } catch (error) {
        set({ 
          isUploading: false, 
          error: error instanceof Error ? error.message : 'Unknown error uploading media' 
        });
        throw error;
      }
    },

    setCurrentMedia: (media: MediaFile | null) => {
      set(state => {
        state.currentMedia = media;
        try {
          const mid = media?.id;
          if (!mid) return;

          const existing = state.mediaVersionStacksById[mid];
          if (!existing) {
            const url = (media?.url || media?.file_path || '').toString();
            if (!url) return;
            state.mediaVersionStacksById[mid] = {
              mediaId: mid,
              mediaKind: inferMediaKind(media),
              versions: [
                {
                  url,
                  file_path: media?.file_path || url,
                  serverFilePath: media?.serverFilePath,
                  created_at: new Date().toISOString(),
                  source: 'base',
                },
              ],
              activeIndex: 0,
            };
            return;
          }

          const normalizeUrlKey = (u?: string): string => {
            const raw = String(u || '').trim();
            if (!raw) return '';
            try {
              if (raw.startsWith('http://') || raw.startsWith('https://')) {
                return new URL(raw).pathname;
              }
            } catch {
              // ignore parse errors
            }
            try {
              const cutIdxQ = raw.indexOf('?');
              const cutIdxH = raw.indexOf('#');
              const cutIdx = cutIdxQ >= 0 && cutIdxH >= 0 ? Math.min(cutIdxQ, cutIdxH) : cutIdxQ >= 0 ? cutIdxQ : cutIdxH;
              const base = cutIdx > 0 ? raw.slice(0, cutIdx) : raw;
              if (base.startsWith('static://')) return `/static/${base.slice('static://'.length)}`;
              if (base.startsWith('static/')) return `/static/${base.slice('static/'.length)}`;
              return base;
            } catch {
              return raw;
            }
          };

          const requestedUrl = normalizeUrlKey((media as any)?.url);
          const requestedFile = normalizeUrlKey((media as any)?.file_path);
          const requestedServerPath = normalizeUrlKey((media as any)?.serverFilePath);

          let desiredIndex: number | null = null;
          try {
            if ((requestedServerPath || requestedUrl || requestedFile) && Array.isArray(existing.versions)) {
              for (let i = 0; i < existing.versions.length; i++) {
                const ver = existing.versions[i];
                const vUrl = normalizeUrlKey((ver as any)?.url);
                const vFile = normalizeUrlKey((ver as any)?.file_path);
                const vServer = normalizeUrlKey((ver as any)?.serverFilePath);

                if (requestedServerPath && vServer && requestedServerPath === vServer) {
                  desiredIndex = i;
                  break;
                }
                if (requestedUrl && vUrl && requestedUrl === vUrl) {
                  desiredIndex = i;
                  break;
                }
                if (requestedFile && vFile && requestedFile === vFile) {
                  desiredIndex = i;
                  break;
                }
                if (requestedUrl && vFile && requestedUrl === vFile) {
                  desiredIndex = i;
                  break;
                }
                if (requestedFile && vUrl && requestedFile === vUrl) {
                  desiredIndex = i;
                  break;
                }
              }
            }
          } catch {
          }

          const ai = desiredIndex !== null
            ? desiredIndex
            : Math.max(0, Math.min(existing.activeIndex, Math.max(0, existing.versions.length - 1)));
          existing.activeIndex = ai;
          const v = existing.versions[ai];
          if (!v) return;
          state.currentMedia = {
            ...(media as any),
            url: v.url || media?.url,
            file_path: v.file_path || v.url || media?.file_path,
            serverFilePath: v.serverFilePath || media?.serverFilePath,
          } as any;
        } catch {
        }
      });
    },

    ensureMediaVersionStack: (media: MediaFile) => {
      set(state => {
        try {
          const mid = media?.id;
          if (!mid) return;
          if (state.mediaVersionStacksById[mid]) return;
          const url = (media?.url || media?.file_path || '').toString();
          if (!url) return;
          state.mediaVersionStacksById[mid] = {
            mediaId: mid,
            mediaKind: inferMediaKind(media),
            versions: [
              {
                url,
                file_path: media?.file_path || url,
                serverFilePath: media?.serverFilePath,
                created_at: new Date().toISOString(),
                source: 'base',
              },
            ],
            activeIndex: 0,
          };
        } catch {
        }
      });
    },

    pushMediaVersion: (mediaId: string, version) => {
      set(state => {
        const mid = String(mediaId || '').trim();
        if (!mid) return;
        const vUrl = String((version as any)?.url || '').trim();
        if (!vUrl) return;

        let stack = state.mediaVersionStacksById[mid];
        if (!stack) {
          const cm = state.currentMedia && state.currentMedia.id === mid ? state.currentMedia : null;
          const baseUrl = String((cm as any)?.url || (cm as any)?.file_path || '').trim();
          stack = {
            mediaId: mid,
            mediaKind: inferMediaKind(cm),
            versions: baseUrl
              ? [
                  {
                    url: baseUrl,
                    file_path: (cm as any)?.file_path || baseUrl,
                    serverFilePath: (cm as any)?.serverFilePath,
                    created_at: new Date().toISOString(),
                    source: 'base',
                  },
                ]
              : [],
            activeIndex: 0,
          };
          state.mediaVersionStacksById[mid] = stack;
        }

        const next: MediaVersion = {
          url: vUrl,
          file_path: (version as any)?.file_path || vUrl,
          serverFilePath: (version as any)?.serverFilePath,
          created_at: (version as any)?.created_at || new Date().toISOString(),
          source: String((version as any)?.source || 'edit'),
        };

        if (stack.activeIndex < stack.versions.length - 1) {
          stack.versions = stack.versions.slice(0, stack.activeIndex + 1);
        }
        stack.versions.push(next);
        stack.activeIndex = stack.versions.length - 1;

        if (state.currentMedia && state.currentMedia.id === mid) {
          state.currentMedia = {
            ...(state.currentMedia as any),
            url: next.url,
            file_path: next.file_path || next.url,
            serverFilePath: next.serverFilePath || (state.currentMedia as any).serverFilePath,
          } as any;
        }
      });
    },

    undoMediaVersion: (mediaId: string) => {
      const mid = String(mediaId || '').trim();
      if (!mid) return null;
      let out: MediaVersion | null = null;
      set(state => {
        const stack = state.mediaVersionStacksById[mid];
        if (!stack || stack.versions.length <= 0) return;
        if (stack.activeIndex <= 0) {
          stack.activeIndex = 0;
        } else {
          stack.activeIndex = stack.activeIndex - 1;
        }
        const v = stack.versions[stack.activeIndex];
        if (!v) return;
        out = v;
        if (state.currentMedia && state.currentMedia.id === mid) {
          state.currentMedia = {
            ...(state.currentMedia as any),
            url: v.url,
            file_path: v.file_path || v.url,
            serverFilePath: v.serverFilePath || (state.currentMedia as any).serverFilePath,
          } as any;
        }
      });
      return out;
    },

    getActiveMediaVersion: (mediaId: string) => {
      const mid = String(mediaId || '').trim();
      if (!mid) return null;
      const stack = get().mediaVersionStacksById[mid];
      if (!stack || stack.versions.length <= 0) return null;
      const ai = Math.max(0, Math.min(stack.activeIndex, Math.max(0, stack.versions.length - 1)));
      return stack.versions[ai] || null;
    },

    processMedia: async (instruction: string, selections?: any[]) => {
      set({ isProcessing: true, error: null });
      try {
        const currentMedia = get().currentMedia;
        const currentResult = get().currentResult;
        
        if (!currentMedia) {
          throw new Error('No media selected for processing');
        }

        // Get filename to process - use the most recent processed image if available
        const filenameToProcess = currentResult?.filename || currentMedia.filename;
        
        // If we have a current result, we should use that as our base instead of the original file
        const effectiveFilename = currentResult?.file_path ? 
          currentResult.file_path.split('/').pop() : 
          currentMedia.filename;
          
        // Ensure we have a valid filename before proceeding
        if (!effectiveFilename) {
          throw new Error('No valid filename available for processing');
        }

        // Determine if this is a detection request based on the instruction
        const isDetectionRequest = instruction.toLowerCase().includes('detect') || 
                                 instruction.toLowerCase().includes('find') || 
                                 instruction.toLowerCase().includes('select') || 
                                 instruction.toLowerCase().includes('identify');
        
        let result;
        if (isDetectionRequest) {
          // Use the spatial understanding API for detection requests
          console.log('Using spatial understanding API for detection request');
          // Use shared API service for base64 conversion and detection
          const base64data = await apiService.getImageAsBase64(`/static/uploads/${effectiveFilename}`);
          try {
            result = await apiService.detectObjects(base64data, instruction);
          } catch (error) {
            throw new Error('Error detecting objects');
          }
        } else {
          try {
            // Construct the payload for apiService.processEdit
            const payload: EditRequestPayload = {
              current_image_path: currentResult?.file_path || currentMedia?.file_path || '',
              original_base_filename: currentMedia?.original_filename || '',
              instruction: instruction,
              selections: selections || undefined,
              // Fields not readily available in this context, providing defaults/undefined.
              // If this path is critical for edits, these might need proper values.
              llm_model: undefined,
              session_id: '', // FIXME: session_id is likely required by the backend.
              chat_history: [],
              detected_objects_json: undefined,
            };
            // Fallback for general instructions: use detectObjects.
            // TODO: Revisit this. For more advanced edits, a dedicated API endpoint 
            // (e.g., /api/edit) and a corresponding apiService function 
            // (e.g., apiService.performEdit) using EditRequestPayload might be needed.
            const imageData = await apiService.getImageAsBase64(currentMedia.file_path);
            result = await apiService.detectObjects(imageData, instruction);
          } catch (error) {
            throw new Error('Error processing edit');
          }
        }

        // Store the result first before any detected object processing
        const processingResult: ProcessingResult = {
          id: uuidv4(),
          media_id: currentMedia.id,
          instruction,
          file_path: result.result_path || result.file_path,
          created_at: new Date().toISOString(),
          success: result.success,
          message: result.message,
          detected_objects: result.detected_objects
        };

        // Check if this is a detection result
        let detectedSelections: SelectionArea[] = [];
        if (result.detected_objects && result.detected_objects.length > 0) {
          console.log('✅ Detection result:', result.detected_objects.length, 'objects found');
          
          // Convert detected objects to selections the canvas can render
          detectedSelections = result.detected_objects.map((obj: any) => {
            // Model returns [ymin, xmin, ymax, xmax] format with normalized values 0-1000
            const [ymin, xmin, ymax, xmax] = obj.box_2d.map((val: any) => Number(val));
            
            // Get image dimensions if available
            const imageWidth = currentMedia.metadata?.width || 0;
            const imageHeight = currentMedia.metadata?.height || 0;

            // Convert from normalized coordinates (0-1000) to actual image pixel coordinates
            return {
              id: `detection-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
              x: (xmin / 1000) * imageWidth,
              y: (ymin / 1000) * imageHeight, 
              width: ((xmax - xmin) / 1000) * imageWidth,
              height: ((ymax - ymin) / 1000) * imageHeight,
              type: 'object',
              label: obj.label
            };
          });
          
          console.log('Created selection objects:', detectedSelections);
          
          // IMPORTANT: Update the selection store which is what the Canvas actually uses
          // First clear existing selections
          const selectionStore = useSelectionStore.getState();
          selectionStore.clearAllSelections();
          
          // Add each detected object as a selection
          detectedSelections.forEach(selection => {
            if (!currentMedia || !currentMedia.id) {
              console.error("Cannot add selection, currentMedia or currentMedia.id is missing");
              return;
            }
            selectionStore.addSelection(selection, currentMedia.id);
          });
          
          console.log('Updated selection store with detected objects');
        }
        
        // Now update the media store state with both the result and any detected selections
        set(state => {
          // Add the processing result
          state.processingResults.push(processingResult);
          state.currentResult = processingResult;
          state.imageHistory.push(processingResult);
          
          // Save the selections in the media store too for history purposes
          if (detectedSelections.length > 0) {
            // Either replace existing selections or add to them based on your preference
            state.selections = detectedSelections; // Replace existing
            
            // Save the current selections with this result for history synchronization 
            if (processingResult.id) {
              state.selectionHistory[processingResult.id] = [...detectedSelections];
            }
          } else if (selections && processingResult.id) {
            // If no detections but we have manual selections
            state.selectionHistory[processingResult.id] = [...selections];
          }
          
          // Mark processing as complete
          state.isProcessing = false;
        });

        return processingResult;
      } catch (error) {
        set({ 
          isProcessing: false, 
          error: error instanceof Error ? error.message : 'Unknown error processing media' 
        });
        throw error;
      }
    },

    setCurrentResult: (result: ProcessingResult | null) => {
      set({ currentResult: result });
    },
    
    revertToResult: (resultId: string) => {
      const { imageHistory, selectionHistory, currentMedia } = get();
      
      // Find the target result in the history
      const targetResult = imageHistory.find(result => result.id === resultId);
      
      if (targetResult) {
        // Set as the current result
        set({ currentResult: targetResult });
        
        // Also update currentMedia to use this result's file path
        // This is crucial for the canvas to update properly
        if (currentMedia && targetResult.file_path) {
          set({ 
            currentMedia: {
              ...currentMedia,
              file_path: targetResult.file_path
            }
          });
        }
        
        // Return the associated selections if available
        return selectionHistory[resultId] || [];
      }
      
      return [];
    },
    
    saveSelectionsWithResult: (resultId: string, selections: SelectionArea[]) => {
      set(state => {
        state.selectionHistory[resultId] = [...selections];
      });
    },

    clearMedia: () => {
      set({
        currentMedia: null,
        currentResult: null,
      });
    }
  }))
);
