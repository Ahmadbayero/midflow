'use client';

import { SelectionArea, MaskData as ApiMaskData } from '@/types/media';
import { CANVAS_STYLE, isNormalizedSelection, calculateLetterboxDimensions, LetterboxDimensions } from '@/utils/canvasTypes';
import { createMaskImageData, createCroppedMaskImageData, ensureAbsoluteUrl } from '@/utils/maskUtils';

// Define a cache for ImageBitmap objects to avoid re-creating them on every render
const maskBitmapCache = new Map<string, ImageBitmap>();
// TODO: Add a mechanism to invalidate cache if selection.mask_data or paths change fundamentally.
// Helper to construct cache keys and DOM data-mask-id values that are media-aware to avoid collisions
function getCacheKey(selection: SelectionArea, variant: string): string {
  // Example: media123:sel456:maskdata
  return `${selection.mediaId}:${selection.id}:${variant}`;
}

function getSelectionKeyPrefix(selectionId: string, mediaId?: string): string | null {
  // For new keys, we use `${mediaId}:${selectionId}:` as prefix
  if (mediaId) return `${mediaId}:${selectionId}:`;
  return null;
}

function getDomMaskId(selection: SelectionArea, variant?: string): string {
  // Example: media123:sel456 or media123:sel456:binary
  return `${selection.mediaId}:${selection.id}${variant ? `:${variant}` : ''}`;
}

function removeDomMaskImagesByPrefix(prefix: string): void {
  try {
    const nodeList = document.querySelectorAll(`img[data-mask-id^="${prefix}"]`);
    nodeList.forEach(node => node.remove());
  } catch {
    // In case document is not available (SSR) or selector fails, do nothing
  }
}

/**
 * Clears all mask bitmaps associated with a given selection ID from the cache.
 */
export function clearMaskFromCache(selectionId: string, mediaId?: string): void {
  const keysToDelete: string[] = [];
  const newFormatPrefix = getSelectionKeyPrefix(selectionId, mediaId);

  maskBitmapCache.forEach((_, key) => {
    // New format: `${mediaId}:${selectionId}:${variant}`
    if (newFormatPrefix && key.startsWith(newFormatPrefix)) {
      keysToDelete.push(key);
      return;
    }
    // Backward-compat: old format keys like `${selectionId}-maskdata` or `${selectionId}-binarymask`
    if (key.startsWith(selectionId + '-')) {
      keysToDelete.push(key);
      return;
    }
    // Also handle case where only selectionId known but key is new-format; match middle `:selectionId:`
    if (!mediaId && key.includes(`:${selectionId}:`)) {
      keysToDelete.push(key);
      return;
    }
  });

  keysToDelete.forEach(key => {
    const bitmap = maskBitmapCache.get(key);
    if (bitmap) {
      bitmap.close(); // Release browser resources held by the ImageBitmap
      console.log(`Closed and removed bitmap from cache for key: ${key}`);
    }
    maskBitmapCache.delete(key);
  });

  // Clean up any DOM <img> elements associated with this selection (binary/outlined helpers)
  if (mediaId) {
    const domPrefix = `${mediaId}:${selectionId}`;
    removeDomMaskImagesByPrefix(domPrefix);
  } else {
    // If mediaId not provided, try removing by either new or old id formats
    removeDomMaskImagesByPrefix(`:${selectionId}:`); // unlikely to match, safe no-op
    try {
      const legacy = document.querySelectorAll(`img[data-mask-id="${selectionId}"]`);
      legacy.forEach(node => node.remove());
    } catch {
      // no-op
    }
  }
}

/**
 * Clears all mask bitmaps and DOM mask images for a given mediaId.
 */
export function clearMaskCacheForMedia(mediaId: string): void {
  const keysToDelete: string[] = [];
  const prefix = `${mediaId}:`;
  maskBitmapCache.forEach((_, key) => {
    if (key.startsWith(prefix)) {
      keysToDelete.push(key);
    }
  });
  keysToDelete.forEach(key => {
    const bitmap = maskBitmapCache.get(key);
    if (bitmap) {
      bitmap.close();
    }
    maskBitmapCache.delete(key);
  });
  removeDomMaskImagesByPrefix(prefix);
}

