import { MediaFile, SelectionArea, MaskData } from '@/types/media';
import { preloadMaskImage } from './maskUtils';
import { manualSegment } from '@/services/workflowService';

// Safely derive a filename string from media info
function deriveFilename(mediaFile: MediaFile): string {
  if (mediaFile.serverFilePath && mediaFile.serverFilePath.trim()) return mediaFile.serverFilePath;
  if (mediaFile.filename && mediaFile.filename.trim()) return mediaFile.filename;
  if (mediaFile.url) {
    const last = mediaFile.url.split('/').pop();
    if (last && last.trim()) {
      // Strip query parameters (e.g. ?t=123) and ensure we have a clean filename
      return last.split('?')[0];
    }
    return 'image.jpg';
  }
  return 'image.jpg';
}

/**
 * Segments an object based on a box
 */
export const segmentObject = async (
  mediaFile: MediaFile,
  box: number[],
  onTempSelectionCreated: (selection: SelectionArea) => void,
  onFinalSelectionCreated: (selection: SelectionArea) => void,
  position: { x: number, y: number },
  width: number,
  height: number,
  onSelectionClick?: (selection: SelectionArea) => void,
  workflowId?: string,
  stepId?: string,
  signal?: AbortSignal,
): Promise<SelectionArea | null> => {
  if (!mediaFile.id) {
    console.error('Cannot segment object: mediaFile.id is missing. Selection will not be created.');
    return null;
  }

  // Format request according to API expectations
  // Create a temporary loading selection
  const temporarySelection: SelectionArea = {
    id: `temp-${Date.now()}`,
    mediaId: mediaFile.id, // mediaFile.id is now guaranteed to be a string here
    x: position.x,
    y: position.y,
    width: width,
    height: height,
    type: 'rectangle', // Use rectangle for temp selection
    label: 'Processing...'
  };
  
  // Show a temporary selection while processing
  onTempSelectionCreated(temporarySelection);
  
  try {
    // Handle image segmentation via async manualSegment proxy
    const filename = deriveFilename(mediaFile);
    const payload = { filename, box, workflow_id: workflowId, step_id: stepId };
    console.log('Sending object selection to manualSegment API:', payload);
    const result = await manualSegment(payload, signal);
    
    let finalSelection: SelectionArea | null = null;
    
    if (result.success) {
      console.log('SAM segmentation result:', result);
      
      // Process mask paths if available
      let maskPath = '';
      let outlinedMaskPath = '';
      let binaryMaskPath = '';
      let maskData = undefined;
      
      // Handle binary mask data if available
      if (result.mask_data) {
        console.log('Using binary mask data from API');
        maskData = result.mask_data;
      }
      
      // Handle mask paths - ensure they're absolute URLs
      if (result.mask_path) {
        maskPath = result.mask_path.startsWith('/')
          ? window.location.origin + result.mask_path
          : result.mask_path;
      }
      
      if (result.outlined_mask_path) {
        outlinedMaskPath = result.outlined_mask_path.startsWith('/')
          ? window.location.origin + result.outlined_mask_path
          : result.outlined_mask_path;
      }
      
      if (result.binary_mask_path) {
        binaryMaskPath = result.binary_mask_path.startsWith('/')
          ? window.location.origin + result.binary_mask_path
          : result.binary_mask_path;
      }
      
      // Get selection ID and label from result if available
      const selectionId = result.selection_data?.id || `object-${Date.now()}`;
      const selectionLabel = result.selection_data?.label || 'Object';
      
      // Create the final selection with all available mask data
      finalSelection = {
        id: selectionId,
        mediaId: mediaFile.id, // mediaFile.id is now guaranteed to be a string here
        x: position.x,
        y: position.y,
        width: width,
        height: height,
        type: 'object',
        mask_data: maskData,
        mask_path: maskPath,
        outlined_mask_path: outlinedMaskPath,
        binary_mask_path: binaryMaskPath,
        label: selectionLabel,

      };
      
      // If we have a mask image path, preload it for better performance
      if (finalSelection && (maskPath || binaryMaskPath || outlinedMaskPath)) {
        preloadMaskImage(finalSelection, () => {
          console.log('Mask image preloaded for selection:', finalSelection?.id);
        });
      }
      
      // Call the final creation callback
      onFinalSelectionCreated(finalSelection);
      
      // Call the onSelectionClick callback if provided
      if (finalSelection && onSelectionClick) {
        onSelectionClick(finalSelection);
      }
    } else {
      // Handle API error response
      const errorMsg = result.error || result.message || 'Unknown error during segmentation.';
      console.error('SAM segmentation failed:', errorMsg);
      // Do not create a persisted error selection on failure; return null to avoid stale entries
      return null;
    }
    
    return finalSelection;
    
  } catch (error) {
    if ((error as any)?.name === 'AbortError') {
      console.warn('segmentObject aborted due to media change or cancellation');
      return null;
    }
    console.error('Error in segmentObject:', error);
    // Avoid creating a persisted error selection on exception
    return null;
  }
};

