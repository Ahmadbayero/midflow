'use client';

import { SelectionType, Point } from '@/types/selection';
import { CANVAS_STYLE, calculateLetterboxDimensions } from '@/utils/canvasTypes';

interface RenderDrawingParams {
  ctx: CanvasRenderingContext2D;
  isDrawing: boolean;
  startPoint: Point;
  endPoint: Point;
  activeTool: SelectionType;
  imageWidth: number;
  imageHeight: number;
  canvasWidth: number;
  canvasHeight: number;
}

/**
 * Responsible for handling the drawing state visualization
 * Shows preview of selections being drawn by the user
 */
export function renderDrawing({
  ctx,
  isDrawing,
  startPoint,
  endPoint,
  activeTool,
  imageWidth,
  imageHeight,
  canvasWidth,
  canvasHeight
}: RenderDrawingParams): void {
  // Only proceed if we're in drawing mode
  if (!isDrawing) return;
  
  // Calculate dimensions for the shape
  const width = endPoint.x - startPoint.x;
  const height = endPoint.y - startPoint.y;
  
  // Draw based on the active tool
  if (activeTool === 'rectangle') {
    drawRectangle(ctx, startPoint.x, startPoint.y, width, height);
  } else if (activeTool === 'object') {
    drawObjectSelection(ctx, startPoint.x, startPoint.y, width, height);
  } else if (activeTool === 'circle') {
    drawCircle(ctx, startPoint.x, startPoint.y, width, height);
  }
  
  // No return value needed as this is a drawing utility function
}

/**
 * Draw a rectangle selection
 */
function drawRectangle(
  ctx: CanvasRenderingContext2D, 
  x: number, 
  y: number, 
  width: number, 
  height: number
): void {
  const style = CANVAS_STYLE.DRAWING.RECTANGLE;
  
  ctx.strokeStyle = style.STROKE;
  ctx.lineWidth = style.LINE_WIDTH;
  ctx.strokeRect(x, y, width, height);
}

/**
 * Draw an object selection (white outline)
 */
function drawObjectSelection(
  ctx: CanvasRenderingContext2D, 
  x: number, 
  y: number, 
  width: number, 
  height: number
): void {
  const style = CANVAS_STYLE.DRAWING.OBJECT;
  
  ctx.strokeStyle = style.STROKE;
  ctx.lineWidth = style.LINE_WIDTH;
  ctx.strokeRect(x, y, width, height);
}

/**
 * Draw a circle selection
 */
function drawCircle(
  ctx: CanvasRenderingContext2D, 
  x: number, 
  y: number, 
  width: number, 
  height: number
): void {
  const style = CANVAS_STYLE.DRAWING.CIRCLE;
  
  // Calculate center and radius
  const centerX = x + width / 2;
  const centerY = y + height / 2;
  const radius = Math.max(Math.abs(width), Math.abs(height)) / 2;
  
  ctx.strokeStyle = style.STROKE;
  ctx.lineWidth = style.LINE_WIDTH;
  
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius, 0, 2 * Math.PI);
  ctx.stroke();
}

export default renderDrawing;
