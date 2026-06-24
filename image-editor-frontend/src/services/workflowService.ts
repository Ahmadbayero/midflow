import { Step, Workflow, WorkflowRequestPayload, Timeline } from '../types/workflow';
import { supabase } from '@/lib/supabaseClient';
import { isPublicToolWorkflowId } from '@/lib/tools/publicToolUploads';

// Lightweight HTTP error with status code to allow callers to handle specific cases (e.g., 404)
export class HttpError extends Error {
  status: number;
  body?: any;
  constructor(status: number, message: string, body?: any) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
  }
}

// ------------------------------
// Video Cloning analysis (LLM agent via Celery task)
// ------------------------------

export interface VideoCloneAnalyzeQueuedResponse {
  success?: boolean;
  message?: string;
  error?: string;
  task_id?: string;
  status?: string;
}

export interface VideoCloneAnalyzeRequestPayload {
  video_uri?: string;
  image_uris?: string[];
  brand_description?: string;
  target_audience?: string;
  max_scenes?: number;
  llm_model?: string;
}

export async function queueVideoCloneAnalysis(
  payload: VideoCloneAnalyzeRequestPayload,
): Promise<VideoCloneAnalyzeQueuedResponse> {
  try {
    const resp = await authFetch('/api/video-clone/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const text = await resp.text();
    let data: any;
    try { data = JSON.parse(text); } catch { data = { message: text }; }

    if (!resp.ok) {
      const msg = data?.message || data?.detail || 'Failed to queue reference media analysis';
      return { success: false, message: msg, error: msg };
    }

    return { success: true, ...(data || {}) } as VideoCloneAnalyzeQueuedResponse;
  } catch (error: any) {
    console.error('Error queueing reference media analysis:', error);
    return {
      success: false,
      message: 'Failed to connect to reference media analysis service',
      error: error?.message || 'Unknown error',
    };
  }
}

export async function listTtsVoices(modelId?: string): Promise<ElevenVoice[]> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const query = modelId && modelId.trim() ? `?model_id=${encodeURIComponent(modelId.trim())}` : '';
  const resp = await authFetch(`${API_BASE}/v1/assets/tts/voices${query}`, {
    method: 'GET',
  });
  const text = await resp.text();
  if (!resp.ok) {
    let body: any;
    try { body = JSON.parse(text); } catch { body = { detail: text }; }
    const msg = body?.detail || body?.message || `HTTP ${resp.status}`;
    throw new HttpError(resp.status, msg, body);
  }
  try {
    const data = JSON.parse(text);
    const voices = Array.isArray(data?.voices) ? data.voices : [];
    return voices as ElevenVoice[];
  } catch {
    return [];
  }
}

export const listElevenVoices = listTtsVoices;

export interface FileUploadResponse {
  success: boolean;
  message: string;
  file_path?: string; // URL or path of the uploaded file on the server
  file_id?: string;   // Optional unique ID for the file
  storage_ref?: { bucket: string; key: string };
  metadata?: { width?: number; height?: number; [key: string]: any; }; // To store file metadata like dimensions
  error?: string;
}

export interface WorkflowResponse {
  success: boolean;
  message: string;
  workflow_id: string;
  workflow_name: string;
  task?: string;
  steps?: Step[];
  graph_spec?: any;
  error?: string;
  suggestions?: string[];
  requires_editor?: boolean;
}

interface StepExecutionResult {
  step_id: string;
  success: boolean;
  message: string;
  result_path?: string;
  output_data?: any;
  error?: string;
}

interface WorkflowExecuteRequest {
  workflow_id: string;
  step_id: string;
  uploaded_files: any[];
  input_values: Record<string, string>;
  previous_results: StepExecutionResult[];
  llm_model?: string;
}

interface WorkflowExecuteResponse {
  success: boolean;
  message: string;
  step_id: string;
  result_path?: string;
  output_data?: any;
  error?: string;
  task_id?: string; // To support async task polling
}

export interface TaskStatusResponse {
  task_id: string;
  state: 'PENDING' | 'STARTED' | 'SUCCESS' | 'FAILURE' | 'RETRY' | 'REVOKED';
  result?: any;
  error?: string;
}

