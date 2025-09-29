// Canvas utility functions

/**
 * Converts canvas coordinates to image coordinates
 */
export const canvasToImageCoords = (
  canvasX: number, 
  canvasY: number, 
  canvasWidth: number, 
  canvasHeight: number, 
  imageWidth: number, 
  imageHeight: number
) => {
  // Convert from canvas space to image space
  const imgX = Math.round((canvasX / canvasWidth) * imageWidth);
  const imgY = Math.round((canvasY / canvasHeight) * imageHeight);
  
  return { x: imgX, y: imgY };
};

/**
 * Converts image coordinates to canvas coordinates
 */
export const imageToCanvasCoords = (
  imgX: number, 
  imgY: number, 
  canvasWidth: number, 
  canvasHeight: number, 
  imageWidth: number, 
  imageHeight: number
) => {
  // Convert from image space to canvas space
  const canvasX = Math.round((imgX / imageWidth) * canvasWidth);
  const canvasY = Math.round((imgY / imageHeight) * canvasHeight);
  
  return { x: canvasX, y: canvasY };
};

/**
 * Calculates if a point is inside a rectangle
 */
export const isPointInRect = (
  px: number, 
  py: number, 
  rx: number, 
  ry: number, 
  rw: number, 
  rh: number
) => {
  return px >= rx && px <= rx + rw && py >= ry && py <= ry + rh;
};

/**
 * Determines if the point is near a resize handle
 */
export const getResizeHandleAtPoint = (
  x: number, 
  y: number, 
  handles: Array<{x: number, y: number, cursor: string, position: string}>
) => {
  const handleRadius = 10;
  
  for (const handle of handles) {
    const dx = x - handle.x;
    const dy = y - handle.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    
    if (distance <= handleRadius) {
      return handle;
    }
  }
  
  return null;
};

/**
 * Calculates resize handles for a selection
 */
export const calculateResizeHandles = (
  x: number, 
  y: number, 
  width: number, 
  height: number, 
  canvasScale: number = 1
) => {
  const handleSize = 8 * canvasScale;
  
  return [
    { x: x - handleSize/2, y: y - handleSize/2, cursor: 'nwse-resize', position: 'top-left' },
    { x: x + width/2, y: y - handleSize/2, cursor: 'ns-resize', position: 'top-middle' },
    { x: x + width + handleSize/2, y: y - handleSize/2, cursor: 'nesw-resize', position: 'top-right' },
    { x: x + width + handleSize/2, y: y + height/2, cursor: 'ew-resize', position: 'middle-right' },
    { x: x + width + handleSize/2, y: y + height + handleSize/2, cursor: 'nwse-resize', position: 'bottom-right' },
    { x: x + width/2, y: y + height + handleSize/2, cursor: 'ns-resize', position: 'bottom-middle' },
    { x: x - handleSize/2, y: y + height + handleSize/2, cursor: 'nesw-resize', position: 'bottom-left' },
    { x: x - handleSize/2, y: y + height/2, cursor: 'ew-resize', position: 'middle-left' }
  ];
};

/**
 * Resizes a selection based on the handle being dragged
 */
export const resizeSelection = (
  selection: any, 
  handlePosition: string, 
  deltaX: number, 
  deltaY: number,
  minWidth: number = 10,
  minHeight: number = 10
) => {
  let { x, y, width, height } = selection;
  
  switch (handlePosition) {
    case 'top-left':
      width = Math.max(minWidth, width - deltaX);
      height = Math.max(minHeight, height - deltaY);
      x = selection.x + (selection.width - width);
      y = selection.y + (selection.height - height);
      break;
    case 'top-middle':
      height = Math.max(minHeight, height - deltaY);
      y = selection.y + (selection.height - height);
      break;
    case 'top-right':
      width = Math.max(minWidth, width + deltaX);
      height = Math.max(minHeight, height - deltaY);
      y = selection.y + (selection.height - height);
      break;
    case 'middle-right':
      width = Math.max(minWidth, width + deltaX);
      break;
    case 'bottom-right':
      width = Math.max(minWidth, width + deltaX);
      height = Math.max(minHeight, height + deltaY);
      break;
    case 'bottom-middle':
      height = Math.max(minHeight, height + deltaY);
      break;
    case 'bottom-left':
      width = Math.max(minWidth, width - deltaX);
      height = Math.max(minHeight, height + deltaY);
      x = selection.x + (selection.width - width);
      break;
    case 'middle-left':
      width = Math.max(minWidth, width - deltaX);
      x = selection.x + (selection.width - width);
      break;
  }
  
  return { x, y, width, height };
};
