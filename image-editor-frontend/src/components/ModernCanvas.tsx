'use client';

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { MediaFile, SelectionArea, MaskData } from '@/types/media';
import { 
  Point, 
  DragData, 
  ResizeData, 
  ResizeHandle, 
  ButtonPosition, 
  SelectionType,
  Size
} from '@/types/selection';
import { segmentObject, fetchAndApplyMaskForSelection } from '@/utils/samUtils';
import { calculateResizeHandles } from '@/utils/canvasUtils';
import { 
  calculateLetterboxDimensions, 
  isNormalizedSelection 
} from '@/utils/canvasTypes';

// Constant for delete button appearance
const DELETE_BUTTON_RADIUS = 12;
const DELETE_BUTTON_CORNER_OFFSET = 6;

// Import canvas utility functions
import { renderControls } from './canvas/CanvasControls';
import { renderDrawing } from './canvas/CanvasDrawingHandler';
import { renderMedia } from './canvas/CanvasMediaRenderer';
import { renderSelections } from './canvas/CanvasSelections';
import { useCanvasInteractions } from './canvas/CanvasInteractionHandler';
import { removeDomMaskImagesByPrefix } from '@/utils/maskUtils';


interface ModernCanvasProps {
  mediaFile: MediaFile;
  activeTool: string;
  selections: SelectionArea[];
  activeSelection: SelectionArea | null;
  onSelectionCreated: (selection: SelectionArea) => void;
  onSelectionClick: (selection: SelectionArea | null) => void;
  onSelectionDelete?: (selection: SelectionArea) => void;
  onSelectionResized?: (selection: SelectionArea) => void;
  onMaskDataFetched?: (selectionId: string, maskData: MaskData, selectionData: any | undefined, binaryMaskPath?: string, mediaId?: string) => void;
  onRegenerateMaskRequest?: (selection: SelectionArea) => void;
  onResizeStart?: (selection: SelectionArea) => void;
  disabled?: boolean;
  isOverlay?: boolean; // Added for overlay
  style?: React.CSSProperties; // Added for custom styling (e.g., positioning)
  workflowId?: string;
  stepId?: string;
  abortSignal?: AbortSignal;
  showOverlays?: boolean; // When false, hide masks/selection overlays and disable interactions
  onSelectionProcessingChange?: (isProcessing: boolean, mediaId?: string) => void;

}

/**
 * Modern Canvas component - refactored from SimpleCanvas for better modularity
 * Preserves all existing functionality while using a more maintainable structure
 */
