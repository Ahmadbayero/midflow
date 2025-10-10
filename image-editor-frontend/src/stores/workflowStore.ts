import { create } from 'zustand';
import { Step, WorkflowRequestPayload } from '../types/workflow';
import { UploadedMediaFile } from '../types/media'; // Use UploadedMediaFile from types/media
import { generateWorkflow } from '../services/workflowService';

// Node status enum for PlanV2 graph execution
export type NodeStatus = 'idle' | 'running' | 'success' | 'error' | 'skipped';

interface WorkflowState {
  workflowId: string | null;
  workflowName: string;
  currentRequest: string;
  initialRequest: string; // To store the request that generated the current steps
  // Keep a history of refinement requests entered by the user after the original request
  refinementRequests: string[];
  steps: Step[];
  isLoading: boolean;
  error: string | null;
  stepInputValues: Record<string, Record<string, any>>; // Stores input values for each step
  stepUploadedMediaFiles: Record<string, Record<string, UploadedMediaFile>>; // Step-specific media files
  activeMedia: { stepId: string; mediaId: string | null } | null; // Active media, contextualized by step
  // PlanV2 graph + mapping + statuses for node-driven UI
  graphSpec: any | null;
  stepNodeMap: Record<string, string[]>; // stepId -> [nodeId]
  nodeStatusById: Record<string, NodeStatus>;
  // Indicates if the current workflow has been executed at least once
  hasExecuted: boolean;
}

interface WorkflowActions {
  setWorkflowId: (id: string) => void;
  setWorkflowName: (name: string) => void;
  setCurrentRequest: (request: string) => void;
  fetchNewWorkflowPlan: (request: string) => Promise<void>;
  setSteps: (steps: Step[]) => void;
  setInitialRequest: (request: string) => void;
  addRefinementRequest: (request: string) => void;
  clearRefinementRequests: () => void;
  setError: (error: string | null) => void;
  clearWorkflow: () => void;
  loadInitialWorkflow: (data: { workflowId: string; workflowName: string; request: string | WorkflowRequestPayload; steps: Step[] }) => void;
  setStepInputValue: (stepId: string, paramKey: string, value: any) => void;
  // Actions for managing uploaded media files
  addUploadedMediaFiles: (stepId: string, mediaFiles: UploadedMediaFile[]) => void;
  removeUploadedMediaFile: (stepId: string, mediaId: string) => void;
  setActiveMedia: (stepId: string, mediaId: string | null) => void;
  clearStepSpecificData: () => void; // Helper to clear step-specific states and media pool
  // Graph + node status actions
  setGraphSpec: (graph: any | null) => void;
  mergeGraphSpec: (graph: any | null) => void;
  setStepNodeMap: (map: Record<string, string[]>) => void;
  setNodeStatus: (nodeId: string, status: NodeStatus) => void;
  setNodeStatuses: (statuses: Record<string, NodeStatus>) => void;
  clearNodeStatuses: () => void;
  // Execution flag setter
  setHasExecuted: (v: boolean) => void;
}

const initialState: WorkflowState = {
  workflowId: null,
  workflowName: '',
  currentRequest: '',
  initialRequest: '',
  refinementRequests: [],
  steps: [],
  isLoading: false,
  error: null,
  stepInputValues: {},
  stepUploadedMediaFiles: {},
  activeMedia: null,
  graphSpec: null,
  stepNodeMap: {},
  nodeStatusById: {},
  hasExecuted: false,
};

