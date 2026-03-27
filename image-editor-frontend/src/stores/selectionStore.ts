import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { SelectionArea, MaskData } from '@/types/media'; // mediaId is now in SelectionArea
import { v4 as uuidv4 } from 'uuid';
import { clearMaskFromCache, clearMaskCacheForMedia } from '@/components/canvas/CanvasSelections';

function relabelObjectSelectionsSequential(selections: SelectionArea[]): void {
  const grouped: Record<string, SelectionArea[]> = {};
  for (const s of selections) {
    if (!s || s.type !== 'object') continue;
    const key = String((s as any).mediaVersionKey || '');
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(s);
  }

  for (const key of Object.keys(grouped)) {
    let n = 1;
    for (const s of grouped[key]) {
      s.label = `Object ${n}`;
      n += 1;
    }
  }
}

interface SelectionState {
  activeTool: string;
  selectionsByMediaId: Record<string, SelectionArea[]>; // Changed
  activeSelection: SelectionArea | null;
  isDrawing: boolean;
  dirtyByMediaId: Record<string, boolean>; // Track if a media's selections were modified by user actions
}

interface SelectionActions {
  setActiveTool: (tool: string) => void;
  addSelection: (selection: Omit<SelectionArea, 'id' | 'mediaId'>, mediaId: string) => void; // Changed
  updateSelection: (selectionId: string, updatedSelection: Partial<SelectionArea>, mediaId: string) => void; // Changed
  setSelectionsForMedia: (selections: SelectionArea[], mediaId: string) => void; // Changed (was setSelections)
  removeSelection: (selectionId: string, mediaId: string) => void; // Changed
  setActiveSelection: (selection: SelectionArea | null) => void;
  clearSelectionsForMedia: (mediaId: string) => void; // Changed (was clearSelections)
  clearAllSelections: () => void; // New: to clear everything
  setDrawingState: (isDrawing: boolean) => void;
  setSelectionMaskStale: (selectionId: string, isStale: boolean, mediaId: string) => void; // Changed
  updateSelectionMask: (selectionId: string, maskData: MaskData | undefined, mediaId: string, selectionData?: any) => void; // Changed
  getSelectionsForMedia: (mediaId: string) => SelectionArea[]; // New getter
  isMediaDirty: (mediaId: string) => boolean; // Expose dirty state for media
}

