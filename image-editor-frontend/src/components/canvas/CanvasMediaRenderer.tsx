'use client';

import { calculateLetterboxDimensions } from '@/utils/canvasTypes';

interface CanvasMediaRendererParams {
  ctx: CanvasRenderingContext2D;
  imageElement: HTMLImageElement | null;
  videoElement?: HTMLVideoElement | null;
  isVideo: boolean;
  canvasWidth: number;
  canvasHeight: number;
  imageWidth: number;
  imageHeight: number;
}

interface RenderResult {
  drawWidth: number;
  drawHeight: number;
  offsetX: number;
  offsetY: number;
}

/**
 * Responsible for rendering media (images/videos) on the canvas
 * Handles letterboxing and proper sizing
 */
export function renderMedia({
  ctx,
  imageElement,
  videoElement = null,
  isVideo,
  canvasWidth,
  canvasHeight,
  imageWidth,
  imageHeight
}: CanvasMediaRendererParams): RenderResult {
  // Calculate letterboxing dimensions
  const dimensions = calculateLetterboxDimensions(
    imageWidth,
    imageHeight,
    canvasWidth,
    canvasHeight
  );
  
  const { drawWidth, drawHeight, offsetX, offsetY } = dimensions;
  
  // Draw the appropriate media
  if (isVideo && videoElement) {
    drawVideo(ctx, videoElement, offsetX, offsetY, drawWidth, drawHeight);
  } else if (imageElement && imageElement.complete && imageElement.naturalWidth > 0 && imageElement.naturalHeight > 0) {
    drawImage(ctx, imageElement, offsetX, offsetY, drawWidth, drawHeight);
  }
  
  return dimensions;
};

/**
 * Draw an image on the canvas with letterboxing
 */
function drawImage(
  ctx: CanvasRenderingContext2D,
  imageElement: HTMLImageElement,
  offsetX: number,
  offsetY: number,
  drawWidth: number,
  drawHeight: number
): void {
  try {
    // Clear the canvas first
    const { canvas } = ctx;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    
    // Draw the image with letterboxing
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(imageElement, offsetX, offsetY, drawWidth, drawHeight);
  } catch (error) {
    console.error('Error drawing image:', error);
  }
}

/**
 * Draw a video frame on the canvas with letterboxing
 */
function drawVideo(
  ctx: CanvasRenderingContext2D,
  videoElement: HTMLVideoElement,
  offsetX: number,
  offsetY: number,
  drawWidth: number,
  drawHeight: number
): void {
  try {
    // Clear the canvas first
    const { canvas } = ctx;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    
    // Draw the video with letterboxing
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(videoElement, offsetX, offsetY, drawWidth, drawHeight);
  } catch (error) {
    console.error('Error drawing video frame:', error);
  }
}

export default renderMedia;