export const fetchAndApplyMaskForSelection = async (
  mediaFile: MediaFile,
  selection: SelectionArea, // The existing selection to update
  onMaskDataFetched: (selectionId: string, maskData: MaskData, selectionData: any | undefined, binaryMaskPath?: string) => void,
  workflowId?: string,
  stepId?: string,
  signal?: AbortSignal,
): Promise<void> => {
  if (!selection.id) {
    console.error('Selection ID is missing, cannot fetch mask.');
    return;
  }

  // Use the selection's current dimensions to define the box
  const box = [
    selection.x,
    selection.y,
    selection.x + selection.width,
    selection.y + selection.height
  ];

  // Create a temporary loading state or update selection to show loading
  // This might involve calling an action from the selectionStore if direct update is not preferred here
  // For example: useSelectionStore.getState().setSelectionMaskStale(selection.id, true, 'loading');
  // Or pass a specific callback for this state.

  try {
    const filename = deriveFilename(mediaFile);

    console.log(`Fetching mask for existing selection ID: ${selection.id}`, {
      filename,
      box,
    });

    const result = await manualSegment({ filename, box, workflow_id: workflowId, step_id: stepId }, signal);

    if (result.success && result.mask_data) {
      console.log(`Successfully fetched mask_data for selection ID: ${selection.id}`, result.mask_data);
      
      let binaryMaskPath = '';
      if (result.binary_mask_path) {
         binaryMaskPath = result.binary_mask_path.startsWith('/')
          ? window.location.origin + result.binary_mask_path
          : result.binary_mask_path;
        
        const tempSelectionForPreload: SelectionArea = {
           ...selection,
           mask_path: selection.mask_path || '', 
           outlined_mask_path: selection.outlined_mask_path || '', 
           label: selection.label || '', 
           binary_mask_path: binaryMaskPath, 
           mask_data: result.mask_data as MaskData 
        };
        preloadMaskImage(tempSelectionForPreload, () => {
            console.log('Binary mask image (if any) preloaded for updated selection:', selection.id);
        });
      }
      
      const receivedMaskData = (typeof result.mask_data === 'object' && result.mask_data !== null) 
                                 ? result.mask_data as MaskData 
                                 : undefined;

      if (receivedMaskData) {
        const finalBinaryPath = binaryMaskPath === '' ? undefined : binaryMaskPath;
        // Pass result.selection_data (which might be undefined) to the callback
        onMaskDataFetched(selection.id as string, receivedMaskData, result.selection_data, finalBinaryPath);
      } else {
        console.error('Received mask_data is not a valid object for selection:', selection.id, result.mask_data);
        throw new Error('Invalid mask_data received from API.');
      }

    } else if (result.success && result.binary_mask_path && !result.mask_data) {
      console.warn(`Mask data (RLE) not found for selection ${selection.id}, only a binary_mask_path was returned. Consider if this is expected.`);
       throw new Error('Mask data (RLE) not found in API response, only binary_mask_path.');


    } else {
      const errorMsg = result.error || result.message || 'Unknown error during mask fetch for existing selection.';
      console.error(`Failed to fetch mask for selection ID: ${selection.id}`, errorMsg);
      throw new Error(errorMsg);
    }
  } catch (error) {
    if ((error as any)?.name === 'AbortError') {
      console.warn(`Mask fetch aborted for selection ${selection.id}`);
      return;
    }
    console.error(`Error fetching mask for selection ${selection.id}:`, error);
  }
};