interface RenderSelectionsParams {
  ctx: CanvasRenderingContext2D;
  selections: SelectionArea[];
  activeSelection: SelectionArea | null;
  imageWidth: number;
  imageHeight: number;
  canvasWidth: number;
  canvasHeight: number;
  onMaskLoad?: () => void;
}

/**
 * Responsible for drawing selection areas on the canvas
 * Extracted from SimpleCanvas for better code organization
 */
export function renderSelections({
  ctx,
  selections,
  activeSelection,
  imageWidth,
  imageHeight,
  canvasWidth,
  canvasHeight,
  onMaskLoad
}: RenderSelectionsParams): void {
  // Calculate letterboxing dimensions
  const letterboxDimensions = calculateLetterboxDimensions(
    imageWidth, 
    imageHeight, 
    canvasWidth, 
    canvasHeight
  );
  
  // Draw each selection
  selections.forEach(selection => {
    const isActive = activeSelection?.id === selection.id;
    
    // Get canvas coordinates for this selection (handling normalized coords if needed)
    const coords = getSelectionCanvasCoords(
      selection,
      imageWidth,
      imageHeight,
      letterboxDimensions.drawWidth, 
      letterboxDimensions.drawHeight, 
      letterboxDimensions.offsetX, 
      letterboxDimensions.offsetY
    );
    
    // Draw the selection based on its type
    drawSelection(ctx, selection, coords, isActive, imageWidth, imageHeight, canvasWidth, canvasHeight, letterboxDimensions, onMaskLoad);
    
    // Draw label if present
    if (selection.label) {
      drawSelectionLabel(ctx, selection.label, coords.x, coords.y, coords.width);
    }
  });

}

/**
 * Calculate canvas coordinates for a selection, handling normalized coordinates if needed
 */
function getSelectionCanvasCoords(
  selection: SelectionArea,
  imageWidth: number,
  imageHeight: number,
  drawWidth: number,
  drawHeight: number, 
  offsetX: number,
  offsetY: number
): { x: number; y: number; width: number; height: number } {
  const isNormalized = isNormalizedSelection(selection);
  
  if (isNormalized) {
    // Handle normalized coordinates (0-1000) using the actual drawing dimensions
    return {
      x: offsetX + (selection.x / 1000) * drawWidth,
      y: offsetY + (selection.y / 1000) * drawHeight,
      width: (selection.width / 1000) * drawWidth,
      height: (selection.height / 1000) * drawHeight
    };
  } else {
    // Regular conversion from image space to canvas space
    return {
      x: offsetX + (selection.x / imageWidth) * drawWidth,
      y: offsetY + (selection.y / imageHeight) * drawHeight,
      width: (selection.width / imageWidth) * drawWidth,
      height: (selection.height / imageHeight) * drawHeight
    };
  }
}

/**
 * Draw a selection based on its type
 */