function ModernCanvas({
  mediaFile,
  activeTool,
  selections,
  activeSelection,
  onSelectionCreated,
  onSelectionClick,
  onSelectionDelete,
  onSelectionResized,
  onMaskDataFetched,
  onRegenerateMaskRequest,
  onResizeStart,
  disabled = false,
  isOverlay = false, // Destructure isOverlay prop with default
  style, // Destructure style prop
  workflowId,
  stepId,
  abortSignal,
  showOverlays = true,
  onSelectionProcessingChange,
}: ModernCanvasProps) {
  // Canvas and media references
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  // Track mount state to avoid async redraws after unmount
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  
  // Drawing state
  const [startPoint, setStartPoint] = useState<Point>({ x: 0, y: 0 });
  const [endPoint, setEndPoint] = useState<Point>({ x: 0, y: 0 });
  const [isDrawing, setIsDrawing] = useState(false);
  
  // Media state
  const [imageSize, setImageSize] = useState<Size>({ width: 0, height: 0 });
  const [canvasSize, setCanvasSize] = useState<Size>({ width: 0, height: 0 });
  const mediaVersionKey = useMemo(() => {
    try {
      let raw = String(mediaFile?.serverFilePath || mediaFile?.url || mediaFile?.file_path || '').trim();
      if (!raw) return '';
      try {
        if (raw.startsWith('static://')) raw = `/static/${raw.slice('static://'.length)}`;
        else if (raw.startsWith('static/')) raw = `/static/${raw.slice('static/'.length)}`;
        else if (raw.startsWith('http://') || raw.startsWith('https://')) {
          const u = new URL(raw);
          if (u.pathname.startsWith('/static/')) raw = u.pathname;
        }
      } catch {
      }
      return raw.split('?', 1)[0].split('#', 1)[0];
    } catch {
      return '';
    }
  }, [mediaFile?.serverFilePath, mediaFile?.url, mediaFile?.file_path]);
  
  // Selection interaction state
  const [buttonPositions, setButtonPositions] = useState<Record<string, ButtonPosition>>({});
  const [resizeHandles, setResizeHandles] = useState<Record<string, ResizeHandle[]>>({});
  const [isResizing, setIsResizing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  
  // Drag and resize data
  const [dragData, setDragData] = useState<DragData>({
    selection: null,
    startX: 0,
    startY: 0,
    startSelectionX: 0,
    startSelectionY: 0
  });
  
  const [resizeData, setResizeData] = useState<ResizeData>({
    selection: null,
    handle: null,
    startX: 0,
    startY: 0,
    originalSelection: null
  });
  
  // Selection point cycling
  const [currentPointIndex, setCurrentPointIndex] = useState(0);
  

  const [selectionsAtPoint, setSelectionsAtPoint] = useState<SelectionArea[]>([]);
  const [selectionCycleIndex, setSelectionCycleIndex] = useState<number>(0);
  
  // Always work with images in the image-only frontend
  const isVideo = false;

  // Only use selections that belong to the current media file
  const filteredSelections = useMemo(() => {
    if (!mediaFile?.id) return selections;
    return selections.filter(sel => sel.mediaId === mediaFile.id);
  }, [selections, mediaFile?.id]);

  // Ignore any active selection that belongs to a different media
  const effectiveActiveSelection =
    activeSelection && activeSelection.mediaId === mediaFile?.id
      ? activeSelection
      : null;

  // Track previous media ID to detect image switches
  const prevMediaIdRef = useRef<string | null>(null);
  
  // Initialize the canvas when component mounts
  useEffect(() => {
    const currentMediaId = mediaFile?.id || null;
    const previousMediaId = prevMediaIdRef.current;
    
    // If switching to a different image, clear ALL mask images first
    // This ensures no stale masks from the previous image persist
    if (previousMediaId && previousMediaId !== currentMediaId) {
      console.log(`[ModernCanvas] Media changed from ${previousMediaId} to ${currentMediaId}, clearing all mask images`);
      // Clear masks for the old media
      removeDomMaskImagesByPrefix(`${previousMediaId}:`);
      // Also clear any masks that might belong to the new media (stale from previous sessions)
      if (currentMediaId) {
        removeDomMaskImagesByPrefix(`${currentMediaId}:`);
      }
    }
    
    // Update the ref to track current media
    prevMediaIdRef.current = currentMediaId;
    
    // Add a small delay to ensure the editor animation completes
    // before initializing the canvas, preventing stretched images
    const initTimer = setTimeout(() => {
      initCanvas();
    }, 500); // 500ms should be enough for most animations to complete
    
    // Add resize event listener
    window.addEventListener('resize', handleResize);
    
    return () => {
      clearTimeout(initTimer);
      window.removeEventListener('resize', handleResize);
      // Clean up any mask images
      if (mediaFile?.id) {
        removeDomMaskImagesByPrefix(`${mediaFile.id}:`);
      } else {
        document.querySelectorAll('img[data-mask-id]').forEach(el => el.remove());
      }
    };
  }, [mediaFile, isOverlay]);
  
  // Observe parent size to keep canvas in sync with layout changes (no reliance on window resize)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const parent = canvas.parentElement;
    if (!parent) return;

    let rafId: number | null = null;
    const ro = new ResizeObserver(() => {
      updateCanvasSize();
      if (imageSize.width > 0 && imageSize.height > 0) {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          drawCanvas();
        });
      }
    });
    ro.observe(parent);

    // Initial sync in case parent already has size
    updateCanvasSize();
    if (imageSize.width > 0 && imageSize.height > 0) {
      drawCanvas();
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [imageSize.width, imageSize.height]);

  // Redraw the canvas whenever image size changes
  useEffect(() => {
    if (imageSize.width > 0 && imageSize.height > 0 && canvasRef.current) {
      drawCanvas();
    }
  }, [imageSize]);
  
  // Handle browser window resizing
  const handleResize = useCallback(() => {
    // Add a small delay when resizing too, to ensure dimensions are stable
    setTimeout(() => {
      updateCanvasSize();
      if (imageSize.width > 0 && imageSize.height > 0) {
        drawCanvas();
      }
    }, 100);
  }, [imageSize.width, imageSize.height]);

  // Initialize the canvas
  const initCanvas = () => {
    // Ensure we don't carry over any stale mask images from previous mounts
    if (mediaFile?.id) {
      removeDomMaskImagesByPrefix(`${mediaFile.id}:`);
    } else {
      document.querySelectorAll('img[data-mask-id]').forEach(el => el.remove());
    }
    updateCanvasSize();

    if (isOverlay) {
      // For overlay canvases (e.g., video annotation) we don't load media again,
      // but we still need correct image dimensions so that letter-boxing math works.
      console.log('[ModernCanvas] Initializing overlay canvas. Media file:', mediaFile);
      const metaWidth  =
        mediaFile.metadata?.width;
      const metaHeight =
        mediaFile.metadata?.height;
      
      console.log(`[ModernCanvas] Overlay metadata: width=${metaWidth}, height=${metaHeight}`);

      if (metaWidth && metaHeight) {
        setImageSize({ width: metaWidth, height: metaHeight });
        console.log(`[ModernCanvas] Set imageSize from metadata:`, { width: metaWidth, height: metaHeight });
      } else {
        // Fallback to using the canvas size so selections at least stay visible.
        const canvas = canvasRef.current;
        if (canvas) {
          setImageSize({ width: canvas.width, height: canvas.height });
          console.log(`[ModernCanvas] Set imageSize from canvas fallback:`, { width: canvas.width, height: canvas.height });
        } else {
          console.log('[ModernCanvas] No canvas ref available for fallback');
        }
      }
    } else if (mediaFile) {
      loadMedia();
    }
  };

  // Update canvas size based on container
  const updateCanvasSize = () => {
    if (!mountedRef.current) {
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    
    const parent = canvas.parentElement;
    if (!parent) {
      return;
    }
    
    // Get the parent container dimensions
    const width = parent.clientWidth;
    const height = parent.clientHeight;
    
    // Update the canvas size
    canvas.width = width;
    canvas.height = height;
    
    setCanvasSize({ width, height });
  };

  // Prevent context menu for better user experience
  const preventContextMenu = (e: MouseEvent) => {
    if (e.button === 2) { // Right-click
      e.preventDefault();
      return false;
    }
    return true;
  };
  
  // Load the appropriate media type
  const loadMedia = () => {
    // Always load images in the image-only frontend
    const mimeOrType = (mediaFile?.mime_type || (mediaFile as any)?.type || mediaFile?.file_type || '').toLowerCase();
    const isImage = mimeOrType.startsWith('image');
    if (!isImage) {
      return;
    }

    loadImage();
  };
  
  // Load an image into the canvas
  const loadImage = () => {
    const imgEl = imgRef.current;
    if (!imgEl) {
      console.warn('Image element not available');
      return;
    }
    
    // Create and load the image
    if (!mediaFile.url) {
      console.warn('No media URL provided');
      return;
    }
    
    // Set handlers before setting src to avoid missing events
    imgEl.onload = () => {
      // Update image dimensions
      const width = imgEl.naturalWidth;
      const height = imgEl.naturalHeight;
      setImageSize({ width, height });
      // Ensure canvas dimensions are in sync after image load
      updateCanvasSize();
      // Drawing will be triggered by the [imageSize] effect
    };
    imgEl.onerror = (err) => {
      console.warn('Error loading image:', err);
    };
    imgEl.src = mediaFile.url;
  };
  
  // Drawing flag to prevent reentrant calls
  const isDrawingRef = useRef(false);
  
  // Track if we're currently in the middle of a mask-triggered redraw
  const maskRedrawInProgress = useRef(false);
  
  // Draw the canvas with all elements
  const drawCanvas = () => {
    if (!mountedRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    
    if (!ctx || !canvas) {
      console.warn('Cannot draw canvas: missing canvas or context');
      return;
    }
    
    // Clear the canvas
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    
    // Calculate letterboxing dimensions for all components to use
    const { drawWidth, drawHeight, offsetX, offsetY } = calculateLetterboxDimensions(
      imageSize.width,
      imageSize.height,
      canvas.width,
      canvas.height
    );
    
    // 1. Render media (image or video) only if not an overlay canvas
    if (!isOverlay) {
      renderMedia({
        ctx,
        imageElement: imgRef.current,
        isVideo, // isVideo boolean correctly indicates if it's a video
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        imageWidth: imageSize.width, // Renamed from mediaWidth
        imageHeight: imageSize.height, // Renamed from mediaHeight
      });
    }
    

    
    // 3. Draw selection/mask overlays only if enabled
    if (showOverlays) {
      renderSelections({
        ctx,
        selections: filteredSelections,
        activeSelection: effectiveActiveSelection,
        imageWidth: imageSize.width,
        imageHeight: imageSize.height,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        onMaskLoad: () => {
          // Prevent re-entrant calls that could cause infinite loops
          if (maskRedrawInProgress.current) {
            console.log('Mask load redraw already in progress, skipping');
            return;
          }
          
          // Use setTimeout to safely handle the redraw
          maskRedrawInProgress.current = true;
          setTimeout(() => {
            // Reset the flag and trigger a redraw
            maskRedrawInProgress.current = false;
            if (!mountedRef.current) return;
            if (!canvasRef.current) return;
            console.log('Redrawing canvas after mask load');
            drawCanvas();
          }, 0);
        }
      });
      
      // 4. Draw controls for the active selection
      renderControls({
        ctx,
        selections: filteredSelections,
        activeSelection: effectiveActiveSelection,
        buttonPositions,
        resizeHandles,
        activeTool, // Pass activeTool here
      });
      
      // 5. Draw current drawing state
      renderDrawing({
        ctx,
        isDrawing,
        startPoint,
        endPoint,
        activeTool: activeTool as SelectionType,
        imageWidth: imageSize.width,
        imageHeight: imageSize.height,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height
      });
    }
  };
  
  // This effect updates button/handle positions and redraws the canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !imageSize.width || !imageSize.height) {
      return; // Not ready
    }

    const newButtonPositions: Record<string, ButtonPosition> = {};
    const newResizeHandles: Record<string, ResizeHandle[]> = {};

    if (effectiveActiveSelection && effectiveActiveSelection.id) {
      const { drawWidth, drawHeight, offsetX, offsetY } = calculateLetterboxDimensions(
        imageSize.width,
        imageSize.height,
        canvas.width,
        canvas.height
      );
      
      const isNormalized = isNormalizedSelection(effectiveActiveSelection);
      let canvasX, canvasY, canvasWidth, canvasHeight;
      
      if (isNormalized) {
        canvasX = offsetX + (effectiveActiveSelection.x / 1000) * drawWidth;
        canvasY = offsetY + (effectiveActiveSelection.y / 1000) * drawHeight;
        canvasWidth = (effectiveActiveSelection.width / 1000) * drawWidth;
        canvasHeight = (effectiveActiveSelection.height / 1000) * drawHeight;
      } else {
        canvasX = offsetX + (effectiveActiveSelection.x / imageSize.width) * drawWidth;
        canvasY = offsetY + (effectiveActiveSelection.y / imageSize.height) * drawHeight;
        canvasWidth = (effectiveActiveSelection.width / imageSize.width) * drawWidth;
        canvasHeight = (effectiveActiveSelection.height / imageSize.height) * drawHeight;
      }

      const buttonX = Math.min(
        canvas.width - DELETE_BUTTON_RADIUS - 2,
        canvasX + canvasWidth + DELETE_BUTTON_CORNER_OFFSET,
      );
      const buttonY = Math.max(
        DELETE_BUTTON_RADIUS + 2,
        canvasY - DELETE_BUTTON_CORNER_OFFSET,
      );
      
      newButtonPositions[effectiveActiveSelection.id] = {
        x: buttonX,
        y: buttonY,
        radius: DELETE_BUTTON_RADIUS
      };
      
      console.log('[ModernCanvas] Calculated delete button position for selection', effectiveActiveSelection.id, ':', {
        buttonPosition: newButtonPositions[effectiveActiveSelection.id],
        selectionCoords: { canvasX, canvasY, canvasWidth, canvasHeight },
        isNormalized,
        imageSize,
        canvasSize: { width: canvas.width, height: canvas.height }
      });
      
      newResizeHandles[effectiveActiveSelection.id] = calculateResizeHandles(
        canvasX,
        canvasY,
        canvasWidth,
        canvasHeight
      );
    }

    console.log('[ModernCanvas] Updating state with button positions:', newButtonPositions);
    setButtonPositions(newButtonPositions);
    setResizeHandles(newResizeHandles);

  }, [effectiveActiveSelection, filteredSelections, imageSize, canvasSize]);
  
  // Separate useEffect to redraw canvas when button positions or resize handles change
  useEffect(() => {
    console.log('[ModernCanvas] Button positions or resize handles changed, redrawing canvas');
    console.log('Current buttonPositions:', buttonPositions);
    drawCanvas();
  }, [buttonPositions, resizeHandles, drawCanvas]);
  
  // Create wrapper functions for state updates to handle the TypeScript null issues
  const handleDragDataUpdate = useCallback((data: DragData | null) => {
    if (data === null) {
      setDragData({} as DragData); // Empty object instead of null
    } else {
      setDragData(data);
    }
  }, []);

  const handleResizeDataUpdate = useCallback((data: ResizeData | null) => {
    if (data === null) {
      setResizeData({} as ResizeData); // Empty object instead of null
    } else {
      setResizeData(data);
    }
  }, []);

  // Ensure we always have a valid onSelectionResized handler
  const handleSelectionResized = useCallback((selection: SelectionArea) => {
    if (onSelectionResized) {
      onSelectionResized(selection);
    }
  }, [onSelectionResized]);
  
  // Use our custom canvas interactions hook
  const { 
    handleDrag: hookHandleDrag, 
    handleResize: hookHandleResize, 
    findResizeHandleAtPoint 
  } = useCanvasInteractions({
    canvasRef,
    imageWidth: imageSize.width,
    imageHeight: imageSize.height,
    selections: filteredSelections,
    activeSelection: effectiveActiveSelection,
    resizeHandles,
    isResizing,
    isDragging,
    dragData,
    resizeData,
    onSelectionClick,
    onSelectionResized: handleSelectionResized,
    setDragData: handleDragDataUpdate,
    setResizeData: handleResizeDataUpdate,
    activeTool,
    onRegenerateMaskRequest
  });

  const findSelectionAtPoint = (px: number, py: number): SelectionArea | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;

    const { drawWidth, drawHeight, offsetX, offsetY } = calculateLetterboxDimensions(
      imageSize.width,
      imageSize.height,
      canvas.width,
      canvas.height
    );

    const imgX = ((px - offsetX) / drawWidth) * imageSize.width;
    const imgY = ((py - offsetY) / drawHeight) * imageSize.height;

    for (let i = filteredSelections.length - 1; i >= 0; i--) {
      const selection = filteredSelections[i];
      const { x, y, width, height } = selection;

      if (imgX >= x && imgX <= x + width && imgY >= y && imgY <= y + height) {
        return selection;
      }
    }
    return null;
  };

  const findDeleteButtonAtPoint = (x: number, y: number): SelectionArea | null => {
    if (activeSelection?.id && buttonPositions[activeSelection.id]) {
      const button = buttonPositions[activeSelection.id];
      const dx = x - button.x;
      const dy = y - button.y;
      if (dx * dx + dy * dy <= DELETE_BUTTON_RADIUS * DELETE_BUTTON_RADIUS) {
        return activeSelection;
      }
    }
    return null;
  };

  // Handle mouse down - start drawing, resizing, or dragging
  const handleMouseDown = async (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (disabled || !showOverlays) return;
    
    const canvas = canvasRef.current;
    if (!canvas) return;
    
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    
    // Helper to check if a selection has a mask
    const selectionHasMask = (sel: SelectionArea): boolean => {
      return !!(sel.mask_data || sel.mask_path || sel.outlined_mask_path || sel.binary_mask_path);
    };
    
    // Check for resize handles first
    const resizeHandle = findResizeHandleAtPoint(x, y);
    if (resizeHandle && activeTool === 'select') {
      // Can only resize with select tool and only selections WITHOUT masks
      if (!selectionHasMask(resizeHandle.selection)) {
        console.log(`[SelectTool] Starting resize of ${resizeHandle.selection.id}`);
        
        // Notify parent component that resize is starting
        if (onResizeStart) {
          onResizeStart(resizeHandle.selection);
        }
        
        setIsResizing(true);
        setResizeData({
          selection: resizeHandle.selection,
          handle: resizeHandle.handle,
          startX: x,
          startY: y,
          originalSelection: { ...resizeHandle.selection }
        });
        return;
      }
    }
    
    // ALWAYS check for delete button, regardless of active tool
    const deleteButtonClickedSelection = findDeleteButtonAtPoint(x,y);
    if (deleteButtonClickedSelection && onSelectionDelete) {
      console.log(`[Canvas] Deleting selection ${deleteButtonClickedSelection.id}`);
      onSelectionDelete(deleteButtonClickedSelection);
      return;
    }
    
    // Check if clicking on an existing selection
    const clickedSelection = findSelectionAtPoint(x, y);
    if (clickedSelection) {
      // Always make the clicked selection active
      onSelectionClick(clickedSelection);
      
      if (activeTool === 'select') {
        // SELECT TOOL: Allow drag only for selections WITHOUT masks
        if (!selectionHasMask(clickedSelection)) {
          console.log(`[SelectTool] Starting drag of selection ${clickedSelection.id}`);
          setIsDragging(true);
          setDragData({
            selection: clickedSelection,
            startX: x,
            startY: y,
            startSelectionX: clickedSelection.x,
            startSelectionY: clickedSelection.y
          });
        }
      } 
      else if (activeTool === 'object') {
        // OBJECT TOOL: Get mask only for selections that don't already have a mask
        const selectionHasMask = !!(clickedSelection.mask_data || clickedSelection.mask_path || 
                               clickedSelection.outlined_mask_path || clickedSelection.binary_mask_path);
        
        if (!selectionHasMask && onMaskDataFetched) {
          console.log(`[ObjectTool] Selection ${clickedSelection.id} has no mask, fetching mask`);
          onSelectionProcessingChange?.(true, mediaFile.id);
          void fetchAndApplyMaskForSelection(
            mediaFile,
            clickedSelection,
            (selectionId, maskData, selectionData, binaryMaskPath) => {
              onMaskDataFetched(selectionId, maskData, selectionData, binaryMaskPath, mediaFile.id);
            },
            workflowId,
            stepId,
            abortSignal,
          )
            .finally(() => onSelectionProcessingChange?.(false, mediaFile.id));
        } else if (selectionHasMask) {
          console.log(`[ObjectTool] Selection ${clickedSelection.id} already has a mask, ignoring click`);
          // Selection already has a mask, do nothing
        } else {
          console.warn('[ObjectTool] onMaskDataFetched is not available.');
        }
      }
      // For RECTANGLE tool, just select the box but don't do anything else
      return;
    }
    
    // If we reach here, we're clicking on empty space
    if (activeTool === 'select') {
      // Clear active selection with select tool
      onSelectionClick(null);
    } else {
      // Start drawing a new selection with rectangle or object tool
      setIsDrawing(true);
      setStartPoint({ x, y });
      setEndPoint({ x, y });
    }
  };

  // Handle mouse move - update drawing, dragging, or resizing
  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (disabled || !showOverlays) return;
    
    const canvas = canvasRef.current;
    if (!canvas) return;
    
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    
    // Handle resizing using our custom hook
    if (isResizing && resizeData.selection && resizeData.handle) {
      hookHandleResize(x, y);
      
      // Update UI
      drawCanvas();
      return;
    }
    
    // Handle dragging using our custom hook
    if (isDragging && dragData.selection) {
      hookHandleDrag(x, y);
      
      // Redraw the canvas
      drawCanvas();
      return;
    }
    
    // Update cursor based on what's underneath
    updateCursor(x, y);
    
    // Handle drawing if needed
    if (isDrawing) {
      setEndPoint({ x, y });
      
      // Redraw the canvas to clear previous drawing state
      drawCanvas();
    }
  };
  
  // Update cursor based on what's under it
  const updateCursor = (x: number, y: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    
    // Helper to check if a selection has a mask
    const selectionHasMask = (sel: SelectionArea): boolean => {
      return !!(sel.mask_data || sel.mask_path || sel.outlined_mask_path || sel.binary_mask_path);
    };

    // ALWAYS check for delete button first (highest priority)
    if (activeSelection && activeSelection.id && buttonPositions[activeSelection.id]) {
      const button = buttonPositions[activeSelection.id];
      const dx = x - button.x;
      const dy = y - button.y;
      if (dx * dx + dy * dy <= DELETE_BUTTON_RADIUS * DELETE_BUTTON_RADIUS) {
        canvas.style.cursor = 'pointer';
        return;
      }
    }

    // Check for resize handles if select tool is active and a selection is active
    if (activeTool === 'select' && activeSelection && activeSelection.id && resizeHandles[activeSelection.id]) {
      const handle = findResizeHandleAtPoint(x, y);
      if (handle && !selectionHasMask(handle.selection)) {
        // Only show resize cursor if selection has no mask
        switch (handle.handle.position) {
          case 'topLeft':
          case 'bottomRight':
            canvas.style.cursor = 'nwse-resize';
            break;
          case 'topRight':
          case 'bottomLeft':
            canvas.style.cursor = 'nesw-resize';
            break;
          case 'top':
          case 'bottom':
            canvas.style.cursor = 'ns-resize';
            break;
          case 'left':
          case 'right':
            canvas.style.cursor = 'ew-resize';
            break;
          default:
            canvas.style.cursor = 'default';
        }
        return;
      }
    }

    // Check for selections under the cursor
    const selectionAtPoint = findSelectionAtPoint(x, y);
    if (selectionAtPoint) {
      if (activeTool === 'select') {
        // SELECT TOOL: show 'move' cursor only for selections without masks
        canvas.style.cursor = selectionHasMask(selectionAtPoint) ? 'pointer' : 'move';
      } 
      else if (activeTool === 'object') {
        // OBJECT TOOL: show 'pointer' when hovering any selection (can add mask)
        canvas.style.cursor = 'pointer';
      }
      else {
        // RECTANGLE TOOL: just show 'pointer' when hovering a selection
        canvas.style.cursor = 'pointer';
      }
      return;
    }

    // Default cursor if not over anything special
    canvas.style.cursor = activeTool === 'select' ? 'default' : 'crosshair';
  };

  // Handle mouse up - end drawing, dragging, or resizing
  const handleMouseUp = async (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (disabled || !showOverlays) return;
    
    const canvas = canvasRef.current;
    if (!canvas) return;

    // Handle finishing a resize operation
    if (isResizing) {
      if (onSelectionResized && resizeData.selection) {
        onSelectionResized(resizeData.selection);
      }
      
      // Reset resizing state
      setIsResizing(false);
      setResizeData({
        selection: null,
        handle: null,
        startX: 0,
        startY: 0,
        originalSelection: null
      });
      return;
    }
    
    // Handle finishing a drag operation (only with select tool for selections without masks)
    if (isDragging && dragData.selection) {
      console.log(`[SelectTool] Finished dragging selection ${dragData.selection.id}`);
      // Notify parent component of the final position
      if (onSelectionResized) {
        onSelectionResized(dragData.selection);
      }
      
      // Reset dragging state
      setIsDragging(false);
      setDragData({
        selection: null,
        startX: 0,
        startY: 0,
        startSelectionX: 0,
        startSelectionY: 0
      });
      return;
    }
    
    // Handle finishing drawing a selection with rectangle or object tool
    if (isDrawing) {
      setIsDrawing(false);
      
      // Don't create zero-width or zero-height selections
      if (endPoint.x === startPoint.x || endPoint.y === startPoint.y) {
        return;
      }

      // Calculate the top-left corner of the selection
      const left = Math.min(startPoint.x, endPoint.x);
      const top = Math.min(startPoint.y, endPoint.y);
      
      // Calculate width and height
      const width = Math.abs(endPoint.x - startPoint.x);
      const height = Math.abs(endPoint.y - startPoint.y);
      
      // Calculate letterboxing dimensions
      if (!canvasRef.current) return;
      const { drawWidth, drawHeight, offsetX, offsetY } = calculateLetterboxDimensions(
        imageSize.width,
        imageSize.height,
        canvasRef.current.width,
        canvasRef.current.height
      );
      
      // Adjust canvas coordinates to account for letterboxing
      const adjustedX = left - offsetX;
      const adjustedY = top - offsetY;
      
      // Convert adjusted canvas coordinates to image coordinates
      const imgX = Math.round((adjustedX / drawWidth) * imageSize.width);
      const imgY = Math.round((adjustedY / drawHeight) * imageSize.height);
      const imgWidth = Math.round((width / drawWidth) * imageSize.width);
      const imgHeight = Math.round((height / drawHeight) * imageSize.height);
      
      // Create the selection with correct coordinates
      if (activeTool === 'object') {
        // Create a bounding box for segmentation [x1, y1, x2, y2]
        const box = [
          imgX, 
          imgY, 
          imgX + imgWidth, 
          imgY + imgHeight
        ];
        
        console.log(`[ObjectTool] Creating new object selection with immediate mask`);

        // No video frame capture needed for images
        
        // Use segmentation utility to handle object detection
        onSelectionProcessingChange?.(true, mediaFile.id);
        try {
          await segmentObject(
            mediaFile,
            box,
            (_tempSelection) => {
            }, 
            (finalSelection) => {
              onSelectionCreated({
                ...finalSelection,
                mediaVersionKey: mediaVersionKey || undefined,
              });
            },
            { x: imgX, y: imgY },
            imgWidth,
            imgHeight,
            onSelectionClick,
            workflowId,
            stepId,
            abortSignal
          );
        } finally {
          onSelectionProcessingChange?.(false, mediaFile.id);
        }
      } else if (activeTool === 'rectangle') {
        // Create a basic rectangle selection without a mask
        console.log(`[RectangleTool] Creating new rectangle selection`);
        if (!mediaFile || !mediaFile.id) {
          console.error("[ModernCanvas] Cannot create rectangle selection: mediaFile or mediaFile.id is missing.");
          return; 
        }
        
        // No video frame capture needed for images
        const selection: SelectionArea = {
          id: Date.now().toString(),
          mediaId: mediaFile.id,
          x: imgX,
          y: imgY,
          width: imgWidth,
          height: imgHeight,
          type: 'rectangle',
          mediaVersionKey: mediaVersionKey || undefined,
        };
        
        onSelectionCreated(selection);
      }
      // For 'select' tool, we don't create new selections, we only manipulate existing ones
    }
  };
  
  return (
    <div style={style} className={`relative w-full h-full min-h-[500px] flex items-center justify-center ${isOverlay ? '' : 'bg-gray-900'}`}>
      <canvas
        ref={canvasRef}
        className={`absolute top-0 left-0 w-full h-full ${isOverlay ? 'bg-transparent' : ''}`}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onContextMenu={(e) => e.preventDefault()}
      />
      <img
        ref={imgRef}
        className="hidden object-contain max-w-full max-h-full"
        alt="Source"
      />
    </div>
  );
}

export default ModernCanvas;