interface WorkflowFullExecuteResponse {
  steps?: Step[];
  success: boolean;
  message: string;
  execution_results?: any[];
  error?: string;
  graph_spec?: any;
}

export interface VoiceAsset {
  id: string;
  owner_id?: string;
  name: string;
  provider: string;
  voice_id: string;
  description?: string | null;
  labels?: any;
  sample_uri?: string;
  created_at?: string;
}

export interface ElevenVoice {
  id: string;
  voice_id: string;
  name: string;
  category?: string;
  description?: string | null;
  labels?: any;
  preview_url?: string | null;
}

// Auth helpers: ensure a Supabase session and attach Authorization header
export async function ensureAuthToken(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    if (data?.session?.access_token) return data.session.access_token;
    const anon = await (supabase as any).auth.signInAnonymously();
    return anon?.data?.session?.access_token || null;
  } catch {}
  return null;
}

export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  let token = await ensureAuthToken();
  const headers = new Headers(init.headers || {});
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let resp = await fetch(input, { ...init, headers });
  if (resp.status === 401 || resp.status === 403) {
    // Retry once after ensuring/refreshing anonymous session
    token = await ensureAuthToken();
    const headers2 = new Headers(init.headers || {});
    if (token) headers2.set('Authorization', `Bearer ${token}`);
    resp = await fetch(input, { ...init, headers: headers2 });
  }
  return resp;
}

/**
 * Generates a workflow based on the user's task description
 * @param task User's task description
 * @param llmModel Optional LLM model to use
 * @returns A promise that resolves to a workflow response
 */
export async function generateWorkflow(task: string, llmModel?: string): Promise<WorkflowResponse> {
  try {
    const response = await authFetch('/api/workflow/generate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify((() => {
        const payload: any = {
          task,
          session_id: `session_${Date.now()}`, // Generate a unique session ID
        };
        if (llmModel) payload.llm_model = llmModel;
        return payload;
      })()),
    });

    const text = await response.text();
    if (!response.ok) {
      let body: any = { message: text };
      try { body = JSON.parse(text) } catch {}
      if (response.status === 403) {
        const msg = body?.message || body?.detail || 'Insufficient credits. Upgrade to continue.';
        return {
          success: false,
          message: msg,
          error: msg,
          workflow_id: '',
          workflow_name: '',
          steps: [],
        };
      }
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    let data: any;
    try { data = JSON.parse(text) } catch { data = { success: false, message: 'Invalid JSON response' } }
    return data;
  } catch (error) {
    console.error('Error generating workflow:', error);
    return {
      success: false,
      message: 'Failed to connect to workflow service',
      error: error instanceof Error ? error.message : 'Unknown error',
      workflow_id: '',
      workflow_name: '',
      steps: [],
    };
  }
}

// ------------------------------
// Manual segmentation (SAM2) via async Celery task
// ------------------------------
export interface ManualSegmentRequest {
  filename: string;
  box?: number[] | null;
  points?: number[][] | null;
  point_labels?: number[] | null;
  workflow_id?: string;
  step_id?: string;
}

export interface ManualSegmentResponse {
  success: boolean;
  binary_mask_path?: string;
  mask_path?: string;
  outlined_mask_path?: string;
  mask_data?: any;
  supabase?: any;
  selection_data?: any;
  error?: string;
  message?: string;
}

export async function manualSegment(req: ManualSegmentRequest, signal?: AbortSignal): Promise<ManualSegmentResponse> {
  try {
    const resp = await authFetch('/api/vision/manual-segment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
      signal,
    })

    const text = await resp.text()
    if (!resp.ok) {
      let errData: any
      try { errData = JSON.parse(text) } catch { errData = { message: text } }
      if (resp.status === 403) {
        const msg = errData?.message || errData?.detail || 'Insufficient credits. Upgrade to continue.'
        return { success: false, message: msg, error: msg }
      }
      return {
        success: false,
        message: errData?.message || `HTTP ${resp.status}`,
        error: errData?.error || errData?.detail || errData?.message || text,
      }
    }
    let data: any
    try { data = JSON.parse(text) } catch { data = { success: false, message: 'Invalid JSON response' } }
    return data as ManualSegmentResponse
  } catch (error: any) {
    // Propagate aborts so callers can handle cancellation cleanly
    if (error?.name === 'AbortError') {
      throw error;
    }
    return {
      success: false,
      message: 'Failed to run manual segmentation',
      error: error?.message || 'Unknown error',
    }
  }
}

