/**
 * Types for workflow generation and management
 */

// Defines the structure for a workflow parameter, especially for input_text components
export interface WorkflowParameter {
  key: string; // Unique identifier for the parameter
  label: string; // User-friendly label for the input field
  default_value?: string; // Optional default value
}

// Defines the modes for the editor when opened from a workflow step
export type EditorMode = 
  | 'detection_verification' 
  | 'foreground_selection' 
  | 'crop_definition' 
  | 'multi_area_selection'
  | 'generic_selection'; // A default or generic selection mode

import { SelectionArea } from './media';

export interface Step {
  id: string;
  title: string;
  description: string;
  component_type: string; // e.g., 'upload', 'input_text', 'button_action', 'display_info'
  required_parameters: WorkflowParameter[]; // Changed from string[]
  optional?: boolean; // If true, step may be skipped (e.g., optional upload)
  requires_editor_input?: boolean; // If true, this step needs manual input via the editor
  editor_mode?: EditorMode;       // Specifies the mode for the editor (e.g., what tools to activate)
  editor_prompt?: string;       // A prompt or instruction to display in the editor UI
  preloaded_editor_selections?: SelectionArea[]; // Optional preloaded selections for the editor
  selections?: SelectionArea[]; // User-confirmed selections from editor, saved per step
  media_source_step_id?: string; // ID of the step that provides the primary media input for this step
  allowed_file_types?: string[]; // Specifies the allowed file types for an upload step (e.g., ['image', 'video'])
  max_files?: number; // Specifies the maximum number of files allowed for an upload step
  media?: any[]; // Optional list of media objects returned after execution
  show_masks?: boolean; // If false, UI will hide masks/overlays for this step
  supports_manual_mask_creation?: boolean; // If true, this step supports both auto-generation and manual mask creation
}

// Structured request payload that differentiates the original user request
// from subsequent refinement requests entered by the user.
export interface WorkflowRequestPayload {
  user_request: string;
  refinement_requests: string[];
}

export interface Workflow {
  id: string;
  name: string;
  request?: string | WorkflowRequestPayload;
  steps: Step[];
}

export interface WorkflowResponse {
  success: boolean;
  workflow_id: string;
  workflow_name: string;
  steps: Step[];
  error?: string;
  message?: string;
}

export interface WorkflowGenerationFailure {
  reason: string;
  original_task: string;
  suggestions?: string[];
}
