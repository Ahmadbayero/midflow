import { SelectionArea, MaskData } from '@/types/media';

/**
 * Ensures a mask URL is absolute
 */
export const ensureAbsoluteUrl = (url: string): string => {
  return url.startsWith('/') ? window.location.origin + url : url;
};
 
// Helpers for media-aware DOM mask IDs and cleanup
export function getDomMaskId(selection: SelectionArea, variant?: string): string {
  return `${selection.mediaId}:${selection.id}${variant ? `:${variant}` : ''}`;
}

export function removeDomMaskImagesByPrefix(prefix: string): void {
  try {
    const nodes = document.querySelectorAll(`img[data-mask-id^="${prefix}"]`);
    nodes.forEach(node => node.remove());
  } catch {}
}

/**
 * Preloads a mask image for a selection
 */
export const preloadMaskImage = (
  selection: SelectionArea, 
  onLoad?: () => void
): HTMLImageElement | null => {
  // Determine which mask path to preload (prefer binary, then outlined)
  const hasBinary = typeof selection.binary_mask_path === 'string' && !!selection.binary_mask_path;
  const hasOutlined = typeof selection.outlined_mask_path === 'string' && !!selection.outlined_mask_path;
  const variant = hasBinary ? 'binary' : (hasOutlined ? 'outlined' : undefined);
  const src = hasBinary
    ? ensureAbsoluteUrl(selection.binary_mask_path as string)
    : hasOutlined
      ? ensureAbsoluteUrl(selection.outlined_mask_path as string)
      : undefined;

  if (!src || !variant) return null;

  // Clean up any existing mask images for this selection across variants
  if (selection.mediaId && selection.id) {
    const prefix = `${selection.mediaId}:${selection.id}`;
    removeDomMaskImagesByPrefix(prefix);
  }

  // Create and preload the mask image
  const maskImage = new Image();
  maskImage.crossOrigin = 'anonymous';
  maskImage.src = src;
  maskImage.dataset.maskId = getDomMaskId(selection, variant);
  maskImage.style.display = 'none';

  if (onLoad) {
    maskImage.onload = onLoad;
  }

  document.body.appendChild(maskImage);
  return maskImage;
};

/**
 * Decodes run-length encoded mask data into a Uint8Array
 */
export const decodeRleMask = (maskData: MaskData): Uint8Array => {
  // Calculate total length of mask array
  const totalLength = maskData.width * maskData.height;
  const result = new Uint8Array(totalLength);
  
  let currentIndex = 0;
  for (const run of maskData.data) {
    // Fill the next 'count' elements with the current value
    const value = run.value;
    const count = run.count;
    
    // Ensure we don't exceed array bounds
    const endIndex = Math.min(currentIndex + count, totalLength);
    
    // Fill the array with the current value
    for (let i = currentIndex; i < endIndex; i++) {
      result[i] = value;
    }
    
    currentIndex = endIndex;
  }
  
  return result;
};

/**
 * Creates an ImageData object from mask data for direct canvas rendering
 */
export const createMaskImageData = (
  maskData: MaskData,
  rgba: { r: number, g: number, b: number, a: number } = { r: 255, g: 100, b: 50, a: 180 }
): ImageData => {
  // Decode the binary mask
  const binaryMask = decodeRleMask(maskData);
  
  // Create an array for RGBA data (4 bytes per pixel)
  const imgData = new Uint8ClampedArray(maskData.width * maskData.height * 4);
  
  // Fill the image data
  for (let i = 0; i < binaryMask.length; i++) {
    const pixelIndex = i * 4;
    
    if (binaryMask[i] > 0) {
      // Object pixel (use provided RGBA values)
      imgData[pixelIndex] = rgba.r;     // R
      imgData[pixelIndex + 1] = rgba.g; // G
      imgData[pixelIndex + 2] = rgba.b; // B
      imgData[pixelIndex + 3] = rgba.a; // A
    } else {
      // Background pixel (transparent)
      imgData[pixelIndex] = 0;     // R
      imgData[pixelIndex + 1] = 0; // G
      imgData[pixelIndex + 2] = 0; // B
      imgData[pixelIndex + 3] = 0; // A
    }
  }
  
  return new ImageData(imgData, maskData.width, maskData.height);
};

/**
 * Creates a cropped mask image data for a selection area
 */
export const createCroppedMaskImageData = (
  maskData: MaskData,
  selection: SelectionArea,
  rgba: { r: number, g: number, b: number, a: number } = { r: 255, g: 150, b: 50, a: 180 }
): ImageData => {
  // If maskData doesn't have dimensions, return an empty mask
  if (!maskData.width || !maskData.height) {
    return new ImageData(1, 1);
  }

  // Decode the full binary mask
  const fullMask = decodeRleMask(maskData);
  
  // Calculate the proportional coordinates of the selection within the original image
  // These coordinates should match how the selection was created
  const selectionInMask = {
    x: Math.floor(selection.x),
    y: Math.floor(selection.y),
    width: Math.ceil(selection.width),
    height: Math.ceil(selection.height)
  };
  
  // Ensure we're within mask bounds
  const startX = Math.max(0, selectionInMask.x);
  const startY = Math.max(0, selectionInMask.y);
  const endX = Math.min(maskData.width, startX + selectionInMask.width);
  const endY = Math.min(maskData.height, startY + selectionInMask.height);
  
  // Width and height of the cropped area
  const cropWidth = endX - startX;
  const cropHeight = endY - startY;
  
  // Create an array for RGBA data (4 bytes per pixel)
  const imgData = new Uint8ClampedArray(selection.width * selection.height * 4);
  
  // Fill the image data with transparent pixels by default
  for (let i = 0; i < imgData.length; i += 4) {
    imgData[i] = 0;     // R
    imgData[i + 1] = 0; // G
    imgData[i + 2] = 0; // B
    imgData[i + 3] = 0; // A
  }
  
  // Only fill in the pixels that correspond to the selection
  for (let y = 0; y < cropHeight; y++) {
    for (let x = 0; x < cropWidth; x++) {
      // Calculate the index in the full mask
      const maskIndex = (startY + y) * maskData.width + (startX + x);
      
      // Calculate the index in our output image
      const outputY = Math.floor((y / cropHeight) * selection.height);
      const outputX = Math.floor((x / cropWidth) * selection.width);
      const outputIndex = (outputY * selection.width + outputX) * 4;
      
      // Only if this is a valid pixel in the mask and it's marked
      if (maskIndex < fullMask.length && fullMask[maskIndex] > 0) {
        // Set the pixel color
        imgData[outputIndex] = rgba.r;     // R
        imgData[outputIndex + 1] = rgba.g; // G
        imgData[outputIndex + 2] = rgba.b; // B
        imgData[outputIndex + 3] = rgba.a; // A
      }
    }
  }
  
  return new ImageData(imgData, selection.width, selection.height);
};