// Types and API for saving workflows
export interface SaveWorkflowPayload {
  name: string;
  graph_spec?: any;
  request: string | WorkflowRequestPayload;
  steps: Step[];
  // When true, backend will upload any /static/ file paths to storage and rewrite URLs.
  // When false or omitted, backend will only prune heavy mask payloads and keep /static/ paths.
  perform_uploads?: boolean;
  timeline?: Timeline | any;
}

export interface SavedWorkflow {
  id: string;
  owner_id?: string | null;
  name: string;
  request?: string | WorkflowRequestPayload;
  steps?: Step[];
  graph_spec?: any;
   timeline?: Timeline | any;
  created_at?: string;
  preview?: any;
}

export interface WorkflowShareLinkResponse {
  workflow_id: string;
  share_token: string;
  share_path: string;
}

export interface SharedWorkflowPayload {
  name: string;
  request?: string | WorkflowRequestPayload;
  steps: Step[];
  graph_spec?: any;
  created_at?: string;
  preview?: any;
}

export interface SharedWorkflowResolveResponse {
  share_token: string;
  workflow: SharedWorkflowPayload;
  requires_auth_to_import: boolean;
  requires_auth_to_run: boolean;
}

export type WorkflowPreview = {
  kind: 'image' | 'video';
  raw?: string | null;
  src?: string | null;
  storage_ref?: { bucket: string; key: string } | null;
  updated_at?: string | null;
};

export async function upsertWorkflowPreview(
  workflowId: string,
  preview: { kind: 'image' | 'video'; raw?: string | null; src?: string | null; storage_ref?: any },
): Promise<{ workflow_id: string; preview: WorkflowPreview | null }> {
  const resp = await authFetch(`/api/workflows/${encodeURIComponent(workflowId)}/preview`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(preview || {}),
  })
  const text = await resp.text()
  let data: any
  try { data = JSON.parse(text) } catch { data = { message: text } }
  if (!resp.ok) {
    const msg = data?.detail || data?.message || `Failed to update workflow preview (${resp.status})`
    throw new HttpError(resp.status, msg, data)
  }
  return data as { workflow_id: string; preview: WorkflowPreview | null }
}

export interface ClearWorkflowDataResponse {
  success?: boolean;
  id?: string;
  message?: string;
  steps?: Step[];
  graph_spec?: any;
  timeline?: any;
  removed_count?: number;
  removed_timeline_clips?: number;
}

/**
 * Saves a workflow via the Next.js proxy route which forwards to backend /v1/workflows
 */
export async function saveWorkflow(payload: SaveWorkflowPayload): Promise<SavedWorkflow> {
  try {
    const response = await authFetch('/api/workflows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Failed to save workflow: ${response.status} ${text}`);
    }
    let data: any;
    try { data = JSON.parse(text); } catch { data = { id: '', name: payload.name }; }
    return data as SavedWorkflow;
  } catch (error: any) {
    console.error('Error saving workflow:', error);
    throw error;
  }
}

/**
 * Updates an existing workflow via the Next.js proxy route which forwards to backend /v1/workflows/{id}
 */
