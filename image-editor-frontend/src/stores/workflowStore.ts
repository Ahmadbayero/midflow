import { create } from 'zustand';
import { Step, WorkflowRequestPayload } from '../types/workflow';
import { UploadedMediaFile } from '../types/media'; // Use UploadedMediaFile from types/media
import { generateWorkflow } from '../services/workflowService';
import { normalizeWorkflowSteps } from '@/lib/workflowStepPresentation';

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
  graphDirty: boolean;
  // Indicates if the current workflow has been executed at least once
  hasExecuted: boolean;
  // Indicates whether this workflow has persisted full data (media/masks) in Supabase
  hasPersistedData: boolean;
  // Indicates whether there are unsaved changes compared to the last persisted state
  hasUnsavedChanges: boolean;
  // ID of the template this workflow was created from (if any)
  sourceTemplateId: string | null;
  // Optional id of the curated template variation used to create this workflow.
  sourceTemplateVariationId?: string | null;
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
  loadInitialWorkflow: (data: { workflowId: string; workflowName: string; request: string | WorkflowRequestPayload; steps: Step[]; options?: { preserveMediaAndSelections?: boolean } }) => void;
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
  setGraphDirty: (v: boolean) => void;
  setHasExecuted: (v: boolean) => void;
  setHasPersistedData: (v: boolean) => void;
  setHasUnsavedChanges: (v: boolean) => void;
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
  graphDirty: false,
  hasExecuted: false,
  hasPersistedData: false,
  hasUnsavedChanges: false,
  sourceTemplateId: null,
  sourceTemplateVariationId: null,
};

