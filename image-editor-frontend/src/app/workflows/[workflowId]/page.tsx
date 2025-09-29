'use client'

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter, useParams } from 'next/navigation';
import Header from '@/components/Header';
import { useAuth } from '@/context/AuthProvider';
import { useSelectionStore, useMediaStore } from '@/stores';
import { useWorkflowStore } from '@/stores/workflowStore';
import { PlusIcon, AlertCircleIcon, LoaderIcon, ArrowRightIcon, PlayIcon, AlertOctagonIcon, CheckCircleIcon, ChevronDownIcon } from 'lucide-react'; 
import {
  generateWorkflow, 
  executeWorkflow, 
  uploadFile, 
  refineWorkflow, 
  UploadedMediaContext, 
  WorkflowResponse,
  autoMaskAndSelect,
  AutoMaskAndSelectRequest,
  TargetImage,
  saveWorkflow,
  updateWorkflow,
  executeWorkflowStep,
  getTaskStatus,
  getWorkflow,
  HttpError,
} from '../../../services/workflowService'; 
import { Step, Workflow } from '../../../types/workflow';
import { Button } from "@/components/ui/button";
import { UploadedMediaFile, SelectionArea } from '../../../types/media';
import { StepCard } from '../../../components/workflow/StepCard';
import StepperSidebar from '../../../components/workflow/StepperSidebar';
import ModernEditor from '@/components/ModernEditor'; 
import { useWorkflowEditor } from '@/hooks/useWorkflowEditor';