export async function updateWorkflow(workflowId: string, payload: SaveWorkflowPayload): Promise<SavedWorkflow> {
  try {
    const response = await authFetch(`/api/workflows/${encodeURIComponent(workflowId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const text = await response.text();
    if (!response.ok) {
      let body: any;
      try { body = JSON.parse(text) } catch { body = { detail: text } }
      const message = body?.message || body?.detail || `Failed to update workflow`;
      throw new HttpError(response.status, message, body);
    }
    let data: any;
    try { data = JSON.parse(text); } catch { data = { id: workflowId, name: payload.name }; }
    return data as SavedWorkflow;
  } catch (error: any) {
    throw error;
  }
}

export async function createWorkflowShareLink(workflowId: string): Promise<WorkflowShareLinkResponse> {
  const response = await authFetch(`/api/workflows/${encodeURIComponent(workflowId)}/share`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  })
  const text = await response.text()
  let data: any
  try { data = JSON.parse(text) } catch { data = { message: text } }
  if (!response.ok) {
    const message = data?.message || data?.detail || `Failed to create share link`
    throw new HttpError(response.status, message, data)
  }
  return data as WorkflowShareLinkResponse
}

export async function getSharedWorkflow(shareToken: string): Promise<SharedWorkflowResolveResponse> {
  const response = await fetch(`/api/shared-workflows/${encodeURIComponent(shareToken)}`, {
    method: 'GET',
    cache: 'no-store',
  })
  const text = await response.text()
  let data: any
  try { data = JSON.parse(text) } catch { data = { message: text } }
  if (!response.ok) {
    const message = data?.message || data?.detail || `Failed to load shared workflow`
    throw new HttpError(response.status, message, data)
  }
  return data as SharedWorkflowResolveResponse
}

export async function duplicateSharedWorkflow(shareToken: string): Promise<SavedWorkflow> {
  const response = await authFetch(`/api/shared-workflows/${encodeURIComponent(shareToken)}/duplicate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  })
  const text = await response.text()
  let data: any
  try { data = JSON.parse(text) } catch { data = { message: text } }
  if (!response.ok) {
    const message = data?.message || data?.detail || `Failed to import shared workflow`
    throw new HttpError(response.status, message, data)
  }
  return data as SavedWorkflow
}

export async function clearWorkflowData(workflowId: string): Promise<ClearWorkflowDataResponse> {
  try {
    const response = await authFetch(`/api/workflows/${encodeURIComponent(workflowId)}/clear-data`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });

    const text = await response.text();
    if (!response.ok) {
      let body: any;
      try { body = JSON.parse(text); } catch { body = { detail: text }; }
      const message = body?.message || body?.detail || 'Failed to clear workflow data';
      throw new HttpError(response.status, message, body);
    }
    let data: any;
    try { data = JSON.parse(text); } catch { data = { id: workflowId, success: true, message: 'Workflow data cleared' }; }
    return data as ClearWorkflowDataResponse;
  } catch (error: any) {
    throw error;
  }
}