/**
 * Creates an outlined version of a mask for highlighting object borders
 */
export const createOutlinedMaskImageData = (maskData: MaskData): ImageData => {
  // Create a completely transparent base image
  const width = maskData.width;
  const height = maskData.height;
  const imgData = new ImageData(width, height);
  
  // Create a copy we can modify to add outlines
  const outlinedData = new Uint8ClampedArray(imgData.data);
  
  // We need to use the binary mask to find the edges
  const binaryMask = decodeRleMask(maskData);
  
  // Find edges using a simple neighbor check
  // For each pixel, if it's foreground but has any background neighbor, it's an edge
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixelIndex = y * width + x;
      const idx = pixelIndex * 4;
      
      // Skip if this is a background pixel
      if (binaryMask[pixelIndex] === 0) continue;
      
      // Check if this is an edge pixel by looking at neighbors
      let isEdge = false;
      
      // Check neighbors (up, down, left, right)
      const neighbors = [
        { x: x, y: y - 1 },      // up
        { x: x, y: y + 1 },      // down
        { x: x - 1, y: y },      // left
        { x: x + 1, y: y },      // right
        { x: x - 1, y: y - 1 },  // top-left
        { x: x + 1, y: y - 1 },  // top-right
        { x: x - 1, y: y + 1 },  // bottom-left
        { x: x + 1, y: y + 1 }   // bottom-right
      ];
      
      for (const neighbor of neighbors) {
        // Skip if out of bounds
        if (neighbor.x < 0 || neighbor.x >= width || neighbor.y < 0 || neighbor.y >= height) {
          continue;
        }
        
        const neighborIndex = neighbor.y * width + neighbor.x;
        
        // If neighbor is background, this is an edge
        if (binaryMask[neighborIndex] === 0) {
          isEdge = true;
          break;
        }
      }
      
      if (isEdge) {
        // Set edge pixels to white
        outlinedData[idx] = 255;     // R
        outlinedData[idx + 1] = 255; // G
        outlinedData[idx + 2] = 255; // B
        outlinedData[idx + 3] = 255; // A (fully opaque)
      } else if (binaryMask[pixelIndex] > 0) {
        // For non-edge pixels that are part of the mask, add a semi-transparent orange fill
        outlinedData[idx] = 235;     // R - reddish
        outlinedData[idx + 1] = 137; // G - orange
        outlinedData[idx + 2] = 52;  // B - orange/brown
        outlinedData[idx + 3] = 80;  // A - semi-transparent
      } else {
        // Background pixels remain fully transparent
        outlinedData[idx + 3] = 0;   // A (fully transparent)
      }
    }
  }
  
  // Return the final image data with only the edges visible
  return new ImageData(outlinedData, width, height);
};

/**
 * Draws a mask on the canvas context
 */
export const drawMask = (
  ctx: CanvasRenderingContext2D,
  selection: SelectionArea,
  canvasWidth: number,
  canvasHeight: number
): void => {
  // Check if we have binary mask data
  if (selection.mask_data) {
    // Get the image dimensions and aspect ratio
    const maskWidth = selection.mask_data.width;
    const maskHeight = selection.mask_data.height;
    
    // Create a temporary canvas to draw the mask
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = maskWidth;
    tempCanvas.height = maskHeight;
    const tempCtx = tempCanvas.getContext('2d');
    
    if (!tempCtx) {
      console.error('Failed to get temporary canvas context');
      return;
    }
    
    // Use outlined mask for better visibility
    const maskImageData = createOutlinedMaskImageData(selection.mask_data);
    tempCtx.putImageData(maskImageData, 0, 0);
    
    // Draw the mask onto the main canvas, scaled to match the main canvas dimensions
    ctx.drawImage(tempCanvas, 0, 0, canvasWidth, canvasHeight);
    
    console.log('Rendered binary mask data directly on canvas');
  }
  // Fallback to the legacy image path approach
  else if (selection.outlined_mask_path) {
    // Find the preloaded mask image
    const maskImageElement = document.querySelector(`img[data-mask-id="${getDomMaskId(selection, 'outlined')}"]`) as HTMLImageElement | null;
    
    if (maskImageElement && maskImageElement.complete) {
      // Draw directly on canvas using the same dimensions as the image
      ctx.drawImage(maskImageElement, 0, 0, canvasWidth, canvasHeight);
    }
  }
};
