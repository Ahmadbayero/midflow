'use client';

import React from 'react';
import ModernCanvas from './ModernCanvas';
import { MediaFile, SelectionArea } from '@/types/media';

interface ImageEditorProps {
  mediaFile: MediaFile;
  activeTool: string;
  selections: SelectionArea[];
  activeSelection: SelectionArea | null;
  onSelectionCreated: (selection: any) => void;
  onSelectionClick: (selection: SelectionArea | null) => void;
  onSelectionDelete: (selection: SelectionArea) => void;
  onSelectionResized: (selection: SelectionArea) => void;
  onResizeStart: (selection: SelectionArea) => void;
  onMaskDataFetched: (selectionId: string, maskData: any, selectionData?: Partial<SelectionArea>, binaryMaskPath?: string, mediaId?: string) => void;
  onRegenerateMaskRequest: (selection: SelectionArea) => void;
  workflowId?: string;
  stepId?: string;
  abortSignal?: AbortSignal;
  showOverlays?: boolean; // When false, hide masks/selection overlays (preview-only)
  onSelectionProcessingChange?: (isProcessing: boolean, mediaId?: string) => void;
}

const ImageEditor: React.FC<ImageEditorProps> = (props) => {
  return (
    <div className="w-full h-full flex justify-center items-center">
      <ModernCanvas
        key={`image-${props.mediaFile.id}`}
        mediaFile={props.mediaFile}
        showOverlays={props.showOverlays}
        activeTool={props.activeTool}
        selections={props.selections}
        activeSelection={props.activeSelection}
        onSelectionCreated={props.onSelectionCreated}
        onSelectionClick={props.onSelectionClick}
        onSelectionDelete={props.onSelectionDelete}
        onSelectionResized={props.onSelectionResized}
        onResizeStart={props.onResizeStart}
        onMaskDataFetched={props.onMaskDataFetched}
        onRegenerateMaskRequest={props.onRegenerateMaskRequest}
        workflowId={props.workflowId}
        stepId={props.stepId}
        abortSignal={props.abortSignal}
        onSelectionProcessingChange={props.onSelectionProcessingChange}
        disabled={false}
      />
    </div>
  );
};

export default ImageEditor;
