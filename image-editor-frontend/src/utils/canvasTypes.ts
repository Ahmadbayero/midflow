import { SelectionArea } from '@/types/media';
import { Point, ResizeHandle, Size, DragData, ResizeData } from '@/types/selection';

/**
 * Configuration for selection styles on the canvas
 */
export const CANVAS_STYLE = {
  SELECTION: {
    ACTIVE: {
      STROKE: '#FFFFFF',
      LINE_WIDTH: 2,
    },
    INACTIVE: {
      STROKE: '#00A0FF',
      LINE_WIDTH: 1.5,
    },
    RECTANGLE: {
      ACTIVE: {
        STROKE: '#FFFFFF',
        LINE_WIDTH: 2,
      },
      INACTIVE: {
        STROKE: 'rgba(0, 123, 255, 1)',
        LINE_WIDTH: 1,
      },
    },
    CIRCLE: {
      ACTIVE: {
        STROKE: '#FFFFFF',
        FILL: 'rgba(0, 123, 255, 0.7)',
        LINE_WIDTH: 2,
      },
      INACTIVE: {
        STROKE: 'rgba(0, 123, 255, 1)',
        FILL: 'rgba(0, 123, 255, 0.5)',
        LINE_WIDTH: 1,
      },
    },
    RESIZE_HANDLE: {
      FILL: '#FFFFFF',
      STROKE: 'rgba(0, 123, 255, 1)',
      LINE_WIDTH: 1,
      RADIUS: 4,
    },
    DELETE_BUTTON: {
      FILL: 'red',
      STROKE: '#FFFFFF',
      LINE_WIDTH: 2,
      RADIUS: 8,
    },
  },
  DRAWING: {
    RECTANGLE: {
      STROKE: 'rgba(0, 123, 255, 0.8)',
      LINE_WIDTH: 2,
    },
    OBJECT: {
      STROKE: '#FFFFFF',
      LINE_WIDTH: 2,
    },
    CIRCLE: {
      STROKE: 'rgba(0, 123, 255, 0.8)',
      LINE_WIDTH: 2,
    },
  },
};

/**
 * Check if a selection appears to use normalized coordinates (0-1000) from detection API
 */
export function isNormalizedSelection(selection: SelectionArea): boolean {
  // If it's not an 'object' type, or if it has any mask data,
  // it's definitely using pixel coordinates (either drawn by user or mask is pixel-based).
  if (selection.type !== 'object' || 
      selection.mask_data || 
      selection.mask_path || 
      selection.outlined_mask_path || 
      selection.binary_mask_path) {
    return false;
  }

  // If it IS an 'object' type and has no mask data, it *might* have
  // come from the backend as 0-1000 normalized.
  // HOWEVER, chatStore.ts denormalizes these to pixel coordinates before storing them
  // in selectionStore.
  // Therefore, by the time renderSelections (via getSelectionCanvasCoords) gets it
  // from selectionStore, an 'object' selection's coordinates are already in image pixel units.
  // It is NOT "normalized 0-1000" in the sense that the first branch of 
  // getSelectionCanvasCoords expects (i.e., values that still need to be divided by 1000).
  // The previous logic (checking if x,y,w,h were themselves <= 1000) was flawed
  // because pixel coordinates can also be <= 1000.
  return false; 
  
  /* Original problematic logic:
  return (
    // No mask data present (pixel space when mask present)
    !selection.mask_data && 
    !selection.mask_path && 
    !selection.outlined_mask_path && 
    !selection.binary_mask_path && 
    // Origin and dimensions must be within normalized range
    selection.x >= 0 && 
    selection.y >= 0 &&
    selection.width > 0 && 
    selection.height > 0 &&
    selection.x <= 1000 && 
    selection.y <= 1000 &&
    selection.width <= 1000 && 
    selection.height <= 1000 &&
    // Only object selections can be normalized
    selection.type === 'object' &&
    !!selection.label
  );
  */
}

/**
 * Interface for letterbox dimensions.
 */
export interface LetterboxDimensions {
  drawWidth: number;
  drawHeight: number;
  offsetX: number;
  offsetY: number;
}

/**
 * Calculate the letterboxed dimensions for rendering media on canvas
 */
export function calculateLetterboxDimensions(
  imageWidth: number, 
  imageHeight: number, 
  canvasWidth: number, 
  canvasHeight: number
): LetterboxDimensions {
  const imageAspectRatio = imageWidth / imageHeight;
  const canvasAspectRatio = canvasWidth / canvasHeight;
  
  let drawWidth, drawHeight, offsetX = 0, offsetY = 0;
  
  if (imageAspectRatio > canvasAspectRatio) {
    // Image is wider than canvas proportionally
    drawWidth = canvasWidth;
    drawHeight = canvasWidth / imageAspectRatio;
    offsetY = (canvasHeight - drawHeight) / 2;
  } else {
    // Image is taller than canvas proportionally
    drawHeight = canvasHeight;
    drawWidth = canvasHeight * imageAspectRatio;
    offsetX = (canvasWidth - drawWidth) / 2;
  }
  
  return { drawWidth, drawHeight, offsetX, offsetY };
}