export async function clearWorkflowMedia(workflowId: string, mediaId: string): Promise<ClearWorkflowDataResponse> {
  try {
    const response = await authFetch(`/api/workflows/${encodeURIComponent(workflowId)}/media/${encodeURIComponent(mediaId)}/clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });

    const text = await response.text();
    if (!response.ok) {
      let body: any;
      try { body = JSON.parse(text); } catch { body = { detail: text }; }
      const message = body?.message || body?.detail || body?.error || 'Failed to clear workflow media';
      throw new HttpError(response.status, message, body);
    }
    let data: any;
    try { data = JSON.parse(text); } catch { data = { id: workflowId, success: true, message: 'Workflow media cleared' }; }
    return data as ClearWorkflowDataResponse;
  } catch (error: any) {
    throw error;
  }
}

/**
 * Executes the entire workflow by sending all step data to the backend
 * @param workflowId ID of the workflow
 * @param workflowData Data for all steps in the workflow
 * @param llmModel Optional LLM model to use
 * @returns A promise that resolves to a workflow execution response
 */
export async function executeWorkflow(
  workflowId: string,
  workflowData: any[],
  llmModel?: string,
  options?: { refinement_request?: string; previous_graph_spec?: any; graph_spec?: any }
): Promise<WorkflowFullExecuteResponse> {
  try {
    const request: any = {
      workflow_id: workflowId,
      workflow_data: workflowData,
    };
    if (llmModel) request.llm_model = llmModel;
    if (options?.refinement_request) request.refinement_request = options.refinement_request;
    if (options?.previous_graph_spec) request.previous_graph_spec = options.previous_graph_spec;
    if (options?.graph_spec) request.graph_spec = options.graph_spec;

    const response = await authFetch('/api/workflow/execute', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request),
    });

    const text = await response.text();
    if (!response.ok) {
      let body: any;
      try { body = JSON.parse(text) } catch { body = { message: text } }
      const isCredits = response.status === 403;
      const msg = isCredits
        ? (body?.message || body?.detail || 'Insufficient credits. Upgrade to continue.')
        : (body?.message || body?.detail || `HTTP ${response.status}`);
      console.error('[executeWorkflow] Proxy error:', { status: response.status, body });
      return {
        success: false,
        message: msg,
        error: body?.error || msg,
      } as any;
    }

    let data: any;
    try { data = JSON.parse(text) } catch { data = { success: false, message: 'Invalid JSON in proxy response', error: text } }
    return data;
  } catch (error) {
    console.error('Error executing full workflow:', error);
    return {
      success: false,
      message: 'Failed to connect to workflow execution service',
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * Uploads a file to the server.
 * @param file The file to upload.
 * @param stepId Optional ID of the step this file is associated with.
 * @returns A promise that resolves to a file upload response.
 */
export async function uploadFile(
  file: File,
  workflowId: string,
  stepId: string,
  options?: { temporary?: boolean },
): Promise<FileUploadResponse> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('workflow_id', workflowId);
  formData.append('step_id', stepId);
  if (options?.temporary || isPublicToolWorkflowId(workflowId)) {
    formData.append('temporary', '1');
  }

  try {
    const response = await authFetch('/api/uploads', { // Next.js proxy to backend upload endpoint
      method: 'POST',
      body: formData,
      // Note: 'Content-Type': 'multipart/form-data' is usually set automatically by the browser when using FormData
    });

    if (!response.ok) {
      const text = await response.text();
      let body: any = { message: text };
      try { body = JSON.parse(text) } catch {}
      const message = body?.message || body?.detail || `HTTP error! status: ${response.status}`;
      // Return structured error instead of throwing, so UI can handle without Promise rejection
      return {
        success: false,
        message,
        // Surface backend-specific code to the UI if present (e.g., UPLOAD_LIMIT, UNAUTHORIZED)
        code: body?.code || (response.status === 401 ? 'UNAUTHORIZED' : response.status === 403 ? 'UPLOAD_LIMIT' : 'UPLOAD_ERROR'),
        error: message,
      } as any;
    }

    const backendResponseData = await response.json();
    // Construct the FileUploadResponse, ensuring it has the 'success' field
    // and maps backend fields to expected frontend fields.
    return {
      success: true,
      message: 'Upload successful.', // Added success message
      file_path: backendResponseData.file_path,
      filename: backendResponseData.filename,
      file_id: backendResponseData.filename, // Assuming filename can serve as file_id
      original_filename: backendResponseData.original_filename,
      file_type: backendResponseData.file_type,
      storage_ref: backendResponseData.storage_ref,
      metadata: backendResponseData.metadata,
    } as FileUploadResponse;
  } catch (error) {
    console.warn('Upload failed:', error);
    if (error instanceof HttpError) {
      return {
        success: false,
        message: error.message,
        error: error.message,
        // @ts-ignore include backend code if present
        code: (error.body && (error.body.code || error.body.error || null)) || undefined,
        // surface filename to allow UI association if needed
      } as any;
    }
    return { success: false, message: 'Failed to upload file.', error: error instanceof Error ? error.message : 'Unknown error' };
  }
}

// Types for auto mask and select API
export interface TargetImage {
  mediaId: string;
  serverFilePath: string;
}

export interface AutoMaskOptions {
  max_masks_per_image?: number;
  overlay_max_width?: number;
  model_name?: string;
  temperature?: number;
}

export interface AutoMaskAndSelectRequest {
  workflow_id?: string;
  step_id?: string;
  user_request: string;
  exemplar_image_path: string;
  exemplar_binary_mask_path: string;
  exemplar_mask_data?: any; // Optional RLE mask data fallback if file is missing
  targets: TargetImage[];
  options?: AutoMaskOptions;
}

export interface SelectedMask {
  mask_id: string;
  binary_mask_path: string;
  mask_data?: any;  // RLE-encoded mask data for high-quality rendering
  x?: number;  // Bounding box x coordinate
  y?: number;  // Bounding box y coordinate
  width?: number;  // Bounding box width
  height?: number;  // Bounding box height
}

export interface SelectionSuggestion {
  mediaId: string;
  masks: SelectedMask[];
}

export interface AutoMaskAndSelectResponse {
  success: boolean;
  suggestions: SelectionSuggestion[];
  exemplar_overlay_path?: string;
  target_overlays?: Array<{ mediaId: string; overlay_path: string }>;
  message?: string;
  error?: string;
}

/**
 * Generates automatic masks and selects relevant ones based on exemplar
 * @param request Request containing exemplar, targets, and options
 * @returns A promise that resolves to a mask selection suggestions
 */
export async function autoMaskAndSelect(request: AutoMaskAndSelectRequest): Promise<AutoMaskAndSelectResponse> {
  try {
    const response = await authFetch('/api/selections/auto_mask_and_select', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request),
    });
    const responseText = await response.text();
    if (!response.ok) {
      let errorData;
      try {
        errorData = JSON.parse(responseText);
      } catch {
        errorData = { message: `HTTP error! status: ${response.status}`, detail: responseText };
      }
      if (response.status === 403) {
        const msg = errorData?.message || errorData?.detail || 'Insufficient credits. Upgrade to continue.';
        return {
          success: false,
          suggestions: [],
          message: msg,
          error: msg,
        };
      }
      throw new Error(errorData.message || errorData.detail || `HTTP error! status: ${response.status}`);
    }

    let data;
    try {
      data = JSON.parse(responseText);
    } catch (e) {
      throw new Error('Invalid JSON response from server');
    }
    return data;
  } catch (error) {
    console.error('Error calling auto mask and select:', error);
    return {
      success: false,
      suggestions: [],
      message: 'Failed to generate and select masks',
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * Polls for the status of a background task.
 * @param taskId The ID of the task to poll.
 * @returns A promise that resolves to the task status response.
 */
export const getTaskStatus = async (taskId: string): Promise<TaskStatusResponse> => {
  try {
    const response = await authFetch(`/api/v1/tasks/${taskId}`, { method: 'GET' });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ 
        message: `HTTP error! status: ${response.status}` 
      }));
      throw new Error(errorData.message || `HTTP error! status: ${response.status}`);
    }

    const data = await response.json();
    return data;
  } catch (error) {
    console.error('Error fetching task status:', error);
    return {
      task_id: taskId,
      state: 'FAILURE',
      result: null,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
};

export const getWorkflow = async (workflowId: string): Promise<Workflow> => {
  const resp = await authFetch(`/api/workflows/${encodeURIComponent(workflowId)}`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json' },
  });

  const text = await resp.text();
  if (!resp.ok) {
    let body: any;
    try { body = JSON.parse(text) } catch { body = { detail: text } }
    const message = body?.detail || body?.message || `Failed to fetch workflow`;
    throw new HttpError(resp.status, message, body);
  }
  try {
    return JSON.parse(text) as Workflow;
  } catch {
    throw new Error('Invalid JSON response for workflow');
  }
};

/**
 * Execute PlanV2 for a single step action button with SSE event streaming for node status updates.
 * @param params - Execution parameters
 * @param onEvent - Callback for SSE events (plan_node_start, plan_node_done, etc.)
 * @returns Promise resolving to { success, run_id, artifacts, error? }
 */
export async function executePlanV2WithSSE(
  params: {
    workflowId: string;
    stepId: string;
    graphSpec: any;
    datasetAssets: Array<{ media_id: string; image_uri: string; media_type?: 'image' | 'video' | 'audio' }>;
    stepInputValues?: Record<string, Record<string, any>>;
    verifiedMasksByMedia?: Record<string, any[]>;
    beforeByMediaIdServerPath?: Record<string, string>;
    intent?: string;
    runId?: string;
  },
  onEvent?: (event: {
    type: string;
    node_id?: string;
    run_id?: string;
    count?: number;
    produced?: number;
    message?: string;
    artifact?: any;
  }) => void
): Promise<{ success: boolean; run_id: string; artifacts?: any[]; error?: string; warning?: string; cancelled?: boolean }> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  
  try {
    // Build run_ctx for step-scoped execution
    const run_ctx: any = {
      workflow_id: params.workflowId,
      step_id: params.stepId,
    };
    if (Array.isArray(params.datasetAssets) && params.datasetAssets.length === 0) {
      run_ctx.preserve_empty_dataset = true;
    }
    if (typeof params.intent === 'string' && params.intent.trim()) {
      run_ctx.intent = params.intent.trim();
    }
    if (params.stepInputValues && Object.keys(params.stepInputValues).length > 0) {
      run_ctx.step_input_values = params.stepInputValues;
    }
    if (params.verifiedMasksByMedia && Object.keys(params.verifiedMasksByMedia).length > 0) {
      run_ctx.verified_masks_by_media = params.verifiedMasksByMedia;
    }
    if (params.beforeByMediaIdServerPath && Object.keys(params.beforeByMediaIdServerPath).length > 0) {
      run_ctx.before_by_media_id_server_path = params.beforeByMediaIdServerPath;
    }

    // Call execute-plan-v2 endpoint, passing client-generated run_id
    const execResp = await authFetch(`${API_BASE}/v1/ai/planner/execute-plan-v2`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        plan: params.graphSpec,
        dataset_assets: params.datasetAssets,
        run_ctx,
        run_id: params.runId || undefined,
      }),
    });

    const execText = await execResp.text();
    let execJson: any;
    try {
      execJson = JSON.parse(execText);
    } catch {
      execJson = { message: execText };
    }

    if (!execResp.ok || !execJson?.success) {
      const errMsg = execJson?.detail || execJson?.error || execJson?.message || 'Failed to execute step';
      return { success: false, run_id: execJson?.run_id || '', error: errMsg };
    }

    const run_id = execJson.run_id || '';
    const artifacts = execJson.artifacts || [];
    const warning: string | undefined = typeof execJson.warning === 'string' && execJson.warning.trim()
      ? execJson.warning.trim()
      : undefined;
    const cancelled: boolean = !!execJson.cancelled;

    const result: { success: boolean; run_id: string; artifacts?: any[]; error?: string; warning?: string; cancelled?: boolean } = { success: true, run_id, artifacts };
    if (warning) result.warning = warning;
    if (cancelled) result.cancelled = true;
    return result;
  } catch (error: any) {
    console.error('[executePlanV2WithSSE] Error:', error);
    return {
      success: false,
      run_id: '',
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * Cancel a running execution. Sends a signal to the backend to stop
 * the materializer loop and deduct a 1-credit cancellation fee.
 */
export async function cancelRun(runId: string): Promise<{ cancelled: boolean }> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  try {
    const resp = await authFetch(`${API_BASE}/v1/ai/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
    });
    const data = await resp.json();
    return { cancelled: !!data?.cancelled };
  } catch {
    return { cancelled: false };
  }
}

