import { SelectionArea } from '@/types/media';
import { ButtonPosition, ResizeHandle } from '@/types/selection';
import { imageToCanvasCoords } from './canvasUtils';
import { drawMask } from './maskUtils';

/**
 * Configuration for selection styling
 */
const SELECTION_STYLE = {
  FILL: {
    DEFAULT: 'rgba(0, 123, 255, 0.5)',
    ACTIVE: 'rgba(0, 123, 255, 0.7)'
  },
  BORDER: {
    DEFAULT: 'rgba(0, 123, 255, 1)',
    ACTIVE: '#fff',
    OBJECT: {
      DEFAULT: '#00a0ff',
      ACTIVE: '#ffffff'
    }
  },
  LINE_WIDTH: {
    DEFAULT: 1,
    ACTIVE: 2,
    OBJECT: {
      DEFAULT: 1.5,
      ACTIVE: 2
    }
  }
};

/**
 * Draws selection boxes and UI elements on the canvas
 */
/**
 * Draws all selection boxes, handles, and controls on the canvas
 */
export const drawSelectionBoxes = (
  ctx: CanvasRenderingContext2D,
  selections: SelectionArea[],
  activeSelection: SelectionArea | null,
  canvasWidth: number, 
  canvasHeight: number,
  imageWidth: number,
  imageHeight: number,
  buttonPositions: Record<string, ButtonPosition>,
  resizeHandles: Record<string, ResizeHandle[]>,
  offsetX: number = 0,
  offsetY: number = 0,
  drawWidth: number = canvasWidth,
  drawHeight: number = canvasHeight
) => {
  // No need for local style variables - using constants from SELECTION_STYLE
  
  for (const selection of selections) {
    // Determine if coordinates might be normalized (0-1000) from detection API
    // Look for coordinates that appear to be normalized, where:
    // 1. Values are <= 1000 
    // 2. Origin (x,y) is not 0,0 (to avoid false positives with small values)
    // 3. Origin and dimensions make sense for normalized coordinates
    // Better heuristic to distinguish truly normalised (0-1000) coordinates
    // from small pixel-based boxes on large images.
    // We additionally ensure the selection currently has NO mask data – if a
    // mask exists we know the coordinates are already in image-pixel space
    // (SAM returns pixel coords). This prevents the white outline from being
    // offset after a mask is fetched for small boxes.
    const isNormalized = (
      !selection.mask_data && !selection.mask_path && !selection.outlined_mask_path && !selection.binary_mask_path && // pixel space when mask present
      selection.x >= 0 && selection.y >= 0 &&
      selection.width > 0 && selection.height > 0 &&
      selection.x <= 1000 && selection.y <= 1000 &&
      selection.width <= 1000 && selection.height <= 1000 &&
      selection.type === 'object' &&
      selection.label
    );
    
    let canvasX, canvasY, canvasWidth2, canvasHeight2;
    
    if (isNormalized) {
      // Handle normalized coordinates (0-1000) using the actual drawing dimensions
      // Scale normalized coordinates (0-1000) to the content area where the image is drawn
      // This accounts for letterboxing (black bars) when aspect ratios differ
      canvasX = offsetX + (selection.x / 1000) * drawWidth;
      canvasY = offsetY + (selection.y / 1000) * drawHeight;
      canvasWidth2 = (selection.width / 1000) * drawWidth;
      canvasHeight2 = (selection.height / 1000) * drawHeight;
      
      // Add debug info to help troubleshoot
      console.log('Drawing normalized selection:', selection.label, { 
        normalized: true, 
        x: canvasX, 
        y: canvasY, 
        w: canvasWidth2, 
        h: canvasHeight2,
        offsetX,
        offsetY,
        drawWidth,
        drawHeight
      });
    } else {
      // Regular conversion from image space to canvas space for non-normalized coords
      // For letterboxed images, we need to account for the offset and scale to the visible area
      canvasX = offsetX + (selection.x / imageWidth) * drawWidth;
      canvasY = offsetY + (selection.y / imageHeight) * drawHeight;
      canvasWidth2 = (selection.width / imageWidth) * drawWidth;
      canvasHeight2 = (selection.height / imageHeight) * drawHeight;
    }
    
    // Determine if this is the active selection
    const isActive = activeSelection?.id === selection.id;
    
    // Set appropriate colors based on active state and selection type
    if (selection.type === 'object') {
      // For object selections, NEVER use a fill - completely transparent
      ctx.fillStyle = 'rgba(0, 0, 0, 0)';
      ctx.strokeStyle = isActive ? SELECTION_STYLE.BORDER.OBJECT.ACTIVE : SELECTION_STYLE.BORDER.OBJECT.DEFAULT;
      ctx.lineWidth = isActive ? SELECTION_STYLE.LINE_WIDTH.OBJECT.ACTIVE : SELECTION_STYLE.LINE_WIDTH.OBJECT.DEFAULT;
    } else if (selection.type === 'rectangle') {
      // For rectangle selections, no fill - just outline
      ctx.fillStyle = 'rgba(0, 0, 0, 0)';
      ctx.strokeStyle = isActive ? SELECTION_STYLE.BORDER.ACTIVE : SELECTION_STYLE.BORDER.DEFAULT;
      ctx.lineWidth = isActive ? SELECTION_STYLE.LINE_WIDTH.ACTIVE : SELECTION_STYLE.LINE_WIDTH.DEFAULT;
    } else {
      // For other selection types (like circle), use semi-transparent fill
      ctx.fillStyle = isActive ? SELECTION_STYLE.FILL.ACTIVE : SELECTION_STYLE.FILL.DEFAULT;
      ctx.strokeStyle = isActive ? SELECTION_STYLE.BORDER.ACTIVE : SELECTION_STYLE.BORDER.DEFAULT;
      ctx.lineWidth = isActive ? SELECTION_STYLE.LINE_WIDTH.ACTIVE : SELECTION_STYLE.LINE_WIDTH.DEFAULT;
    }
    
    // Draw the selection box
    if (selection.type === 'rectangle') {
      // For rectangle selections, only show outline (no fill)
      ctx.beginPath();
      ctx.rect(canvasX, canvasY, canvasWidth2, canvasHeight2);
      ctx.stroke();
    } else if (selection.type === 'box') {
      // For box selections, show both fill and outline
      ctx.beginPath();
      ctx.rect(canvasX, canvasY, canvasWidth2, canvasHeight2);
      ctx.fill();
      ctx.stroke();
    } else if (selection.type === 'object') {
      // For object selections with masks, ONLY show outline if it's the active selection
      // OR if there's no mask data yet (during initial creation)
      if (isActive || (!selection.mask_data && !selection.outlined_mask_path)) {
        ctx.beginPath();
        ctx.rect(canvasX, canvasY, canvasWidth2, canvasHeight2);
        ctx.stroke();
      }
      
      // The actual mask is drawn in drawCanvas()
    } else if (selection.type === 'circle') {
      // Calculate the center and radius for circles
      const centerX = canvasX + canvasWidth2 / 2;
      const centerY = canvasY + canvasHeight2 / 2;
      const radius = Math.max(canvasWidth2, canvasHeight2) / 2;
      
      ctx.beginPath();
      ctx.arc(centerX, centerY, radius, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    }
    
    // Draw selection label
    if (selection.label) {
      ctx.font = '12px Arial';
      ctx.fillStyle = 'white';
      ctx.strokeStyle = 'black';
      ctx.lineWidth = 3;
      
      // Position the label at the top-left of the selection
      const labelX = canvasX;
      const labelY = canvasY - 5;
      
      // Draw the text stroke for better readability
      ctx.strokeText(selection.label, labelX, labelY);
      ctx.fillText(selection.label, labelX, labelY);
    }
    
    // Draw delete button for active selection
    if (isActive && selection.id && buttonPositions[selection.id]) {
      const button = buttonPositions[selection.id];
      
      // Draw button circle
      ctx.beginPath();
      ctx.arc(button.x, button.y, button.radius, 0, 2 * Math.PI);
      ctx.fillStyle = 'red';
      ctx.fill();
      
      // Draw X
      ctx.beginPath();
      ctx.moveTo(button.x - 4, button.y - 4);
      ctx.lineTo(button.x + 4, button.y + 4);
      ctx.moveTo(button.x + 4, button.y - 4);
      ctx.lineTo(button.x - 4, button.y + 4);
      ctx.strokeStyle = 'white';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    
    // Draw resize handles for active selection, but only if it doesn't have mask data
    // Selections with masks should not be resizable or draggable
    const hasMask = selection.mask_data || selection.mask_path || selection.outlined_mask_path || selection.binary_mask_path;
    
    if (isActive && selection.id && resizeHandles[selection.id] && !hasMask) {
      const handles = resizeHandles[selection.id];
      
      for (const handle of handles) {
        ctx.beginPath();
        ctx.arc(handle.x, handle.y, 4, 0, 2 * Math.PI);
        ctx.fillStyle = 'white';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 123, 255, 1)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
  }
};

/**
 * Draws all canvas content (image, masks, selections)
 */
export const drawCanvasContent = (
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  imgElement: HTMLImageElement | null,
  videoElement: HTMLVideoElement | null,
  selections: SelectionArea[],
  activeSelection: SelectionArea | null,
  imageWidth: number,
  imageHeight: number,
  buttonPositions: Record<string, {x: number, y: number, radius: number}>,
  resizeHandles: Record<string, Array<{x: number, y: number, cursor: string, position: string}>>,
  isVideo: boolean = false
) => {
  if (!ctx || !canvas) {
    console.error('drawCanvasContent: Missing context or canvas');
    return;
  }
  
  // Clear the canvas
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  
  // Draw the image or video
  if (imgElement && imgElement.complete) {
    console.log('Drawing image:', {
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      imageNaturalWidth: imgElement.naturalWidth,
      imageNaturalHeight: imgElement.naturalHeight
    });
    
    try {
      // Draw the base image
      ctx.drawImage(imgElement, 0, 0, canvas.width, canvas.height);
      console.log('Image drawn successfully');
      
      // Draw mask overlays
      for (const selection of selections) {
        if (selection.type === 'object' && selection.outlined_mask_path) {
          console.log('Drawing mask for selection:', selection.id);
          drawMask(ctx, selection, canvas.width, canvas.height);
        }
      }
    } catch (error) {
      console.error('Error drawing image:', error);
    }
  } else if (isVideo && videoElement) {
    // Draw video frame
    try {
      ctx.drawImage(videoElement, 0, 0, canvas.width, canvas.height);
      console.log('Video frame drawn');
    } catch (error) {
      console.error('Error drawing video frame:', error);
    }
  } else {
    console.warn('No valid image or video to draw', {
      hasImage: !!imgElement,
      imageComplete: imgElement?.complete,
      hasVideo: !!videoElement,
      isVideo
    });
  }
  
  // Draw all selection UI elements
  drawSelectionBoxes(
    ctx,
    selections,
    activeSelection,
    canvas.width,
    canvas.height,
    imageWidth,
    imageHeight,
    buttonPositions,
    resizeHandles
  );
};
