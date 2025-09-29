'use client';

import { SelectionArea } from '@/types/media';
import { ButtonPosition, ResizeHandle } from '@/types/selection';
import { CANVAS_STYLE } from '@/utils/canvasTypes';

interface RenderControlsParams {
  ctx: CanvasRenderingContext2D;
  selections: SelectionArea[];
  activeSelection: SelectionArea | null;
  buttonPositions: Record<string, ButtonPosition>;
  resizeHandles: Record<string, ResizeHandle[]>;
  activeTool: string;
}

/**
 * Responsible for drawing selection controls (resize handles, delete buttons, etc.)
 * Extracted from SimpleCanvas for better code organization
 */
export function renderControls({
  ctx,
  selections,
  activeSelection,
  buttonPositions,
  resizeHandles,
  activeTool,
}: RenderControlsParams): void {
  // Debug: Log control rendering state
  console.log('[CanvasControls] Rendering controls:', {
    selectionsCount: selections.length,
    activeSelectionId: activeSelection?.id,
    buttonPositionsKeys: Object.keys(buttonPositions),
    activeTool
  });
  
  // Draw controls for all selections
  selections.forEach(selection => {
    const isActive = activeSelection?.id === selection.id;
    
    console.log(`[CanvasControls] Processing selection ${selection.id}:`, {
      isActive,
      hasButtonPosition: selection.id ? !!buttonPositions[selection.id] : false,
      buttonPosition: selection.id ? buttonPositions[selection.id] : null
    });
    
    // Skip drawing controls for inactive selections
    if (!isActive) return;
    
    // Draw delete button for active selection
    if (selection.id && buttonPositions[selection.id]) {
      console.log('[CanvasControls] Drawing delete button at:', buttonPositions[selection.id]);
      drawDeleteButton(ctx, buttonPositions[selection.id]);
    } else {
      console.log('[CanvasControls] NOT drawing delete button - missing ID or position');
    }
    
    // Determine if resize handles should be drawn
    const shouldDrawResizeHandles = 
      selection.id && 
      resizeHandles[selection.id] &&
      activeTool === 'select'; // Handles only appear if 'select' tool is active

    if (selection.id && shouldDrawResizeHandles) { 
      drawResizeHandles(ctx, resizeHandles[selection.id]);
    }
  });
  
  // No return value needed as this is a drawing utility function
}

/**
 * Draw a delete button for a selection
 */
function drawDeleteButton(ctx: CanvasRenderingContext2D, button: ButtonPosition): void {
  const style = CANVAS_STYLE.SELECTION.DELETE_BUTTON;
  
  // Draw button circle
  ctx.beginPath();
  ctx.arc(button.x, button.y, button.radius, 0, 2 * Math.PI);
  ctx.fillStyle = style.FILL;
  ctx.fill();
  
  // Draw X, scaled to the button's radius
  const xMarkOffset = button.radius * 0.5; // X mark extends to 50% of the radius
  ctx.beginPath();
  ctx.moveTo(button.x - xMarkOffset, button.y - xMarkOffset);
  ctx.lineTo(button.x + xMarkOffset, button.y + xMarkOffset);
  ctx.moveTo(button.x + xMarkOffset, button.y - xMarkOffset);
  ctx.lineTo(button.x - xMarkOffset, button.y + xMarkOffset);
  ctx.strokeStyle = style.STROKE;
  ctx.lineWidth = style.LINE_WIDTH;
  ctx.stroke();
}

/**
 * Draw resize handles for a selection
 */
function drawResizeHandles(ctx: CanvasRenderingContext2D, handles: ResizeHandle[]): void {
  const style = CANVAS_STYLE.SELECTION.RESIZE_HANDLE;
  
  for (const handle of handles) {
    ctx.beginPath();
    ctx.arc(handle.x, handle.y, style.RADIUS, 0, 2 * Math.PI);
    ctx.fillStyle = style.FILL;
    ctx.fill();
    ctx.strokeStyle = style.STROKE;
    ctx.lineWidth = style.LINE_WIDTH;
    ctx.stroke();
  }
}

export default renderControls;