export type WorkflowStepKind =
  | 'upload'
  | 'analyze_video'
  | 'generate'
  | 'style'
  | 'blend'
  | 'upscale'
  | 'video_generate'
  | 'video_style'
  | 'video_lipsync'
  | 'video_character_replace'
  | 'auto_caption'
  | 'tts'
  | 'download'
  | 'custom_tool';

export interface WorkflowToolConfigPayload {
  name: string;
  params?: Record<string, any>;
}

export interface WorkflowUISpecPayload {
  component_type: string;
  props?: Record<string, any>;
}

export interface WorkflowStepSpecPayload {
  id: string;
  kind: WorkflowStepKind;
  title: string;
  description?: string;
  input_from?: string[];
  tool?: WorkflowToolConfigPayload | null;
  ui?: WorkflowUISpecPayload | null;
}

export interface WorkflowSpecPayload {
  id: string;
  name: string;
  version?: number;
  steps: WorkflowStepSpecPayload[];
}

export interface CompileWorkflowSpecResponse {
  plan: any;
  warning?: string;
}

export interface ChatAgentRewriteFieldChange {
  key: string;
  label: string;
  before: string;
  after: string;
}

export interface ChatAgentRewriteStepChange {
  step_id: string;
  step_title: string;
  fields: ChatAgentRewriteFieldChange[];
}