export default function WorkflowPage() {
  const router = useRouter();
  const params = useParams();
  const workflowIdFromUrl = params ? (Array.isArray(params.workflowId) ? params.workflowId[0] : params.workflowId) : null;
  const { isAnonymous } = useAuth();

  const {
    workflowId,
    workflowName,
    currentRequest,
    initialRequest,
    refinementRequests,
    steps,
    isLoading,
    error: workflowError,
    setCurrentRequest,
    fetchNewWorkflowPlan,
    loadInitialWorkflow,
    setSteps: setWorkflowStoreSteps,
    stepInputValues, 
    setStepInputValue,
    stepUploadedMediaFiles,
    activeMedia,
    addUploadedMediaFiles,
    addRefinementRequest,
    removeUploadedMediaFile,
    setActiveMedia,
    clearWorkflow,
    // Graph + node status (store)
    setGraphSpec: setGraphSpecStore,
    mergeGraphSpec,
    stepNodeMap,
    setStepNodeMap,
    nodeStatusById,
    setNodeStatus,
    setNodeStatuses,
  } = useWorkflowStore();

  const [editingStepId, setEditingStepId] = useState<string | null>(null);
  const [errorSuggestions, setErrorSuggestions] = useState<string[]>([]);
  const [refiningStepId, setRefiningStepId] = useState<string | null>(null);
  const [isWorkflowValid, setIsWorkflowValid] = useState<boolean>(false);
  const [uploadingStates, setUploadingStates] = useState<Record<string, boolean>>({});
  const [uploadErrors, setUploadErrors] = useState<Record<string, string | null>>({});
  const [completedSteps, setCompletedSteps] = useState<Set<string>>(new Set()); 
  const [stepExecutionStatus, setStepExecutionStatus] = useState<Record<string, 'running' | 'success' | 'error' | null>>({});
  const [workflowAction, setWorkflowAction] = useState<'create' | 'refine'>('refine'); 
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const dropdownRef = React.createRef<HTMLDivElement>();
  
  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [executionResult, setExecutionResult] = useState<any>(null);
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isAutoSaving, setIsAutoSaving] = useState<boolean>(false);
  // Keep the latest materialized PlanV2 from refine/execute to enable iterative refinement
  const [graphSpec, setGraphSpec] = useState<any | null>(null);
  // Upload/credits modal
  const [quotaModal, setQuotaModal] = useState<{ visible: boolean; title: string; message: string; showSignIn: boolean; showBuy: boolean }>(() => ({ visible: false, title: '', message: '', showSignIn: false, showBuy: false }));
  const hasInitializedRef = useRef(false);
  const autoSaveInFlightRef = useRef(false);
  const refiningRef = useRef(false);
  // Track polling intervals per step to avoid leaks and allow cancellation
  const pollingIntervalsRef = useRef<Record<string, ReturnType<typeof setInterval>>>({});
  const POLL_INTERVAL_MS = 2000;
  const MAX_POLL_MS = 9 * 60 * 1000; // 9 minutes, aligned with backend proxy timeout

  // Hook: workflow editor state and actions
  const {
    isEditorOpen,
    editorMediaFile,
    editorInitialSelections,
    currentEditorStep,
    editorActiveTool,
    openEditor: openEditorFromHook,
    confirmEditor,
    cancelEditor,
  } = useWorkflowEditor({
    steps,
    setWorkflowStoreSteps,
    setGlobalWorkflowError: (message: string, suggestions?: string[]) => {
      useWorkflowStore.setState({ error: message });
      if (suggestions && suggestions.length) {
        setErrorSuggestions(suggestions);
      }
    },
  });

  const handleSaveWorkflow = async () => {
    if (steps.length === 0) {
      setSaveError('Nothing to save. Generate or refine a workflow first.');
      setSaveMessage(null);
      return;
    }
    setIsSaving(true);
    setSaveError(null);
    setSaveMessage(null);
    try {
      const desiredName = (workflowName && workflowName.trim().length > 0)
        ? workflowName.trim()
        : (currentRequest && currentRequest.trim().length > 0)
          ? currentRequest.trim().slice(0, 80)
          : 'Untitled Workflow';
      const payload = {
        name: desiredName,
        request: {
          user_request: initialRequest || currentRequest || '',
          refinement_requests: refinementRequests || [],
        },
        steps: steps,
        graph_spec: graphSpec || undefined,
        perform_uploads: true,
      } as any;
      // Try UPDATE first if we have an ID; if backend returns 404, fall back to CREATE
      let saved;
      if (workflowId) {
        try {
          saved = await updateWorkflow(workflowId, payload);
        } catch (err: any) {
          if ((err instanceof HttpError && err.status === 404) || (typeof err?.status === 'number' && err.status === 404) || (typeof err?.message === 'string' && err.message.includes('404'))) {
            console.log('[handleSaveWorkflow] Workflow not found, creating new workflow instead');
            saved = await saveWorkflow(payload);
          } else {
            throw err;
          }
        }
      } else {
        saved = await saveWorkflow(payload);
      }
      if (saved && saved.id) {
        useWorkflowStore.getState().setWorkflowId(saved.id);
        useWorkflowStore.getState().setWorkflowName(saved.name || desiredName);
        // IMPORTANT: Do NOT overwrite local steps on manual save to preserve rich mask data
        // and user edits. Backend may prune heavy payloads during upload.
        setSaveMessage(workflowId ? 'Workflow saved successfully.' : 'Workflow updated successfully.');
        try {
          localStorage.setItem('generatedWorkflow', JSON.stringify(saved));
        } catch {}
      } else {
        setSaveError('Save completed but response was unexpected.');
      }
    } catch (e: any) {
      setSaveError(e?.message || 'Failed to save workflow.');
    } finally {
      setIsSaving(false);
      setTimeout(() => setSaveMessage(null), 3000);
    }
  };

  const autoSaveGeneratedWorkflow = async (options?: {
    name?: string;
    request?: string | { user_request: string; refinement_requests: string[] };
    steps?: Step[];
    persistToLocalStorage?: boolean;
  }) => {
    const state = useWorkflowStore.getState();
    const stepsToSave = options?.steps ?? state.steps;
    if (!stepsToSave || stepsToSave.length === 0) return;
    if (autoSaveInFlightRef.current) return;
    autoSaveInFlightRef.current = true;

    setIsAutoSaving(true);
    try {
      const desiredName = (options?.name && options.name.trim().length > 0)
        ? options.name.trim()
        : (state.workflowName && state.workflowName.trim().length > 0)
          ? state.workflowName.trim()
          : (options?.request && (typeof options.request === 'string' ? options.request : options.request.user_request)?.trim().length > 0)
            ? (typeof options.request === 'string' ? options.request : options.request.user_request).trim().slice(0, 80)
            : (state.currentRequest && state.currentRequest.trim().length > 0)
              ? state.currentRequest.trim().slice(0, 80)
              : 'Untitled Workflow';

      const payload = {
        name: desiredName,
        request: {
          user_request: state.initialRequest || state.currentRequest || '',
          refinement_requests: state.refinementRequests || [],
        },
        steps: stepsToSave,
        graph_spec: graphSpec || undefined,
        perform_uploads: false,
      } as any;

      // Try UPDATE first if workflowId exists, but fall back to CREATE if workflow doesn't exist in DB
      let saved;
      if (state.workflowId) {
        try {
          saved = await updateWorkflow(state.workflowId, payload);
        } catch (error: any) {
          // If update fails with 404, the workflow doesn't exist in DB yet - create it instead
          if ((error instanceof HttpError && error.status === 404) || (typeof error?.status === 'number' && error.status === 404) || (typeof error?.message === 'string' && error.message.includes('404'))) {
            console.log('[autoSave] Workflow not found in DB, creating new workflow instead');
            saved = await saveWorkflow(payload);
          } else {
            throw error; // Re-throw other errors
          }
        }
      } else {
        saved = await saveWorkflow(payload);
      }
      if (saved && saved.id) {
        useWorkflowStore.getState().setWorkflowId(saved.id);
        useWorkflowStore.getState().setWorkflowName(saved.name || desiredName);
        // Do NOT overwrite local steps during autosave to avoid losing rich mask_data
        // when backend prunes heavy payloads (perform_uploads=false).
        try {
          const persist = options?.persistToLocalStorage !== false; 
          if (persist) {
            localStorage.setItem('generatedWorkflow', JSON.stringify(saved));
          }
        } catch {}
      } else {
        console.warn('Auto-save completed but response was unexpected:', saved);
      }
    } catch (e) {
      console.error('Auto-save failed:', e);
    } finally {
      setIsAutoSaving(false);
      autoSaveInFlightRef.current = false;
    }
  };

  // Selected step state for stepper sidebar layout
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);

  // Helper function to check if a step is completed
  const isStepCompleted = (step: Step): boolean => {
    // Prefer node-driven completion when mapping/status is available
    try {
      const nodeIds = (stepNodeMap && stepNodeMap[step.id]) || [];
      if (nodeIds.length > 0) {
        const allDone = nodeIds.every(nid => nodeStatusById?.[nid] === 'success' || nodeStatusById?.[nid] === 'skipped');
        if (allDone) return true;
      }
    } catch {}

    // Check different component types
    if (step.component_type === 'upload') {
      // Upload step is complete if files are uploaded
      return !!(stepUploadedMediaFiles[step.id] && Object.keys(stepUploadedMediaFiles[step.id]).length > 0);
    }
    
    if (step.component_type === 'input_text') {
      // Input step is complete if all required parameters have values
      const stepValues = stepInputValues[step.id] || {};
      return step.required_parameters.every(param => {
        const value = stepValues[param.key];
        return value && value.trim().length > 0;
      });
    }
    
    if (step.component_type === 'button_action') {
      // Button action steps that have been clicked/executed are considered complete
      // This includes auto mask steps that generate selections
      if (completedSteps.has(step.id)) {
        return true;
      }
      // For button actions that require editor input and generate selections,
      // also check if selections exist (for auto-generated mask steps)
      if (step.requires_editor_input && step.selections && step.selections.length > 0) {
        return true;
      }
      return false;
    }
    
    if (step.requires_editor_input) {
      // Editor step is complete if selections exist
      return !!(step.selections && step.selections.length > 0);
    }
    
    // Display info and other steps are always considered complete
    if (step.component_type === 'display_info') {
      return true;
    }
    
    return false;
  };

  const disabledStepIds = useMemo(() => {
    const disabledIds = new Set<string>();
    let foundIncomplete = false;
    
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      
      // If we've found an incomplete step, disable all subsequent steps
      if (foundIncomplete) {
        disabledIds.add(step.id);
      } else if (!isStepCompleted(step)) {
        // Found first incomplete step - don't disable it, but flag for subsequent steps
        foundIncomplete = true;
      }
    }
    
    return disabledIds;
  }, [steps, stepUploadedMediaFiles, stepInputValues, completedSteps, nodeStatusById, stepNodeMap]);

  // When node statuses are present, derive completedSteps from them to keep UI in sync with orchestrator
  useEffect(() => {
    if (!nodeStatusById || Object.keys(nodeStatusById).length === 0) return;
    try {
      const next = new Set<string>();
      for (const s of steps) {
        const ids = (stepNodeMap && stepNodeMap[s.id] && stepNodeMap[s.id].length > 0) ? stepNodeMap[s.id] : [s.id];
        const ok = ids.every(nid => nodeStatusById?.[nid] === 'success' || nodeStatusById?.[nid] === 'skipped');
        if (ok) next.add(s.id);
      }
      setCompletedSteps(next);
    } catch {}
  }, [steps, stepNodeMap, nodeStatusById]);

  // Initialize and sync selected step with steps and editor state
  useEffect(() => {
    if (steps.length === 0) {
      setSelectedStepId(null);
      return;
    }
    if (!selectedStepId || !steps.find(s => s.id === selectedStepId)) {
      setSelectedStepId(steps[0].id);
    }
  }, [steps]);

  useEffect(() => {
    if (currentEditorStep) {
      setSelectedStepId(currentEditorStep.id);
    }
  }, [currentEditorStep]);

  const selectedStep = useMemo(() => {
    if (steps.length === 0) return null;
    return steps.find(s => s.id === selectedStepId) || steps[0] || null;
  }, [steps, selectedStepId]);

  // Helper: set status for all nodes mapped to a step (falls back to stepId as nodeId)
  const setNodeStatusForStep = useCallback((sid: string, status: 'idle' | 'running' | 'success' | 'error' | 'skipped') => {
    try {
      const ids = (stepNodeMap && stepNodeMap[sid] && stepNodeMap[sid].length > 0) ? stepNodeMap[sid] : [sid];
      const updates: Record<string, any> = {};
      ids.forEach(nid => { updates[nid] = status; });
      setNodeStatuses(updates as any);
    } catch {}
  }, [stepNodeMap, setNodeStatuses]);

  // Ensure we have a default step->node mapping (identity) if planner hasn't supplied one yet
  useEffect(() => {
    if (!steps || steps.length === 0) return;
    try {
      const currentMap = stepNodeMap || {};
      const nextMap: Record<string, string[]> = { ...currentMap };
      let changed = false;
      for (const s of steps) {
        if (!nextMap[s.id] || nextMap[s.id].length === 0) {
          nextMap[s.id] = [s.id];
          changed = true;
        }
      }
      if (changed) setStepNodeMap(nextMap);
    } catch {}
  }, [steps, stepNodeMap, setStepNodeMap]);

  // Derive step->node mapping from graphSpec when available
  useEffect(() => {
    if (!graphSpec || !steps || steps.length === 0) return;
    try {
      const nodes: any[] = Array.isArray((graphSpec as any)?.graph?.nodes)
        ? (graphSpec as any).graph.nodes
        : (Array.isArray((graphSpec as any)?.nodes) ? (graphSpec as any).nodes : []);
      if (!Array.isArray(nodes) || nodes.length === 0) return;
      const candidateMap: Record<string, string[]> = {};
      for (const n of nodes) {
        const nid = String(n?.id ?? n?.node_id ?? '');
        if (!nid) continue;
        const meta = (n?.metadata ?? n?.meta ?? {}) as any;
        const sidRaw = meta?.ui_step_id ?? meta?.target_step_id ?? meta?.step_id ?? n?.step_id ?? n?.target_step_id;
        const sid = sidRaw ? String(sidRaw) : '';
        if (!sid) continue;
        // Only map to known steps
        if (!steps.find(s => s.id === sid)) continue;
        if (!candidateMap[sid]) candidateMap[sid] = [];
        if (!candidateMap[sid].includes(nid)) candidateMap[sid].push(nid);
      }
      if (Object.keys(candidateMap).length > 0) {
        // Merge with existing to preserve any prior mapping
        const prevMap = stepNodeMap || {};
        const merged: Record<string, string[]> = { ...prevMap };
        let hasChange = false;
        for (const [sid, list] of Object.entries(candidateMap)) {
          const existingSet = new Set<string>(merged[sid] || []);
          let sidChanged = false;
          for (const nid of list) {
            if (!existingSet.has(nid)) {
              existingSet.add(nid);
              sidChanged = true;
            }
          }
          if (sidChanged || !(sid in merged)) {
            merged[sid] = Array.from(existingSet);
            hasChange = true;
          }
        }
        if (hasChange) {
          setStepNodeMap(merged);
        }
      }
    } catch (e) {
      console.warn('[WorkflowPage] Failed to derive step-node map from graphSpec:', e);
    }
  }, [graphSpec, steps, stepNodeMap, setStepNodeMap]);

  const selectedMediaFilesForStep = useMemo(() => {
    if (!selectedStep) return [] as UploadedMediaFile[];
    const s: any = selectedStep as any;
    if (s.media && Array.isArray(s.media) && s.media.length > 0) {
      return s.media.map((m: any) => ({
        id: m.id || m.name,
        file: new File([], m.name, { type: m.type }),
        url: m.url,
        name: m.name,
        type: m.type,
        serverFilePath: m.serverFilePath,
      } as UploadedMediaFile));
    }
    return selectedStepId && stepUploadedMediaFiles[selectedStepId]
      ? Object.values(stepUploadedMediaFiles[selectedStepId])
      : [];
  }, [selectedStep, selectedStepId, stepUploadedMediaFiles]);

  const selectedActiveMediaFileForStep = useMemo(() => {
    if (!selectedStepId) return null;
    if (activeMedia && activeMedia.stepId === selectedStepId && activeMedia.mediaId && stepUploadedMediaFiles[selectedStepId]?.[activeMedia.mediaId]) {
      return stepUploadedMediaFiles[selectedStepId][activeMedia.mediaId];
    }
    return null;
  }, [activeMedia, selectedStepId, stepUploadedMediaFiles]);
  
  const handleReset = () => {
    const { clearAllSelections } = useSelectionStore.getState(); // Changed to clearAllSelections
    const { clearMedia } = useMediaStore.getState();
    
    clearAllSelections(); // Changed to clearAllSelections
    clearMedia();
  }
  
  // Load workflow by ID from URL if present to avoid re-creating/saving duplicates
  useEffect(() => {
    // Do not attempt to fetch when the URL param is the sentinel 'new'
    if (!workflowIdFromUrl || workflowIdFromUrl === 'new') return;
    // Guard against StrictMode double-invoke and duplicate initializations
    if (hasInitializedRef.current) return;
    let cancelled = false;
    (async () => {
      try {
        const wf = await getWorkflow(workflowIdFromUrl);
        if (cancelled) return;
        if (wf && wf.id) {
          // Derive a safe workflow name and request when request may be structured
          const rawReq: any = (wf as any).request;
          const fallbackName = typeof rawReq === 'string' ? rawReq : (rawReq && typeof rawReq === 'object' && typeof rawReq.user_request === 'string' ? rawReq.user_request : 'Workflow');
          loadInitialWorkflow({
            workflowId: wf.id,
            workflowName: (wf as any).name || (wf as any).workflow_name || fallbackName,
            request: rawReq || '',
            steps: (wf as any).steps || [],
          });
          try {
            localStorage.setItem('generatedWorkflow', JSON.stringify(wf));
          } catch {}
          hasInitializedRef.current = true;
        }
      } catch (e) {
        console.error('Failed to fetch workflow by id:', e);
      }
    })();
    return () => { cancelled = true };
  }, [workflowIdFromUrl, loadInitialWorkflow]);
  
  useEffect(() => {
    // Guard against StrictMode double-mount and duplicate initialization
    if (hasInitializedRef.current) return;
    // If we're on a workflow detail route with an ID, do not auto-generate/save a new plan here.
    if (workflowIdFromUrl && workflowIdFromUrl !== 'new') {
      return;
    }
    // First check if there's a pre-generated workflow from the homepage
    const generatedWorkflow = localStorage.getItem('generatedWorkflow');
    
    if (generatedWorkflow && !initialRequest && steps.length === 0) {
      try {
        const workflowData = JSON.parse(generatedWorkflow);
        console.log('Loading pre-generated workflow from homepage', workflowData);
        
        // Load the workflow directly without making another API call
        // The API returns the workflow object directly, not wrapped in another object
        if (workflowData && workflowData.steps) {
          loadInitialWorkflow({
            workflowId: workflowData.id || 'workflow_' + Date.now(),
            workflowName: workflowData.name || 'Generated Workflow',
            request: workflowData.request || '',
            steps: workflowData.steps
          });
          
          // Clear the stored workflow after loading to prevent re-loading on refresh
          localStorage.removeItem('generatedWorkflow');
          
          // Load any stored media files
          const storedStepMedia = localStorage.getItem('stepUploadedMediaFiles');
          const storedActiveMedia = localStorage.getItem('activeMedia');
          
          if (storedStepMedia) {
            try {
              const parsedStepMedia = JSON.parse(storedStepMedia) as Record<string, Record<string, UploadedMediaFile>>;
              // Iterate through parsedStepMedia and add files to the store for each step
              for (const stepId in parsedStepMedia) {
                if (Object.prototype.hasOwnProperty.call(parsedStepMedia, stepId) && workflowData.steps.find((s: Step) => s.id === stepId)) {
                  const mediaFilesInStep = Object.values(parsedStepMedia[stepId]);
                  if (mediaFilesInStep.length > 0) {
                    addUploadedMediaFiles(stepId, mediaFilesInStep);
                  }
                }
              }

              if (storedActiveMedia) {
                const parsedActiveMedia = JSON.parse(storedActiveMedia) as { stepId: string; mediaId: string | null } | null;
                if (parsedActiveMedia && parsedActiveMedia.stepId && parsedActiveMedia.mediaId && 
                    parsedStepMedia[parsedActiveMedia.stepId]?.[parsedActiveMedia.mediaId]) {
                  setActiveMedia(parsedActiveMedia.stepId, parsedActiveMedia.mediaId);
                }
              }
            } catch (e) {
              console.error("Failed to parse stored media files:", e);
            }
          }

          // Auto-save immediately to obtain a stable workflow ID if none exists
          (async () => {
            if (!workflowData.id) {
              await autoSaveGeneratedWorkflow({
                name: workflowData.name || 'Generated Workflow',
                request: workflowData.request || '',
                steps: workflowData.steps,
                persistToLocalStorage: true,
              });
            }
          })();
          hasInitializedRef.current = true;
        }
      } catch (e) {
        console.error('Failed to parse generated workflow:', e);
      }
    } else {
      // Fallback: check for userTask to regenerate workflow on page refresh
      // This ensures workflow persists on refresh but avoids duplicate calls from homepage navigation
      const storedTask = localStorage.getItem('userTask');
      if (storedTask && !initialRequest && steps.length === 0) {
        console.log('No pre-generated workflow found, regenerating workflow for task:', storedTask);
        setCurrentRequest(storedTask);
        // Prevent duplicate regeneration in StrictMode
        hasInitializedRef.current = true;
        fetchNewWorkflowPlan(storedTask).then((workflow: Workflow | void) => {
          if (workflow && workflow.steps) {
            // Load media files if they exist
            const storedStepMedia = localStorage.getItem('stepUploadedMediaFiles');
            const storedActiveMedia = localStorage.getItem('activeMedia');
            
            if (storedStepMedia) {
              try {
                const parsedStepMedia = JSON.parse(storedStepMedia) as Record<string, Record<string, UploadedMediaFile>>;
                for (const stepId in parsedStepMedia) {
                  if (Object.prototype.hasOwnProperty.call(parsedStepMedia, stepId) && workflow.steps.find((s: Step) => s.id === stepId)) {
                    const mediaFilesInStep = Object.values(parsedStepMedia[stepId]);
                    if (mediaFilesInStep.length > 0) {
                      addUploadedMediaFiles(stepId, mediaFilesInStep);
                    }
                  }
                }

                if (storedActiveMedia) {
                  const parsedActiveMedia = JSON.parse(storedActiveMedia) as { stepId: string; mediaId: string | null } | null;
                  if (parsedActiveMedia && parsedActiveMedia.stepId && parsedActiveMedia.mediaId && 
                      parsedStepMedia[parsedActiveMedia.stepId]?.[parsedActiveMedia.mediaId]) {
                    setActiveMedia(parsedActiveMedia.stepId, parsedActiveMedia.mediaId);
                  }
                }
              } catch (e) {
                console.error("Failed to parse stored media files:", e);
              }
            }
          }
        }).then(async () => {
          // After generating new plan, auto-save to ensure stable workflow ID
          await autoSaveGeneratedWorkflow();
        });
      }
    }
  }, [initialRequest, steps, setCurrentRequest, fetchNewWorkflowPlan, loadInitialWorkflow, addUploadedMediaFiles, setActiveMedia, workflowIdFromUrl]);

  useEffect(() => {
    console.log('[WorkflowPage] Editor media file:', editorMediaFile);
    console.log('[WorkflowPage] Active Media:', activeMedia);
  }, [editorMediaFile, activeMedia]);

  const handlePrimaryAction = async () => {
    if (workflowAction === 'create') {
      await handleNewWorkflowRequest();
    } else {
      await handleRefineWorkflowRequest();
    }
  };

  const handleRefineWorkflowRequest = async () => {
    if (!currentRequest.trim() || steps.length === 0 || refiningRef.current) return;

    useWorkflowStore.setState({ isLoading: true, error: null });
    setErrorSuggestions([]);
    refiningRef.current = true;

    // Consolidate media contexts from all upload steps
    const mediaContexts: UploadedMediaContext[] = [];
    Object.values(stepUploadedMediaFiles).forEach(stepMedia => {
      Object.values(stepMedia).forEach(uploadedFile => {
        if (uploadedFile.serverFilePath && uploadedFile.metadata) { // Ensure essential data is present, using serverFilePath
          mediaContexts.push({
            source_step_id: steps.find(s => s.component_type === 'upload' && stepUploadedMediaFiles[s.id]?.[uploadedFile.id])?.id || '', // Attempt to find the correct source_step_id
            file_path_on_server: uploadedFile.serverFilePath, // Corrected field name and value
            original_file_name: uploadedFile.name,
            media_type: uploadedFile.type,
            width: uploadedFile.metadata.width,
            height: uploadedFile.metadata.height,
          });
        }
      });
    });

    try {
    // Build a minimal steps payload to keep request size small
    const minimalSteps = steps.map((s) => ({
      id: s.id,
      title: s.title,
      description: s.description,
      component_type: s.component_type,
      required_parameters: Array.isArray(s.required_parameters) ? s.required_parameters : [],
      requires_editor_input: s.requires_editor_input ?? undefined,
      editor_mode: s.editor_mode ?? undefined,
      editor_prompt: s.editor_prompt ?? undefined,
      preloaded_editor_selections: s.preloaded_editor_selections ?? undefined,
      // intentionally omit heavy fields like selections.mask_data, media, uploaded_media
    }));

    addRefinementRequest(currentRequest);
    const refinedWorkflow = await refineWorkflow({
      original_task: initialRequest, // always use the original user request
      refinement_request: currentRequest,
      current_workflow_steps: minimalSteps as any,
      media_contexts: mediaContexts,
      // Optionally, include previous graph_spec if available
      // @ts-ignore ensure backend route accepts it
      previous_graph_spec: graphSpec || undefined,
    } as any);

    if (refinedWorkflow && (refinedWorkflow as any).graph_spec) {
      setGraphSpec((refinedWorkflow as any).graph_spec);
      try { mergeGraphSpec((refinedWorkflow as any).graph_spec); } catch {}
      try {
        const g = (refinedWorkflow as any).graph_spec;
        const n = Array.isArray(g?.graph?.nodes) ? g.graph.nodes.length : 0;
        const e = Array.isArray(g?.graph?.edges) ? g.graph.edges.length : 0;
        console.log(`[WorkflowPage] Refine returned graph_spec with ${n} node(s).`);
      } catch {}
    }

    if (refinedWorkflow && refinedWorkflow.steps) {
      // For now keep steps as returned (often unchanged). Advanced step synthesis can be added later.
      setWorkflowStoreSteps(refinedWorkflow.steps);
      useWorkflowStore.setState({ isLoading: false });
      // Persist refined steps + graph to DB immediately to avoid empty graph_spec rows
      try {
        const wfId = useWorkflowStore.getState().workflowId;
        if (wfId) {
          const desiredName = (useWorkflowStore.getState().workflowName || 'Untitled Workflow');
          await updateWorkflow(wfId, {
            name: desiredName,
            request: {
              user_request: initialRequest || '',
              refinement_requests: useWorkflowStore.getState().refinementRequests || [],
            },
            steps: refinedWorkflow.steps,
            graph_spec: (refinedWorkflow as any).graph_spec || graphSpec || {},
            perform_uploads: false,
          } as any);
        }
      } catch (e) {
        console.warn('[WorkflowPage] Autosave after refine failed:', e);
      }
    } else if ((refinedWorkflow as any)?.success === true) {
      // Success but no steps provided, keep current steps and just store graph
      useWorkflowStore.setState({ isLoading: false });
    } else if (refinedWorkflow && (refinedWorkflow as any).reason) { // WorkflowGenerationFailed
      useWorkflowStore.setState({ error: (refinedWorkflow as any).reason, isLoading: false });
      if ((refinedWorkflow as any).suggestions) {
        setErrorSuggestions((refinedWorkflow as any).suggestions);
      }
    } else {
      throw new Error('Invalid response from workflow refinement');
    }
    } catch (error: any) {
      console.error("Error refining workflow:", error);
      useWorkflowStore.setState({ error: error.message || 'Failed to refine workflow.', isLoading: false });
    } finally {
      refiningRef.current = false;
    }
  };

  const handleNewWorkflowRequest = async () => {
    if (currentRequest.trim()) {
      // First, clear the entire workflow store to prevent conflicts with the new workflow
      console.log('[WorkflowPage] Clearing previous workflow state before generating new workflow');
      clearWorkflow();
      
      localStorage.setItem('userTask', currentRequest); // Update localStorage for persistence
      await fetchNewWorkflowPlan(currentRequest);
      // Immediately auto-save to obtain a stable workflow ID for uploads
      await autoSaveGeneratedWorkflow();
      
      // Resetting local UI state related to steps if necessary
      setEditingStepId(null);
      cancelEditor(); // This will handle resetting editor-specific states like isEditorOpen, currentEditorStep, etc.
      setValidationErrors({});
      setExecutionResult(null);
    }
  };

  // The erroneously inserted handleEditStep function is removed. The correct one is below, which sets editingStepId.
  // The actual editor opening is handled by the 'openEditor' function passed to StepCard's onEdit prop.
  const handleSaveStep = (stepId: string, newTitle: string, newDescription: string) => {
    setWorkflowStoreSteps(steps.map(s => s.id === stepId ? { ...s, title: newTitle, description: newDescription } : s));
    setEditingStepId(null)
  }
  
  const handleEditStep = (stepId: string) => { // This function is for UI state (e.g. inline editing of step title/desc)
    setEditingStepId(stepId);
  };

  const handleDeleteStep = (stepId: string) => {
    const updatedSteps = steps.filter(step => step.id !== stepId);
    setWorkflowStoreSteps(updatedSteps);
    if (editingStepId === stepId) {
      setEditingStepId(null)
    }
  }

  const handleChangeType = (targetId: string, newType: Step['component_type']) => {
    const updated = steps.map(s => {
      if (s.id !== targetId) return s;
      // Provide sensible defaults per type
      const base: Step = { ...s, component_type: newType } as Step;
      if (newType === 'input_text') {
        return { 
          ...base,
          required_parameters: base.required_parameters?.length ? base.required_parameters : [{ key: 'prompt', label: 'Prompt', default_value: '' }],
          requires_editor_input: false,
        } as Step;
      }
      if (newType === 'upload') {
        return {
          ...base,
          allowed_file_types: base.allowed_file_types && base.allowed_file_types.length ? base.allowed_file_types : ['image'],
          max_files: typeof base.max_files === 'number' ? base.max_files : 10,
        } as Step;
      }
      if (newType === 'button_action') {
        return {
          ...base,
          requires_editor_input: !!base.requires_editor_input,
        } as Step;
      }
      if (newType === 'download') {
        // Download is a terminal display step; no params
        return { ...base, required_parameters: [] } as Step;
      }
      // display_info or unknown
      return { ...base, required_parameters: [] } as Step;
    });
    setWorkflowStoreSteps(updated);
  };

  const handleInputChange = (stepId: string, parameterKey: string, value: string) => {
    setStepInputValue(stepId, parameterKey, value);
  };

  // Define FileUploadResponse interface (assuming structure from workflowService.ts)
