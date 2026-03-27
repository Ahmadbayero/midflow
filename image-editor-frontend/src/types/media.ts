import { Message } from '../stores/types';

export interface MediaFile {
  id?: string;
  filename: string;
  original_filename?: string;
  file_type: 'image' | 'video' | string; // General type (e.g., from server)
  mime_type?: string; // Specific MIME type e.g., "video/mp4", from client File object
  file_path: string; // URL path for client-side display
  serverFilePath?: string; // Absolute or backend-relative file system path
  metadata?: MediaMetadata;
  // Optional properties for backward compatibility with refactored code
  type?: 'image' | 'video';
  url?: string;
  dimensions?: { width: number; height: number };
}

export interface MediaMetadata {
  width: number;
  height: number;
  format?: string;
  mode?: string;
  fps?: number;
  frame_count?: number;
  duration?: number;
  file_size?: number;
}

export interface MaskData {
  width: number;
  height: number;
  encoding: string; // 'rle' for run-length encoding
  data: Array<{value: number, count: number}>; // RLE data
}

export interface SelectionArea {
  id?: string; // id can be optional initially, assigned by the store
  mediaId: string; // ID of the media this selection belongs to - should be required once set
  mediaVersionKey?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  type: string;
  label?: string;
  points?: Array<{x: number, y: number}>;
  btnPosition?: {
    x: number;
    y: number;
    radius: number;
  };
  // Image paths (legacy approach)
  mask_path?: string;
  outlined_mask_path?: string;
  binary_mask_path?: string;
  composite_mask?: string; // Data URL for the composite mask image
  // Binary mask data (new approach)
  mask_data?: MaskData;
  selection_data?: any; // Data returned from SAM segmentation API
  isNormalized?: boolean; // Coordinates are 0-1000 range if true
  maskStale?: boolean; // True if the mask needs to be regenerated
  // Video-specific properties
  videoTime?: number; // Current time in seconds when selection was made on video
  videoFrameImage?: string; // Base64/Data URL of the captured frame at time of selection
  videoSegmentationJobId?: string; // ID of the video segmentation job for tracking
}

export interface ProcessingRequest {
  filename: string;
  instruction: string;
  selections?: SelectionArea[];
  params?: Record<string, any>;
}

export interface EditOperation {
  operation: string;
  target_selection: string;
  parameters: Record<string, any>;
}

export interface ProcessingResult {
  id?: string;
  success: boolean;
  filename?: string;
  file_path?: string;
  result_path?: string;
  next_input_image_path?: string; // Path for the next operation's input
  error?: string;
  message?: string;
  frame_path?: string;
  media_id?: string;
  instruction?: string;
  created_at?: string;
  detected_objects?: Array<{
    box_2d: [number, number, number, number];
    label: string;
    selection_index: number;
  }>;
  operations?: EditOperation[]; // Added for edit operation history
}

export interface MediaUploadResponse {
  // ... (no changes)
}

export interface UploadedMediaFile {
  id: string; // Unique ID for this uploaded file (e.g., UUID)
  file: File; // The actual File object
  url: string; // Object URL for local preview (e.g., created by URL.createObjectURL())
  name: string; // Original file name
  type: string; // 'image' or 'video' (or other MIME types)
  serverFilePath?: string; // Path of the file on the server after successful upload
  serverFileId?: string; // ID of the file on the server, if applicable
  storage_ref?: { bucket: string; key: string };
  before_url?: string; // Optional: original image for before/after preview
  gen_group?: string | number; // Optional: generation group identifier for Fill step rows
  selected?: boolean; // Optional: user selection state for Fill step outputs
  metadata?: { 
    width?: number; 
    height?: number; 
    [key: string]: any; 
  };
}

export interface EditRequestPayload {
  current_image_path: string;
  original_base_filename: string;
  instruction: string;
  llm_model?: string;
  selections?: SelectionArea[];
  session_id: string;
  chat_history?: Message[];
  detected_objects_json?: string;
}
