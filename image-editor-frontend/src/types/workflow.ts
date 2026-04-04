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
  origin?: 'agent' | 'manual'; // Indicates whether this step was created by the agent or manually in the UI
  optional?: boolean; // If true, step may be skipped (e.g., optional upload)
  requires_editor_input?: boolean; // If true, this step needs manual input via the editor
  editor_mode?: EditorMode;       // Specifies the mode for the editor (e.g., what tools to activate)
  editor_prompt?: string;       // A prompt or instruction to display in the editor UI
  preloaded_editor_selections?: SelectionArea[]; // Optional preloaded selections for the editor
  selections?: SelectionArea[]; // User-confirmed selections from editor, saved per step
  media_source_step_id?: string; // ID of the step that provides the primary media input for this step
  allowed_file_types?: string[]; // Specifies the allowed file types for an upload step (e.g., ['image', 'video'])
  max_files?: number; // Specifies the maximum number of files allowed for an upload step
  advanced_defaults?: Record<string, any>; // Additional seeded defaults used to initialize advanced model controls and toggles
  media?: any[]; // Optional list of media objects returned after execution
  show_masks?: boolean; // If false, UI will hide masks/overlays for this step
  supports_manual_mask_creation?: boolean; // If true, this step supports both auto-generation and manual mask creation
  media_type?: 'image' | 'video' | 'audio'; // Optional hint for whether this step primarily works with images, videos, or audio
}

export interface TimelineClip {
  id: string;
  mediaId: string;
  stepId?: string;
  kind: 'image' | 'video' | 'audio' | string;
  startTime: number;
  endTime: number;
  duration?: number;
  label?: string;
  url?: string;
  transition?: TimelineTransition | null;
}

export interface TimelineTransition {
  type: 'crossfade' | 'wipe_left' | 'slide_left' | 'dip_to_black' | 'audio_crossfade' | 'none' | string;
  duration: number;
  previousClipId?: string;
}

export interface TimelineTrack {
  id: string;
  label: string;
  clips: TimelineClip[];
}

export interface Timeline {
  tracks: TimelineTrack[];
}

// Structured request payload that differentiates the original user request
// from subsequent refinement requests entered by the user.
export interface WorkflowRequestPayload {
  user_request: string;
  refinement_requests: string[];
  source_template_id?: string;
  /** Optional id of the curated template variation used to create this workflow. */
  source_template_variation_id?: string;
}

export interface Workflow {
  id: string;
  name: string;
  request?: string | WorkflowRequestPayload;
  steps: Step[];
  timeline?: Timeline;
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

export interface TemplateVariationOverridesStep {
  title?: string;
  description?: string;
  /** Map of required_parameter key -> default_value override */
  required_parameters?: Record<string, string>;
}

export interface TemplateVariationOverrides {
  /** Optional custom workflow name when this variation is used. */
  workflow_name?: string;
  /** Per-step overrides keyed by step id from the template definition. */
  steps?: Record<string, TemplateVariationOverridesStep>;
  /** Optional full steps array for this variation when it diverges from the base template. */
  steps_full?: Step[];
  /** Optional PlanV2 graph spec to use when this variation is selected. */
  graph_spec?: any;
  /** Optional timeline configuration specific to this variation. */
  timeline?: Timeline;
}

export interface TemplateVariation {
  id: string;
  title: string;
  description: string;
  /** Video or image URL (relative to API or absolute) that previews the final result. */
  preview_video_url: string;
  /** Optional ID of the base template JSON to use when creating a workflow from this variation. */
  base_template_id?: string;
  overrides?: TemplateVariationOverrides;
}

export interface Template {
  id: string;
  title: string;
  description: string;
  icon: string;
  badge?: string | null;
  image_url: string;
  /** Optional curated examples/presets for this template. */
  variations?: TemplateVariation[];
}
