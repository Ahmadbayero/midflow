'use client';

import React, { useCallback } from 'react';
import { SelectionArea } from '@/types/media';
import { Point, DragData, ResizeData, ResizeHandle } from '@/types/selection';
import { 
  calculateLetterboxDimensions, 
  isNormalizedSelection 
} from '@/utils/canvasTypes';
import { 
  getResizeHandleAtPoint, 
  isPointInRect, 
  resizeSelection 
} from '@/utils/canvasUtils';

interface CanvasInteractionsOptions {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  imageWidth: number;
  imageHeight: number;
  selections: SelectionArea[];
  activeSelection: SelectionArea | null;
  resizeHandles: Record<string, ResizeHandle[]>;
  isResizing: boolean;
  isDragging: boolean;
  dragData: DragData | null;
  resizeData: ResizeData | null;
  onSelectionClick: (selection: SelectionArea | null) => void;
  onSelectionResized: (selection: SelectionArea) => void;
  setDragData: (data: DragData | null) => void;
  setResizeData: (data: ResizeData | null) => void;
  activeTool: string;
  onRegenerateMaskRequest?: (selection: SelectionArea) => void;
}

/**
 * Hook for handling canvas interaction logic like dragging and resizing selections
 */
export const useCanvasInteractions = (options: CanvasInteractionsOptions): {
  handleDrag: (x: number, y: number) => void;
  handleResize: (x: number, y: number) => void;
  findResizeHandleAtPoint: (x: number, y: number) => { selection: SelectionArea; handle: ResizeHandle } | null;
} => {
  const {
    canvasRef,
    imageWidth,
    imageHeight,
    selections,
    activeSelection,
    resizeHandles,
    isResizing,
    isDragging,
    dragData,
    resizeData,
    onSelectionClick,
    onSelectionResized,
    setDragData,
    setResizeData,
    activeTool,
    onRegenerateMaskRequest
  } = options;
  /**
   * Handle when user is dragging a selection
   */
  const handleDrag = (x: number, y: number) => {
    if (!isDragging || !dragData || !dragData.selection) return;
    
    const { selection, startX, startY, startSelectionX, startSelectionY } = dragData;
    
    // Calculate the delta movement in canvas coordinates
    const deltaX = x - startX;
    const deltaY = y - startY;
    
    const canvas = canvasRef.current;
    if (!canvas) return;
    
    // Calculate letterboxing dimensions
    const { drawWidth, drawHeight } = calculateLetterboxDimensions(
      imageWidth,
      imageHeight,
      canvas.width,
      canvas.height
    );
    
    // Convert canvas delta to image delta
    const imgDeltaX = Math.round((deltaX / drawWidth) * imageWidth);
    const imgDeltaY = Math.round((deltaY / drawHeight) * imageHeight);
    
    // Create the updated selection with new position
    const updatedSelection = {
      ...selection,
      x: startSelectionX + imgDeltaX,
      y: startSelectionY + imgDeltaY
    };
    
    // For box-type selections, update in parent component
    if (selection.type === 'box') {
      onSelectionResized(updatedSelection);
    }
    
    // Update the drag data
    setDragData({
      ...dragData,
      selection: updatedSelection
    });
    
    // Update the active selection reference
    if (activeSelection && activeSelection.id === selection.id) {
      onSelectionClick(updatedSelection);
    }
  };
  
  /**
   * Handle when user is resizing a selection
   */
  const handleResize = (x: number, y: number) => {
    if (!isResizing || !resizeData || !resizeData.selection || !resizeData.handle || !resizeData.originalSelection) return;
    
    const canvas = canvasRef.current;
    if (!canvas) return;
    
    const { selection, handle, startX, startY, originalSelection } = resizeData;
    
    const deltaX = x - startX;
    const deltaY = y - startY;
    
    // Perform the resize operation based on the handle being dragged
    const newSize = resizeSelection(
      originalSelection,
      handle.position,
      deltaX,
      deltaY
    );
    
    // Update the selection with the new dimensions
    const updatedSelection = {
      ...selection,
      x: newSize.x,
      y: newSize.y,
      width: newSize.width,
      height: newSize.height
    };
    
    // For 'box' type selections, notify parent component immediately
    if (selection.type === 'box' && onSelectionResized) {
      onSelectionResized(updatedSelection);
    }
    
    setResizeData({
      ...resizeData,
      selection: updatedSelection
    });
    
    // Update the active selection reference
    if (activeSelection && activeSelection.id === selection.id) {
      onSelectionClick(updatedSelection);
    }
  };
  
  // findSelectionAtPoint has been moved to ModernCanvas.tsx to resolve scoping issues
  
  /**
   * Find a resize handle at the specified point
   */
  const findResizeHandleAtPoint = (x: number, y: number): { selection: SelectionArea, handle: ResizeHandle } | null => {
    if (!activeSelection || !activeSelection.id) return null;
    
    const handles = resizeHandles[activeSelection.id];
    if (!handles) return null;
    
    // Check if point is on any resize handle
    const handle = getResizeHandleAtPoint(x, y, handles);
    if (handle) {
      return { selection: activeSelection, handle };
    }
    
    return null;
  };
  
  // Memoize the handlers to maintain referential equality
  const memoizedHandleDrag = useCallback(handleDrag, [
    isDragging, dragData, canvasRef, imageWidth, imageHeight, onSelectionClick, onSelectionResized, setDragData
  ]);

  const memoizedHandleResize = useCallback(handleResize, [
    isResizing, resizeData, onSelectionClick, onSelectionResized, setResizeData
  ]);



  const memoizedFindResizeHandleAtPoint = useCallback(findResizeHandleAtPoint, [
    activeSelection, resizeHandles
  ]);

  return {
    handleDrag: memoizedHandleDrag,
    handleResize: memoizedHandleResize,
    findResizeHandleAtPoint: memoizedFindResizeHandleAtPoint
  };
};