export const useWorkflowStore = create<WorkflowState & WorkflowActions>((set, get) => ({
  ...initialState,
  setWorkflowId: (id) => set({ workflowId: id }),
  setWorkflowName: (name) => set({ workflowName: name }),
  setCurrentRequest: (request) => set({ currentRequest: request }),
  setInitialRequest: (request) => set({ initialRequest: request }),
  addRefinementRequest: (request) => set((state) => ({ refinementRequests: request?.trim() ? [...state.refinementRequests, request] : state.refinementRequests })),
  clearRefinementRequests: () => set({ refinementRequests: [] }),
  setSteps: (steps) => set((state) => {
    const normalizedSteps = normalizeWorkflowSteps(steps || []);
    const nextValues: Record<string, Record<string, any>> = { ...(state.stepInputValues || {}) };
    normalizedSteps.forEach(step => {
      const cur = { ...(nextValues[step.id] || {}) };
      if (Array.isArray(step.required_parameters) && step.required_parameters.length > 0) {
        step.required_parameters.forEach(param => {
          const k = param.key;
          if (cur[k] === undefined) {
            cur[k] = param.default_value !== undefined ? param.default_value : '';
          }
        });
      }
      const advancedDefaults = (step as any)?.advanced_defaults;
      if (advancedDefaults && typeof advancedDefaults === 'object') {
        Object.entries(advancedDefaults).forEach(([key, value]) => {
          if (cur[key] === undefined) {
            cur[key] = value;
          }
        });
      }
      nextValues[step.id] = cur;
    });
    return { steps: normalizedSteps, stepInputValues: nextValues, hasUnsavedChanges: true } as any;
  }),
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
    const normalizedSteps = normalizeWorkflowSteps(data.steps || []);
    // loadInitialWorkflow resets stepUploadedMediaFiles to ensure clean state
    const initialInputValues: Record<string, Record<string, any>> = {};
    normalizedSteps.forEach(step => {
      initialInputValues[step.id] = initialInputValues[step.id] || {};
      if (Array.isArray(step.required_parameters) && step.required_parameters.length > 0) {
        step.required_parameters.forEach(param => {
          initialInputValues[step.id][param.key] = param.default_value !== undefined ? param.default_value : '';
        });
      }
      const advancedDefaults = (step as any)?.advanced_defaults;
      if (advancedDefaults && typeof advancedDefaults === 'object') {
        Object.entries(advancedDefaults).forEach(([key, value]) => {
          if (initialInputValues[step.id][key] === undefined) {
            initialInputValues[step.id][key] = value;
          }
        });
      }
    });

    let cleanedSteps: Step[];
    if (data.options && data.options.preserveMediaAndSelections) {
      // For persisted workflows loaded from the backend, keep media and selections as-is.
      // Heavy mask data has already been pruned on the server.
      cleanedSteps = normalizedSteps;
    } else {
      // Clean up stale selections from loaded steps (selections with mediaIds from previous sessions)
      // Since stepUploadedMediaFiles is being cleared, any existing selections are stale
      cleanedSteps = normalizedSteps.map(step => {
        // Start with a copy and clear any generated media from previous runs
        const s: any = { ...step };
        if (Array.isArray(s.media) && s.media.length > 0) {
          s.media = [];
        }
        // Clean selections tied to previous media
        if (Array.isArray(s.selections) && s.selections.length > 0) {
          const hasMediaIds = s.selections.some((sel: any) => !!sel?.mediaId);
          if (hasMediaIds) {
            console.log(`[WorkflowStore] Clearing ${s.selections.length} stale selections from step "${s.id}" on workflow load`);
            s.selections = [];
            s.preloaded_editor_selections = [];
          }
        }
        return s as typeof step;
      });
    }

    // Derive request fields from either legacy string or new structured payload
    const req = data.request as any;
    const original = (req && typeof req === 'object') ? (req.user_request || '') : (typeof req === 'string' ? req : '');
    const refinements = (req && typeof req === 'object' && Array.isArray(req.refinement_requests)) ? req.refinement_requests : [];
    const sourceTemplateId = (req && typeof req === 'object' && req.source_template_id) ? req.source_template_id : null;
    const sourceTemplateVariationId = (req && typeof req === 'object' && req.source_template_variation_id) ? req.source_template_variation_id : null;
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
      graphDirty: false,
      hasExecuted: false,
      hasPersistedData: !!(data.options && data.options.preserveMediaAndSelections),
      hasUnsavedChanges: false,
      sourceTemplateId,
      sourceTemplateVariationId,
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

      const normalizedSteps = normalizeWorkflowSteps(response.steps || []);

      // Initialize stepInputValues for the new workflow
      const initialStepInputValues: Record<string, Record<string, any>> = {};
      normalizedSteps.forEach(step => {
        initialStepInputValues[step.id] = initialStepInputValues[step.id] || {};
        if (Array.isArray(step.required_parameters) && step.required_parameters.length > 0) {
          step.required_parameters.forEach(param => {
            initialStepInputValues[step.id][param.key] = param.default_value !== undefined ? param.default_value : '';
          });
        }
        const advancedDefaults = (step as any)?.advanced_defaults;
        if (advancedDefaults && typeof advancedDefaults === 'object') {
          Object.entries(advancedDefaults).forEach(([key, value]) => {
            if (initialStepInputValues[step.id][key] === undefined) {
              initialStepInputValues[step.id][key] = value;
            }
          });
        }
      });

      console.warn('[WorkflowStore] fetchNewWorkflowPlan succeeded - CLEARING stepUploadedMediaFiles!');
      set({
        workflowId: response.workflow_id,
        workflowName: response.workflow_name,
        steps: normalizedSteps,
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
        graphDirty: false,
        hasExecuted: false,
        hasPersistedData: false,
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

    const next: any = {
      stepUploadedMediaFiles: {
        ...state.stepUploadedMediaFiles,
        [stepId]: stepMedia,
      },
    };

    // Also mirror uploaded media into the corresponding upload step's media array
    // so that uploads are persisted via the workflow steps payload.
    const steps = state.steps || [];
    const idx = steps.findIndex(s => s.id === stepId);
    if (idx !== -1) {
      const step = steps[idx];
      if (step.component_type === 'upload') {
        const sAny: any = step;
        const existingMedia: any[] = Array.isArray(sAny.media) ? sAny.media : [];
        const seen = new Set<string>();
        existingMedia.forEach((m: any) => {
          const key = String(m?.id || m?.url || '');
          if (key) seen.add(key);
        });
        const newItems = mediaFilesToAdd.map(mf => ({
          id: mf.id,
          name: mf.name,
          type: mf.type,
          url: mf.url,
          serverFilePath: mf.serverFilePath || mf.url,
          storage_ref: (mf as any).storage_ref || (mf.metadata as any)?.storage_ref,
          metadata: mf.metadata || {},
        }));
        const merged: any[] = [...existingMedia];
        newItems.forEach(item => {
          const key = String(item.id || item.url || '');
          if (!key || seen.has(key)) return;
          seen.add(key);
          merged.push(item);
        });
        next.steps = steps.map(s => (s.id === stepId ? ({ ...s, media: merged } as Step) : s));
      }
    }

    return { ...next, hasUnsavedChanges: true };
  }),

  removeUploadedMediaFile: (stepId: string, mediaIdToRemove: string) => set(state => {
    const normalize = (value: any): string => {
      const raw = typeof value === 'string' ? value.trim() : '';
      if (!raw) return '';
      try {
        if (raw.startsWith('http://') || raw.startsWith('https://')) {
          const u = new URL(raw);
          return `${u.origin}${u.pathname}`.toLowerCase();
        }
      } catch {
        // no-op
      }
      return raw.replace(/^\/+/, '').toLowerCase();
    };

    const extractStorageKey = (value: any): string => {
      if (typeof value !== 'string' || !value) return '';
      const raw = value.trim();
      if (!raw) return '';
      try {
        const asUrl = raw.startsWith('http://') || raw.startsWith('https://') ? new URL(raw).pathname : raw;
        const noQuery = asUrl.split('?')[0].split('#')[0];
        const signIdx = noQuery.indexOf('/storage/v1/object/sign/');
        const objectIdx = noQuery.indexOf('/storage/v1/object/');
        const baseIdx = signIdx >= 0 ? signIdx + '/storage/v1/object/sign/'.length : (objectIdx >= 0 ? objectIdx + '/storage/v1/object/'.length : -1);
        if (baseIdx < 0) return '';
        const rest = noQuery.slice(baseIdx).replace(/^\/+/, '');
        if (!rest) return '';
        // rest = <bucket>/<key>
        const slash = rest.indexOf('/');
        if (slash < 0) return '';
        return rest.slice(slash + 1).toLowerCase();
      } catch {
        return '';
      }
    };

    const target = String(mediaIdToRemove || '').trim();
    const targetNorm = normalize(target);
    const targetStorageKey = extractStorageKey(target);

    const buildCandidates = (obj: any): string[] => {
      const out: string[] = [];
      if (!obj) return out;
      const add = (v: any) => {
        const n = normalize(v);
        if (n) out.push(n);
      };
      add(obj?.id);
      add(obj?.media_id);
      add(obj?.mediaId);
      add(obj?.serverFileId);
      add(obj?.url);
      add(obj?.serverFilePath);
      add(obj?.uri);

      const key = obj?.storage_ref?.key || obj?.metadata?.storage_ref?.key;
      if (typeof key === 'string' && key.trim()) {
        out.push(key.trim().toLowerCase());
      }

      const parsedFromUrl = extractStorageKey(obj?.url) || extractStorageKey(obj?.serverFilePath) || extractStorageKey(obj?.uri);
      if (parsedFromUrl) out.push(parsedFromUrl);

      return out;
    };

    const shouldRemoveObj = (obj: any): boolean => {
      if (!targetNorm) return false;
      const candidates = buildCandidates(obj);
      return candidates.some((c) => c === targetNorm || (!!targetStorageKey && c === targetStorageKey));
    };

    const nextUploadedByStep: Record<string, Record<string, UploadedMediaFile>> = {};
    Object.entries(state.stepUploadedMediaFiles || {}).forEach(([sid, mediaMap]) => {
      const src = { ...(mediaMap || {}) };
      const filtered: Record<string, UploadedMediaFile> = {};
      Object.entries(src).forEach(([k, v]) => {
        if (!shouldRemoveObj(v) && normalize(k) !== targetNorm) {
          filtered[k] = v;
        }
      });
      nextUploadedByStep[sid] = filtered;
    });

    // Ensure the current step key remains present even if it had no prior entry.
    if (!nextUploadedByStep[stepId]) {
      nextUploadedByStep[stepId] = {};
    }

    let newActiveMedia = state.activeMedia;
    if (state.activeMedia?.mediaId) {
      const activeStepId = state.activeMedia.stepId;
      const activeMediaId = state.activeMedia.mediaId;
      const activeStillExists = !!nextUploadedByStep?.[activeStepId]?.[activeMediaId];
      if (!activeStillExists || normalize(activeMediaId) === targetNorm) {
        newActiveMedia = { stepId: activeStepId, mediaId: null };
      }
    }

    // Also remove from step.media arrays across ALL steps (upload and downstream steps)
    // This ensures the media is fully removed from the workflow
    const updatedSteps = (state.steps || []).map(step => {
      const sAny: any = step;
      if (Array.isArray(sAny.media)) {
        const filteredMedia = sAny.media.filter((m: any) => {
          return !shouldRemoveObj(m);
        });
        if (filteredMedia.length !== sAny.media.length) {
          return { ...step, media: filteredMedia } as Step;
        }
      }
      return step;
    });

    return {
      stepUploadedMediaFiles: nextUploadedByStep,
      activeMedia: newActiveMedia,
      steps: updatedSteps,
      hasUnsavedChanges: true,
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
  setGraphSpec: (graph) => set({ graphSpec: graph, graphDirty: false }),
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
      return { graphSpec: graph, nodeStatusById: preserved, graphDirty: false };
    } catch {
      return { graphSpec: graph, graphDirty: false } as any;
    }
  }),
  setGraphDirty: (v) => set({ graphDirty: v }),
  setStepNodeMap: (map) => set({ stepNodeMap: map }),
  setNodeStatus: (nodeId, status) => set(state => ({
    nodeStatusById: { ...state.nodeStatusById, [nodeId]: status },
  })),
  setNodeStatuses: (statuses) => set(state => ({
    nodeStatusById: { ...state.nodeStatusById, ...statuses },
  })),
  clearNodeStatuses: () => set({ nodeStatusById: {} }),
  setHasExecuted: (v: boolean) => set({ hasExecuted: v }),
  setHasPersistedData: (v: boolean) => set({ hasPersistedData: v }),
  setHasUnsavedChanges: (v: boolean) => set({ hasUnsavedChanges: v }),

}));
