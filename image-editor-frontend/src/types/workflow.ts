/**
 * Types for workflow generation and management
 */

import { SelectionArea } from './media';

// Defines the structure for a workflow parameter, especially for input_text components
export interface WorkflowParameter {
  key: string; // Unique identifier for the parameter
  label: string; // User-friendly label for the input field
  default_value?: string; // Optional default value
}

export interface ChatAgentMessage {
  role: 'user' | 'assistant';
  content: string;
  created_at?: string;
}

export interface ChatAgentFieldChange {
  key: string;
  label: string;
  before: string;
  after: string;
}

export interface ChatAgentStepChange {
  step_id: string;
  step_title: string;
  fields: ChatAgentFieldChange[];
}

// Defines the modes for the editor when opened from a workflow step
export type EditorMode = 
  | 'detection_verification' 
  | 'foreground_selection' 
  | 'crop_definition' 
  | 'multi_area_selection'
  | 'generic_selection'; // A default or generic selection mode

export interface Step {
  id: string;
  title: string;
  header_title?: string;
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
  chat_messages?: ChatAgentMessage[];
  chat_agent_draft?: {
    rewrite_request: string;
    target_step_ids: string[];
    updated_steps: Step[];
    changes: ChatAgentStepChange[];
    assistant_message?: string;
    created_at?: string;
  } | null;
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
  marketplace_template_id?: string;
  marketplace_creator_owner_id?: string;
  marketplace_source_workflow_id?: string;
  marketplace_origin?: 'published_template' | 'shared_workflow' | 'curated_template' | string;
  marketplace_template_title?: string;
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

export interface TemplatePreviewMedia {
  kind: 'image' | 'video';
  raw?: string | null;
  src?: string | null;
  storage_ref?: { bucket: string; key: string } | null;
  updated_at?: string | null;
}

export interface Template {
  id: string;
  title: string;
  description: string;
  icon: string;
  badge?: string | null;
  image_url: string;
  template_kind?: 'curated' | 'marketplace';
  marketplace_template_id?: string;
  creator_owner_id?: string;
  creator_display_name?: string;
  creator_avatar_url?: string | null;
  creator_profit_share_pct?: number | null;
  category?: string | null;
  tags?: string[];
  preview?: TemplatePreviewMedia | null;
  previews?: TemplatePreviewMedia[];
  source_workflow_id?: string;
  status?: 'draft' | 'published' | 'unlisted' | 'archived' | string;
  slug?: string;
  published_at?: string | null;
  updated_at?: string | null;
  /** Optional curated examples/presets for this template. */
  variations?: TemplateVariation[];
}

export interface MarketplaceTemplateDetail extends Template {
  workflow?: {
    name: string;
    request?: string | WorkflowRequestPayload;
    steps?: Step[];
    graph_spec?: any;
    timeline?: Timeline | any;
    preview?: TemplatePreviewMedia | null;
    previews?: TemplatePreviewMedia[];
  };
}

export interface MarketplacePublishPayload {
  workflow_id: string;
  template_id?: string;
  title?: string;
  description?: string;
  category?: string;
  tags?: string[];
  badge?: string;
  image_url?: string;
  preview?: TemplatePreviewMedia;
  previews?: TemplatePreviewMedia[];
  creator_profit_share_pct?: number;
  status?: 'draft' | 'published' | 'unlisted' | 'archived';
}

export interface CreatorMarketplaceSummary {
  qualifying_runs: number;
  credits_used: number;
  revenue_ngn: number;
  provider_cost_ngn: number;
  platform_profit_ngn: number;
  creator_earnings_ngn: number;
  platform_retained_ngn: number;
  price_per_credit_ngn?: number;
  platform_profit_credits?: number;
  creator_earnings_credits?: number;
  platform_retained_credits?: number;
}

export interface CreatorMarketplaceTemplateAnalytics {
  marketplace_template_id: string;
  title: string;
  qualifying_runs: number;
  credits_used: number;
  creator_earnings_ngn: number;
  platform_profit_ngn: number;
  creator_earnings_credits?: number;
  platform_profit_credits?: number;
  creator_share_pct?: number;
  last_settled_at?: string | null;
}

export interface CreatorMarketplaceAnalytics {
  summary: CreatorMarketplaceSummary;
  templates: Template[];
  template_earnings?: CreatorMarketplaceTemplateAnalytics[];
  published_workflows?: Template[];
  rows: Array<Record<string, any>>;
}