export const useWorkflowStore = create<WorkflowState & WorkflowActions>((set, get) => ({
  ...initialState,
  setWorkflowId: (id) => set({ workflowId: id }),
  setWorkflowName: (name) => set({ workflowName: name }),
  setCurrentRequest: (request) => set({ currentRequest: request }),
  setInitialRequest: (request) => set({ initialRequest: request }),
  addRefinementRequest: (request) => set((state) => ({ refinementRequests: request?.trim() ? [...state.refinementRequests, request] : state.refinementRequests })),
  clearRefinementRequests: () => set({ refinementRequests: [] }),
  setSteps: (steps) => set({ steps }),
  setError: (error) => {
    set({ error });
    if (error) {
      setTimeout(() => {
        // Only clear the error if it's still the same one
        if (get().error === error) {
          set({ error: null });
        }
      }, 5000); // 5 seconds
    }
  },
  clearWorkflow: () => set({ ...initialState }),
  loadInitialWorkflow: (data) => {
    console.warn('[WorkflowStore] loadInitialWorkflow called - CLEARING stepUploadedMediaFiles!');
    const initialInputValues: Record<string, Record<string, any>> = {};
    data.steps.forEach(step => {
      if (step.component_type === 'input_text' && step.required_parameters) {
        initialInputValues[step.id] = {};
        step.required_parameters.forEach(param => {
          initialInputValues[step.id][param.key] = param.default_value !== undefined ? param.default_value : ''; 
        });
      }
    });
    
    // Clean up stale selections from loaded steps (selections with mediaIds from previous sessions)
    // Since stepUploadedMediaFiles is being cleared, any existing selections are stale
    const cleanedSteps = data.steps.map(step => {
      if (!step.selections || step.selections.length === 0) return step;
      
      // Keep only selections without mediaId (generic/legacy) or clear all since no media is loaded yet
      const hasMediaIds = step.selections.some((sel: any) => !!sel?.mediaId);
      if (hasMediaIds) {
        console.log(`[WorkflowStore] Clearing ${step.selections.length} stale selections from step "${step.id}" on workflow load`);
        return { ...step, selections: [], preloaded_editor_selections: [] };
      }
      return step;
    });
    
    // Derive request fields from either legacy string or new structured payload
    const req = data.request as any;
    const original = (req && typeof req === 'object') ? (req.user_request || '') : (typeof req === 'string' ? req : '');
    const refinements = (req && typeof req === 'object' && Array.isArray(req.refinement_requests)) ? req.refinement_requests : [];
    set({
      workflowId: data.workflowId,
      workflowName: data.workflowName,
      // Ensure we keep the original request stable in both current and initial on first load
      currentRequest: original,
      initialRequest: original,
      refinementRequests: refinements,
      steps: cleanedSteps,
      isLoading: false,
      error: null,
      stepInputValues: initialInputValues,
      stepUploadedMediaFiles: {},
      activeMedia: null,
      graphSpec: null,
      stepNodeMap: {},
      nodeStatusById: {},
      hasExecuted: false,
    });
  },
  fetchNewWorkflowPlan: async (request) => {
    if (!request.trim()) {
      set({ error: 'Request cannot be empty.' });
      return;
    }
    set({ isLoading: true, error: null });
    try {
      // Use the generateWorkflow function from workflowService
      const response = await generateWorkflow(request);
      
      if (!response.success) {
        throw new Error(response.error || response.message || 'Failed to generate workflow steps.');
      }
      
      if (!response.steps || response.steps.length === 0) {
        throw new Error('No workflow steps were generated.');
      }

      // Initialize stepInputValues for the new workflow
      const initialStepInputValues: Record<string, Record<string, any>> = {};
      response.steps.forEach(step => {
        if (step.component_type === 'input_text' && step.required_parameters) {
          initialStepInputValues[step.id] = {};
          step.required_parameters.forEach(param => {
            initialStepInputValues[step.id][param.key] = param.default_value !== undefined ? param.default_value : '';
          });
        }
      });

      console.warn('[WorkflowStore] fetchNewWorkflowPlan succeeded - CLEARING stepUploadedMediaFiles!');
      set({
        workflowId: response.workflow_id,
        workflowName: response.workflow_name,
        steps: response.steps,
        initialRequest: request, // Update initialRequest to the one that generated these steps
        currentRequest: request, // Reset currentRequest to reflect the new plan's origin
        isLoading: false,
        error: null,
        stepInputValues: initialStepInputValues, // Initialize input values for the new steps
        stepUploadedMediaFiles: {}, // Clear media pool for new workflow plan
        activeMedia: null, // Reset active media
        graphSpec: null,
        stepNodeMap: {},
        nodeStatusById: {},
        refinementRequests: [],
        hasExecuted: false,
      });
    } catch (error: any) {
      console.error('Failed to fetch new workflow plan:', error);
      set({ isLoading: false, error: error.message || 'Failed to generate new workflow plan.' });
    }
  },
  setStepInputValue: (stepId, paramKey, value) => set(state => ({
    stepInputValues: {
      ...state.stepInputValues,
      [stepId]: {
        ...state.stepInputValues[stepId],
        [paramKey]: value,
      },
    },
  })),


  clearStepSpecificData: () => set({
    stepInputValues: {},
    stepUploadedMediaFiles: {},
    activeMedia: null,
  }),

  // Actions for managing step-specific uploaded media files
  addUploadedMediaFiles: (stepId: string, mediaFilesToAdd: UploadedMediaFile[]) => set(state => {
    const stepMedia = { ...(state.stepUploadedMediaFiles[stepId] || {}) };
    mediaFilesToAdd.forEach(mf => {
      stepMedia[mf.id] = mf;
    });
    return {
      stepUploadedMediaFiles: {
        ...state.stepUploadedMediaFiles,
        [stepId]: stepMedia,
      },
    };
  }),

  removeUploadedMediaFile: (stepId: string, mediaIdToRemove: string) => set(state => {
    const stepMedia = { ...(state.stepUploadedMediaFiles[stepId] || {}) };
    delete stepMedia[mediaIdToRemove];
    
    let newActiveMedia = state.activeMedia;
    if (state.activeMedia && state.activeMedia.stepId === stepId && state.activeMedia.mediaId === mediaIdToRemove) {
      newActiveMedia = { stepId, mediaId: null }; // Or set to another file if desired, or nullify if step matches
    }

    return {
      stepUploadedMediaFiles: {
        ...state.stepUploadedMediaFiles,
        [stepId]: stepMedia,
      },
      activeMedia: newActiveMedia,
    };
  }),

  setActiveMedia: (stepId: string, mediaId: string | null) => set(state => {
    if (mediaId && (!state.stepUploadedMediaFiles[stepId] || !state.stepUploadedMediaFiles[stepId][mediaId])) {
      console.warn(`setActiveMedia: Media ID "${mediaId}" not found in step "${stepId}". Not setting active media.`);
      return {}; // Do not change state if ID is invalid for the step
    }
    return { activeMedia: { stepId, mediaId } };
  }),

  // Graph + node status actions
  setGraphSpec: (graph) => set({ graphSpec: graph }),
  mergeGraphSpec: (graph) => set((state) => {
    // Preserve statuses for nodes that still exist in the new graph
    try {
      const nodes: any[] = Array.isArray((graph as any)?.graph?.nodes)
        ? (graph as any).graph.nodes
        : (Array.isArray((graph as any)?.nodes) ? (graph as any).nodes : []);
      const newIds = new Set<string>(
        (nodes || []).map((n: any) => String(n?.id ?? n?.node_id ?? '')).filter(Boolean)
      );
      const preserved: Record<string, NodeStatus> = {};
      for (const [nid, st] of Object.entries(state.nodeStatusById || {})) {
        if (newIds.has(nid)) preserved[nid] = st as NodeStatus;
      }
      return { graphSpec: graph, nodeStatusById: preserved };
    } catch {
      return { graphSpec: graph } as any;
    }
  }),
  setStepNodeMap: (map) => set({ stepNodeMap: map }),
  setNodeStatus: (nodeId, status) => set(state => ({
    nodeStatusById: { ...state.nodeStatusById, [nodeId]: status },
  })),
  setNodeStatuses: (statuses) => set(state => ({
    nodeStatusById: { ...state.nodeStatusById, ...statuses },
  })),
  clearNodeStatuses: () => set({ nodeStatusById: {} }),
  setHasExecuted: (v: boolean) => set({ hasExecuted: v }),

}));
