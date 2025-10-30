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
import MediaLibraryPanel from '@/components/MediaLibraryPanel';
import { useWorkflowEditor } from '@/hooks/useWorkflowEditor';
import { useWorkflowAutosave } from '@/hooks/useWorkflowAutosave';
import { useNodeStatusSync } from '@/hooks/useNodeStatusSync';
import { useFileUpload } from '@/hooks/useFileUpload';
import { useTaskPolling } from '@/hooks/useTaskPolling';
import { useWorkflowValidation } from '@/hooks/useWorkflowValidation';
import { QuotaModal } from '@/components/workflow/QuotaModal';
import WorkflowControls from '@/components/workflow/WorkflowControls';
import ConfirmModal from '@/components/ui/ConfirmModal';
import { useInpaint } from '@/hooks/useInpaint';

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
    hasExecuted,
    setHasExecuted,
  } = useWorkflowStore();

  const [editingStepId, setEditingStepId] = useState<string | null>(null);
  const [errorSuggestions, setErrorSuggestions] = useState<string[]>([]);
  const [refiningStepId, setRefiningStepId] = useState<string | null>(null);
  const [isWorkflowValid, setIsWorkflowValid] = useState<boolean>(true); // Optimistic: assume valid until proven otherwise
  const [completedSteps, setCompletedSteps] = useState<Set<string>>(new Set()); 
  const [stepExecutionStatus, setStepExecutionStatus] = useState<Record<string, 'running' | 'success' | 'error' | null>>({});
  const [workflowAction, setWorkflowAction] = useState<'create' | 'refine'>('refine'); 
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  
  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [executionResult, setExecutionResult] = useState<any>(null);
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const { isAutoSaving, autoSaveGeneratedWorkflow } = useWorkflowAutosave();
  // Keep the latest materialized PlanV2 from refine/execute to enable iterative refinement
  const [graphSpec, setGraphSpec] = useState<any | null>(null);
  // Upload/credits modal
  const [quotaModal, setQuotaModal] = useState<{ visible: boolean; title: string; message: string; showSignIn: boolean; showBuy: boolean }>(() => ({ visible: false, title: '', message: '', showSignIn: false, showBuy: false }));
  const hasInitializedRef = useRef(false);
  // Confirmation modal: shown when attempting to refine after execution
  const [confirmRestartOpen, setConfirmRestartOpen] = useState<boolean>(false);

  // File upload hook
  const { uploadingStates, uploadErrors, handleFilesChange  } = useFileUpload({
    workflowId,
    isAutoSaving,
    isAnonymous,
    stepUploadedMediaFiles,
    steps,
    onUploadSuccess: addUploadedMediaFiles,
    onSetActiveMedia: setActiveMedia,
    onShowQuotaModal: setQuotaModal,
  });

  // Normalize node statuses (map 'idle'->'pending') for validation
  const normalizedNodeStatusById = useMemo(() => {
    const out: Record<string, 'pending' | 'running' | 'success' | 'error' | undefined> = {};
    const src = nodeStatusById || {} as Record<string, any>;
    for (const [k, v] of Object.entries(src)) {
      const mapped = v === 'idle' ? 'pending' : v;
      if (mapped === 'pending' || mapped === 'running' || mapped === 'success' || mapped === 'error') {
        out[k] = mapped;
      } else {
        out[k] = undefined;
      }
    }
    return out;
  }, [nodeStatusById]);

  // Workflow validation hook (LLM-powered)
  const {
    validationResult,
    isValidating,
    validateExecution,
    clearValidation,
  } = useWorkflowValidation({
    workflowIntent: initialRequest || currentRequest || '',
    steps,
    graphSpec,
    stepNodeMap,
    stepUploadedMediaFiles,
    stepInputValues,
    nodeStatusById: normalizedNodeStatusById,
    onShowQuotaModal: setQuotaModal,
    isAnonymous,
  });

  // Helper to set node status for a step
  const setNodeStatusForStep = useCallback((stepId: string, status: 'success' | 'error' | 'running') => {
    const nodeIds = stepNodeMap && stepNodeMap[stepId] && stepNodeMap[stepId].length > 0 ? stepNodeMap[stepId] : [stepId];
    const updates: Record<string, 'success' | 'error' | 'running'> = {};
    nodeIds.forEach(nid => { updates[nid] = status; });
    setNodeStatuses(updates as any);
  }, [stepNodeMap, setNodeStatuses]);

  // Task polling hook
  const { pollTaskStatus, clearStepPolling } = useTaskPolling({
    onStepSuccess: (stepId) => {
      setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'success' }));
      setNodeStatusForStep(stepId, 'success');
      setCompletedSteps(prev => {
        const next = new Set(prev);
        next.add(stepId);
        return next;
      });
    },
    onStepError: (stepId) => {
      setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
      setNodeStatusForStep(stepId, 'error');
    },
    onStepRunning: (stepId) => {
      setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'running' }));
      setNodeStatusForStep(stepId, 'running');
    },
  });

  // Track the globally current media to keep MediaLibraryPanel selection in sync
  const { currentMedia } = useMediaStore();

  const refiningRef = useRef(false);
  const autoRefineSelectionsTriggeredRef = useRef(false);

  // Keep step↔node mapping in sync with steps and graphSpec
  useNodeStatusSync(steps, graphSpec);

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

  // Autosave logic is now provided by useWorkflowAutosave()

  // Inpaint/ Upscale hooks
  const { runInpaint, runUpscale } = useInpaint();

  // Selected step state for stepper sidebar layout
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);

  // Auto-mask removed from MVP

  // Helper function to check if a step is completed
  const isStepCompleted = (step: Step): boolean => {
    const isUploadOptional = (s: Step): boolean => {
      try {
        if ((s as any)?.optional === true) return true;
      } catch {}
      const t = (s.title || '').toLowerCase();
      const d = (s.description || '').toLowerCase();
      if (t.includes('optional')) return true;
      if (d.includes('optional') || d.includes('skip this step') || d.includes('you may skip')) return true;
      return false;
    };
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
      const optional = isUploadOptional(step);
      if (optional) return true;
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
      try {
        const hasBeforeAfterOutputs = Array.isArray((step as any).media) && ((step as any).media as any[]).some((m: any) => !!m?.before_url);
        if (hasBeforeAfterOutputs) {
          const currentIdx = steps.findIndex(s => s.id === step.id);
          const nextConsumer = steps.slice(currentIdx + 1).find(s => (
            s.component_type === 'button_action' || s.component_type === 'download' || !!s.requires_editor_input
          ));
          if (nextConsumer) {
            const selectedCount = ((step as any).media as any[]).filter((m: any) => !!m?.selected).length;
            if (selectedCount === 0) {
              return false;
            }
          }
        }
      } catch {}
      if (completedSteps.has(step.id)) {
        return true;
      }
      if (step.requires_editor_input && step.selections && step.selections.length > 0) {
        return true;
      }
      if (step.title?.toLowerCase().includes('download') || step.title?.toLowerCase().includes('review')) {
        const hasStepMedia = Array.isArray((step as any).media) && (step as any).media.length > 0;
        const storeMediaCount = stepUploadedMediaFiles[step.id] ? Object.keys(stepUploadedMediaFiles[step.id]).length : 0;
        if (hasStepMedia || storeMediaCount > 0) {
          return true;
        }
      }
      return false;
    }
    
    if (step.requires_editor_input) {
    // Editor step is complete if selections exist
    return !!(step.selections && step.selections.length > 0);
  }
  
  if (step.component_type === 'download' || (typeof step.title === 'string' && step.title.toLowerCase().includes('download'))) {
    // Consider download step complete when it has media to present
    const hasStepMedia = Array.isArray((step as any).media) && (step as any).media.length > 0;
    const storeMediaCount = stepUploadedMediaFiles[step.id] ? Object.keys(stepUploadedMediaFiles[step.id] || {}).length : 0;
    return hasStepMedia || storeMediaCount > 0;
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
      
      const isCompleted = isStepCompleted(step);
      
      // If we've found an incomplete step, disable all subsequent steps
      if (foundIncomplete) {
        disabledIds.add(step.id);
      } else if (!isCompleted) {
        // Found first incomplete step - don't disable it, but flag for subsequent steps
        foundIncomplete = true;
      }
      
      // Debug logging for step completion status
      if (step.component_type === 'download' || step.title?.toLowerCase().includes('download')) {
        console.log(`[disabledStepIds] Download step "${step.id}" completion check:`, {
          isCompleted,
          hasStepMedia: Array.isArray((step as any).media) ? (step as any).media.length : 0,
          storeMediaCount: stepUploadedMediaFiles[step.id] ? Object.keys(stepUploadedMediaFiles[step.id]).length : 0,
          inCompletedSteps: completedSteps.has(step.id),
          nodeStatus: stepNodeMap?.[step.id]?.map(nid => ({ nid, status: nodeStatusById?.[nid] })),
          willBeDisabled: disabledIds.has(step.id) || foundIncomplete,
        });
      }
    }
    
    return disabledIds;
  }, [steps, stepUploadedMediaFiles, stepInputValues, completedSteps, nodeStatusById, stepNodeMap]);

  // When node statuses are present, derive completedSteps from them to keep UI in sync with orchestrator
  useEffect(() => {
    if (!nodeStatusById || Object.keys(nodeStatusById).length === 0) return;
    try {
      setCompletedSteps(prevCompleted => {
        const next = new Set<string>();
        for (const s of steps) {
          const ids = (stepNodeMap && stepNodeMap[s.id] && stepNodeMap[s.id].length > 0) ? stepNodeMap[s.id] : [s.id];
          const allSuccess = ids.every(nid => nodeStatusById?.[nid] === 'success' || nodeStatusById?.[nid] === 'skipped');
          const anyUndefined = ids.some(nid => nodeStatusById?.[nid] === undefined);
          
          if (allSuccess) {
            next.add(s.id);
          } else if (anyUndefined && prevCompleted.has(s.id)) {
            // Preserve manually completed steps when node status is undefined
            // This happens when steps were marked complete during execution but node statuses haven't updated yet
            next.add(s.id);
            console.log(`[completedSteps effect] Preserving manually completed step "${s.id}" (node status undefined)`);
          } else {
            // Special case: download/review steps with media should be considered complete
            // even if node status isn't tracked (they're populated post-execution)
            if (s.component_type === 'download' || s.title?.toLowerCase().includes('download') || s.title?.toLowerCase().includes('review')) {
              const hasStepMedia = Array.isArray((s as any).media) && (s as any).media.length > 0;
              const storeMediaCount = stepUploadedMediaFiles[s.id] ? Object.keys(stepUploadedMediaFiles[s.id]).length : 0;
              if (hasStepMedia || storeMediaCount > 0) {
                next.add(s.id);
                console.log(`[completedSteps effect] Marking download/review step "${s.id}" as complete due to media presence`);
              }
            }
          }
        }
        return next;
      });
    } catch {}
  }, [steps, stepNodeMap, nodeStatusById, stepUploadedMediaFiles]);

  // Visible steps exclude the placeholder and execute-type steps (execution is handled by the bottom UI section)
  const visibleSteps = useMemo(() => steps.filter(s => {
    // Filter out execute workflow steps since we have a dedicated execution UI at the bottom
    const title = (s.title || '').toLowerCase();
    if (title.includes('execute workflow') || title === 'execute') return false;
    return true;
  }), [steps]);

  // Initialize and sync selected step with steps and editor state (ignore placeholder)
  useEffect(() => {
    if (visibleSteps.length === 0) {
      setSelectedStepId(null);
      return;
    }
    if (!selectedStepId || !visibleSteps.find(s => s.id === selectedStepId)) {
      setSelectedStepId(visibleSteps[0].id);
    }
  }, [visibleSteps]);

  useEffect(() => {
    if (currentEditorStep) {
      setSelectedStepId(currentEditorStep.id);
    }
  }, [currentEditorStep]);

  const selectedStep = useMemo(() => {
    if (visibleSteps.length === 0) return null;
    return visibleSteps.find(s => s.id === selectedStepId) || visibleSteps[0] || null;
  }, [visibleSteps, selectedStepId]);

  // setNodeStatusForStep helper is now defined earlier near the hook declarations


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
        before_url: m.before_url,
        gen_group: (m as any)?.gen_group,
        selected: (m as any)?.selected,
        metadata: (m as any)?.metadata,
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

  useEffect(() => {
    const errors: Record<string, string> = {};
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const isBeforeAfterStep = step.component_type === 'button_action' && Array.isArray((step as any).media) && ((step as any).media as any[]).some((m: any) => !!m?.before_url);
      if (isBeforeAfterStep) {
        const media = Array.isArray((step as any).media) ? ((step as any).media as any[]) : [];
        const hasOutputs = media.some((m: any) => !!(m as any)?.before_url);
        const hasSelections = media.some((m: any) => (m as any)?.selected === true);
        const nextConsumer = steps.slice(i + 1).find(s => (
          s.component_type === 'button_action' || s.component_type === 'download' || !!s.requires_editor_input
        ));
        if (hasOutputs && !hasSelections && nextConsumer) {
          errors[step.id] = 'Please select at least one generated image to continue.';
        }
      }
    }
    setValidationErrors(errors);
  }, [steps]);
  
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

  useEffect(() => {
    if (autoRefineSelectionsTriggeredRef.current) return;
    if (hasExecuted) return;
    const intent = (initialRequest || currentRequest || '').toLowerCase();
    const isRemoval = ['remove', 'remove subject', 'remove object', 'erase', 'cut out', 'cutout', 'remove background'].some(k => intent.includes(k));
    if (!isRemoval) return;
    let uploadCount = 0;
    steps.filter(s => s.component_type === 'upload').forEach(s => {
      const m = stepUploadedMediaFiles[s.id] || {};
      uploadCount += Object.keys(m).length;
    });
    if (uploadCount <= 5) return;
    const hasEditor = steps.some(s => (s.requires_editor_input === true) && (((s.editor_mode || '') + '').toLowerCase() === 'foreground_selection' || ((s.title || '') + '').toLowerCase().includes('selection')));
    if (hasEditor) { autoRefineSelectionsTriggeredRef.current = true; return; }
    const mediaContexts: UploadedMediaContext[] = [] as any;
    Object.values(stepUploadedMediaFiles).forEach(stepMedia => {
      Object.values(stepMedia).forEach((uploadedFile: any) => {
        if (uploadedFile.serverFilePath && uploadedFile.metadata) {
          mediaContexts.push({
            source_step_id: steps.find(s => s.component_type === 'upload' && stepUploadedMediaFiles[s.id]?.[uploadedFile.id])?.id || '',
            file_path_on_server: uploadedFile.serverFilePath,
            original_file_name: uploadedFile.name,
            media_type: uploadedFile.type,
            width: uploadedFile.metadata.width,
            height: uploadedFile.metadata.height,
          } as any);
        }
      });
    });
    const minimalSteps = steps
      .map((s) => ({
        id: s.id,
        title: s.title,
        description: s.description,
        component_type: s.component_type,
        required_parameters: Array.isArray(s.required_parameters) ? s.required_parameters : [],
        requires_editor_input: s.requires_editor_input ?? undefined,
        editor_mode: s.editor_mode ?? undefined,
        editor_prompt: s.editor_prompt ?? undefined,
        preloaded_editor_selections: (s as any).preloaded_editor_selections ?? undefined,
        supports_manual_mask_creation: (s as any).supports_manual_mask_creation ?? undefined,
      }));
    (async () => {
      const rr = 'For this large batch removal, after upload insert: Make Selection on Exemplar (editor foreground_selection), then Remove subject/object (button_action with preview), then AI Fill Settings, Fill or Replace Background (AI), and Download. Keep existing steps and order logical.';
      try {
        const refinedWorkflow = await refineWorkflow({
          original_task: initialRequest || currentRequest || '',
          refinement_request: rr,
          current_workflow_steps: minimalSteps as any,
          media_contexts: mediaContexts,
          previous_graph_spec: graphSpec || undefined,
        } as any);
        if (refinedWorkflow && refinedWorkflow.steps) {
          setWorkflowStoreSteps(refinedWorkflow.steps || []);
          if ((refinedWorkflow as any).graph_spec) {
            setGraphSpec((refinedWorkflow as any).graph_spec);
            try { mergeGraphSpec((refinedWorkflow as any).graph_spec); } catch {}
          }
          autoRefineSelectionsTriggeredRef.current = true;
        }
      } catch {}
    })();
  }, [steps, stepUploadedMediaFiles, initialRequest, currentRequest, hasExecuted, graphSpec, mergeGraphSpec, setGraphSpec, setWorkflowStoreSteps]);

  const handlePrimaryAction = async () => {
    if (workflowAction === 'create') {
      await handleNewWorkflowRequest();
    } else {
      await handleRefineWorkflowRequest();
    }
  };

  const handleRefineWorkflowRequest = async () => {
    if (!currentRequest.trim() || refiningRef.current) return;

    // Guard: Block refinement after execution -> show confirmation modal instead
    if (useWorkflowStore.getState().hasExecuted) {
      setConfirmRestartOpen(true);
      return;
    }

    useWorkflowStore.setState({ isLoading: true, error: null });
    setErrorSuggestions([]);
    refiningRef.current = true;

    // Consolidate media contexts from all upload steps
    const mediaContexts: UploadedMediaContext[] = [];
    Object.values(stepUploadedMediaFiles).forEach(stepMedia => {
      Object.values(stepMedia).forEach((uploadedFile: any) => {
        if (uploadedFile.serverFilePath && uploadedFile.metadata) {
          mediaContexts.push({
            source_step_id: steps.find((s: Step) => s.component_type === 'upload' && (stepUploadedMediaFiles as any)[s.id]?.[uploadedFile.id])?.id || '',
            file_path_on_server: uploadedFile.serverFilePath,
            original_file_name: uploadedFile.name,
            media_type: uploadedFile.type,
            width: uploadedFile.metadata.width,
            height: uploadedFile.metadata.height,
          });
        }
      });
    });

    try {
      const minimalSteps = steps
        .map((s) => ({
          id: s.id,
          title: s.title,
          description: s.description,
          component_type: s.component_type,
          required_parameters: Array.isArray(s.required_parameters) ? s.required_parameters : [],
          requires_editor_input: s.requires_editor_input ?? undefined,
          editor_mode: s.editor_mode ?? undefined,
          editor_prompt: s.editor_prompt ?? undefined,
          preloaded_editor_selections: (s as any).preloaded_editor_selections ?? undefined,
          supports_manual_mask_creation: (s as any).supports_manual_mask_creation ?? undefined,
        }));

      addRefinementRequest(currentRequest);
      const refinedWorkflow = await refineWorkflow({
        original_task: initialRequest || currentRequest || '',
        refinement_request: currentRequest,
        current_workflow_steps: minimalSteps as any,
        media_contexts: mediaContexts,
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
        setWorkflowStoreSteps(refinedWorkflow.steps || []);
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
  // File upload logic now handled by useFileUpload hook
  // Task polling logic now handled by useTaskPolling hook

  const handleFileDelete = (stepId: string, fileId: string) => {
    removeUploadedMediaFile(stepId, fileId);
  };

  const handleMediaToggleSelection = (stepId: string, mediaId: string) => {
    const stepIdx = steps.findIndex((s: Step) => s.id === stepId);
    if (stepIdx === -1) return;
    
    const step = steps[stepIdx];
    const media = Array.isArray((step as any).media) ? ((step as any).media as any[]) : [];
    const updated = media.map((m: any) => 
      m.id === mediaId ? { ...m, selected: !(m as any)?.selected } : m
    );
    
    const nextSteps = [...steps];
    nextSteps[stepIdx] = { ...step, media: updated } as Step;
    
    const currentIdx = stepIdx;
    const nextConsumerIdx = nextSteps.slice(currentIdx + 1).findIndex((s: Step) => (
      s.component_type === 'button_action' || s.component_type === 'download' || !!s.requires_editor_input
    ));
    const absoluteNextConsumerIdx = nextConsumerIdx >= 0 ? (currentIdx + 1 + nextConsumerIdx) : -1;
    const selectedMedia = updated.filter((m: any) => (m as any)?.selected);

    const downloadStepIdx = nextSteps.findIndex((s: Step) => s.component_type === 'download');
    if (downloadStepIdx !== -1) {
      nextSteps[downloadStepIdx] = {
        ...nextSteps[downloadStepIdx],
        media: selectedMedia,
      } as Step;
    }

    try {
      if (absoluteNextConsumerIdx !== -1) {
        const nextConsumer = nextSteps[absoluteNextConsumerIdx];
        const files = selectedMedia.map((m: any) => ({
          id: m.id || m.name,
          file: new File([], m.name || (m.id || 'image.png'), { type: m.type || 'image/png' }),
          url: m.url,
          name: m.name || (m.id || 'image.png'),
          type: m.type || 'image/png',
          serverFilePath: m.serverFilePath || m.url,
          gen_group: m.gen_group,
          selected: true,
          metadata: { ...(m.metadata || {}), source_before_url: m.before_url },
        }));
        if (files.length > 0) {
          try { addUploadedMediaFiles(nextConsumer.id, files as any); } catch {}
        }
      }
    } catch {}
    
    setWorkflowStoreSteps(nextSteps);
  };

  const handleActionClick = async (stepId: string, step: Step) => {
    console.log(`Action clicked for step ${stepId}`, step);
    
    // Mark button action step as completed
    // Immediately set the status to 'running' for feedback
    setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'running' }));
    setNodeStatusForStep(stepId, 'running');
    
    // Check if this is a 'Generate Selections' button (check multiple possible IDs and title patterns)
    // Auto-mask removed: no generate selections button branch

    const titleLower = (step.title || '').toLowerCase();
    const isRemoveBackgrounds = step.component_type === 'button_action' && (
      titleLower.includes('remove background') ||
      titleLower.includes('remove backgrounds') ||
      titleLower.includes('remove bg') ||
      titleLower.includes('background removal')
    );
    const isFillAI = step.component_type === 'button_action' && (
      titleLower.includes('fill or replace background') ||
      titleLower.includes('fill background') ||
      stepId.includes('fill_background')
    );
    const isUpscaleAI = step.component_type === 'button_action' && (
      titleLower.includes('upscale') ||
      titleLower.includes('super resolution') ||
      titleLower.includes('super-resolution') ||
      stepId.toLowerCase().includes('upscale')
    );
    
    if (isRemoveBackgrounds) {
      try {
        if (!workflowId) throw new Error('Workflow ID is missing.');

        const toServerWebPath = (p?: string): string => {
          if (!p) return '';
          try {
            if (p.startsWith('http')) return new URL(p).pathname;
            if (typeof window !== 'undefined' && p.startsWith(window.location.origin)) {
              return p.replace(window.location.origin, '');
            }
          } catch {}
          return p;
        };
        const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
        const toWebUrl = (p: string): string => {
          if (!p) return p;
          try {
            if (p.startsWith('http://') || p.startsWith('https://')) return p;
            const idx = p.indexOf('/static/');
            if (idx >= 0) return `${apiBase}${p.slice(idx)}`;
            if (p.startsWith('/')) return `${apiBase}${p}`;
            return `${apiBase}/static/${p}`;
          } catch { return p; }
        };
        const toStaticServerPath = (p?: string): string => {
          const sp = toServerWebPath(p || '');
          if (!sp) return '';
          if (sp.startsWith('static://')) return '/static/' + sp.slice('static://'.length);
          return sp;
        };

        const getAllowedMediaIdsForStep = (sId: string): Set<string> => {
          const direct = stepUploadedMediaFiles[sId] || {};
          const ids = Object.keys(direct || {});
          if (ids.length > 0) return new Set(ids);
          const idx = steps.findIndex(s => s.id === sId);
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
        const findMediaById = (mediaId: string) => {
          for (const mediaMap of Object.values(stepUploadedMediaFiles)) {
            if (mediaMap && (mediaMap as any)[mediaId]) return (mediaMap as any)[mediaId];
          }
          return undefined;
        };

        const currentIdx = steps.findIndex(s => s.id === stepId);
        const verifiedByMedia: Record<string, string[]> = {};
        for (let i = 0; i < currentIdx; i++) {
          const s = steps[i];
          const sels: any[] = Array.isArray((s as any)?.selections) ? ((s as any).selections as any[]) : [];
          for (const sel of sels) {
            const mid = sel?.mediaId;
            const bmp = sel?.selection_data?.binary_mask_path || sel?.binary_mask_path || sel?.mask_path;
            if (!mid || !bmp) continue;
            if (!verifiedByMedia[mid]) verifiedByMedia[mid] = [];
            const webPath = toServerWebPath(bmp);
            if (!verifiedByMedia[mid].includes(webPath)) verifiedByMedia[mid].push(webPath);
          }
        }

        const allowedMediaIds = getAllowedMediaIdsForStep(stepId);
        const batch = Array.from(allowedMediaIds).map((mid) => {
          const m = findMediaById(mid);
          const image_path = toServerWebPath((m as any)?.serverFilePath || (m as any)?.url || '');
          const srcId = (m as any)?.metadata?.source_media_id || mid;
          const mask_paths = (verifiedByMedia[srcId] || verifiedByMedia[mid] || []).map(u => toServerWebPath(u));
          if (!image_path) return null as any;
          return { image_path, mask_paths, output_path: `/static/processed/${workflowId}/${mid}/cutout.png` };
        }).filter(Boolean) as Array<{ image_path: string; mask_paths: string[]; output_path: string }>;

        if (batch.length === 0) throw new Error('No eligible media found for removal.');

        const resp = await fetch('/api/vision/apply-cutouts-with-masks-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ batch_data: batch, workflow_id: workflowId, step_id: stepId, keep_selection: true }),
        });
        const data = await resp.json();
        if (!resp.ok || !data?.success) throw new Error(data?.error || 'Remove backgrounds failed');

        const outPaths: string[] = Array.isArray(data.output_paths) ? data.output_paths : [];
        if (!outPaths.length) throw new Error('No outputs produced');

        // Best-effort: wait until files are actually visible via HTTP before updating UI
        const afterUrls = outPaths.map((p) => toWebUrl(toStaticServerPath(p)));
        const waitUntilAvailable = async (url: string, maxMs = 4000) => {
          const start = Date.now();
          while (Date.now() - start < maxMs) {
            try {
              const r = await fetch(url, { method: 'HEAD' });
              if (r.ok) return true;
            } catch {}
            await new Promise((res) => setTimeout(res, 250));
          }
          return false;
        };
        await Promise.all(afterUrls.map((u) => waitUntilAvailable(u).catch(() => false)));

        const stamp = Date.now();
        const pairs = Array.from(allowedMediaIds).map((mid, i) => {
          const m = findMediaById(mid);
          const beforeUrl = (m as any)?.url ? (m as any).url : toWebUrl(toServerWebPath((m as any)?.serverFilePath || ''));
          const raw = outPaths[Math.min(i, outPaths.length - 1)] as string;
          const afterUrl = toWebUrl(toStaticServerPath(raw)) + `?v=${stamp}`; // cache-buster
          const srcId = (m as any)?.metadata?.source_media_id || mid;
          return {
            id: `removed_${mid}_${stamp}`,
            name: `removed_${mid}_${stamp}.png`,
            type: 'image/png',
            url: afterUrl,
            before_url: beforeUrl,
            gen_group: String(stamp),
            selected: false,
            metadata: { op: 'cutout', source_media_id: srcId },
          } as any;
        });

        const nextSteps = (steps || []).map((s: Step) => (s.id === stepId ? ({ ...s, media: pairs as any[] }) : s));
        setWorkflowStoreSteps(nextSteps);
        setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'success' }));
        setNodeStatusForStep(stepId, 'success');
      } catch (e: any) {
        console.error('Error in Remove Backgrounds:', e);
        setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
        setNodeStatusForStep(stepId, 'error');
      }
    } else if (isFillAI) {
      try {
        if (!workflowId) throw new Error('Workflow ID is missing.');

        // Helpers
        const toServerWebPath = (p?: string): string => {
          if (!p) return '';
          try {
            if (p.startsWith('http')) return new URL(p).pathname;
            if (typeof window !== 'undefined' && p.startsWith(window.location.origin)) {
              return p.replace(window.location.origin, '');
            }
          } catch {}
          return p;
        };
        const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
        const toWebUrl = (p: string): string => {
          if (!p) return p;
          try {
            if (p.startsWith('http://') || p.startsWith('https://')) return p;
            const idx = p.indexOf('/static/');
            if (idx >= 0) return `${apiBase}${p.slice(idx)}`;
            if (p.startsWith('/')) return `${apiBase}${p}`;
            return `${apiBase}/static/${p}`;
          } catch { return p; }
        };

        // Determine allowed media for this step (same approach as below, but local here)
        const getAllowedMediaIdsForStep = (sId: string): Set<string> => {
          const direct = stepUploadedMediaFiles[sId] || {};
          const ids = Object.keys(direct || {});
          if (ids.length > 0) return new Set(ids);
          const idx = steps.findIndex(s => s.id === sId);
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
        const findMediaById = (mediaId: string) => {
          for (const mediaMap of Object.values(stepUploadedMediaFiles)) {
            if (mediaMap && mediaMap[mediaId]) return mediaMap[mediaId];
          }
          return undefined;
        };

        // Gather verified selections from previous steps (prefer latest prior step with selections)
        const currentIdx = steps.findIndex(s => s.id === stepId);
        const verifiedByMedia: Record<string, string[]> = {};
        for (let i = 0; i < currentIdx; i++) {
          const s = steps[i];
          const sels: any[] = Array.isArray(s?.selections) ? (s.selections as any[]) : [];
          for (const sel of sels) {
            const mid = sel?.mediaId;
            const bmp = sel?.selection_data?.binary_mask_path || sel?.binary_mask_path;
            if (!mid || !bmp) continue;
            if (!verifiedByMedia[mid]) verifiedByMedia[mid] = [];
            const webPath = toServerWebPath(bmp);
            if (!verifiedByMedia[mid].includes(webPath)) verifiedByMedia[mid].push(webPath);
          }
        }

        // ROBUST: Always find original upload step media, never rely on Fill step's own media
        const currentStepIdx = steps.findIndex(s => s.id === stepId);
        let uploadStepMedia: Record<string, UploadedMediaFile> = {};
        for (let i = currentStepIdx - 1; i >= 0; i--) {
          if (steps[i].component_type === 'upload') {
            uploadStepMedia = stepUploadedMediaFiles[steps[i].id] || {};
            if (Object.keys(uploadStepMedia).length > 0) {
              console.log(`[Fill Step] Found ${Object.keys(uploadStepMedia).length} original images from upload step "${steps[i].id}"`);
              break;
            }
          }
        }
        
        const allowedMediaIdsArr = Object.keys(uploadStepMedia);
        console.log(`[Fill Step] Using ${allowedMediaIdsArr.length} original images as input:`, allowedMediaIdsArr);
        
        if (allowedMediaIdsArr.length === 0) {
          throw new Error('No original input images found. Please upload images first.');
        }
        
        // Prefer values from this step; if missing, search previous steps for settings (e.g., AI Fill Settings)
        const localVals = stepInputValues[stepId] || {};
        const findPreviousSettings = () => {
          const idx = steps.findIndex(s => s.id === stepId);
          let out: any = {};
          for (let i = idx - 1; i >= 0; i--) {
            const s = steps[i];
            const v = stepInputValues[s.id] || {};
            if (v.provider_id && !out.provider_id) out.provider_id = v.provider_id;
            if (v.model_id && !out.model_id) out.model_id = v.model_id;
            if ((v.prompt || v.description) && !out.prompt) out.prompt = v.prompt || v.description;
            if (v.prompt_per_image && !out.prompt_per_image) out.prompt_per_image = v.prompt_per_image;
            if (v.options && !out.options) out.options = v.options;
            if (out.provider_id && out.model_id && out.prompt) break;
          }
          return out;
        };
        const prevVals = findPreviousSettings();
        const provider_id = String((localVals.provider_id || prevVals.provider_id || 'replicate')).trim();
        const model_id = String((localVals.model_id || prevVals.model_id || 'bytedance/seededit-3.0')).trim();
        const prompt = String((localVals.prompt || localVals.description || prevVals.prompt || '')).trim();
        const prompt_per_image_raw = String((localVals.prompt_per_image || prevVals.prompt_per_image || '') || '');
        const mergedOptions = (localVals.options || prevVals.options || undefined) as any;

        const stamp = Date.now();
        let perImageList = prompt_per_image_raw
          .split(/\r?\n|,/)
          .map((s: string) => s.trim())
          .filter((s: string) => s.length > 0);
        // Fallback: if user typed multiple prompts into the single Prompt box, split that
        if (perImageList.length === 0) {
          const splitFromPrompt = (prompt || '')
            .split(/\r?\n|,/)
            .map((s: string) => s.trim())
            .filter((s: string) => s.length > 0);
          if (splitFromPrompt.length > 1) {
            console.log('[Fill Step] Using multi-line Prompt as per-image prompts');
            perImageList = splitFromPrompt;
          }
        }

        const items = allowedMediaIdsArr.map((mid, idx) => {
          const m = uploadStepMedia[mid]; // Use direct lookup from upload step
          if (!m) {
            console.warn(`[Fill Step] Media ${mid} not found in upload step, skipping`);
            return null;
          }
          const image_uri = toServerWebPath(m?.serverFilePath || m?.url || '');
          if (!image_uri) {
            console.warn(`[Fill Step] No valid image_uri for media ${mid}, skipping`);
            return null;
          }
          console.log(`[Fill Step] Including input image: ${mid} -> ${image_uri}`);
          const mask_uris = (verifiedByMedia[mid] || []).map(u => toServerWebPath(u));
          const output_uri = `static://processed/${workflowId}/${mid}/filled_${stamp}.png`;
          const itemPrompt = perImageList[idx] || prompt || undefined;
          return { image_uri, mask_uris, output_uri, prompt: itemPrompt } as any;
        }).filter((it): it is { image_uri: string; mask_uris: string[]; output_uri: string } => 
          !!it && !!it.image_uri
        );

        if (items.length === 0) {
          throw new Error('No valid input images found for inpainting. Please ensure images are uploaded.');
        }
        
        console.log(`[Fill Step] Sending ${items.length} items to inpaint with model ${model_id}:`, 
          items.map(it => it.image_uri));

        const resp = await runInpaint({
          provider_id,
          model_id,
          prompt,
          prompt_per_image: prompt_per_image_raw,
          items,
          workflow_id: workflowId,
          step_id: stepId,
          options: mergedOptions,
        });

        if (!resp?.success) throw new Error('Inpaint failed');

        const outPaths: string[] = (resp as any).output_paths || (resp as any).web_paths || [];
        if (!Array.isArray(outPaths) || outPaths.length === 0) {
          throw new Error('No outputs produced');
        }

        // Build before/after pairs and attach to step.media
        const inputPaths: string[] = Array.isArray((resp as any).input_paths) ? (resp as any).input_paths : [];
        const pairs = allowedMediaIdsArr.map((mid: string, i: number) => {
          const m = findMediaById(mid);
          const beforeRaw = inputPaths[Math.min(i, inputPaths.length - 1)] || (m?.serverFilePath || m?.url || '');
          const beforeUrl = toWebUrl(toServerWebPath(String(beforeRaw)));
          const raw = outPaths[Math.min(i, outPaths.length - 1)] as string;
          const afterUrl = toWebUrl(raw);
          const usedPrompt = ((items[i] as any)?.prompt as string | undefined) || prompt;
          return {
            id: `filled_${mid}_${stamp}`,
            name: `filled_${mid}_${stamp}.png`,
            type: 'image/png',
            url: afterUrl,
            before_url: beforeUrl,
            gen_group: String(stamp),
            selected: false,
            metadata: { provider_id, model_id, prompt: usedPrompt },
          } as any;
        });

        const nextSteps = (steps || []).map((s: Step) => {
          if (s.id !== stepId) return s;
          const existing = Array.isArray((s as any).media) ? ((s as any).media as any[]) : [];
          const merged = [...existing, ...pairs];
          const seen = new Set<string>();
          const deduped = merged.filter((m: any) => {
            const key = String(m?.url || m?.serverFilePath || m?.id || '');
            if (!key) return false;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
          return { ...s, media: deduped as any[] } as Step;
        });
        setWorkflowStoreSteps(nextSteps);
        setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'success' }));
        setNodeStatusForStep(stepId, 'success');
      } catch (e: any) {
        console.error('Error in Fill/Replace Background (AI):', e);
        setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
        setNodeStatusForStep(stepId, 'error');
      }
    } else if (isUpscaleAI) {
      try {
        if (!workflowId) throw new Error('Workflow ID is missing.');

        const toServerWebPath = (p?: string): string => {
          if (!p) return '';
          try {
            if (p.startsWith('http')) return new URL(p).pathname;
            if (typeof window !== 'undefined' && p.startsWith(window.location.origin)) {
              return p.replace(window.location.origin, '');
            }
          } catch {}
          return p;
        };
        const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
        const toWebUrl = (p: string): string => {
          if (!p) return p;
          try {
            if (p.startsWith('http://') || p.startsWith('https://')) return p;
            const idx = p.indexOf('/static/');
            if (idx >= 0) return `${apiBase}${p.slice(idx)}`;
            if (p.startsWith('/')) return `${apiBase}${p}`;
            return `${apiBase}/static/${p}`;
          } catch { return p; }
        };

        // Find original upload media before this step
        const currentStepIdx = steps.findIndex(s => s.id === stepId);
        let uploadStepMedia: Record<string, UploadedMediaFile> = {};
        for (let i = currentStepIdx - 1; i >= 0; i--) {
          if (steps[i].component_type === 'upload') {
            uploadStepMedia = stepUploadedMediaFiles[steps[i].id] || {};
            if (Object.keys(uploadStepMedia).length > 0) break;
          }
        }
        const allowedMediaIdsArr = Object.keys(uploadStepMedia);
        if (allowedMediaIdsArr.length === 0) throw new Error('No input images found. Please upload images first.');

        const localVals = stepInputValues[stepId] || {};
        const provider_id = String((localVals.provider_id || 'replicate')).trim();
        const model_id = String((localVals.model_id || 'philz1337x/clarity-upscaler')).trim();
        const mergedOptions: any = { ...(localVals.options || {}) };
        // Include scale from step settings if present
        if (localVals.scale && !isNaN(Number(localVals.scale))) {
          mergedOptions.scale = Number(localVals.scale);
        }

        const stamp = Date.now();
        const items = allowedMediaIdsArr.map((mid) => {
          const m = uploadStepMedia[mid];
          if (!m) return null as any;
          const image_uri = toServerWebPath(m?.serverFilePath || m?.url || '');
          if (!image_uri) return null as any;
          const output_uri = `static://processed/${workflowId}/${mid}/upscaled_${stamp}.png`;
          return { image_uri, output_uri } as any;
        }).filter(Boolean) as Array<{ image_uri: string; output_uri: string }>;

        const resp = await runUpscale({
          provider_id,
          model_id,
          items,
          workflow_id: workflowId,
          step_id: stepId,
          options: mergedOptions,
        });
        if (!resp?.success) throw new Error('Upscale failed');

        const outPaths: string[] = (resp as any).output_paths || [];
        if (!Array.isArray(outPaths) || outPaths.length === 0) {
          throw new Error('No outputs produced');
        }

        // Build before/after pairs for UI
        const pairs = allowedMediaIdsArr.map((mid: string, i: number) => {
          const m = uploadStepMedia[mid];
          const beforeUrl = toWebUrl(toServerWebPath(m?.serverFilePath || m?.url || ''));
          const raw = outPaths[Math.min(i, outPaths.length - 1)] as string;
          const afterUrl = toWebUrl(raw);
          return {
            id: `upscaled_${mid}_${stamp}`,
            name: `upscaled_${mid}_${stamp}.png`,
            type: 'image/png',
            url: afterUrl,
            before_url: beforeUrl,
            gen_group: String(stamp),
            selected: false,
            metadata: { provider_id, model_id, source_media_id: mid },
          } as any;
        });

        const nextSteps = (steps || []).map((s: Step) => {
          if (s.id !== stepId) return s;
          const existing = Array.isArray((s as any).media) ? ((s as any).media as any[]) : [];
          const merged = [...existing, ...pairs];
          const seen = new Set<string>();
          const deduped = merged.filter((m: any) => {
            const key = String(m?.url || m?.serverFilePath || m?.id || '');
            if (!key) return false;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
          return { ...s, media: deduped as any[] } as Step;
        });
        setWorkflowStoreSteps(nextSteps);
        setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'success' }));
        setNodeStatusForStep(stepId, 'success');
      } catch (e: any) {
        console.error('Error in Upscale Images (AI):', e);
        setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
        setNodeStatusForStep(stepId, 'error');
      }
    } else if (step.component_type === 'button_action') {
      // Generic step execution for other button actions
      // Build proper execution context with media, selections, etc. from previous steps
      try {
        if (!workflowId) {
          throw new Error("Workflow ID is missing.");
        }

        // Helper functions (same as in handleExecuteWorkflow)
        const toServerWebPath = (p?: string): string => {
          if (!p) return '';
          try {
            if (p.startsWith('http')) return new URL(p).pathname;
            if (typeof window !== 'undefined' && p.startsWith(window.location.origin)) {
              return p.replace(window.location.origin, '');
            }
          } catch {}
          return p;
        };

        const getAllowedMediaIdsForStep = (sId: string): Set<string> => {
          const direct = stepUploadedMediaFiles[sId] || {};
          const ids = Object.keys(direct || {});
          if (ids.length > 0) return new Set(ids);
          const idx = steps.findIndex(s => s.id === sId);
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

        // Build execution data for this step (include context from previous steps)
        const directMedia = stepUploadedMediaFiles[stepId] 
          ? Object.values(stepUploadedMediaFiles[stepId]) 
          : [];
        
        const allowedMediaIds = getAllowedMediaIdsForStep(stepId);
        
        // Process selections: filter to current uploaded media, drop auto_mask-only paths without RLE
        const rawSelections: any[] = Array.isArray(step.selections) ? (step.selections as any[]) : [];
        const filtered = rawSelections.filter((sel: any) => {
          const mid = sel?.mediaId;
          if (mid && allowedMediaIds.size > 0 && !allowedMediaIds.has(mid)) return false;
          const path = sel?.selection_data?.binary_mask_path || sel?.binary_mask_path || sel?.mask_path;
          const hasRLE = !!(sel?.mask_data || sel?.selection_data?.mask_data);
          if (!hasRLE && isAutoMaskPath(path)) return false;
          return true;
        });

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

        // Deduplicate selections
        const seen = new Set<string>();
        const processedSelections: any[] = [];
        for (const s of mappedSelections) {
          let key = '';
          if (s && typeof s === 'object') {
            if (s.binary_mask_path) key = `${s.mediaId}|mask|${toServerWebPath(s.binary_mask_path)}`;
            else if (s.mask_data) key = `${s.mediaId}|rle|${JSON.stringify(s.mask_data)}`;
            else if ('x' in s && 'y' in s) key = `${s.mediaId}|bbox|${s.x},${s.y},${s.width},${s.height}`;
            else key = `${s.mediaId}|other|${JSON.stringify(s)}`;
          } else {
            key = JSON.stringify(s);
          }
          if (!seen.has(key)) {
            seen.add(key);
            processedSelections.push(s);
          }
        }

        // Get media referenced by selections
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

        const normalizedDirectMedia = directMedia.map((m: any) => ({
          ...m,
          serverFilePath: toServerWebPath(m.serverFilePath || m.url),
        }));

        // Deduplicate media by id
        const mediaById: Record<string, any> = {};
        [...normalizedDirectMedia, ...selectionMedia].forEach((m: any) => {
          if (m?.id) mediaById[m.id] = m;
        });
        const combinedMedia = Object.values(mediaById);

        // Infer media_source_step_id if possible
        let media_source_step_id: string | undefined;
        if (selectionMediaIds.length > 0) {
          media_source_step_id = findSourceStepIdForMedia(selectionMediaIds[0]);
        }

        console.log(`[handleActionClick] Executing step ${stepId} with context:`, {
          media: combinedMedia.length,
          selections: processedSelections.length,
          media_source_step_id
        });

        // Call executeWorkflowStep with the proper context
        const result = await executeWorkflowStep(
          workflowId,
          stepId,
          combinedMedia,
          stepInputValues[stepId] || {},
          [], // previous_results (could be enhanced later)
        );

        if (result.task_id) {
          // Start polling for async task
          pollTaskStatus(result.task_id, stepId);
        } else if (result.success) {
          // Handle synchronous success
          setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'success' }));
          setCompletedSteps(prev => new Set(prev).add(stepId));
          setNodeStatusForStep(stepId, 'success');
          try {
            const resSteps = (result as any)?.steps;
            if (Array.isArray(resSteps) && resSteps.length > 0) {
              const normalizedSteps: Step[] = resSteps.map((s: any, idx: number) => ({
                id: s.id || s.step_id || `step_${idx + 1}`,
                title: s.title ?? s.name ?? '',
                description: s.description ?? '',
                component_type: s.component_type || (typeof s.title === 'string' && s.title.toLowerCase().includes('download') ? 'download' : (s.component_type || 'button_action')),
                required_parameters: Array.isArray(s.required_parameters) ? s.required_parameters : [],
                requires_editor_input: !!s.requires_editor_input,
                editor_mode: s.editor_mode || undefined,
                editor_prompt: s.editor_prompt || undefined,
                selections: Array.isArray(s.selections) ? s.selections : [],
                // Normalize uploaded_media -> media for UI consumption
                media: Array.isArray(s.uploaded_media) ? s.uploaded_media : (Array.isArray(s.media) ? s.media : []),
                // Drop uploaded_media field in UI shape
                uploaded_media: undefined as any,
              } as any));

              const downloadFromBackend = normalizedSteps.find(ns => ns.component_type === 'download')
                || normalizedSteps.find(ns => typeof ns.title === 'string' && ns.title.toLowerCase().includes('download'))
                || normalizedSteps[normalizedSteps.length - 1];
              const uiDownloadStep = steps.find(s => s.component_type === 'download' || (typeof s.title === 'string' && s.title.toLowerCase().includes('download')));

              const updatedSteps: Step[] = steps.map(s => {
                if (downloadFromBackend && uiDownloadStep && s.id === uiDownloadStep.id) {
                  return {
                    ...s,
                    component_type: 'download',
                    media: Array.isArray((downloadFromBackend as any)?.media) ? (downloadFromBackend as any).media : [],
                  } as Step;
                } else if (downloadFromBackend && !uiDownloadStep && s.id === (downloadFromBackend as any).id) {
                  return {
                    ...s,
                    component_type: 'download',
                    media: Array.isArray((downloadFromBackend as any)?.media) ? (downloadFromBackend as any).media : [],
                  } as Step;
                }
                return s;
              });
              setWorkflowStoreSteps(updatedSteps);

              if (downloadFromBackend && Array.isArray((downloadFromBackend as any)?.media) && (downloadFromBackend as any).media.length > 0) {
                const dlList = (downloadFromBackend as any).media as any[];
                const mappedDl = dlList.map((m: any) => ({
                  id: m.id || m.serverFileId || m.url,
                  file: undefined as any,
                  url: m.url || m.serverFilePath || m.path || m.uri || '',
                  name: m.name || (m.url || m.serverFilePath || m.path || m.uri || '').split('/').pop() || 'output.png',
                  type: m.type || 'image/png',
                  serverFilePath: m.serverFilePath || m.url || m.path || m.uri || '',
                  before_url: m.before_url || undefined,
                  serverFileId: m.serverFileId || m.id || m.url,
                  metadata: m.metadata || {},
                }));
                const targetDownloadStepId = (uiDownloadStep?.id) || (downloadFromBackend as any).id;
                try { useWorkflowStore.getState().addUploadedMediaFiles(targetDownloadStepId, mappedDl); } catch {}
                try { setHasExecuted(true); } catch {}
              }
            }
          } catch (e) {
            console.warn('[handleActionClick] Failed to seed download step media from step execution result:', e);
          }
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

  // Handler for manual mask creation (alternative to auto-generation)
  const handleManualMaskCreation = (step: Step) => {
    console.log('[WorkflowPage] Manual mask creation requested for step:', step.title);
    
    const storeStepUploadedMediaFiles = useWorkflowStore.getState().stepUploadedMediaFiles;
    let initialMediaFileForEditor: UploadedMediaFile | null = null;
    
    // Find the most recent upload step before this step
    const currentStepIndex = steps.findIndex(s => s.id === step.id);
    if (currentStepIndex > -1) {
      for (let i = currentStepIndex - 1; i >= 0; i--) {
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
    
    if (!initialMediaFileForEditor) {
      useWorkflowStore.getState().setError(`Cannot open editor for manual mask creation: No suitable media file found.`);
      return;
    }

    // Create a temporary editor step with appropriate mode for mask creation
    const editorStep: Step = {
      ...step,
      requires_editor_input: true,
      editor_mode: 'foreground_selection', // Allow users to draw multiple selection areas
      editor_prompt: 'Draw selection areas to create masks manually. These will be used for processing.',
    };

    openEditorFromHook(editorStep, initialMediaFileForEditor);
  };

  // Update workflow validity based on validation result
  useEffect(() => {
    if (validationResult) {
      setIsWorkflowValid(validationResult.ready);
    }
  }, [validationResult]);

  // Derive readiness without waiting on LLM: enable Execute when inputs look sufficient
  const canExecuteNow = useMemo(() => {
    if (validationResult) return validationResult.ready;
    // Only require uploads if there are non-optional upload steps; consider optional uploads skippable
    const isUploadOptional = (s: Step) => {
      try { if ((s as any)?.optional === true) return true; } catch {}
      const t = (s.title || '').toLowerCase();
      const d = (s.description || '').toLowerCase();
      return t.includes('optional') || d.includes('optional') || d.includes('you may skip') || d.includes('skip this step');
    };
    const requiredUploadSteps = steps.filter(s => s.component_type === 'upload' && !isUploadOptional(s));
    if (requiredUploadSteps.length > 0) {
      const allRequiredUploadsProvided = requiredUploadSteps.every(s => stepUploadedMediaFiles[s.id] && Object.keys(stepUploadedMediaFiles[s.id]).length > 0);
      if (!allRequiredUploadsProvided) return false;
    }
    // Don't allow during running nodes
    const anyRunning = Object.values(normalizedNodeStatusById || {}).some(st => st === 'running');
    if (anyRunning) return false;
    // If any editor-input step exists without selections, defer
    const unresolvedEditor = steps.some(s => s.requires_editor_input && (!s.selections || s.selections.length === 0));
    if (unresolvedEditor) return false;
    try {
      const downloadHasMedia = steps.some(s => {
        const isDownload = s.component_type === 'download' || (typeof s.title === 'string' && s.title.toLowerCase().includes('download'));
        if (!isDownload) return false;
        const hasStepMedia = Array.isArray((s as any).media) && (s as any).media.length > 0;
        const storeMediaCount = stepUploadedMediaFiles[s.id] ? Object.keys(stepUploadedMediaFiles[s.id]).length : 0;
        return hasStepMedia || storeMediaCount > 0;
      });
      if (downloadHasMedia) return false;
    } catch {}
    return true;
  }, [validationResult, steps, stepUploadedMediaFiles, normalizedNodeStatusById]);

  // Proactively validate when workflow state changes (debounced)
  const validationTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const lastValidatedHashRef = useRef<string>('');
  const workflowReadyForValidationRef = useRef<boolean>(false);
  const skipNextValidationRef = useRef<boolean>(false);
  const postEditorValidationTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  
  // Mark workflow as ready for validation after initial load completes
  useEffect(() => {
    if (steps.length > 0 && (initialRequest || currentRequest) && hasInitializedRef.current) {
      // Delay marking as ready to allow initial state to settle
      const timer = setTimeout(() => {
        workflowReadyForValidationRef.current = true;
        console.log('[Workflow] Workflow ready for auto-validation');
      }, 500);
      return () => clearTimeout(timer);
    }
  }, [steps.length, initialRequest, currentRequest]);
  
  useEffect(() => {
    // Clear previous validation timeout
    if (validationTimeoutRef.current) {
      clearTimeout(validationTimeoutRef.current);
    }

    // Only auto-validate if:
    // 1. Workflow has been initialized
    // 2. We have steps and a workflow intent
    // 3. Initial load has settled (workflowReadyForValidationRef is true)
    // 4. NOT currently executing (execution does its own validation)
    if (!workflowReadyForValidationRef.current) {
      return;
    }
    
    if (steps.length === 0 || (!initialRequest && !currentRequest)) {
      return;
    }
    
    // Skip auto-validation during execution - manual validation already runs on execute
    if (isExecuting) {
      console.log('[Workflow] Skipping auto-validation during execution');
      return;
    }

    // Skip auto-validation while a validation request is already in-flight
    if (isValidating) {
      console.log('[Workflow] Skipping auto-validation while validating');
      return;
    }
    
    // Skip auto-validation while the editor is open to avoid validating during navigation/edits
    if (isEditorOpen) {
      console.log('[Workflow] Skipping auto-validation while editor is open');
      return;
    }
    
    // Skip one validation cycle after successful execution to avoid confusing warnings
    if (skipNextValidationRef.current) {
      console.log('[Workflow] Skipping auto-validation after successful execution');
      skipNextValidationRef.current = false;
      return;
    }

    // Create a hash of the validation-relevant state to avoid redundant calls
    const statusCounts = (() => {
      const counts: Record<string, number> = { pending: 0, running: 0, success: 0, error: 0 };
      Object.values(normalizedNodeStatusById || {}).forEach(st => {
        if (!st) return;
        counts[st] = (counts[st] || 0) + 1;
      });
      return counts;
    })();
    const stateHash = JSON.stringify({
      stepCount: steps.length,
      mediaCount: Object.values(stepUploadedMediaFiles).reduce((sum, media) => sum + Object.keys(media || {}).length, 0),
      selectionCount: steps.reduce((sum, s) => sum + (s.selections?.length || 0), 0),
      hasGraphSpec: !!graphSpec,
      nodeStatus: statusCounts,
    });

    // Skip if state hasn't meaningfully changed
    if (stateHash === lastValidatedHashRef.current) {
      return;
    }

    // Debounce validation by 1.5 seconds to avoid excessive LLM calls during rapid changes
    validationTimeoutRef.current = setTimeout(() => {
      console.log('[Workflow] Auto-validating workflow state...');
      lastValidatedHashRef.current = stateHash;
      
      validateExecution().catch((error) => {
        console.error('[Workflow] Auto-validation error:', error);
        // On error, assume valid (optimistic) to not block user
        setIsWorkflowValid(true);
      });
    }, 1500);

    return () => {
      if (validationTimeoutRef.current) {
        clearTimeout(validationTimeoutRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steps, stepUploadedMediaFiles, stepInputValues, graphSpec, initialRequest, currentRequest, normalizedNodeStatusById, isExecuting, isValidating, isEditorOpen]);

  const handleExecuteWorkflow = async () => {
    setIsExecuting(true);
    setExecutionResult(null);
    clearValidation();

    // Step 1: LLM-powered validation
    console.log('[Workflow] Starting LLM validation...');
    let validation;
    try {
      validation = await validateExecution();
      console.log('[Workflow] Validation result:', validation);
    } catch (error: any) {
      console.error('[Workflow] Validation error:', error);
      // If validation fails, we still allow execution (validation is advisory)
      validation = {
        ready: true,
        blockers: [],
        warnings: [`Validation check failed: ${error.message}`],
        suggestions: [],
        summary: 'Validation unavailable, proceeding with execution',
      };
    }

    // Step 2: Check if validation blocks execution
    if (!validation.ready && validation.blockers && validation.blockers.length > 0) {
      console.warn('[Workflow] Execution blocked by validation:', validation.blockers);
      setExecutionResult({
        success: false,
        message: validation.summary,
        error: validation.blockers.map((b: any) => `${b.step_title}: ${b.issue}\n→ ${b.suggestion}`).join('\n\n'),
      });
      setIsExecuting(false);
      return;
    }

    // Step 3: Show warnings if any (but proceed)
    if (validation.warnings && validation.warnings.length > 0) {
      console.warn('[Workflow] Validation warnings:', validation.warnings);
    }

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
        undefined,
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
          optional: s.optional ?? undefined,
          requires_editor_input: s.requires_editor_input ?? false,
          editor_mode: s.editor_mode,
          editor_prompt: s.editor_prompt,
          preloaded_editor_selections: s.preloaded_editor_selections ?? [],
          supports_manual_mask_creation: s.supports_manual_mask_creation ?? undefined,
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

        // Identify the UI download step (by type or title) to ensure we map media to the visible step
        const uiDownloadStep = steps.find(s => s.component_type === 'download' 
          || (typeof s.title === 'string' && s.title.toLowerCase().includes('download')));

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

        // Patch steps: ensure the UI download step reflects backend media; also set review/editor step media
        const updatedSteps: Step[] = steps.map(s => {
          if (downloadFromBackend && uiDownloadStep && s.id === uiDownloadStep.id) {
            return {
              ...s,
              component_type: 'download',
              media: Array.isArray((downloadFromBackend as any)?.media) ? (downloadFromBackend as any).media : [],
            } as Step;
          } else if (downloadFromBackend && !uiDownloadStep && s.id === downloadFromBackend.id) {
            // Fallback: match by backend id if no UI download candidate
            return {
              ...s,
              component_type: 'download',
              media: Array.isArray((downloadFromBackend as any)?.media) ? (downloadFromBackend as any).media : [],
            } as Step;
          } else if (reviewEditorStep && s.id === reviewEditorStep.id) {
            return {
              ...s,
              media: reviewMediaList,
            } as Step;
          }
          return s;
        });

        // If backend requested verification of auto masks, update steps and return early without marking executed
        if ((result as any).requires_verification === true) {
          setWorkflowStoreSteps(updatedSteps);
          try { if ((result as any).graph_spec) { setGraphSpec((result as any).graph_spec); mergeGraphSpec((result as any).graph_spec); } } catch {}

          // Auto-open the verification editor on the first suggested media to reduce one click
          try {
            const verifyStep = updatedSteps.find(s => s.id === 'step_verify_auto_masks')
              || updatedSteps.find(s => s.requires_editor_input === true && typeof s.title === 'string' && s.title.toLowerCase().includes('verify auto mask'))
              || updatedSteps.find(s => s.requires_editor_input === true);
            const preloaded: any[] = (verifyStep as any)?.preloaded_editor_selections || [];
            if (verifyStep && preloaded.length > 0) {
              const first = preloaded[0];
              const mid = String(first.mediaId || '');
              // Resolve media file by ID from the uploaded pool (across all steps)
              let file: any = null;
              for (const mediaMap of Object.values(stepUploadedMediaFiles)) {
                if (mediaMap && (mediaMap as any)[mid]) { file = (mediaMap as any)[mid]; break; }
              }
              if (file && file.id && (file.url || file.serverFilePath)) {
                setSelectedStepId(verifyStep.id);
                try { setActiveMedia(verifyStep.id, file.id); } catch {}
                openEditorFromHook(verifyStep, file);
              }
            }
          } catch (e) {
            console.warn('[WorkflowPage] Failed to auto-open verification editor:', e);
          }

          setExecutionResult({
            success: true,
            message: result.message || 'Verification required. Review auto masks, then execute again.',
            steps: updatedSteps,
          });
          return;
        }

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
            const targetDownloadStepId = (uiDownloadStep?.id) || downloadFromBackend.id;
            useWorkflowStore.getState().addUploadedMediaFiles(targetDownloadStepId, mappedDl);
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
        console.log('[Workflow] Marked steps as completed:', Array.from(completedStepIds));
        console.log('[Workflow] Updated stepUploadedMediaFiles:', Object.keys(useWorkflowStore.getState().stepUploadedMediaFiles));
        setExecutionResult({
          success: true,
          message: result.message || 'Workflow executed successfully.',
          steps: updatedSteps,
        });
        // Clear validation result after successful execution - warnings are no longer relevant
        clearValidation();
        // Skip the next auto-validation cycle to prevent confusing post-execution warnings
        skipNextValidationRef.current = true;
        console.log('[Workflow] Cleared validation result after successful execution');
        // Mark workflow as executed to gate further refinement
        try { setHasExecuted(true); } catch {}
      } else {
        // Surface out-of-credits via QuotaModal
        try {
          const msg = String(result?.message || result?.error || '');
          const isCredits = /insufficient credits/i.test(msg) || /forbidden/i.test(msg);
          if (isCredits) {
            setQuotaModal({
              visible: true,
              title: 'Out of credits',
              message: msg || 'Insufficient credits. Upgrade to continue.',
              showSignIn: !!isAnonymous,
              showBuy: !isAnonymous,
            });
          }
        } catch {}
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
                onDeleteStep={(id) => handleDeleteStep(id)}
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
                onConfirm={async () => {
                  try {
                    // Cancel any pending auto-validation debounce
                    if (validationTimeoutRef.current) {
                      clearTimeout(validationTimeoutRef.current);
                    }
                    // Cancel any pending post-editor validation
                    if (postEditorValidationTimeoutRef.current) {
                      clearTimeout(postEditorValidationTimeoutRef.current);
                    }
                    await confirmEditor();
                    await autoSaveGeneratedWorkflow();
                    // Only validate immediately for steps that require editor input
                    if (currentEditorStep?.requires_editor_input) {
                      // Ensure the next auto-validation cycle is skipped to avoid duplicate calls
                      skipNextValidationRef.current = true;
                      // Delay manual validation by 1 second from editor close
                      postEditorValidationTimeoutRef.current = setTimeout(() => {
                        // Fire-and-forget; in-flight guard prevents duplicates
                        void validateExecution();
                      }, 1000);
                    }
                  } catch (e) {
                    console.warn('[WorkflowPage] Autosave/validation after confirm failed:', e);
                  }
                }}
                onCancel={async () => {
                  try {
                    // Cancel any pending auto-validation debounce
                    if (validationTimeoutRef.current) {
                      clearTimeout(validationTimeoutRef.current);
                    }
                    // Cancel any pending post-editor validation
                    if (postEditorValidationTimeoutRef.current) {
                      clearTimeout(postEditorValidationTimeoutRef.current);
                    }
                    cancelEditor();
                    // Only validate after close for steps that require editor input
                    if (currentEditorStep?.requires_editor_input) {
                      skipNextValidationRef.current = true;
                      postEditorValidationTimeoutRef.current = setTimeout(() => {
                        void validateExecution();
                      }, 1000);
                    }
                  } catch (e) {
                    console.warn('[WorkflowPage] Validation after cancel failed:', e);
                  }
                }}
                editorMode={currentEditorStep?.editor_mode}
                editorPrompt={currentEditorStep?.editor_prompt}
              />
            </div>
          )}

          {/* Right content area - MediaLibraryPanel when editor is open, workflow steps otherwise */}
          {isEditorOpen && editorMediaFile && currentEditorStep ? (
            <div className="w-[30%] h-full bg-gray-800 dark:bg-gray-900 border-l border-gray-700 dark:border-gray-800 overflow-y-auto">
              <MediaLibraryPanel 
                steps={steps}
                stepUploadedMediaFiles={stepUploadedMediaFiles}
                currentEditorStepId={currentEditorStep?.id || ''}
                activeMedia={(() => {
                  const activeId = currentMedia?.id || editorMediaFile?.id;
                  if (!activeId) return null;
                  const map = stepUploadedMediaFiles || {};
                  for (const sid of Object.keys(map)) {
                    if (map[sid]?.[activeId]) {
                      return { stepId: sid, mediaId: activeId };
                    }
                  }
                  return { stepId: currentEditorStep?.id || '', mediaId: activeId };
                })()}
              />
            </div>
          ) : (
          <div 
            className="flex-1 p-6 overflow-y-auto transition-all duration-300 ease-in-out"
          >
        <WorkflowControls
          currentRequest={currentRequest}
          initialRequest={initialRequest}
          workflowAction={workflowAction}
          isDropdownOpen={isDropdownOpen}
          isLoading={isLoading}
          isSaving={isSaving}
          stepsCount={steps.length}
          hasExecuted={hasExecuted}
          saveError={saveError}
          saveMessage={saveMessage}
          dropdownRef={dropdownRef}
          onChangeRequest={(val) => setCurrentRequest(val)}
          onPrimaryAction={handlePrimaryAction}
          onToggleDropdown={() => setIsDropdownOpen(!isDropdownOpen)}
          onSelectAction={(action) => {
            if (action === 'refine' && hasExecuted) {
              setIsDropdownOpen(false);
              setConfirmRestartOpen(true);
              return;
            }
            setWorkflowAction(action);
            setIsDropdownOpen(false);
          }}
          onSave={handleSaveWorkflow}
        />
        <ConfirmModal
          open={confirmRestartOpen}
          title="Start over?"
          description={<span>Refining after execution will clear your current results and you will lose all progress. You will need to start from the beginning.</span>}
          confirmText="Start Over"
          cancelText="Cancel"
          destructive
          onConfirm={() => {
            try {
              const prevReq = useWorkflowStore.getState().currentRequest;
              clearWorkflow();
              useWorkflowStore.getState().setCurrentRequest(prevReq);
              setWorkflowAction('create');
              useWorkflowStore.getState().setError('Refinement is disabled after execution. Starting a new workflow.');
            } finally {
              setConfirmRestartOpen(false);
            }
          }}
          onCancel={() => setConfirmRestartOpen(false)}
        />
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
        
        
            
            <div className="space-y-4 mb-8">
              {visibleSteps.length > 0 && isEditorOpen ? (
                visibleSteps.map((step, index) => {
                  if (!step) return null;

                  const mediaFilesForStep = step.media && step.media.length > 0
                    ? step.media.map((m: any) => ({
                        id: m.id || m.name,
                        file: new File([], m.name, { type: m.type }),
                        url: m.url,
                        name: m.name,
                        type: m.type,
                        serverFilePath: m.serverFilePath,
                        before_url: m.before_url,
                        gen_group: (m as any)?.gen_group,
                        selected: (m as any)?.selected,
                        metadata: (m as any)?.metadata,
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
                      onMediaToggleSelection={(mediaId) => handleMediaToggleSelection(step.id, mediaId)}
                      onEdit={() => setEditingStepId(step.id)}
                      onOpenEditor={step.requires_editor_input ? () => openEditor(step) : undefined}
                      onManualMaskCreation={() => handleManualMaskCreation(step)}
                      onActionClick={() => handleActionClick(step.id, step)}
                      isEditing={editingStepId === step.id}
                      onSave={(id, title, desc) => handleSaveStep(id, title, desc)}
                      onDelete={() => handleDeleteStep(step.id)}
                      onChangeType={(t) => handleChangeType(step.id, t)}
                      refiningStepId={refiningStepId}
                      allSteps={visibleSteps}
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
                    stepNumber={(visibleSteps.findIndex(s => s.id === selectedStep.id) + 1) || 1}
                    mediaFilesForStep={selectedMediaFilesForStep}
                    activeMediaFileForStep={selectedActiveMediaFileForStep}
                    onSetActiveMediaForStep={(mediaId: string) => setActiveMedia(selectedStep.id, mediaId)}
                    inputValues={stepInputValues[selectedStep.id] || {}}
                    onInputChange={(paramKey: string, value: string) => handleInputChange(selectedStep.id, paramKey, value)}
                    onFilesChange={(files) => handleFilesChange(selectedStep.id, files)}
                    onFileDelete={(fileId) => handleFileDelete(selectedStep.id, fileId)}
                    onMediaToggleSelection={(mediaId) => handleMediaToggleSelection(selectedStep.id, mediaId)}
                    onEdit={() => setEditingStepId(selectedStep.id)}
                    onOpenEditor={selectedStep.requires_editor_input ? () => openEditor(selectedStep) : undefined}
                    onManualMaskCreation={() => handleManualMaskCreation(selectedStep)}
                    onActionClick={() => handleActionClick(selectedStep.id, selectedStep)}
                    isEditing={editingStepId === selectedStep.id}
                    onSave={(id, title, desc) => handleSaveStep(id, title, desc)}
                    onDelete={() => handleDeleteStep(selectedStep.id)}
                    onChangeType={(t) => handleChangeType(selectedStep.id, t)}
                    refiningStepId={refiningStepId}
                    allSteps={visibleSteps}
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
              {visibleSteps.length > 0 && isEditorOpen && (
                <div className="mt-4 border border-gray-200 dark:border-gray-700 rounded-lg p-6 bg-white dark:bg-gray-800">
                  <div className="flex items-center gap-3 mb-4">
                    <div className="flex items-center justify-center w-8 h-8 rounded-full bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400 font-semibold text-sm">
                      {visibleSteps.length + 1}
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

                  {/* LLM Validation Feedback */}
                  {validationResult && !validationResult.ready && validationResult.blockers && validationResult.blockers.length > 0 && (
                    <div className="p-4 mb-4 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-md">
                      <div className="flex items-center gap-2 mb-3">
                        <AlertCircleIcon size={18} className="text-yellow-600 dark:text-yellow-400" />
                        <h3 className="font-semibold text-yellow-900 dark:text-yellow-300">
                          🤖 Cannot Execute Yet
                        </h3>
                      </div>
                      <div className="space-y-3">
                        {validationResult.blockers.map((blocker: any, i: number) => (
                          <div key={i} className="text-sm pl-6 border-l-2 border-yellow-300 dark:border-yellow-700">
                            <p className="font-medium text-yellow-800 dark:text-yellow-400">
                              {blocker.step_title}: {blocker.issue}
                            </p>
                            <p className="text-yellow-700 dark:text-yellow-500 mt-1">
                              → {blocker.suggestion}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Validation Warnings (non-blocking) */}
                  {validationResult && validationResult.ready && validationResult.warnings && validationResult.warnings.length > 0 && (
                    <div className="p-3 mb-4 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-md">
                      <div className="flex items-start gap-2">
                        <AlertCircleIcon size={16} className="text-blue-600 dark:text-blue-400 mt-0.5" />
                        <div className="text-sm text-blue-700 dark:text-blue-400">
                          <p className="font-medium mb-1">⚠️ Validation Warnings:</p>
                          <ul className="list-disc list-inside space-y-1">
                            {validationResult.warnings.map((warning: string, i: number) => (
                              <li key={i}>{warning}</li>
                            ))}
                          </ul>
                        </div>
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
                      isValidating ||
                      visibleSteps.length === 0 ||
                      !!refiningStepId ||
                      !canExecuteNow
                    }
                    className={`flex items-center justify-center gap-2 px-4 py-2 rounded-md font-medium text-white transition-colors duration-200 ${(
                      isLoading ||
                      isExecuting ||
                      isValidating ||
                      visibleSteps.length === 0 ||
                      !!refiningStepId ||
                      Object.keys(validationErrors).length > 0 ||
                      !canExecuteNow
                    )
                      ? 'bg-gray-400 dark:bg-gray-600 cursor-not-allowed'
                      : 'bg-green-600 hover:bg-green-700 dark:bg-green-700 dark:hover:bg-green-600'}`}
                  >
                    {isValidating ? (
                      <>
                        <LoaderIcon size={16} className="animate-spin" />
                        <span>Validating...</span>
                      </>
                    ) : isExecuting ? (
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

                    {/* LLM Validation Feedback (sticky bottom section) */}
                    {validationResult && !validationResult.ready && validationResult.blockers && validationResult.blockers.length > 0 && (
                      <div className="w-full p-4 mb-2 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-md">
                        <div className="flex items-center gap-2 mb-3">
                          <AlertCircleIcon size={18} className="text-yellow-600 dark:text-yellow-400" />
                          <h3 className="font-semibold text-yellow-900 dark:text-yellow-300">
                            🤖 Cannot Execute Yet
                          </h3>
                        </div>
                        <div className="space-y-3">
                          {validationResult.blockers.map((blocker: any, i: number) => (
                            <div key={i} className="text-sm pl-6 border-l-2 border-yellow-300 dark:border-yellow-700">
                              <p className="font-medium text-yellow-800 dark:text-yellow-400">
                                {blocker.step_title}: {blocker.issue}
                              </p>
                              <p className="text-yellow-700 dark:text-yellow-500 mt-1">
                                → {blocker.suggestion}
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Validation Warnings (sticky bottom section) */}
                    {validationResult && validationResult.ready && validationResult.warnings && validationResult.warnings.length > 0 && (
                      <div className="w-full p-3 mb-2 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-md">
                        <div className="flex items-start gap-2">
                          <AlertCircleIcon size={16} className="text-blue-600 dark:text-blue-400 mt-0.5" />
                          <div className="text-sm text-blue-700 dark:text-blue-400">
                            <p className="font-medium mb-1">⚠️ Validation Warnings:</p>
                            <ul className="list-disc list-inside space-y-1">
                              {validationResult.warnings.map((warning: string, i: number) => (
                                <li key={i}>{warning}</li>
                              ))}
                            </ul>
                          </div>
                        </div>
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
                        isValidating ||
                        visibleSteps.length === 0 ||
                        isEditorOpen ||
                        !!refiningStepId ||
                        !canExecuteNow
                      }
                      className={`flex items-center justify-center gap-2 px-6 py-3 rounded-md font-medium text-white transition-colors duration-200 ${(
                        isLoading ||
                        isExecuting ||
                        isValidating ||
                        visibleSteps.length === 0 ||
                        isEditorOpen ||
                        !!refiningStepId ||
                        Object.keys(validationErrors).length > 0 ||
                        !canExecuteNow
                      )
                        ? 'bg-gray-400 dark:bg-gray-600 cursor-not-allowed'
                        : 'bg-green-600 hover:bg-green-700 dark:bg-green-700 dark:hover:bg-green-600'}`}
                    >
                      {isValidating ? (
                        <>
                          <LoaderIcon size={16} className="animate-spin" />
                          <span>Validating...</span>
                        </>
                      ) : isExecuting ? (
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
          )}
        </div>

      </main>
      {/* Quota/Auth modal */}
      <QuotaModal
        visible={quotaModal.visible}
        title={quotaModal.title}
        message={quotaModal.message}
        showSignIn={quotaModal.showSignIn}
        showBuy={quotaModal.showBuy}
        onClose={() => setQuotaModal(m => ({ ...m, visible: false }))}
        onSignIn={quotaModal.showSignIn ? () => {
          const next = typeof window !== 'undefined' ? window.location.pathname : `/workflows/${workflowId || ''}`
          setQuotaModal(m => ({ ...m, visible: false }))
          router.push(`/auth?next=${encodeURIComponent(next)}`)
        } : undefined}
        onBuy={quotaModal.showBuy ? () => {
          setQuotaModal(m => ({ ...m, visible: false }))
          router.push('/dashboard?purchase=credits')
        } : undefined}
      />
    </>
  );
}