function drawSelection(
  ctx: CanvasRenderingContext2D, 
  selection: SelectionArea, 
  coords: { x: number; y: number; width: number; height: number },
  isActive: boolean,
  imageWidth: number,
  imageHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  letterboxDimensions: LetterboxDimensions,
  onMaskLoad?: () => void
): void {
  // Apply styling based on selection type
  applySelectionStyle(ctx, selection.type, isActive);
  
  // Draw the appropriate shape
  if (selection.type === 'rectangle') {
    // For rectangle selections, only outline (no fill initially)
    ctx.beginPath();
    ctx.rect(coords.x, coords.y, coords.width, coords.height);
    ctx.stroke(); // Stroke the rectangle outline
  } else if (selection.type === 'box') {
    // For box selections, both fill and outline
    ctx.beginPath();
    ctx.rect(coords.x, coords.y, coords.width, coords.height);
    ctx.fill();
    ctx.stroke();
  } else if (selection.type === 'object') {
    // For object selections, applySelectionStyle sets fill to transparent.
    // The outline is drawn here. The mask (if any) will be the 'fill'.
    ctx.beginPath();
    ctx.rect(coords.x, coords.y, coords.width, coords.height);
    ctx.stroke(); // Ensure object type always has an outline
  } else if (selection.type === 'circle') {
    // For circle, calculate the center and radius
    const centerX = coords.x + coords.width / 2;
    const centerY = coords.y + coords.height / 2;
    const radius = Math.max(coords.width, coords.height) / 2;
    
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  }

  // Attempt to render the mask for ANY selection type if mask data is available
  // renderMask will check internally if selection.mask_data or other paths exist
  renderMask(ctx, selection, coords, imageWidth, imageHeight, canvasWidth, canvasHeight, letterboxDimensions, onMaskLoad);
}

/**
 * Renders an object selection, handling masks appropriately
 */
function renderObjectSelection(
  ctx: CanvasRenderingContext2D,
  selection: SelectionArea,
  coords: { x: number; y: number; width: number; height: number },
  isActive: boolean,
  imageWidth: number,
  imageHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  letterboxDimensions: LetterboxDimensions,
  onMaskLoad?: () => void
): void {
  // Object selections are drawn based on their mask, with an outline.
  // The actual drawing of the mask (if any) is handled by renderMask.
  // Here, we just ensure the outline is drawn correctly.
  
  // Apply styling for the outline
  applySelectionStyle(ctx, selection.type, isActive); // This handles the outline
  
  // Attempt to render the mask. If a mask is rendered, it handles the "fill".
  // If no mask, the object selection is just an outline.
  const maskRendered = renderMask(ctx, selection, coords, imageWidth, imageHeight, canvasWidth, canvasHeight, letterboxDimensions, onMaskLoad);

  // Draw a bounding box as an outline regardless of mask success,
  // this ensures something is always visible for object selections.
  // applySelectionStyle already applies stroke style for 'object' type.
  // Explicitly drawing the rectangle outline ensures clarity.
  ctx.beginPath();
  ctx.rect(coords.x, coords.y, coords.width, coords.height);
  ctx.stroke(); 
}

/**
 * Handles the actual mask rendering, trying different mask sources in order of preference
 */