interface FileUploadResponse {
  success: boolean;
  file_id?: string;
  file_path?: string;
  original_filename?: string;
  message?: string;
  metadata?: any; 
}

type UploadErrorResult = { error: true; message: string; originalFile: File };

function isUploadError(result: FileUploadResponse | UploadErrorResult): result is UploadErrorResult {
  return (result as UploadErrorResult).error === true;
}

const handleFilesChange = async (stepId: string, files: File[]) => {
    if (!files || files.length === 0) {
      console.warn('No files selected for upload.');
      return;
    }

    if (isAutoSaving) {
      setUploadErrors((prev) => ({ ...prev, [stepId]: 'Workflow is being saved. Please retry upload in a moment.' }));
      return;
    }

    if (!workflowId) {
      console.error('Cannot upload file: workflowId is missing.');
      setUploadErrors((prev) => ({ ...prev, [stepId]: 'Workflow ID is missing. Please create or load a workflow first.' }));
      return;
    }

    const filesArray = Array.from(files);
    setUploadingStates((prev: Record<string, boolean>) => ({ ...prev, [stepId]: true }));
    setUploadErrors((prev: Record<string, string | null>) => ({ ...prev, [stepId]: null }));

    const uploadPromises = filesArray.map(file => 
      uploadFile(file, workflowId, stepId)
        .then(response => response as FileUploadResponse)
    );

    try {
      const results: (FileUploadResponse | UploadErrorResult)[] = await Promise.all(uploadPromises);
      const successfulUploads: UploadedMediaFile[] = [];
      let localUploadErrors: string[] = [];
      let hitUnauthorized = false;
      let hitUploadLimit = false;

      const collectedMediaContexts: UploadedMediaContext[] = [];
      results.forEach(result => {
        if (isUploadError(result)) {
          const msg = result.message || '';
          const upper = msg.toUpperCase();
          if (upper.includes('UNAUTHORIZED') || upper.includes('401')) hitUnauthorized = true;
          if (upper.includes('UPLOAD LIMIT') || upper.includes('CREDIT')) hitUploadLimit = true;
          localUploadErrors.push(msg);
          console.warn(`Upload failed for ${result.originalFile?.name || ''}: ${msg}`);
        } else if ((result as any)?.success === false) {
          // Structured error body from uploadFile
          const body: any = result as any;
          const msg = body.message || '';
          const code = body.code as string | undefined;
          const upper = msg.toUpperCase();
          const isLimit = code === 'UPLOAD_LIMIT' || upper.includes('UPLOAD LIMIT') || upper.includes('CREDIT');
          if (isLimit) hitUploadLimit = true;
          if (code === 'UNAUTHORIZED' || upper.includes('UNAUTHORIZED') || upper.includes('401')) hitUnauthorized = true;
          localUploadErrors.push(msg || 'Upload failed');
        } else if (result.success && result.file_path) { // result is FileUploadResponse here
          const originalFile = filesArray.find(f => f.name === result.original_filename || f.name === result.file_path?.split('/').pop());
          if (originalFile) {
            const newUploadedFile: UploadedMediaFile = {
              id: result.file_id || `${stepId}_${originalFile.name}_${new Date().getTime()}`,
              file: originalFile,
              url: result.file_path.startsWith('http') ? result.file_path : `${window.location.origin}${result.file_path}`,
              name: originalFile.name,
              type: originalFile.type, // Keep original MIME type
              serverFilePath: result.file_path,
              serverFileId: result.file_id,
              metadata: result.metadata || {}
            };
            successfulUploads.push(newUploadedFile);
          } else {
            const errMsg = `Could not find original file for a successful upload result: ${JSON.stringify(result)}`;
            console.warn(errMsg);
            localUploadErrors.push(errMsg);
          }
        } else {
          // Handle cases where upload might not be an 'error' but not 'success' or missing file_path
          const errMsg = `Upload for a file was not successful or file_path missing: ${result.message || JSON.stringify(result)}`;
          console.warn(errMsg);
          localUploadErrors.push(result.message || 'Unknown upload issue');
        }
      });

      if (successfulUploads.length > 0) {
        // Call refinement for each successful upload that has dimensions
        successfulUploads.forEach(uploadedFile => {
          if (uploadedFile.metadata?.width && uploadedFile.metadata?.height) {
            const mediaContext: UploadedMediaContext = {
              source_step_id: stepId,
              file_path_on_server: uploadedFile.serverFilePath || uploadedFile.url, // Corrected field name
              original_file_name: uploadedFile.name, // Corrected field name
              media_type: uploadedFile.type, // Corrected field name
              width: uploadedFile.metadata.width as number,
              height: uploadedFile.metadata.height as number,
            };
            collectedMediaContexts.push(mediaContext);
          }
        });

        // Refinement will now be handled by user selection in the editor or other explicit actions.
        // if (collectedMediaContexts.length > 0) {
        //   triggerWorkflowRefinement(collectedMediaContexts);
        // }

        addUploadedMediaFiles(stepId, successfulUploads);
        const currentStepActiveMedia = activeMedia && activeMedia.stepId === stepId ? activeMedia.mediaId : null;
        if (successfulUploads[0] && !currentStepActiveMedia) {
          setActiveMedia(stepId, successfulUploads[0].id);
        }
      }

      if (localUploadErrors.length > 0) {
        setUploadErrors((prev: Record<string, string | null>) => ({ ...prev, [stepId]: localUploadErrors.join('; ') }));
      } else {
        setUploadErrors((prev: Record<string, string | null>) => ({ ...prev, [stepId]: null }));
      }

      // Show modal instead of auto-redirecting on quota/auth errors
      if (hitUnauthorized || hitUploadLimit) {
        const title = hitUnauthorized ? 'Sign in required' : 'Upload limit reached'
        const message = hitUnauthorized
          ? 'Please sign in to continue uploading and manage your credits.'
          : 'You have reached your free upload limit. Purchase credits on your dashboard to continue.'
        setQuotaModal({
          visible: true,
          title,
          message,
          showSignIn: isAnonymous || hitUnauthorized,
          showBuy: !isAnonymous && !hitUnauthorized,
        })
      }

    } catch (error: any) {
    console.error('Error processing upload results:', error);
    const msg: string = error?.message || ''
    setUploadErrors((prev: Record<string, string | null>) => ({ ...prev, [stepId]: msg || 'An unexpected error occurred during uploads.' }));
    // Also trigger modal here to handle cases where a rejected promise short-circuited Promise.all
    const upper = (msg || '').toUpperCase()
    const isUnauthorized = upper.includes('UNAUTHORIZED') || upper.includes('401') || (typeof error?.status === 'number' && error.status === 401)
    const isLimit = upper.includes('UPLOAD LIMIT') || upper.includes('CREDIT') || (typeof error?.status === 'number' && error.status === 403)
    if (isUnauthorized || isLimit) {
      const title = isUnauthorized ? 'Sign in required' : 'Upload limit reached'
      const message = isUnauthorized
        ? 'Please sign in to continue uploading and manage your credits.'
        : 'You have reached your free upload limit. Purchase credits on your dashboard to continue.'
      setQuotaModal({
        visible: true,
        title,
        message,
        showSignIn: isAnonymous || isUnauthorized,
        showBuy: !isAnonymous && !isUnauthorized,
      })
    }
  } finally {
    setUploadingStates((prev: Record<string, boolean>) => ({ ...prev, [stepId]: false }));
  }
};

  const handleFileDelete = (stepId: string, fileId: string) => {
    removeUploadedMediaFile(stepId, fileId);
  };

  // Helper: clear polling for a specific step
  const clearStepPolling = (sid: string) => {
    const timer = pollingIntervalsRef.current[sid];
    if (timer) {
      clearInterval(timer);
      delete pollingIntervalsRef.current[sid];
    }
  };

  // Poll Celery task status with robust handling of all states and timeouts
  const pollTaskStatus = async (taskId: string, stepId: string) => {
    // If an existing poll is running for this step, clear it first
    clearStepPolling(stepId);

    const startedAt = Date.now();
    console.log(`[pollTaskStatus] start poll: step=${stepId}, task=${taskId}`);

    const interval = setInterval(async () => {
      try {
        // Enforce max polling duration to prevent hanging forever
        const elapsed = Date.now() - startedAt;
        if (elapsed >= MAX_POLL_MS) {
          console.warn(`[pollTaskStatus] timeout reached for step=${stepId}, task=${taskId} after ${elapsed}ms`);
          clearStepPolling(stepId);
          setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
          return;
        }

        const statusResponse = await getTaskStatus(taskId);
        const state = statusResponse.state;
        console.log(`[pollTaskStatus] step=${stepId}, task=${taskId}, state=${state}`);

        if (state === 'SUCCESS') {
          clearStepPolling(stepId);
          setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'success' }));
          // Reflect completion in node-driven UI and completedSteps set
          setNodeStatusForStep(stepId, 'success');
          setCompletedSteps(prev => {
            const next = new Set(prev);
            next.add(stepId);
            return next;
          });
          console.log(`Task ${taskId} for step ${stepId} completed successfully.`, statusResponse.result);
          return;
        }
        if (state === 'FAILURE') {
          clearStepPolling(stepId);
          setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
          setNodeStatusForStep(stepId, 'error');
          console.error(`Task ${taskId} for step ${stepId} failed.`, statusResponse.error);
          return;
        }
        if (state === 'REVOKED') {
          // Treat cancellation as terminal error for UI purposes
          clearStepPolling(stepId);
          setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
          setNodeStatusForStep(stepId, 'error');
          console.warn(`Task ${taskId} for step ${stepId} was revoked.`);
          return;
        }
        if (state === 'RETRY') {
          // Explicitly handle retry as in-progress. Keep polling.
          // Optionally surface a hint in logs.
          setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'running' }));
          setNodeStatusForStep(stepId, 'running');
          console.info(`Task ${taskId} for step ${stepId} is retrying...`);
          return;
        }
        // PENDING/STARTED or other in-progress states: keep polling
        setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'running' }));
        setNodeStatusForStep(stepId, 'running');
      } catch (error) {
        clearStepPolling(stepId);
        setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
        setNodeStatusForStep(stepId, 'error');
        console.error(`Error polling task status for step ${stepId}:`, error);
      }
    }, POLL_INTERVAL_MS);

    // Store interval for cleanup/cancel
    pollingIntervalsRef.current[stepId] = interval;
  };

  // Cleanup: clear all polling intervals on unmount to avoid memory leaks
  useEffect(() => {
    return () => {
      Object.values(pollingIntervalsRef.current).forEach((timer) => clearInterval(timer));
      pollingIntervalsRef.current = {};
    };
  }, []);

  const handleActionClick = async (stepId: string, step: Step) => {
    console.log(`Action clicked for step ${stepId}`, step);
    
    // Mark button action step as completed
    // Immediately set the status to 'running' for feedback
    setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'running' }));
    setNodeStatusForStep(stepId, 'running');
    
    // Check if this is a 'Generate Selections' button (check multiple possible IDs and title patterns)
    const isGenerateSelectionsButton = (
      stepId === 'step_4_generate_selections' || 
      stepId === 'step_4_generate_masks' ||  // Handle both possible IDs
      step.title?.includes('Generate') && step.title?.includes('Selection')
    ) && step.component_type === 'button_action';
    
    if (isGenerateSelectionsButton) {
      console.log('Generate Selections button detected, initiating auto-mask process...');
      try {
        // Set loading state
        setUploadingStates((prev) => ({ ...prev, [stepId]: true }));
        setUploadErrors((prev) => ({ ...prev, [stepId]: null }));

        // Log current state for debugging
        console.log('Current steps:', steps);
        console.log('Current stepUploadedMediaFiles:', stepUploadedMediaFiles);

        // Determine exemplar selection step (prefer the explicit select-subject step, then fall back)
        const exemplarSelectionStep =
          steps.find(s => ['step_2_select_subject', 'step_2', 'step_2_mark_subject'].includes(s.id)) ||
          steps.find(s => (s.selections || []).some(sel => (sel.selection_data && (sel.selection_data as any).binary_mask_path) || !!(sel as any).binary_mask_path));
        
        console.log('Found exemplar selection step:', exemplarSelectionStep);
        
        if (!exemplarSelectionStep) {
          throw new Error('No exemplar selection found. Please make a selection on the exemplar image first.');
        }

        // Collect selections from that step
        const allExemplarSelections = exemplarSelectionStep?.selections || [];
        if (allExemplarSelections.length === 0) {
          throw new Error('No selection found on the exemplar image. Please select the area to remove first.');
        }

        // Helper: robustly resolve an UploadedMediaFile by (possibly normalized) mediaId
        const normalizeId = (id: string) => {
          try {
            const base = id.split('?')[0];
            const last = base.split('/').pop() || base;
            return last.toLowerCase().replace(/\.[a-z0-9]+$/i, '');
          } catch { return (id || '').toLowerCase(); }
        };

        const resolveFileForMediaId = (mid: string): UploadedMediaFile | undefined => {
          // 1) Exact key match
          for (const mediaMap of Object.values(stepUploadedMediaFiles)) {
            if (mediaMap && (mediaMap as any)[mid]) {
              return (mediaMap as any)[mid] as UploadedMediaFile;
            }
          }
          // 2) Normalized key match
          const targetNorm = normalizeId(String(mid));
          for (const mediaMap of Object.values(stepUploadedMediaFiles)) {
            if (!mediaMap) continue;
            for (const [k, v] of Object.entries(mediaMap)) {
              if (normalizeId(k) === targetNorm) return v as UploadedMediaFile;
            }
          }
          return undefined;
        };

        // Choose a selection that has a mask and whose media file exists in the uploaded pool
        let exemplarSelection = allExemplarSelections.find(sel => (
          ((sel.selection_data && (sel.selection_data as any).binary_mask_path) || !!(sel as any).binary_mask_path) &&
          sel.mediaId && !!resolveFileForMediaId(sel.mediaId as string)
        ));

        if (!exemplarSelection) {
          // No selection could be paired with an uploaded media; abort with guidance
          const hasAnyMasked = allExemplarSelections.some(sel => (sel.selection_data && (sel.selection_data as any).binary_mask_path) || !!(sel as any).binary_mask_path);
          if (hasAnyMasked) {
            throw new Error('Could not locate the exemplar image file for the selected mask. Please ensure the mask is drawn on one of the uploaded images and try again.');
          } else {
            throw new Error('No mask found for the exemplar selection.');
          }
        }

        const exemplarMediaId = exemplarSelection.mediaId as string;
        let exemplarFile: UploadedMediaFile | undefined = resolveFileForMediaId(exemplarMediaId);
        if (!exemplarFile) {
          const knownIds = Object.values(stepUploadedMediaFiles).flatMap(m => m ? Object.keys(m) : []);
          console.error('[handleActionClick] Could not locate exemplar media file. exemplarMediaId:', exemplarMediaId, 'knownIds:', knownIds);
          throw new Error('Could not locate exemplar media file for the selection.');
        }

        // Handle different selection data formats
        let exemplarMaskPath = '';
        if ((exemplarSelection as any).selection_data?.binary_mask_path) {
          exemplarMaskPath = (exemplarSelection as any).selection_data.binary_mask_path;
        } else if ((exemplarSelection as any).binary_mask_path) {
          exemplarMaskPath = (exemplarSelection as any).binary_mask_path;
        } else {
          throw new Error('No mask found for the exemplar selection.');
        }

        // Helper to convert absolute URLs to server web paths expected by backend (e.g., '/static/...')
        const toServerWebPath = (p?: string): string => {
          if (!p) return '';
          try {
            if (p.startsWith('http')) {
              return new URL(p).pathname;
            }
            if (typeof window !== 'undefined' && p.startsWith(window.location.origin)) {
              return p.replace(window.location.origin, '');
            }
          } catch {}
          return p;
        };

        // Prepare target images from all uploaded media excluding the exemplar
        const exemplarIdNorm = normalizeId(String(exemplarMediaId));
        const targets: TargetImage[] = [];
        Object.entries(stepUploadedMediaFiles).forEach(([_, mediaMap]) => {
          if (!mediaMap) return;
          Object.entries(mediaMap).forEach(([mediaId, mediaFile]) => {
            if (normalizeId(mediaId) !== exemplarIdNorm) {
              targets.push({
                mediaId,
                serverFilePath: toServerWebPath((mediaFile as UploadedMediaFile).serverFilePath || (mediaFile as UploadedMediaFile).url)
              });
            }
          });
        });
        if (targets.length === 0) {
          throw new Error('No target images found. Please upload images to process.');
        }

        // Always use the original initial request for selection generation
        const userRequest = initialRequest || 'Remove similar areas from target images';

        // Prepare the API request
        const request: AutoMaskAndSelectRequest = {
          workflow_id: workflowId || undefined,
          step_id: stepId,
          user_request: userRequest,
          exemplar_image_path: toServerWebPath(exemplarFile.serverFilePath || exemplarFile.url),
          exemplar_binary_mask_path: toServerWebPath(exemplarMaskPath),
          exemplar_mask_data: (exemplarSelection as any).mask_data || (exemplarSelection as any).selection_data?.mask_data,
          targets: targets,
          options: {
            max_masks_per_image: 8,
            overlay_max_width: 1024,
            temperature: 0.0
          }
        };

        console.log('Calling auto mask and select API with:', request);

        // Call the API
        const response = await autoMaskAndSelect(request);

        setUploadingStates((prev) => ({ ...prev, [stepId]: false }));
        
        if (!response.success) {
          setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
          throw new Error(response.error || response.message || 'Failed to generate selections');
        }

        setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'success' }));

        console.log('Auto mask and select response:', response);

        // Update the workflow steps with the selected masks as selections
        if (response.suggestions && response.suggestions.length > 0) {
          // Determine the correct target step: the next step after current (auto-mask) that requires editor input
          const currentIdx = steps.findIndex(s => s.id === stepId);
          let targetEditorStepId: string | null = null;
          if (currentIdx !== -1) {
            for (let i = currentIdx + 1; i < steps.length; i++) {
              if (steps[i].requires_editor_input) {
                targetEditorStepId = steps[i].id;
                break;
              }
            }
          }
          if (!targetEditorStepId) {
            // Fallback: first step that requires editor input anywhere in the workflow
            const firstEditorStep = steps.find(s => s.requires_editor_input);
            targetEditorStepId = firstEditorStep ? firstEditorStep.id : null;
          }
          console.log('[WorkflowPage] Target step for attaching selections:', { stepId: targetEditorStepId, fromStepId: stepId });

          const updatedSteps = steps.map(s => {
            const isTarget = targetEditorStepId && s.id === targetEditorStepId;
            if (!isTarget) return s;

            const existingSelections = Array.isArray(s.selections) ? s.selections : [];
            const prevPreloaded = Array.isArray(s.preloaded_editor_selections) ? s.preloaded_editor_selections : [];

            // Build sets for deduplication
            const existingKey = (sel: any) => `${sel.mediaId || ''}|${sel.selection_data?.mask_id || sel.binary_mask_path || sel.id || ''}`;
            const existingKeys = new Set(existingSelections.map(existingKey));
            const preloadedKeys = new Set(prevPreloaded.map(existingKey));

            // Determine which media already have selections in this step (likely manual edits)
            const mediaWithExisting = new Set(
              existingSelections.filter(es => !!es.mediaId).map(es => es.mediaId as string)
            );
            // Also treat a media as existing if the selection store has unsaved edits or any selections for it
            const selState = useSelectionStore.getState() as any;
            const hasStoreSelections = (mid: string) => {
              try { return (selState.getSelectionsForMedia && selState.getSelectionsForMedia(mid) || []).length > 0; } catch { return false; }
            };
            const isStoreDirty = (mid: string) => {
              try { return selState.isMediaDirty ? !!selState.isMediaDirty(mid) : false; } catch { return false; }
            };

            // Partition suggestions per media and decide placement
            const addToSelections: SelectionArea[] = [];
            const addToPreloaded: SelectionArea[] = [];

            for (const suggestion of response.suggestions) {
              const hasExistingForMedia = mediaWithExisting.has(suggestion.mediaId) || hasStoreSelections(suggestion.mediaId) || isStoreDirty(suggestion.mediaId);
              for (const mask of suggestion.masks) {
                const sel: SelectionArea = {
                  id: `selection_${suggestion.mediaId}_${mask.mask_id}`,
                  mediaId: suggestion.mediaId,
                  type: 'object',
                  x: mask.x || 0,
                  y: mask.y || 0,
                  width: mask.width || 100,
                  height: mask.height || 100,
                  mask_data: mask.mask_data,
                  selection_data: {
                    mask_id: mask.mask_id,
                    binary_mask_path: mask.binary_mask_path,
                    mask_data: mask.mask_data,
                  },
                  binary_mask_path: mask.binary_mask_path,
                  label: `Mask ${mask.mask_id}`,
                };
                const key = existingKey(sel);
                if (hasExistingForMedia) {
                  // Do not overwrite manual selections; place into preloaded if not present
                  if (!preloadedKeys.has(key)) {
                    addToPreloaded.push(sel);
                    preloadedKeys.add(key);
                  }
                } else {
                  // No existing selections for this media: add to selections if not duplicate
                  if (!existingKeys.has(key)) {
                    addToSelections.push(sel);
                    existingKeys.add(key);
                  }
                }
              }
            }

            const mergedSelections = [...existingSelections, ...addToSelections];
            const mergedPreloaded = [...prevPreloaded, ...addToPreloaded];

            console.log('[WorkflowPage] Merging selections into step', {
              stepId: s.id,
              addToSelections: addToSelections.length,
              addToPreloaded: addToPreloaded.length,
              existingCount: existingSelections.length,
              totalSelections: mergedSelections.length,
            });

            return {
              ...s,
              selections: mergedSelections,
              preloaded_editor_selections: mergedPreloaded,
            };
          });
          
          setWorkflowStoreSteps(updatedSteps);
          // After attaching selections, auto-select the target editor step to guide the user forward
          if (targetEditorStepId) {
            setSelectedStepId(targetEditorStepId);
          }
          
          // Show success message
          setUploadErrors((prev) => ({ 
            ...prev, 
            [stepId]: null 
          }));
          
          console.log(`Generated ${response.suggestions.length} selection suggestions for ${targets.length} target images`);
        } else {
          console.warn('No suggestions returned from auto mask and select');
        }
        
      } catch (error: any) {
        console.error('Error generating selections:', error);
        const errorMessage = error.message || 'Failed to generate selections';
        
        // Set error state for display
        setUploadErrors((prev) => ({ 
          ...prev, 
          [stepId]: errorMessage 
        }));
        
        // Also show alert for immediate feedback
        alert(`Error: ${errorMessage}`);
        setNodeStatusForStep(stepId, 'error');
      } finally {
        setUploadingStates((prev) => ({ ...prev, [stepId]: false }));
      }
    } else if (step.component_type === 'button_action') {
      // Generic step execution for other button actions
      try {
        if (!workflowId) {
          throw new Error("Workflow ID is missing.");
        }

        const result = await executeWorkflowStep(workflowId, stepId);

        if (result.task_id) {
          // Start polling for async task
          pollTaskStatus(result.task_id, stepId);
        } else if (result.success) {
          // Handle synchronous success
          setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'success' }));
          setCompletedSteps(prev => new Set(prev).add(stepId));
          setNodeStatusForStep(stepId, 'success');
        } else {
          // Handle synchronous failure
          throw new Error(result.error || 'Step execution failed');
        }
      } catch (error: any) {
        console.error(`Error executing action for step ${stepId}:`, error);
        setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
        setNodeStatusForStep(stepId, 'error');
      }
    }
  };

  // Editor handlers (openEditor, confirmEditor, cancelEditor) are now provided by useWorkflowEditor hook.
  const openEditor = (step: Step) => {
    if (!step.requires_editor_input) {
      console.warn("[WorkflowPage] Attempted to open editor for a step that doesn't require it:", step.title);
      return;
    }
    const storeActiveMedia = useWorkflowStore.getState().activeMedia;
    const storeStepUploadedMediaFiles = useWorkflowStore.getState().stepUploadedMediaFiles;
    let initialMediaFileForEditor: UploadedMediaFile | null = null;
    if (storeActiveMedia && storeActiveMedia.stepId === step.id && storeActiveMedia.mediaId) {
      initialMediaFileForEditor = storeStepUploadedMediaFiles[step.id]?.[storeActiveMedia.mediaId] || null;
    }
    if (!initialMediaFileForEditor) {
      const currentStepIndex = steps.findIndex(s => s.id === step.id);
      if (currentStepIndex > -1) {
        for (let i = currentStepIndex; i >= 0; i--) {
          const prevStep = steps[i];
          if (prevStep.component_type === 'upload') {
            const prevStepMedia = storeStepUploadedMediaFiles[prevStep.id];
            if (prevStepMedia && Object.keys(prevStepMedia).length > 0) {
              const firstMediaIdInPrevStep = Object.keys(prevStepMedia)[0];
              initialMediaFileForEditor = prevStepMedia[firstMediaIdInPrevStep] || null;
              if (initialMediaFileForEditor) break;
            }
          }
        }
      }
    }
    if (initialMediaFileForEditor) {
      openEditorFromHook(step, initialMediaFileForEditor);
    } else {
      useWorkflowStore.getState().setError(`Cannot open editor for step "${step.title}": No suitable media file found.`);
    }
  };

  // Placeholder for validation logic to allow compilation
  const validateWorkflowSteps = useCallback((): boolean => {
    console.log("Workflow validation placeholder.");
    return true; // Assume valid for now
  }, []);

  useEffect(() => {
    setIsWorkflowValid(validateWorkflowSteps());
  }, [steps, stepUploadedMediaFiles, stepInputValues, validateWorkflowSteps]);

  const handleExecuteWorkflow = async () => {
    setIsExecuting(true);

    // Local helpers
    const toServerWebPath = (p?: string): string => {
      if (!p) return '';
      try {
        if (p.startsWith('http')) {
          return new URL(p).pathname;
        }
        if (typeof window !== 'undefined' && p.startsWith(window.location.origin)) {
          return p.replace(window.location.origin, '');
        }
      } catch {}
      return p;
    };

    // Helper: for a given step, determine its allowed media IDs.
    // Priority: media uploaded on the step itself; fallback to nearest previous upload step.
    const getAllowedMediaIdsForStep = (stepId: string): Set<string> => {
      const direct = stepUploadedMediaFiles[stepId] || {};
      const ids = Object.keys(direct || {});
      if (ids.length > 0) return new Set(ids);
      const idx = steps.findIndex(s => s.id === stepId);
      if (idx > 0) {
        for (let i = idx - 1; i >= 0; i--) {
          const prev = steps[i];
          if (prev.component_type === 'upload') {
            const m = stepUploadedMediaFiles[prev.id] || {};
            const mids = Object.keys(m || {});
            if (mids.length > 0) return new Set(mids);
          }
        }
      }
      return new Set<string>();
    };
    const isAutoMaskPath = (p?: string) => {
      if (!p) return false;
      try {
        const path = toServerWebPath(p);
        return typeof path === 'string' && path.includes('/auto_mask/');
      } catch {
        return typeof p === 'string' && p.includes('/auto_mask/');
      }
    };

    const findMediaById = (mediaId: string) => {
      for (const mediaMap of Object.values(stepUploadedMediaFiles)) {
        if (mediaMap && mediaMap[mediaId]) return mediaMap[mediaId];
      }
      return undefined;
    };

    const findSourceStepIdForMedia = (mediaId: string): string | undefined => {
      const uploadStep = steps.find(
        s => s.component_type === 'upload' && !!(stepUploadedMediaFiles[s.id]?.[mediaId])
      );
      return uploadStep?.id;
    };

    const workflowExecutionData = steps.map(step => {
      // Start with media directly attached to this step via UI
      const directMedia = stepUploadedMediaFiles[step.id]
        ? Object.values(stepUploadedMediaFiles[step.id])
        : [];

      // Per-step allowed media scope
      const allowedMediaIds = getAllowedMediaIdsForStep(step.id);

      // Process selections: filter to current uploaded media, drop auto_mask-only paths without RLE,
      // include mask_data when present, and deduplicate per mediaId/path.
      const rawSelections: any[] = Array.isArray(step.selections) ? (step.selections as any[]) : [];
      const filtered = rawSelections.filter((sel: any) => {
        const mid = sel?.mediaId;
        if (mid && allowedMediaIds.size > 0 && !allowedMediaIds.has(mid)) return false; // outside step scope
        const path = sel?.selection_data?.binary_mask_path || sel?.binary_mask_path || sel?.mask_path;
        const hasRLE = !!(sel?.mask_data || sel?.selection_data?.mask_data);
        // If it's clearly an auto mask and has no RLE override, drop it
        if (!hasRLE && isAutoMaskPath(path)) return false;
        return true;
      });

      // Map to minimal payload while keeping mask_data if present for backend reconstruction
      const mappedSelections = filtered.map((sel: any) => {
        const mid = sel.mediaId;
        const rle = sel?.mask_data || sel?.selection_data?.mask_data;
        const bmp = sel?.selection_data?.binary_mask_path || sel?.binary_mask_path;
        if (rle || bmp) {
          const out: any = { mediaId: mid };
          if (rle) out.mask_data = rle;
          if (bmp) out.binary_mask_path = bmp;
          return out;
        }
        if (['x', 'y', 'width', 'height'].every(k => k in sel)) {
          const { x, y, width, height } = sel;
          return { mediaId: mid, x, y, width, height };
        }
        return mid ? { mediaId: mid, ...sel } : sel;
      });

      // Deduplicate by mediaId + (binary_mask_path | mask_data | bbox)
      const seen = new Set<string>();
      const processedSelections: any[] = [];
      for (const s of mappedSelections) {
        let key = '';
        if (s && typeof s === 'object') {
          if (s.binary_mask_path) key = `${s.mediaId}|mask|${toServerWebPath(s.binary_mask_path)}`;
          else if (s.mask_data) key = `${s.mediaId}|rle|${JSON.stringify(s.mask_data)}`;
          else if ('x' in s && 'y' in s && 'width' in s && 'height' in s) key = `${s.mediaId}|bbox|${s.x},${s.y},${s.width},${s.height}`;
          else key = `${s.mediaId}|other|${JSON.stringify(s)}`;
        } else {
          key = JSON.stringify(s);
        }
        if (!seen.has(key)) {
          seen.add(key);
          processedSelections.push(s);
        }
      }

      // If this step has selections but no direct media, attach media referenced by selections
      const selectionMediaIds = Array.from(
        new Set((processedSelections || [])
          .map((s: any) => s.mediaId)
          .filter((mid: any) => !!mid && (allowedMediaIds.size === 0 || allowedMediaIds.has(mid as string)))
        )
      ) as string[];

      const selectionMedia = selectionMediaIds
        .map(id => findMediaById(id))
        .filter(Boolean)
        .map((m: any) => ({
          ...m,
          serverFilePath: toServerWebPath(m.serverFilePath || m.url),
        }));

      // Ensure direct media also have serverFilePath normalized
      const normalizedDirectMedia = directMedia.map((m: any) => ({
        ...m,
        serverFilePath: toServerWebPath(m.serverFilePath || m.url),
      }));

      // Deduplicate by id
      const mediaById: Record<string, any> = {};
      [...normalizedDirectMedia, ...selectionMedia].forEach((m: any) => {
        if (m?.id) mediaById[m.id] = m;
      });
      const combinedMedia = Object.values(mediaById);

      // Infer media_source_step_id if possible (use the first selection's media)
      let media_source_step_id: string | undefined;
      if (selectionMediaIds.length > 0) {
        media_source_step_id = findSourceStepIdForMedia(selectionMediaIds[0]);
      }

      return {
        step_id: step.id,
        title: step.title,
        description: step.description,
        component_type: step.component_type,
        parameters: stepInputValues[step.id] || {},
        uploaded_media: combinedMedia,
        selections: processedSelections,
        ...(media_source_step_id ? { media_source_step_id } : {}),
      };
    });

    console.log("Executing workflow with data:", workflowExecutionData);

    try {
      if (!workflowId) {
        throw new Error("Workflow ID is not set.");
      }
      const result = await executeWorkflow(
        workflowId,
        workflowExecutionData,
        'gpt-4.1',
        {
          refinement_request: currentRequest || undefined,
          previous_graph_spec: graphSpec || undefined,
          graph_spec: graphSpec || undefined,
        }
      );
      if (result.success && result.steps) {
        // Normalize backend step objects (which may use step_id and uploaded_media) to frontend Step shape
        const resSteps = result.steps as any[];
        const normalizedSteps: Step[] = resSteps.map((s: any, idx: number) => ({
          id: s.id || s.step_id || `step_${idx + 1}`,
          title: s.title ?? s.name ?? '',
          description: s.description ?? '',
          component_type: s.component_type ?? 'button_action',
          required_parameters: Array.isArray(s.required_parameters) ? s.required_parameters : [],
          requires_editor_input: s.requires_editor_input ?? false,
          editor_mode: s.editor_mode,
          editor_prompt: s.editor_prompt,
          preloaded_editor_selections: s.preloaded_editor_selections ?? [],
          selections: Array.isArray(s.selections) ? s.selections : [],
          media_source_step_id: s.media_source_step_id,
          allowed_file_types: s.allowed_file_types,
          max_files: s.max_files,
          media: Array.isArray(s.media) ? s.media : (Array.isArray(s.uploaded_media) ? s.uploaded_media : []),
        }));

        // Identify the download step in backend payload
        const downloadFromBackend = normalizedSteps.find(ns => ns.component_type === 'download')
          || normalizedSteps.find(ns => typeof ns.title === 'string' && ns.title.toLowerCase().includes('download'))
          || normalizedSteps[normalizedSteps.length - 1];

        // Identify a likely review/editor step (even if it currently has no media)
        const reviewEditorStep = normalizedSteps.find(ns => ns.requires_editor_input === true)
          || normalizedSteps.find(ns => typeof ns.title === 'string' && (
               ns.title.toLowerCase().includes('verify') ||
               ns.title.toLowerCase().includes('review') ||
               ns.title.toLowerCase().includes('edit') ||
               ns.title.toLowerCase().includes('refine')
             ));

        // Prefer media on the review/editor step; otherwise fall back to download step media
        const reviewMediaList: any[] = Array.isArray((reviewEditorStep as any)?.media) && (reviewEditorStep as any).media.length > 0
          ? ((reviewEditorStep as any).media as any[])
          : (Array.isArray((downloadFromBackend as any)?.media) ? ((downloadFromBackend as any).media as any[]) : []);

        // Patch steps: ensure download step media is reflected; also set review/editor step media using the best-available source
        const updatedSteps: Step[] = steps.map(s => {
          if (downloadFromBackend && s.id === downloadFromBackend.id) {
            return {
              ...s,
              component_type: 'download',
              media: Array.isArray(downloadFromBackend.media) ? downloadFromBackend.media : [],
            } as Step;
          } else if (reviewEditorStep && s.id === reviewEditorStep.id) {
            return {
              ...s,
              media: reviewMediaList,
            } as Step;
          }
          return s;
        });

        // Populate the store for review/editor and download steps so MediaLibraryPanel can display processed media
        try {
          if (reviewEditorStep && Array.isArray(reviewMediaList) && reviewMediaList.length > 0) {
            const mapped = reviewMediaList.map((m: any) => ({
              id: m.id || m.serverFileId || m.url,
              file: undefined as any,
              url: m.url,
              name: m.name,
              type: m.type || 'image/png',
              serverFilePath: m.serverFilePath || m.url,
              serverFileId: m.serverFileId || m.id || m.url,
              metadata: m.metadata || {},
            }));
            useWorkflowStore.getState().addUploadedMediaFiles(reviewEditorStep.id, mapped);
            useWorkflowStore.getState().setActiveMedia(reviewEditorStep.id, mapped[0]?.id || null);
          }
          if (downloadFromBackend && Array.isArray((downloadFromBackend as any)?.media) && (downloadFromBackend as any).media.length > 0) {
            const dlList = (downloadFromBackend as any).media as any[];
            const mappedDl = dlList.map((m: any) => ({
              id: m.id || m.serverFileId || m.url,
              file: undefined as any,
              url: m.url,
              name: m.name,
              type: m.type || 'image/png',
              serverFilePath: m.serverFilePath || m.url,
              serverFileId: m.serverFileId || m.id || m.url,
              metadata: m.metadata || {},
            }));
            useWorkflowStore.getState().addUploadedMediaFiles(downloadFromBackend.id, mappedDl);
          }
        } catch (e) {
          console.warn('[WorkflowPage] Failed to seed processed media into store:', e);
        }

        console.log("[WorkflowPage] Backend execution successful. Patched download and review steps (if present).");
        // Stash graph_spec to support subsequent refine passes
        try { if ((result as any).graph_spec) { setGraphSpec((result as any).graph_spec); mergeGraphSpec((result as any).graph_spec); } } catch {}
        setWorkflowStoreSteps(updatedSteps);
        // Mark all mapped nodes as success to reflect execution completion
        try {
          const statusMap: Record<string, 'success'> = {} as any;
          for (const s of updatedSteps) {
            const ids = (stepNodeMap && stepNodeMap[s.id] && stepNodeMap[s.id].length > 0) ? stepNodeMap[s.id] : [s.id];
            ids.forEach(nid => { statusMap[nid] = 'success'; });
          }
          setNodeStatuses(statusMap as any);
        } catch {}
        // Also update legacy completedSteps for sidebar
        const completedStepIds = new Set(updatedSteps.map(step => step.id));
        setCompletedSteps(completedStepIds);
        setExecutionResult({
          success: true,
          message: result.message || 'Workflow executed successfully.',
          steps: updatedSteps,
        });
      } else {
        setExecutionResult({
          success: false,
          message: result.message || 'An error occurred during execution.',
          error: result.error,
        });
      }
    } catch (error) {
      console.error('Workflow execution failed:', error);
      setExecutionResult({
        success: false,
        message: 'An unexpected error occurred.',
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setIsExecuting(false);
    }
  };

  // Effect to handle clicks outside the dropdown
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [dropdownRef]);

  return (
    <>
      <style jsx global>{`
        body.body-no-scroll-when-editor-open {
          overflow: hidden !important;
        }
      `}</style>
      <main 
        className={`
          ${isEditorOpen ? 'h-screen' : 'min-h-screen'} 
          flex flex-col bg-white dark:bg-gray-900 text-gray-900 dark:text-white transition-colors duration-200
        `}
      >
        <Header onReset={handleReset} />
        
        <div className={`flex flex-1 ${isEditorOpen ? 'overflow-hidden' : ''}`}>
          {/* Left stepper sidebar when editor is closed */}
          {!isEditorOpen && (
            <div className="hidden md:block md:w-[30%] lg:w-[25%] min-w-[240px] max-w-[520px] shrink-0 border-r border-gray-200 dark:border-gray-800 overflow-y-auto">
              <StepperSidebar
                steps={steps}
                selectedStepId={selectedStepId}
                onSelectStep={(id) => setSelectedStepId(id)}
                disabledStepIds={disabledStepIds}
                validationErrors={validationErrors}
                uploadingStates={uploadingStates}
                uploadErrors={uploadErrors}
                stepUploadedMediaFiles={stepUploadedMediaFiles}
                completedSteps={completedSteps}
              />
            </div>
          )}

          {/* Editor Section - on the LEFT when open */}
          {isEditorOpen && editorMediaFile && currentEditorStep && (
            <div className="w-[70%] h-full bg-white dark:bg-gray-900 shadow-xl">
              <ModernEditor 
                mediaFile={editorMediaFile}
                currentStepId={currentEditorStep?.id || ''}
                activeTool={editorActiveTool}
                initialSelections={editorInitialSelections || undefined}
                onConfirm={async () => { try { await confirmEditor(); await autoSaveGeneratedWorkflow(); } catch (e) { console.warn('[WorkflowPage] Autosave after confirm failed:', e); } }}
                onCancel={cancelEditor}
                editorMode={currentEditorStep?.editor_mode}
                editorPrompt={currentEditorStep?.editor_prompt}
              />
            </div>
          )}

          {/* Right content area */}
          <div 
            className={`
              ${isEditorOpen 
                ? 'w-[30%] h-full p-6 overflow-y-auto'  
                : 'flex-1 p-6 overflow-y-auto' 
              }
              transition-all duration-300 ease-in-out
            `}
          >
            <div className="mb-8">
              <h2 className="text-2xl font-semibold text-gray-900 dark:text-gray-100 mb-3">Your Workflow Plan</h2>
              <div className="flex items-center gap-2 p-1.5 bg-white/5 dark:bg-gray-900/60 border border-gray-200 dark:border-gray-700 rounded-xl shadow-sm" ref={dropdownRef}>
                <input 
                  type="text"
                  value={currentRequest}
                  onChange={(e) => setCurrentRequest(e.target.value)}
                  onKeyPress={(e) => e.key === 'Enter' && handlePrimaryAction()}
                  placeholder={workflowAction === 'create' ? "Describe a new task..." : "Describe how to refine the current workflow..."}
                  className="flex-grow py-3 px-4 bg-transparent text-md text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-0 border-0 placeholder:text-gray-400 dark:placeholder:text-gray-500 placeholder:italic"
                  disabled={isLoading}
                />
                <div className="relative flex items-center rounded-lg shadow-md bg-indigo-600 hover:bg-indigo-700 disabled:opacity-70 transition-colors duration-150">
                  <Button 
                    onClick={handlePrimaryAction}
                    disabled={isLoading || !currentRequest.trim() || (workflowAction === 'refine' && steps.length === 0)}
                    className="p-3 text-white rounded-l-md rounded-r-none bg-transparent hover:bg-transparent focus-visible:ring-0 focus-visible:ring-offset-0 h-full"
                    aria-label={workflowAction === 'create' ? "Generate new workflow plan" : "Refine current workflow plan"}
                  >
                    {isLoading && currentRequest !== initialRequest ? (
                      <LoaderIcon size={20} className="animate-spin" />
                    ) : (
                      workflowAction === 'create' ? 'Create' : 'Refine'
                    )}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={isLoading}
                    onClick={() => setIsDropdownOpen(!isDropdownOpen)} 
                    className="p-3 text-white rounded-r-md rounded-l-none border-l border-indigo-500 hover:bg-indigo-700/80 bg-transparent hover:bg-transparent focus-visible:ring-0 focus-visible:ring-offset-0 h-full"
                    aria-label="Select workflow action"
                  >
                    <ChevronDownIcon size={20} />
                  </Button>
                  {isDropdownOpen && (
                    <div className="absolute top-full right-0 mt-2 w-64 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-md shadow-lg z-20">
                      <button
                        onClick={() => { setWorkflowAction('create'); setIsDropdownOpen(false); }}
                        className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center"
                      >
                        <PlusIcon className="mr-2 h-4 w-4" /> Create New Workflow
                      </button>
                      <button
                        onClick={() => { setWorkflowAction('refine'); setIsDropdownOpen(false); }}
                        disabled={steps.length === 0}
                        className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <PlayIcon className="mr-2 h-4 w-4" /> Refine Current Workflow
                      </button>
                    </div>
                  )}
                </div>
                <Button
                  variant="outline"
                  onClick={handleSaveWorkflow}
                  disabled={isSaving || isLoading || steps.length === 0}
                  className="ml-1"
                >
                  {isSaving ? (
                    <span className="flex items-center"><LoaderIcon size={16} className="animate-spin mr-2" />Saving…</span>
                  ) : (
                    'Save Workflow'
                  )}
                </Button>
              </div>
              {saveError && (
                <div className="mt-2 text-sm text-red-600 dark:text-red-400">{saveError}</div>
              )}
              {saveMessage && (
                <div className="mt-2 text-sm text-green-600 dark:text-green-400">{saveMessage}</div>
              )}
              {workflowError ? (
                <div className="mt-2 p-3 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-700 rounded-md text-red-700 dark:text-red-300 text-sm">
                  <p><strong>Error:</strong> {workflowError}</p>
                  {errorSuggestions.length > 0 && (
                    <ul className="list-disc list-inside mt-1">
                      {errorSuggestions.map((s, i) => <li key={i}>{s}</li>)}
                    </ul>
                  )}
                </div>
              ) : null}
            </div>
            
            <div className="space-y-4 mb-8">
              {isEditorOpen ? (
                steps.map((step, index) => {
                  if (!step) return null;

                  const mediaFilesForStep = step.media && step.media.length > 0
                    ? step.media.map((m: any) => ({
                        id: m.id || m.name,
                        file: new File([], m.name, { type: m.type }),
                        url: m.url,
                        name: m.name,
                        type: m.type,
                        serverFilePath: m.serverFilePath,
                      } as UploadedMediaFile))
                    : (stepUploadedMediaFiles[step.id] ? Object.values(stepUploadedMediaFiles[step.id]) : []);

                  if (step.component_type === 'download') {
                    console.log(`[WorkflowPage] Rendering 'download' StepCard (${step.title}). Props being passed:`,
                      {
                        step: JSON.stringify(step, null, 2),
                        mediaFilesForStep: JSON.stringify(mediaFilesForStep, null, 2),
                      }
                    );
                  }

                  return (
                    <StepCard
                      key={step.id}
                      step={step}
                      stepNumber={index + 1}
                      mediaFilesForStep={mediaFilesForStep}
                      activeMediaFileForStep={activeMedia && activeMedia.stepId === step.id && activeMedia.mediaId && stepUploadedMediaFiles[step.id]?.[activeMedia.mediaId] ? stepUploadedMediaFiles[step.id][activeMedia.mediaId] : null}
                      onSetActiveMediaForStep={(mediaId: string) => setActiveMedia(step.id, mediaId)}
                      inputValues={stepInputValues[step.id] || {}}
                      onInputChange={(paramKey: string, value: string) => handleInputChange(step.id, paramKey, value)}
                      onFilesChange={(files) => handleFilesChange(step.id, files)}
                      onFileDelete={(fileId) => handleFileDelete(step.id, fileId)}
                      onEdit={() => setEditingStepId(step.id)}
                      onOpenEditor={step.requires_editor_input ? () => openEditor(step) : undefined}
                      onActionClick={() => handleActionClick(step.id, step)}
                      isEditing={editingStepId === step.id}
                      onSave={(id, title, desc) => handleSaveStep(id, title, desc)}
                      onDelete={() => handleDeleteStep(step.id)}
                      onChangeType={(t) => handleChangeType(step.id, t)}
                      refiningStepId={refiningStepId}
                      allSteps={steps}
                      isEditorOpen={isEditorOpen}
                      validationError={validationErrors[step.id]}
                      isStepDisabledByUpload={disabledStepIds.has(step.id)}
                      isActionLoading={!!uploadingStates[step.id]}
                      actionError={uploadErrors[step.id] || null}
                      executionStatus={stepExecutionStatus[step.id] || null}
                    />
                  );
                })
              ) : (
                selectedStep ? (
                  <StepCard
                    key={selectedStep.id}
                    step={selectedStep}
                    stepNumber={(steps.findIndex(s => s.id === selectedStep.id) + 1) || 1}
                    mediaFilesForStep={selectedMediaFilesForStep}
                    activeMediaFileForStep={selectedActiveMediaFileForStep}
                    onSetActiveMediaForStep={(mediaId: string) => setActiveMedia(selectedStep.id, mediaId)}
                    inputValues={stepInputValues[selectedStep.id] || {}}
                    onInputChange={(paramKey: string, value: string) => handleInputChange(selectedStep.id, paramKey, value)}
                    onFilesChange={(files) => handleFilesChange(selectedStep.id, files)}
                    onFileDelete={(fileId) => handleFileDelete(selectedStep.id, fileId)}
                    onEdit={() => setEditingStepId(selectedStep.id)}
                    onOpenEditor={selectedStep.requires_editor_input ? () => openEditor(selectedStep) : undefined}
                    onActionClick={() => handleActionClick(selectedStep.id, selectedStep)}
                    isEditing={editingStepId === selectedStep.id}
                    onSave={(id, title, desc) => handleSaveStep(id, title, desc)}
                    onDelete={() => handleDeleteStep(selectedStep.id)}
                    onChangeType={(t) => handleChangeType(selectedStep.id, t)}
                    refiningStepId={refiningStepId}
                    allSteps={steps}
                    isEditorOpen={isEditorOpen}
                    validationError={validationErrors[selectedStep.id]}
                    isStepDisabledByUpload={disabledStepIds.has(selectedStep.id)}
                    isActionLoading={!!uploadingStates[selectedStep.id]}
                    actionError={uploadErrors[selectedStep.id] || null}
                    executionStatus={stepExecutionStatus[selectedStep.id] || null}
                  />
                ) : null
              )}
              
              {/* Show Execute Workflow as last step when editor is open */}
              {steps.length > 0 && isEditorOpen && (
                <div className="mt-4 border border-gray-200 dark:border-gray-700 rounded-lg p-6 bg-white dark:bg-gray-800">
                  <div className="flex items-center gap-3 mb-4">
                    <div className="flex items-center justify-center w-8 h-8 rounded-full bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400 font-semibold text-sm">
                      {steps.length + 1}
                    </div>
                    <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100">Execute Workflow</h3>
                  </div>
                  <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                    Final step: Execute the complete workflow to process all media operations.
                  </p>
                  
                  {Object.keys(validationErrors).length > 0 && (
                    <div className="p-3 mb-4 bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-800 rounded-md">
                      <div className="flex items-center gap-2 text-red-700 dark:text-red-400">
                        <AlertOctagonIcon size={16} />
                        <span className="text-sm font-medium">Please resolve validation issues first</span>
                      </div>
                    </div>
                  )}
                  
                  {executionResult && (
                    <div className={`p-3 mb-4 rounded-md ${executionResult.success 
                      ? 'bg-green-50 dark:bg-green-900/20 border border-green-100 dark:border-green-800' 
                      : 'bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-800'}`}>
                      <div className="flex items-center gap-2 text-sm font-medium">
                        {executionResult.success ? (
                          <>
                            <CheckCircleIcon size={16} className="text-green-600 dark:text-green-400" />
                            <span className="text-green-700 dark:text-green-400">{executionResult.message}</span>
                          </>
                        ) : (
                          <>
                            <AlertCircleIcon size={16} className="text-red-600 dark:text-red-400" />
                            <span className="text-red-700 dark:text-red-400">{executionResult.message || 'An error occurred during execution.'}</span>
                          </>
                        )}
                      </div>
                    </div>
                  )}
                  
                  <button
                    onClick={handleExecuteWorkflow}
                    disabled={
                      isLoading ||
                      isExecuting ||
                      !isWorkflowValid ||
                      steps.length === 0 ||
                      !!refiningStepId ||
                      // Enable only on the second-to-last step
                      (steps.findIndex(s => s.id === selectedStepId) !== steps.length - 2)
                    }
                    className={`flex items-center justify-center gap-2 px-4 py-2 rounded-md font-medium text-white transition-colors duration-200 ${(
                      isLoading ||
                      isExecuting ||
                      !isWorkflowValid ||
                      steps.length === 0 ||
                      !!refiningStepId ||
                      Object.keys(validationErrors).length > 0 ||
                      (steps.findIndex(s => s.id === selectedStepId) !== steps.length - 2)
                    )
                      ? 'bg-gray-400 dark:bg-gray-600 cursor-not-allowed'
                      : 'bg-green-600 hover:bg-green-700 dark:bg-green-700 dark:hover:bg-green-600'}`}
                  >
                    {isExecuting ? (
                      <>
                        <LoaderIcon size={16} className="animate-spin" />
                        <span>Processing...</span>
                      </>
                    ) : (
                      <>
                        <PlayIcon size={16} />
                        <span>Execute Workflow</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>

            {steps.length > 0 && !isEditorOpen && (
              <div className="mt-8 sticky bottom-0 z-20 border border-gray-200 dark:border-gray-700 rounded-lg p-4 bg-white dark:bg-gray-800 shadow-sm">
                <div className="flex flex-col items-center space-y-4">
                  <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100">Ready to Execute Workflow?</h3>
                  <p className="text-sm text-gray-500 dark:text-gray-400 text-center">
                    This will process all steps in your workflow and execute the media operations.
                  </p>
                  
                  {Object.keys(validationErrors).length > 0 && (
                    <div className="w-full p-3 mb-2 bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-800 rounded-md">
                      <div className="flex items-center gap-2 text-red-700 dark:text-red-400">
                        <AlertOctagonIcon size={16} />
                        <span className="text-sm font-medium">Please resolve the following issues:</span>
                      </div>
                        <ul className="mt-2 ml-6 list-disc text-sm text-red-600 dark:text-red-400">
                          {Object.entries(validationErrors).map(([stepId, error]) => {
                            const stepDetails = steps.find(s => s.id === stepId);
                            return stepDetails ? (
                              <li key={stepId}>
                                Step {steps.findIndex(s => s.id === stepId) + 1} ({stepDetails.title}): {error}
                              </li>
                            ) : null;
                          })}
                        </ul>
                      </div>
                    )}
                    
                    {executionResult && (
                      <div className={`w-full p-3 mb-2 rounded-md ${executionResult.success 
                        ? 'bg-green-50 dark:bg-green-900/20 border border-green-100 dark:border-green-800' 
                        : 'bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-800'}`}>
                        <div className="flex items-center gap-2 text-sm font-medium">
                          {executionResult.success ? (
                            <>
                              <CheckCircleIcon size={16} className="text-green-600 dark:text-green-400" />
                              <span className="text-green-700 dark:text-green-400">{executionResult.message}</span>
                            </>
                          ) : (
                            <>
                              <AlertCircleIcon size={16} className="text-red-600 dark:text-red-400" />
                              <span className="text-red-700 dark:text-red-400">{executionResult.message || 'An error occurred during execution.'}</span>
                              {typeof executionResult.error === 'string' && <p className="text-xs mt-1">Details: {executionResult.error}</p>}
                            </>
                          )}
                        </div>
                      </div>
                    )}
                    
                    <button
                      onClick={handleExecuteWorkflow}
                      disabled={
                        isLoading ||
                        isExecuting ||
                        !isWorkflowValid ||
                        steps.length === 0 ||
                        isEditorOpen ||
                        !!refiningStepId ||
                        // Enable only on the second-to-last step
                        (steps.findIndex(s => s.id === selectedStepId) !== steps.length - 2)
                      }
                      className={`flex items-center justify-center gap-2 px-6 py-3 rounded-md font-medium text-white transition-colors duration-200 ${(
                        isLoading ||
                        isExecuting ||
                        !isWorkflowValid ||
                        steps.length === 0 ||
                        isEditorOpen ||
                        !!refiningStepId ||
                        Object.keys(validationErrors).length > 0 ||
                        (steps.findIndex(s => s.id === selectedStepId) !== steps.length - 2)
                      )
                        ? 'bg-gray-400 dark:bg-gray-600 cursor-not-allowed'
                        : 'bg-green-600 hover:bg-green-700 dark:bg-green-700 dark:hover:bg-green-600'}`}
                    >
                      {isExecuting ? (
                        <>
                          <LoaderIcon size={16} className="animate-spin" />
                          <span>Processing...</span>
                        </>
                      ) : (
                        <>
                          <PlayIcon size={16} />
                          <span>Execute Workflow</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

      </main>
      {/* Quota/Auth modal */}
      {quotaModal.visible && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-lg bg-white dark:bg-gray-800 shadow-lg p-6">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">{quotaModal.title}</h3>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">{quotaModal.message}</p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                className="px-3 py-2 rounded border border-gray-300 dark:border-gray-700 text-gray-800 dark:text-gray-200"
                onClick={() => setQuotaModal(m => ({ ...m, visible: false }))}
              >Close</button>
              {quotaModal.showSignIn && (
                <button
                  className="px-3 py-2 rounded bg-indigo-600 hover:bg-indigo-700 text-white"
                  onClick={() => {
                    const next = typeof window !== 'undefined' ? window.location.pathname : `/workflows/${workflowId || ''}`
                    setQuotaModal(m => ({ ...m, visible: false }))
                    router.push(`/auth?next=${encodeURIComponent(next)}`)
                  }}
                >Sign in</button>
              )}
              {quotaModal.showBuy && (
                <button
                  className="px-3 py-2 rounded bg-green-600 hover:bg-green-700 text-white"
                  onClick={() => {
                    setQuotaModal(m => ({ ...m, visible: false }))
                    router.push('/dashboard?purchase=credits')
                  }}
                >Buy credits</button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
