import { Step, Workflow, WorkflowRequestPayload } from '../types/workflow';
import { supabase } from '@/lib/supabaseClient';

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

export interface FileUploadResponse {
  success: boolean;
  message: string;
  file_path?: string; // URL or path of the uploaded file on the server
  file_id?: string;   // Optional unique ID for the file
  metadata?: { width?: number; height?: number; [key: string]: any; }; // To store file metadata like dimensions
  error?: string;
}

export interface UploadedMediaContext {
  file_path_on_server: string;
  original_file_name: string;
  media_type: string;
  width?: number;
  height?: number;
  source_step_id: string;
}

interface WorkflowRefinementRequestPayload {
  original_task: string;
  refinement_request?: string;
  current_workflow_steps: Step[];
  media_contexts: UploadedMediaContext[]; // Changed to accept an array
  llm_model?: string;
  session_id?: string;
  chat_history?: Array<Record<string, any>>;
  previous_graph_spec?: any;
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

// Auth helpers: ensure a Supabase session (anonymous if needed) and attach Authorization header
async function ensureAuthToken(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    if (data?.session?.access_token) return data.session.access_token;
  } catch {}
  // Attempt anonymous sign-in if available
  const anonFn: any = (supabase as any)?.auth?.signInAnonymously;
  if (typeof anonFn === 'function') {
    try {
      await anonFn.call((supabase as any).auth);
      const { data } = await supabase.auth.getSession();
      return data?.session?.access_token ?? null;
    } catch {}
  }
  return null;
}

async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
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
}

export interface SavedWorkflow {
  id: string;
  owner_id?: string | null;
  name: string;
  request?: string | WorkflowRequestPayload;
  steps?: Step[];
  graph_spec?: any;
  created_at?: string;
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

/**
 * Refines an existing workflow based on uploaded media context.
 * @param payload Data for workflow refinement including original task, current steps, and media context.
 * @returns A promise that resolves to a workflow response with refined steps.
 */
export async function refineWorkflow(payload: WorkflowRefinementRequestPayload): Promise<WorkflowResponse> {
  try {
    const response = await authFetch('/api/workflow/refine', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ...payload,
        // Ensure session_id is included if not already in payload, similar to generateWorkflow
        session_id: payload.session_id || `session_${Date.now()}`,
      }),
    });

    const text = await response.text();
    if (!response.ok) {
      let body: any;
      try { body = JSON.parse(text) } catch { body = { message: text } }
      if (response.status === 403) {
        const msg = body?.message || body?.detail || 'Insufficient credits. Upgrade to continue.';
        return {
          success: false,
          message: msg,
          error: msg,
          workflow_id: '',
          workflow_name: '',
          steps: payload.current_workflow_steps || [],
        };
      }
      throw new Error(body?.message || `HTTP error! status: ${response.status}`);
    }

    let data: any;
    try { data = JSON.parse(text) } catch { data = { success: false, message: 'Invalid JSON response' } }
    return data;
  } catch (error) {
    console.error('Error refining workflow:', error);
    return {
      success: false,
      message: 'Failed to connect to workflow refinement service',
      error: error instanceof Error ? error.message : 'Unknown error',
      workflow_id: '',
      workflow_name: '',
      steps: payload.current_workflow_steps || [],
    };
  }
}


/**
 * Executes a single workflow step
 * @param workflowId ID of the workflow
 * @param stepId ID of the step to execute
 * @param uploadedFiles Files uploaded by the user for this step
 * @param inputValues Input values from the user for this step
 * @param previousResults Results from previous steps
 * @param llmModel Optional LLM model to use
 * @returns A promise that resolves to a step execution response
 */
export async function executeWorkflowStep(
  workflowId: string,
  stepId: string,
  uploadedFiles: any[] = [],
  inputValues: Record<string, string> = {},
  previousResults: StepExecutionResult[] = [],
  llmModel?: string
): Promise<WorkflowExecuteResponse> {
  try {
    const request: WorkflowExecuteRequest = {
      workflow_id: workflowId,
      step_id: stepId,
      uploaded_files: uploadedFiles,
      input_values: inputValues,
      previous_results: previousResults,
    };
    if (llmModel) request.llm_model = llmModel;

    const response = await authFetch('/api/workflow/execute', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const data = await response.json();
    return data;
  } catch (error) {
    console.error('Error executing workflow step:', error);
    return {
      success: false,
      message: 'Failed to connect to workflow execution service',
      step_id: stepId,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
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
export async function uploadFile(file: File, workflowId: string, stepId: string): Promise<FileUploadResponse> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('workflow_id', workflowId);
  formData.append('step_id', stepId);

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
    let err: any;
    try { err = JSON.parse(text) } catch { err = { detail: text } }
    throw new Error(err?.detail || err?.message || `Failed to fetch workflow: ${resp.status}`);
  }
  try {
    return JSON.parse(text) as Workflow;
  } catch {
    throw new Error('Invalid JSON response for workflow');
  }
};