export interface ChatAgentRewriteRequestPayload {
  original_task: string;
  rewrite_request: string;
  current_steps: Record<string, any>[];
  target_step_ids: string[];
  chat_history?: Array<{ role: string; content: string }>;
  llm_model?: string;
}

export interface ChatAgentRewriteResponse {
  success: boolean;
  assistant_message?: string;
  updated_steps?: Record<string, any>[];
  changes?: ChatAgentRewriteStepChange[];
  error?: string;
}

export async function compileWorkflowSpec(spec: WorkflowSpecPayload): Promise<CompileWorkflowSpecResponse> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const resp = await authFetch(`${API_BASE}/v1/ai/planner/compile-spec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(spec),
  });

  const text = await resp.text();
  if (!resp.ok) {
    let body: any;
    try { body = JSON.parse(text); } catch { body = { detail: text }; }
    const msg = body?.detail || body?.message || `HTTP ${resp.status}`;
    throw new Error(msg);
  }

  let data: any;
  try { data = JSON.parse(text); } catch { data = { plan: null, warning: 'Invalid JSON from compile-spec' }; }
  return data as CompileWorkflowSpecResponse;
}

export async function requestChatAgentRewrite(payload: ChatAgentRewriteRequestPayload): Promise<ChatAgentRewriteResponse> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const resp = await authFetch(`${API_BASE}/v1/ai/planner/chat-agent-rewrite`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const text = await resp.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    data = { success: false, error: text || `HTTP ${resp.status}` };
  }

  if (!resp.ok || !data?.success) {
    const msg = data?.detail || data?.message || data?.error || `HTTP ${resp.status}`;
    throw new Error(msg);
  }

  return data as ChatAgentRewriteResponse;
}

export async function cleanupLocalStatic(paths: string[]): Promise<void> {
  if (!paths || paths.length === 0) return;
  try {
    const resp = await authFetch('/api/workflows/cleanup-local-static', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths }),
    });

    const text = await resp.text();
    if (!resp.ok) {
      let body: any;
      try { body = JSON.parse(text); } catch { body = { detail: text }; }
      const msg = body?.message || body?.detail || `Failed to cleanup local static files`;
      console.warn('[cleanupLocalStatic] Backend returned error:', msg);
      return;
    }
  } catch (error) {
    console.warn('[cleanupLocalStatic] Failed to cleanup local static files:', error);
  }
}

// ------------------------------
// Voice assets (ElevenLabs voices and clones)
// ------------------------------

export async function listVoiceAssets(): Promise<VoiceAsset[]> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const resp = await authFetch(`${API_BASE}/v1/assets/voices`, {
    method: 'GET',
  });
  const text = await resp.text();
  if (!resp.ok) {
    let body: any;
    try { body = JSON.parse(text); } catch { body = { detail: text }; }
    const msg = body?.detail || body?.message || `HTTP ${resp.status}`;
    throw new HttpError(resp.status, msg, body);
  }
  try {
    const data = JSON.parse(text);
    const voices = Array.isArray(data?.voices) ? data.voices : [];
    return voices as VoiceAsset[];
  } catch {
    return [];
  }
}

export async function cloneVoiceAsset(
  file: File,
  name: string,
  description?: string,
): Promise<VoiceAsset> {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const fd = new FormData();
  fd.append('file', file);
  fd.append('name', name);
  if (description && description.trim()) {
    fd.append('description', description.trim());
  }

  const resp = await authFetch(`${API_BASE}/v1/assets/voices/clone`, {
    method: 'POST',
    body: fd,
  });

  const text = await resp.text();
  if (!resp.ok) {
    let body: any;
    try { body = JSON.parse(text); } catch { body = { detail: text }; }
    const msg = body?.detail || body?.message || `HTTP ${resp.status}`;
    throw new HttpError(resp.status, msg, body);
  }

  let data: any;
  try { data = JSON.parse(text); } catch { data = {}; }
  if (data && data.success && data.voice) {
    return data.voice as VoiceAsset;
  }
  throw new Error('Unexpected response from voice clone endpoint');
}