function renderMask(
  ctx: CanvasRenderingContext2D,
  selection: SelectionArea,
  coords: { x: number; y: number; width: number; height: number },
  imageWidth: number,
  imageHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  letterboxDimensions: LetterboxDimensions,
  onMaskLoad?: () => void
): boolean {
  // Important: We need to set up a clip region so the mask only shows in the selection area
  ctx.save();
  ctx.beginPath();
  ctx.rect(coords.x, coords.y, coords.width, coords.height);
  ctx.clip();
  
  let maskRendered = false;
  try {
  
  // First try to use mask_data for colored transparent overlay (highest quality)
  if (selection.mask_data && selection.mask_data.data && selection.mask_data.width && selection.mask_data.height) {
    try {
      // Log mask data for debugging
      console.log('Using mask data for selection', selection.id, 'dimensions:', {
        maskWidth: selection.mask_data.width,
        maskHeight: selection.mask_data.height,
        selectionWidth: selection.width,
        selectionHeight: selection.height,
        imageDims: { imageWidth, imageHeight },
        canvasDims: { canvasWidth, canvasHeight }
      });
      
      // Use createMaskImageData for RLE data
      const maskImageData = createMaskImageData(selection.mask_data, {
        r: 255, g: 150, b: 50, a: 180 // Orange with transparency 
      });

      // Create a bitmap from the mask data
      const cacheKey = getCacheKey(selection, 'maskdata');
      const cachedBitmap = maskBitmapCache.get(cacheKey);

      if (cachedBitmap) {
        try {
          // Use the same correct drawing logic as the non-cached path
          drawMaskWithProperScaling(ctx, cachedBitmap, selection, coords);
          console.log('Successfully rendered cached transparent colored mask for selection', selection.id);
          // IMPORTANT: Do not call onMaskLoad for cached RLE masks, as it's already drawn in this pass.
          // Calling it would trigger an unnecessary redraw cycle.
        } catch (drawErr) {
          console.error('Error drawing cached mask bitmap from mask_data:', drawErr);
        }
        // If we used cache, the main path considers it handled for this source
        maskRendered = true;
        return true; // Exit early; top-level restore handled in finally
      }

      createImageBitmap(maskImageData).then(bitmap => {
        maskBitmapCache.set(cacheKey, bitmap); // Cache the newly created bitmap
        try {
          ctx.save(); // Save context before clipping and drawing

          // Define clipping path to the selection's bounding box on canvas
          ctx.beginPath();
          ctx.rect(coords.x, coords.y, coords.width, coords.height);
          ctx.clip();

          // Calculate letterbox dimensions for the main image
          // These are needed to correctly scale and position the full-image mask
          // Correctly draw the mask by mapping the selection's coordinates from the original image
          // space to the canvas space. This ensures the mask is not offset.
          drawMaskWithProperScaling(ctx, bitmap, selection, coords);

          ctx.restore(); // Restore context (removes clipping of this local save)

          // maskRendered = true; // This will be set by the return value of the outer function now
          console.log('Successfully rendered clipped and scaled transparent colored mask for selection', selection.id);
          
          if (onMaskLoad) {
            setTimeout(() => { onMaskLoad(); }, 0); // Asynchronous redraw call
          }
        } catch (drawErr) {
          console.error('Error drawing clipped mask bitmap:', drawErr);
        }
      }).catch(err => {
        console.error('Error creating mask bitmap from mask_data:', err);
      });
      
      // If we've initiated the mask_data rendering, consider it handled.
      // The actual drawing is async, but we don't want fallbacks to run.
      maskRendered = true;
      return true; // Exit early; top-level restore handled in finally

    } catch (err) {
      console.error('Error creating mask image data from mask_data:', err);
      // Fall through to other mask types if this failed synchronously
    }
  }
  
  // Fallback to binary mask path if mask_data not available or failed synchronously
  if (!maskRendered && typeof selection.binary_mask_path === 'string' && selection.binary_mask_path) {
    const maskUrl = ensureAbsoluteUrl(selection.binary_mask_path);
    const maskId = getDomMaskId(selection, 'binary');
    const maskImage = document.querySelector(`img[data-mask-id="${maskId}"]`) as HTMLImageElement;
    
    if (maskImage && maskImage.complete) {
      // We need to determine how much of the full image is represented by our selection
      // and then map that portion of the mask to our selection box
      const fullImageRatio = {
        x: selection.x / selection.width,
        y: selection.y / selection.height,
        width: coords.width / selection.width, 
        height: coords.height / selection.height
      };
      
      // Draw the mask in a way that aligns with the original image content
      const fullCanvasWidth = coords.width * (1 + fullImageRatio.x);
      const fullCanvasHeight = coords.height * (1 + fullImageRatio.y);
      
      const maskX = coords.x - (selection.x * coords.width / selection.width);
      const maskY = coords.y - (selection.y * coords.height / selection.height);
      
      // Instead of drawing the binary mask directly, use it as an alpha mask for the color
      ctx.save();
      
      // Create a temporary canvas to process the binary mask
      const tempCanvas = document.createElement('canvas');
      const tempCtx = tempCanvas.getContext('2d');
      if (!tempCtx) {
        console.error('Failed to get 2D context for binary mask processing');
        ctx.restore(); // ensure context is restored before returning
        return false; // Explicitly return false
      }
      tempCanvas.width = maskImage.width;
      tempCanvas.height = maskImage.height;
      tempCtx.drawImage(maskImage, 0, 0);
      
      // Get the image data
      const maskImgData = tempCtx.getImageData(0, 0, tempCanvas.width, tempCanvas.height);
      const data = maskImgData.data;
      
      // Convert binary mask to colored mask with transparency
      for (let i = 0; i < data.length; i += 4) {
        // White pixels (255,255,255) in the mask become orange with transparency
        if (data[i] > 200) { // If it's a white-ish pixel
          data[i] = 255;     // R
          data[i + 1] = 100; // G
          data[i + 2] = 50;  // B
          data[i + 3] = 120; // A - transparency
        } else {
          // Black pixels become completely transparent
          data[i + 3] = 0;
        }
      }
      
      // Put the modified image data back
      tempCtx.putImageData(maskImgData, 0, 0);
      
      // Draw the modified colored mask
      ctx.drawImage(
        tempCanvas,
        0, 0,
        tempCanvas.width, tempCanvas.height,
        maskX, maskY,
        fullCanvasWidth, fullCanvasHeight
      );
      
      ctx.restore();
      maskRendered = true;
    } else {
      // If not loaded, load it
      const img = new Image();
      img.src = maskUrl;
      img.dataset.maskId = maskId;
      img.style.display = 'none';
      document.body.appendChild(img);
      img.onload = () => {
        if (onMaskLoad) onMaskLoad();
      };
    }
  }
  
  // Try mask data if binary mask not available
  if (!maskRendered && selection.mask_data) {
    try {
      // Log mask data for debugging
      console.log('Using mask data for selection', selection.id, 'dimensions:', {
        maskWidth: selection.mask_data.width,
        maskHeight: selection.mask_data.height,
        selectionWidth: selection.width,
        selectionHeight: selection.height
      });
      
      // This part is tricky: we need to get the raw mask data (0s and 1s or similar)
      // from the binary_mask_path image to then create a colored ImageData.
      const binaryMaskImage = new Image();
      binaryMaskImage.crossOrigin = 'anonymous'; // Handle CORS if mask is from a different origin
      
      // Ensure binary_mask_path is defined before using it (TypeScript guard)
      if (!selection.binary_mask_path) {
        console.error('binary_mask_path is undefined in renderMask');
        return false; // or handle error appropriately
      }
      binaryMaskImage.src = ensureAbsoluteUrl(selection.binary_mask_path);

      binaryMaskImage.onload = () => {
        try {
          // Create a temporary canvas to extract pixel data from the binary mask image
          const tempCanvas = document.createElement('canvas');
          const tempCtx = tempCanvas.getContext('2d');
          if (!tempCtx) {
            console.error('Failed to get 2D context for binary mask processing');
            ctx.restore(); // ensure context is restored before returning
            return false; // Explicitly return false
          }
          tempCanvas.width = binaryMaskImage.width;
          tempCanvas.height = binaryMaskImage.height;
          tempCtx.drawImage(binaryMaskImage, 0, 0);
          
          // Get the pixel data from the temporary canvas
          const binaryPixelData = tempCtx.getImageData(0, 0, binaryMaskImage.width, binaryMaskImage.height).data;
          
          // Convert the flat pixel data into a 2D array (e.g., 0 for black, 1 for white)
          // Assuming white (255,255,255) is the mask and black (0,0,0) is background.
          const maskArray: number[][] = [];
          for (let y = 0; y < binaryMaskImage.height; y++) {
            const row: number[] = [];
            for (let x = 0; x < binaryMaskImage.width; x++) {
              const rIndex = (y * binaryMaskImage.width + x) * 4;
              // Check if the pixel is white (or close to it)
              const isMaskPixel = binaryPixelData[rIndex] > 200; //  R component, threshold for white
              row.push(isMaskPixel ? 1 : 0);
            }
            maskArray.push(row);
          }

          // Directly create ImageData from the 2D maskArray for binary masks
          const imgWidth = binaryMaskImage.width;
          const imgHeight = binaryMaskImage.height;
          const rgbaColor = { r: 255, g: 150, b: 50, a: 180 }; // Orange with transparency
          const imgPixelData = new Uint8ClampedArray(imgWidth * imgHeight * 4);

          for (let y = 0; y < imgHeight; y++) {
            for (let x = 0; x < imgWidth; x++) {
              const pixelIndex = (y * imgWidth + x) * 4;
              if (maskArray[y][x] > 0) { // If mask pixel
                imgPixelData[pixelIndex] = rgbaColor.r;
                imgPixelData[pixelIndex + 1] = rgbaColor.g;
                imgPixelData[pixelIndex + 2] = rgbaColor.b;
                imgPixelData[pixelIndex + 3] = rgbaColor.a;
              } else { // Background pixel (transparent)
                imgPixelData[pixelIndex] = 0;
                imgPixelData[pixelIndex + 1] = 0;
                imgPixelData[pixelIndex + 2] = 0;
                imgPixelData[pixelIndex + 3] = 0;
              }
            }
          }
          const maskImageData = new ImageData(imgPixelData, imgWidth, imgHeight);

          // Create a bitmap from the mask data
          const cacheKeyBinary = getCacheKey(selection, 'binarymask');
          const cachedBitmapBinary = maskBitmapCache.get(cacheKeyBinary);

          if (cachedBitmapBinary) {
            try {
              // Logic to draw cachedBitmapBinary (similar to above, ensure correct coords/scaling for binary masks)
              // This part needs careful coordinate handling specific to binary masks if different from mask_data path
              const { drawWidth, drawHeight, offsetX, offsetY } = letterboxDimensions;
              // The binary mask, once processed into an ImageData, covers the original image dimensions like mask_data's bitmap.
              ctx.save();
              ctx.beginPath();
              ctx.rect(coords.x, coords.y, coords.width, coords.height);
              ctx.clip();
              ctx.drawImage(cachedBitmapBinary, 0, 0, cachedBitmapBinary.width, cachedBitmapBinary.height, offsetX, offsetY, drawWidth, drawHeight);
              ctx.restore();
              console.log('Successfully rendered cached binary mask for selection', selection.id);
              if (onMaskLoad) setTimeout(() => { onMaskLoad(); }, 0);
              maskRendered = true; // Set true as we've drawn from cache
              // No top-level restore here; handled in finally
            } catch (drawErr) {
              console.error('Error drawing cached binary mask bitmap:', drawErr);
            }
          } else {
            createImageBitmap(maskImageData).then(bitmap => {
              maskBitmapCache.set(cacheKeyBinary, bitmap); // Cache the newly created bitmap
              try {
                // Similar to the binary mask approach, we need to scale for the full image
                const maskX = coords.x - (selection.x * coords.width / selection.width);
                const maskY = coords.y - (selection.y * coords.height / selection.height);
                
                // Safety check for mask data dimensions
                const maskWidth = selection.mask_data?.width || selection.width;
                const maskHeight = selection.mask_data?.height || selection.height;
                
                const fullCanvasWidth = coords.width * (maskWidth / selection.width);
                const fullCanvasHeight = coords.height * (maskHeight / selection.height);
                
                // Draw the mask within the selection clip
                ctx.save();
                ctx.beginPath();
                ctx.rect(coords.x, coords.y, coords.width, coords.height);
                ctx.clip();
                ctx.drawImage(
                  bitmap,
                  0, 0,
                  bitmap.width, bitmap.height,
                  maskX, maskY,
                  fullCanvasWidth, fullCanvasHeight
                );
                ctx.restore();
                
                maskRendered = true;
                console.log('Successfully rendered mask for selection', selection.id);
                
                // Use setTimeout to avoid potential recursive issues with redrawing
                if (onMaskLoad) {
                  setTimeout(() => {
                    onMaskLoad();
                  }, 0);
                }
              } catch (drawErr) {
                console.error('Error drawing mask bitmap:', drawErr);
              }
            }).catch(err => {
              console.error('Error creating mask bitmap:', err);
            });
          }
        } catch (err) {
          console.error('Error creating mask image data:', err);
        }
      };
    } catch (err) {
      console.error('Error creating mask image data:', err);
    }
  }
  
  // Try outlined mask as last resort
  if (!maskRendered && selection.outlined_mask_path) {
    const maskUrl = ensureAbsoluteUrl(selection.outlined_mask_path);
    const maskId = getDomMaskId(selection, 'outlined');
    const maskImage = document.querySelector(`img[data-mask-id="${maskId}"]`) as HTMLImageElement;
    
    if (maskImage && maskImage.complete) {
      // Draw as full image
      const maskX = coords.x - (selection.x * coords.width / selection.width);
      const maskY = coords.y - (selection.y * coords.height / selection.height);
      
      const fullCanvasWidth = coords.width * (maskImage.width / selection.width);
      const fullCanvasHeight = coords.height * (maskImage.height / selection.height);
      
      ctx.drawImage(
        maskImage,
        0, 0,
        maskImage.width, maskImage.height,
        maskX, maskY,
        fullCanvasWidth, fullCanvasHeight
      );
      
      maskRendered = true;
    } else {
      // If mask image isn't loaded yet, try to load it
      const img = new Image();
      img.src = maskUrl;
      img.dataset.maskId = maskId;
      img.style.display = 'none';
      document.body.appendChild(img);
      img.onload = () => {
        if (onMaskLoad) onMaskLoad();
      };
    }
  }
  
  } finally {
    // Always restore the initial context save/clipping for this function execution
    ctx.restore();
  }
  return maskRendered;
}

