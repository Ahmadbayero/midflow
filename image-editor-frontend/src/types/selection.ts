import { SelectionArea } from './media';

export type SelectionType = 'rectangle' | 'circle' | 'object' | 'box' | 'select';

export type ResizeHandle = {
  x: number;
  y: number;
  cursor: string;
  position: string;
};

export type ButtonPosition = {
  x: number;
  y: number;
  radius: number;
};

export type DragData = {
  selection: SelectionArea | null;
  startX: number;
  startY: number;
  startSelectionX: number;
  startSelectionY: number;
};

export type ResizeData = {
  selection: SelectionArea | null;
  handle: { position: string } | null;
  startX: number;
  startY: number;
  originalSelection: SelectionArea | null;
};

export type Point = {
  x: number;
  y: number;
};

export type Size = {
  width: number;
  height: number;
};