export const useSelectionStore = create<SelectionState & SelectionActions>()(
  immer((set, get) => ({
    // Initial state
    activeTool: 'select',
    selectionsByMediaId: {}, // Changed
    activeSelection: null,
    isDrawing: false,
    dirtyByMediaId: {},

    // Actions
    setActiveTool: (tool: string) => {
      set(state => {
        state.activeTool = tool;
      });
    },

    addSelection: (selection, mediaId) => {
      const currentSelectionsForMedia = get().selectionsByMediaId[mediaId] || [];
      const incomingVersionKey = String((selection as any)?.mediaVersionKey || '');
      const objectCount = currentSelectionsForMedia.filter(s => s.type === 'object' && String((s as any)?.mediaVersionKey || '') === incomingVersionKey).length;
      const newSelection: SelectionArea = {
        ...selection,
        id: uuidv4(),
        mediaId: mediaId, // Assign mediaId
        label: selection.type === 'object' ? `Object ${objectCount + 1}` : (selection.label || `Box ${currentSelectionsForMedia.length + 1}`),
        maskStale: selection.type === 'object' ? true : undefined,
      };
      
      set(state => {
        if (!state.selectionsByMediaId[mediaId]) {
          state.selectionsByMediaId[mediaId] = [];
        }
        state.selectionsByMediaId[mediaId].push(newSelection);
        relabelObjectSelectionsSequential(state.selectionsByMediaId[mediaId]);
        state.dirtyByMediaId[mediaId] = true;
      });
      
      get().setActiveSelection(newSelection);
    },

    updateSelection: (selectionId, updatedSelection, mediaId) => {
      set(state => {
        const mediaSelections = state.selectionsByMediaId[mediaId];
        if (!mediaSelections) return;

        const index = mediaSelections.findIndex(s => s.id === selectionId);
        if (index !== -1) {
          const originalSelection = mediaSelections[index];
          // Ensure mediaId is not accidentally changed by updatedSelection
          const { mediaId: _ignoredMediaId, mediaVersionKey: _ignoredMediaVersionKey, ...restOfUpdate } = updatedSelection as any;
          const newSelectionData: any = { ...originalSelection, ...restOfUpdate };
          const mvk = (updatedSelection as any)?.mediaVersionKey;
          if (typeof mvk === 'string' && mvk.trim().length > 0) {
            newSelectionData.mediaVersionKey = mvk;
          }

          if (
            originalSelection.type === 'object' &&
            ( (newSelectionData.width !== undefined && newSelectionData.width !== originalSelection.width) ||
              (newSelectionData.height !== undefined && newSelectionData.height !== originalSelection.height) )
          ) {
            newSelectionData.maskStale = true;
            newSelectionData.mask_data = undefined;
            newSelectionData.selection_data = undefined;
            clearMaskFromCache(selectionId, mediaId);
          }
          
          mediaSelections[index] = newSelectionData;
          
          if (state.activeSelection && state.activeSelection.id === selectionId) {
            state.activeSelection = newSelectionData;
          }
          state.dirtyByMediaId[mediaId] = true;
        }
      });
    },

    setSelectionsForMedia: (selections, mediaId) => {
      // Ensure all incoming selections are correctly tagged with the mediaId
      const taggedSelections = selections.map(s => ({ ...s, mediaId }));
      set(state => {
        // Clear any cached masks for this media before replacing its selections
        clearMaskCacheForMedia(mediaId);
        state.selectionsByMediaId[mediaId] = taggedSelections;
        relabelObjectSelectionsSequential(state.selectionsByMediaId[mediaId]);
        // Do not mark dirty here; this function is used to load from steps or initial state
      });
      // Potentially clear activeSelection or set it to one of the new selections if logic requires
      // For now, let's clear it if it belonged to this mediaId and is no longer in the new set
      const currentActive = get().activeSelection;
      if (currentActive && currentActive.mediaId === mediaId && !taggedSelections.find(s => s.id === currentActive.id)) {
        set({ activeSelection: null });
      }
    },

    removeSelection: (selectionId, mediaId) => {
      clearMaskFromCache(selectionId, mediaId);
      set(state => {
        const mediaSelections = state.selectionsByMediaId[mediaId];
        if (mediaSelections) {
          state.selectionsByMediaId[mediaId] = mediaSelections.filter(s => s.id !== selectionId);
          relabelObjectSelectionsSequential(state.selectionsByMediaId[mediaId]);
        }
        
        if (state.activeSelection && state.activeSelection.id === selectionId && state.activeSelection.mediaId === mediaId) {
          state.activeSelection = null;
        }
        state.dirtyByMediaId[mediaId] = true;
      });
    },

    setActiveSelection: (selection: SelectionArea | null) => {
      set({ activeSelection: selection });
    },

    clearSelectionsForMedia: (mediaId: string) => {
      const selectionsToClear = get().selectionsByMediaId[mediaId] || [];
      // Clear all cache entries for this media at once
      clearMaskCacheForMedia(mediaId);
      set(state => {
        delete state.selectionsByMediaId[mediaId]; // Or set to []
        if (state.activeSelection && state.activeSelection.mediaId === mediaId) {
          state.activeSelection = null;
        }
        state.dirtyByMediaId[mediaId] = true;
      });
    },
    
    clearAllSelections: () => {
      const allMediaIds = Object.keys(get().selectionsByMediaId);
      allMediaIds.forEach(mid => clearMaskCacheForMedia(mid));
      set({ selectionsByMediaId: {}, activeSelection: null, dirtyByMediaId: {} });
    },

    setDrawingState: (isDrawing: boolean) => {
      set({ isDrawing });
    },

    setSelectionMaskStale: (selectionId, isStale, mediaId) => {
      set(state => {
        const mediaSelections = state.selectionsByMediaId[mediaId];
        if (!mediaSelections) return;
        const index = mediaSelections.findIndex(s => s.id === selectionId);
        if (index !== -1) {
          mediaSelections[index].maskStale = isStale;
          if (isStale) {
            mediaSelections[index].mask_data = undefined;
            mediaSelections[index].selection_data = undefined;
            clearMaskFromCache(selectionId, mediaId);
          }
          if (state.activeSelection && state.activeSelection.id === selectionId) {
            state.activeSelection = { ...mediaSelections[index] };
          }
        }
      });
    },

    updateSelectionMask: (selectionId, maskData, mediaId, selectionData) => {
      set(state => {
        const mediaSelections = state.selectionsByMediaId[mediaId];
        if (!mediaSelections) return;
        const index = mediaSelections.findIndex(s => s.id === selectionId);
        if (index !== -1) {
          clearMaskFromCache(selectionId, mediaId);
          mediaSelections[index].mask_data = maskData;
          mediaSelections[index].selection_data = selectionData;
          mediaSelections[index].maskStale = false;
          if (state.activeSelection && state.activeSelection.id === selectionId) {
            state.activeSelection = { ...mediaSelections[index] };
          }
          state.dirtyByMediaId[mediaId] = true;
        }
      });
    },

    getSelectionsForMedia: (mediaId: string) => {
      return get().selectionsByMediaId[mediaId] || [];
    },

    isMediaDirty: (mediaId: string) => {
      return !!get().dirtyByMediaId[mediaId];
    },
  }))
);