/**
 * Draw a mask image with proper scaling and positioning relative to the selection box.
 * This function handles the mapping between original image coordinates and canvas coordinates.
 */
function drawMaskWithProperScaling(
  ctx: CanvasRenderingContext2D,
  maskSource: CanvasImageSource,
  selection: SelectionArea,
  coords: { x: number; y: number; width: number; height: number }
): void {
  // The mask source represents the full original image dimensions
  // We need to crop and position it to show just the part that should be inside our selection box
  
  // When the mask is of the entire original image but we only want to show
  // the portion that corresponds to our selection area
  
  // Get source dimensions based on what type of object we have
  let sourceWidth = 0;
  let sourceHeight = 0;
  
  // Handle different types of image sources
  if (maskSource instanceof HTMLImageElement) {
    sourceWidth = maskSource.width;
    sourceHeight = maskSource.height;
  } else if ('width' in maskSource && 'height' in maskSource) {
    // For ImageBitmap and similar objects
    sourceWidth = (maskSource as ImageBitmap).width;
    sourceHeight = (maskSource as ImageBitmap).height;
  }
  
  if (!sourceWidth || !sourceHeight) {
    console.error('Invalid mask source dimensions');
    return;
  }
  
  // We need to map the selection in the original image to the canvas
  // First, determine what portion of the source image we need to display
  // These calculations assume the mask image is the same size as the original image
  
  // Calculate the source (mask) rectangle that corresponds to our selection
  // If the selection box is at position (100,100) with size (200,200) in an 800x600 image,
  // we need to display the portion of the mask from (100,100) to (300,300)
  const sourceX = selection.x;
  const sourceY = selection.y;
  const sourceSelectionWidth = selection.width;
  const sourceSelectionHeight = selection.height;
  
  // Draw only the portion of the mask that corresponds to the selection area
  // This maps the exact part of the mask to the exact position of the selection on canvas
  ctx.drawImage(
    maskSource,                // Source image (mask)
    sourceX, sourceY,          // Source position (part of mask to use)
    sourceSelectionWidth,      // Source width (how much of mask to use)
    sourceSelectionHeight,     // Source height (how much of mask to use)
    coords.x, coords.y,        // Destination position (selection box position on canvas)
    coords.width,              // Destination width (selection box width on canvas)
    coords.height              // Destination height (selection box height on canvas)
  );
}

/**
 * Apply appropriate styling based on selection type and active state
 */
function applySelectionStyle(
  ctx: CanvasRenderingContext2D, 
  selectionType: string, 
  isActive: boolean
): void {
  if (selectionType === 'object') {
    // Object selections never have fill
    ctx.fillStyle = 'rgba(0, 0, 0, 0)';
    
    if (isActive) {
      ctx.strokeStyle = CANVAS_STYLE.SELECTION.ACTIVE.STROKE;
      ctx.lineWidth = CANVAS_STYLE.SELECTION.ACTIVE.LINE_WIDTH;
    } else {
      ctx.strokeStyle = CANVAS_STYLE.SELECTION.INACTIVE.STROKE;
      ctx.lineWidth = CANVAS_STYLE.SELECTION.INACTIVE.LINE_WIDTH;
    }
  } else if (selectionType === 'rectangle') {
    // Rectangle selections never have fill
    ctx.fillStyle = 'rgba(0, 0, 0, 0)';
    
    if (isActive) {
      ctx.strokeStyle = CANVAS_STYLE.SELECTION.RECTANGLE.ACTIVE.STROKE;
      ctx.lineWidth = CANVAS_STYLE.SELECTION.RECTANGLE.ACTIVE.LINE_WIDTH;
    } else {
      ctx.strokeStyle = CANVAS_STYLE.SELECTION.RECTANGLE.INACTIVE.STROKE;
      ctx.lineWidth = CANVAS_STYLE.SELECTION.RECTANGLE.INACTIVE.LINE_WIDTH;
    }
  } else if (selectionType === 'circle') {
    // Circle selections have both fill and stroke
    if (isActive) {
      ctx.fillStyle = CANVAS_STYLE.SELECTION.CIRCLE.ACTIVE.FILL;
      ctx.strokeStyle = CANVAS_STYLE.SELECTION.CIRCLE.ACTIVE.STROKE;
      ctx.lineWidth = CANVAS_STYLE.SELECTION.CIRCLE.ACTIVE.LINE_WIDTH;
    } else {
      ctx.fillStyle = CANVAS_STYLE.SELECTION.CIRCLE.INACTIVE.FILL;
      ctx.strokeStyle = CANVAS_STYLE.SELECTION.CIRCLE.INACTIVE.STROKE;
      ctx.lineWidth = CANVAS_STYLE.SELECTION.CIRCLE.INACTIVE.LINE_WIDTH;
    }
  } else {
    // Other selection types (like box) use default styling
    if (isActive) {
      ctx.fillStyle = CANVAS_STYLE.SELECTION.CIRCLE.ACTIVE.FILL;
      ctx.strokeStyle = CANVAS_STYLE.SELECTION.ACTIVE.STROKE;
      ctx.lineWidth = CANVAS_STYLE.SELECTION.ACTIVE.LINE_WIDTH;
    } else {
      ctx.fillStyle = CANVAS_STYLE.SELECTION.CIRCLE.INACTIVE.FILL;
      ctx.strokeStyle = CANVAS_STYLE.SELECTION.INACTIVE.STROKE;
      ctx.lineWidth = CANVAS_STYLE.SELECTION.INACTIVE.LINE_WIDTH;
    }
  }
}

/**
 * Draw a label for a selection
 */
function drawSelectionLabel(
  ctx: CanvasRenderingContext2D, 
  label: string, 
  x: number, 
  y: number,
  width: number,
): void {
  // Configure text style
  ctx.font = '12px Arial';
  ctx.fillStyle = 'white';
  ctx.strokeStyle = 'black';
  ctx.lineWidth = 3;
  ctx.textBaseline = 'top';
  
  // Position the label at the top-left of the selection
  const paddingX = 8;
  const paddingY = 6;
  const labelX = x + paddingX;
  const labelY = y + paddingY;
  const maxWidth = Math.max(24, width - paddingX * 2);
  
  // Draw the text stroke for better readability
  ctx.strokeText(label, labelX, labelY, maxWidth);
  ctx.fillText(label, labelX, labelY, maxWidth);
}

export default renderSelections;
