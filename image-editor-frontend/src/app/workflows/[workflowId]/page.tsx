'use client'

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter, useParams } from 'next/navigation';
import Header from '@/components/Header';
import { useAuth } from '@/context/AuthProvider';
import { useSelectionStore, useMediaStore } from '@/stores';
import { useWorkflowStore } from '@/stores/workflowStore';
import { AlertCircleIcon, LoaderIcon, PlayIcon, AlertOctagonIcon, CheckCircleIcon } from 'lucide-react'; 
import {
  executeWorkflow,
  saveWorkflow,
  updateWorkflow,
  getWorkflow,
  HttpError,
  clearWorkflowData,
  clearWorkflowMedia,
  compileWorkflowSpec,
  cleanupLocalStatic,
  upsertWorkflowPreview,
  requestChatAgentRewrite,
  type WorkflowSpecPayload,
  type WorkflowStepSpecPayload,
  type WorkflowStepKind,
} from '../../../services/workflowService'; 
import { publishMarketplaceTemplate, updateTemplate } from '@/services/templateService';
import { Step, Workflow, type ChatAgentMessage, type ChatAgentStepChange } from '../../../types/workflow';
import { UploadedMediaFile } from '../../../types/media';
import { StepCard } from '../../../components/workflow/StepCard';
import StepperSidebar from '../../../components/workflow/StepperSidebar';
import { ResultsPanel } from '../../../components/workflow/ResultsPanel';
import ModernEditor from '@/components/ModernEditor';
import MediaLibraryPanel from '@/components/MediaLibraryPanel';
import { useWorkflowEditor } from '@/hooks/useWorkflowEditor';
import { useWorkflowAutosave } from '@/hooks/useWorkflowAutosave';
import { useNodeStatusSync } from '@/hooks/useNodeStatusSync';
import { useFileUpload } from '@/hooks/useFileUpload';
import { getPromptLineEntries } from '@/lib/promptLines';
import { getCanonicalStepDescription, getCanonicalStepTitle, inferWorkflowDisplayStepKind, normalizeStepTitle } from '@/lib/workflowStepPresentation';
import { useTaskPolling } from '@/hooks/useTaskPolling';
import { useWorkflowValidation } from '@/hooks/useWorkflowValidation';
import { QuotaModal } from '@/components/workflow/QuotaModal';
import WorkflowControls from '@/components/workflow/WorkflowControls';
import { useInpaint } from '@/hooks/useInpaint';
import { usePlanV2Execution } from '@/hooks/usePlanV2Execution';
import { resetAppState } from '@/utils/stateReset';
import { classifyWorkflowCaseFromSteps } from '@/utils/workflowCaseClassifier';
import PublishWorkflowDialog from '@/components/workflow/PublishWorkflowDialog';
import { collectWorkflowPreviewCandidates, MAX_MARKETPLACE_PREVIEWS, pickDefaultWorkflowPreviewCandidate, toWorkflowPublishPreview } from '@/lib/workflowPreview';
import { getDefaultTtsModelId, getTtsProviderCapabilities } from '@/lib/tts/provider';

const WORKFLOW_PREVIEW_CACHE_KEY = 'workflowPreviewCache.v1';

export default function WorkflowPage() {
  const router = useRouter();
  const params = useParams();
  const workflowIdFromUrl = params ? (Array.isArray(params.workflowId) ? params.workflowId[0] : params.workflowId) : null;
  const { isAnonymous } = useAuth();
  const ttsProviderCapabilities = getTtsProviderCapabilities();

  const {
    workflowId,
    workflowName,
    currentRequest,
    initialRequest,
    steps,
    isLoading,
    error: _workflowError,
    setCurrentRequest,
    fetchNewWorkflowPlan,
    loadInitialWorkflow,
    setSteps: setWorkflowStoreSteps,
    setError: setWorkflowError,
    stepInputValues, 
    setStepInputValue,
    stepUploadedMediaFiles,
    activeMedia,
    addUploadedMediaFiles,
    removeUploadedMediaFile,
    setActiveMedia,
    clearWorkflow,
    clearStepSpecificData,
    // Graph + node status (store)
    setGraphSpec: setGraphSpecStore,
    mergeGraphSpec,
    stepNodeMap,
    setStepNodeMap: _setStepNodeMap,
    nodeStatusById,
    setNodeStatus: _setNodeStatus,
    setNodeStatuses,
    graphDirty,
    setGraphDirty,
    hasExecuted,
    setHasExecuted,
    hasPersistedData,
    setHasPersistedData,
    hasUnsavedChanges,
    setHasUnsavedChanges: _setHasUnsavedChanges,
    refinementRequests,
    sourceTemplateId,
    sourceTemplateVariationId,
  } = useWorkflowStore((state) => state);

  const [editingStepId, setEditingStepId] = useState<string | null>(null);

  const lastCachedPreviewRef = useRef<{ workflowId: string; raw: string; kind: string } | null>(null);
  const lastUpsertedPreviewRef = useRef<{ workflowId: string; key: string; kind: string } | null>(null);

  useEffect(() => {
    try {
      if (typeof window === 'undefined') return;
      if (!workflowId || workflowId === 'new') return;
      if (!Array.isArray(steps) || steps.length === 0) return;

      const inferKind = (src: string, m?: any): 'image' | 'video' => {
        const raw = String(m?.mime_type || m?.type || '').toLowerCase();
        if (raw.startsWith('video/')) return 'video';
        const s = String(src || '').toLowerCase();
        const base = s.split('?', 1)[0].split('#', 1)[0];
        if (base.endsWith('.mp4') || base.endsWith('.webm') || base.endsWith('.mov') || base.endsWith('.m4v')) return 'video';
        return 'image';
      };

      const candidatesForMedia = (m: any): string[] => {
        const out: string[] = [];
        for (const v of [m?.url, m?.serverFilePath, m?.uri, m?.before_url]) {
          if (typeof v === 'string' && v) out.push(v);
        }
        return Array.from(new Set(out));
      };

      let firstVideo: { raw: string; kind: 'image' | 'video'; candidates: string[]; storage_ref?: any } | null = null;
      let firstImage: { raw: string; kind: 'image' | 'video'; candidates: string[]; storage_ref?: any } | null = null;

      for (let i = 0; i < steps.length; i++) {
        const step: any = steps[i];
        const media = Array.isArray(step?.media) ? step.media : [];
        for (let j = 0; j < media.length; j++) {
          const m = media[j];
          const candidates = candidatesForMedia(m);
          const firstRaw = candidates.find((c) => typeof c === 'string' && c && !c.startsWith('storage_ref:')) || '';
          if (!firstRaw) continue;
          const kind = inferKind(firstRaw, m);
          const storage_ref = m?.storage_ref || m?.metadata?.storage_ref;

          if (kind === 'image') {
            firstImage = { raw: firstRaw, kind, candidates, storage_ref };
            break;
          }
          if (!firstVideo && kind === 'video') {
            firstVideo = { raw: firstRaw, kind, candidates, storage_ref };
          }
        }
        if (firstImage) break;
      }

      if (!firstImage) {
        const stepIds = (steps as any[]).map((s) => String(s?.id || '')).filter(Boolean);
        for (const stepId of stepIds) {
          const pool = (stepUploadedMediaFiles as any)?.[stepId];
          const files = pool && typeof pool === 'object' ? Object.values(pool) : [];
          for (const f of files as any[]) {
            const raw = String(f?.serverFilePath || f?.url || '').trim();
            if (!raw) continue;
            if (raw.startsWith('blob:') || raw.startsWith('data:')) continue;
            const kind = inferKind(raw, f);
            const candidates = Array.from(new Set([raw, String(f?.serverFilePath || ''), String(f?.url || '')].filter(Boolean)));
            const storage_ref = (f as any)?.storage_ref;
            if (kind === 'image') {
              firstImage = { raw, kind, candidates, storage_ref };
              break;
            }
            if (!firstVideo && kind === 'video') {
              firstVideo = { raw, kind, candidates, storage_ref };
            }
          }
          if (firstImage) break;
        }
      }

      const chosen = firstImage || firstVideo;
      if (!chosen || !chosen.raw) return;

      const normalizeForCompare = (raw: string): string => {
        try {
          let s = String(raw || '').trim();
          if (!s) return '';
          if (s.startsWith('static://')) {
            const rel = s.slice('static://'.length).replace(/^\/*/, '');
            return rel ? `/static/${rel}` : '';
          }
          if (s.startsWith('http://') || s.startsWith('https://')) {
            const idx = s.indexOf('/storage/v1/');
            if (idx >= 0) s = s.slice(idx);
          }
          const q = s.indexOf('?');
          if (q >= 0) s = s.slice(0, q);
          const h = s.indexOf('#');
          if (h >= 0) s = s.slice(0, h);
          return s;
        } catch {
          return '';
        }
      };

      const last = lastCachedPreviewRef.current;
      if (last && last.workflowId === workflowId && last.raw === chosen.raw && last.kind === chosen.kind) return;
      lastCachedPreviewRef.current = { workflowId, raw: chosen.raw, kind: chosen.kind };

      let cache: any = {};
      try {
        const rawCache = window.localStorage.getItem(WORKFLOW_PREVIEW_CACHE_KEY);
        if (rawCache) {
          const parsed = JSON.parse(rawCache);
          if (parsed && typeof parsed === 'object') cache = parsed;
        }
      } catch {}

      cache[workflowId] = {
        kind: chosen.kind,
        raw: chosen.raw,
        candidates: Array.isArray(chosen.candidates) ? chosen.candidates : [chosen.raw],
        storage_ref: chosen.storage_ref || undefined,
        updatedAt: Date.now(),
      };

      try {
        window.localStorage.setItem(WORKFLOW_PREVIEW_CACHE_KEY, JSON.stringify(cache));
      } catch {}

      try {
        const storageRef = chosen.storage_ref;
        let upsertKey = '';
        if (storageRef && typeof storageRef === 'object') {
          const b = String((storageRef as any).bucket || '').trim();
          const k = String((storageRef as any).key || '').trim();
          if (b && k) upsertKey = `${b}/${k}`;
        }
        if (!upsertKey) {
          upsertKey = normalizeForCompare(chosen.raw);
        }

        const lastUpserted = lastUpsertedPreviewRef.current;
        if (upsertKey && (!lastUpserted || lastUpserted.workflowId !== workflowId || lastUpserted.key !== upsertKey || lastUpserted.kind !== chosen.kind)) {
          lastUpsertedPreviewRef.current = { workflowId, key: upsertKey, kind: chosen.kind };
          void upsertWorkflowPreview(workflowId, {
            kind: chosen.kind,
            raw: normalizeForCompare(chosen.raw) || chosen.raw,
            storage_ref: storageRef || undefined,
          }).catch(() => {});
        }
      } catch {}
    } catch {}
  }, [workflowId, steps, stepUploadedMediaFiles]);

  const isTemplateWorkflow = !!sourceTemplateId;

  // ... (existing state)

  const handleUpdateTemplate = async () => {
    if (!sourceTemplateId) return;
    
    const confirmUpdate = window.confirm(`Update template "${sourceTemplateId}" with current workflow steps and settings? This will affect all future users.`);
    if (!confirmUpdate) return;

    try {
      // Merge all stepInputValues into required_parameters to persist advanced settings
      const stepsWithInputs = (steps as Step[]).map((step: Step) => {
        const inputsForStep: Record<string, any> = (stepInputValues as any)?.[step.id] || {};
        const reqParams = Array.isArray((step as any).required_parameters)
          ? ((step as any).required_parameters as any[])
          : [];
        
        // 1. Update existing parameters
        const updatedParams = reqParams.map((param: any) => {
          const key = param?.key;
          if (!key) return param;
          const val = inputsForStep[key];
          if (val === undefined) return param;
          return { ...param, default_value: val };
        });

        // 2. Add new parameters from inputs (e.g. advanced settings)
        const existingKeys = new Set(updatedParams.map((p: any) => p.key));
        Object.entries(inputsForStep).forEach(([key, value]) => {
          if (!existingKeys.has(key) && value !== undefined && value !== '') {
            updatedParams.push({
              key,
              label: key,
              default_value: value,
            });
          }
        });

        return { ...step, required_parameters: updatedParams } as Step;
      });

      // Ensure we have an up-to-date PlanV2 graph_spec compiled from the current steps
      let latestPlan: any | null = graphSpec;
      try {
        if (!latestPlan || graphDirty) {
          const compiled = await recompilePlanFromSteps();
          latestPlan = compiled || null;
        }
      } catch (e) {
        console.warn('[handleUpdateTemplate] Failed to recompile PlanV2 before updating template:', e);
      }

      if (!latestPlan) {
        alert('Could not compile a workflow plan (graph_spec) from the current steps. Template was not updated.');
        return;
      }

      // Prepare payload similar to saveWorkflow but for template
      const templatePayload: any = {
        id: sourceTemplateId,
        // We don't overwrite title/description/image here as those are hardcoded in backend metadata for now,
        // but we save the steps, graph_spec, and timeline.
        // Use stripAllMediaFromSteps to exclude all generated media data (images/videos/audio)
        steps: stripAllMediaFromSteps(stepsWithInputs),
        graph_spec: latestPlan,
        timeline: timelineState,
      };

      if (sourceTemplateVariationId) {
        templatePayload.variation_id = sourceTemplateVariationId;
      }
      await updateTemplate(sourceTemplateId, templatePayload);
      alert('Template updated successfully!');
    } catch (e: any) {
      console.error('Failed to update template:', e);
      alert(`Error updating template: ${e.message}`);
    }
  };

  const handlePublishWorkflow = async () => {
    const targetWorkflowId = workflowId || workflowIdFromUrl;
    if (!targetWorkflowId || targetWorkflowId === 'new') {
      setSaveError('Save the workflow before publishing it for discovery.');
      setSaveMessage(null);
      return;
    }
    if (publishPreviewCandidates.length === 0) {
      setSaveError('Generate or upload the image/video you want people to see before publishing this workflow.');
      setSaveMessage(null);
      return;
    }
    const fallback = pickDefaultWorkflowPreviewCandidate(publishPreviewCandidates) || publishPreviewCandidates[0] || null;
    setSelectedPublishPreviewIds((current) => {
      const next = current.filter((id) => publishPreviewCandidates.some((candidate) => candidate.id === id)).slice(0, MAX_MARKETPLACE_PREVIEWS);
      if (next.length > 0) return next;
      return fallback?.id ? [fallback.id] : [];
    });
    setPublishDialogOpen(true);
  };

  const handleConfirmPublishWorkflow = async () => {
    const targetWorkflowId = workflowId || workflowIdFromUrl;
    if (!targetWorkflowId || targetWorkflowId === 'new') {
      setSaveError('Save the workflow before publishing it for discovery.');
      setSaveMessage(null);
      return;
    }
    if (selectedPublishPreview.length === 0) {
      setSaveError('Choose at least one image or video users should see before publishing this workflow.');
      setSaveMessage(null);
      return;
    }
    const primaryPreview = selectedPublishPreview[0];
    setIsPublishing(true);
    setSaveError(null);
    setSaveMessage(null);
    try {
      const title = (workflowName && workflowName.trim()) || (initialRequest && initialRequest.trim()) || 'Untitled Creator Workflow';
      const description = (currentRequest && currentRequest.trim()) || (initialRequest && initialRequest.trim()) || title;
      await publishMarketplaceTemplate({
        workflow_id: targetWorkflowId,
        title,
        description,
        preview: toWorkflowPublishPreview(primaryPreview),
        previews: selectedPublishPreview.map((candidate) => toWorkflowPublishPreview(candidate)),
        status: 'published',
      });
      setPublishDialogOpen(false);
      setSaveMessage('Workflow published for discovery.');
    } catch (e: any) {
      setSaveError(e?.message || 'Failed to publish workflow.');
    } finally {
      setIsPublishing(false);
      setTimeout(() => setSaveMessage(null), 3000);
    }
  };

  const canAddKind = useMemo(() => {
    const initial: Record<SidebarAddStepKind, boolean> = {
      upload: true,
      analyze_video: true,
      chat_agent: true,
      generate: true,
      style: true,
      editor: true,
      upscale: true,
      video_generate: true,
      video_style: true,
      video_lipsync: true,
      video_character_replace: true,
      auto_caption: true,
      tts: true,
      download: true,
    };

    const currentCase = classifyWorkflowCaseFromSteps(steps || []);
    if (!currentCase) {
      return initial;
    }

    const baseSteps = steps || [];

    const buildSimulatedStep = (kind: SidebarAddStepKind): Step | null => {
      const id = `sim_${kind}`;
      if (kind === 'upload') {
        return {
          id,
          title: getCanonicalStepTitle('upload'),
          description: getCanonicalStepDescription('upload'),
          component_type: 'upload',
          required_parameters: [],
          allowed_file_types: ['image', 'video', 'audio'],
        } as Step;
      }
      if (kind === 'analyze_video') {
        return {
          id,
          title: getCanonicalStepTitle('analyze_video'),
          description: getCanonicalStepDescription('analyze_video'),
          component_type: 'button_action',
          required_parameters: [
            { key: 'brand_description', label: 'Brand & Offer Description' },
            { key: 'target_audience', label: 'Target Audience' },
            { key: 'max_scenes', label: 'Max Scenes' },
          ],
        } as Step;
      }
      if (kind === 'chat_agent') {
        return null;
      }
      if (kind === 'generate') {
        return {
          id,
          title: getCanonicalStepTitle('generate'),
          description: getCanonicalStepDescription('generate'),
          component_type: 'button_action',
          required_parameters: [],
        } as Step;
      }
      if (kind === 'style') {
        return {
          id,
          title: getCanonicalStepTitle('style'),
          description: getCanonicalStepDescription('style'),
          component_type: 'button_action',
          required_parameters: [],
        } as Step;
      }
      if (kind === 'upscale') {
        return {
          id,
          title: getCanonicalStepTitle('upscale'),
          description: getCanonicalStepDescription('upscale'),
          component_type: 'button_action',
          required_parameters: [],
        } as Step;
      }
      if (kind === 'video_generate') {
        return {
          id,
          title: getCanonicalStepTitle('video_generate'),
          description: getCanonicalStepDescription('video_generate'),
          component_type: 'button_action',
          media_type: 'video',
          required_parameters: [],
        } as Step;
      }
      if (kind === 'video_style') {
        return {
          id,
          title: getCanonicalStepTitle('video_style'),
          description: getCanonicalStepDescription('video_style'),
          component_type: 'button_action',
          media_type: 'video',
          required_parameters: [],
        } as Step;
      }
      if (kind === 'video_lipsync') {
        return {
          id,
          title: getCanonicalStepTitle('video_lipsync'),
          description: getCanonicalStepDescription('video_lipsync'),
          component_type: 'button_action',
          media_type: 'video',
          required_parameters: [],
        } as Step;
      }
      if (kind === 'video_character_replace') {
        return {
          id,
          title: getCanonicalStepTitle('video_character_replace'),
          description: getCanonicalStepDescription('video_character_replace'),
          component_type: 'button_action',
          media_type: 'video',
          required_parameters: [],
        } as Step;
      }
      if (kind === 'auto_caption') {
        return {
          id,
          title: getCanonicalStepTitle('auto_caption'),
          description: getCanonicalStepDescription('auto_caption'),
          component_type: 'button_action',
          media_type: 'video',
          required_parameters: [],
        } as Step;
      }
      if (kind === 'editor') {
        return {
          id,
          title: getCanonicalStepTitle('editor'),
          description: getCanonicalStepDescription('editor'),
          component_type: 'button_action',
          requires_editor_input: true,
          required_parameters: [],
        } as Step;
      }
      if (kind === 'tts') {
        return {
          id,
          title: getCanonicalStepTitle('tts'),
          description: getCanonicalStepDescription('tts'),
          component_type: 'button_action',
          media_type: 'audio',
          required_parameters: [
            { key: 'voice_id', label: 'Voice ID' },
            { key: 'model_id', label: 'Model ID', default_value: getDefaultTtsModelId() },
            { key: 'text', label: 'Script' },
            { key: 'prompt', label: 'Style instructions' },
          ],
        } as Step;
      }
      if (kind === 'download') {
        return {
          id,
          title: getCanonicalStepTitle('download'),
          description: getCanonicalStepDescription('download'),
          component_type: 'download',
          required_parameters: [],
        } as Step;
      }
      return null;
    };

    const result: Record<SidebarAddStepKind, boolean> = { ...initial };

    (Object.keys(result) as SidebarAddStepKind[]).forEach((kind) => {
      if (kind === 'upload') {
        // Upload is treated as structurally neutral – always allow adding it.
        result[kind] = true;
        return;
      }
      const sim = buildSimulatedStep(kind);
      if (!sim) {
        result[kind] = true;
        return;
      }
      const updatedSteps = [...baseSteps, sim];
      const nextCase = classifyWorkflowCaseFromSteps(updatedSteps);
      result[kind] = nextCase !== null;
    });

    return result;
  }, [steps]);

  const [_errorSuggestions, setErrorSuggestions] = useState<string[]>([]);
  const [refiningStepId, _setRefiningStepId] = useState<string | null>(null);
  const [_isWorkflowValid, setIsWorkflowValid] = useState<boolean>(true); // Optimistic: assume valid until proven otherwise
  const [completedSteps, setCompletedSteps] = useState<Set<string>>(new Set()); 
  const [stepExecutionStatus, setStepExecutionStatus] = useState<Record<string, 'running' | 'success' | 'error' | null>>({});
  const [stepExecutionErrors, setStepExecutionErrors] = useState<Record<string, string | null>>({});
  const [chatAgentLoadingByStep, setChatAgentLoadingByStep] = useState<Record<string, boolean>>({});
  const [chatAgentErrorByStep, setChatAgentErrorByStep] = useState<Record<string, string | null>>({});
  const [analysisPromptsMap, setAnalysisPromptsMap] = useState<Record<string, { imagePrompts: string[]; videoPrompts: string[] }>>({});
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [executionResult, setExecutionResult] = useState<any>(null);
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isClearing, setIsClearing] = useState<boolean>(false);
  const [isPublishing, setIsPublishing] = useState<boolean>(false);
  const [publishDialogOpen, setPublishDialogOpen] = useState<boolean>(false);
  const [selectedPublishPreviewIds, setSelectedPublishPreviewIds] = useState<string[]>([]);
  const publishPreviewCandidates = useMemo(
    () => collectWorkflowPreviewCandidates(Array.isArray(steps) ? steps : [], stepUploadedMediaFiles as any),
    [steps, stepUploadedMediaFiles]
  );
  const selectedPublishPreview = useMemo(
    () => selectedPublishPreviewIds.map((id) => publishPreviewCandidates.find((candidate) => candidate.id === id) || null).filter(Boolean) as typeof publishPreviewCandidates,
    [publishPreviewCandidates, selectedPublishPreviewIds]
  );

  const togglePublishPreviewSelection = useCallback((id: string) => {
    setSelectedPublishPreviewIds((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id);
      if (current.length >= MAX_MARKETPLACE_PREVIEWS) return current;
      return [...current, id];
    });
  }, []);
  const [notFound, setNotFound] = useState<boolean>(false);
  const [workflowLoadError, setWorkflowLoadError] = useState<string | null>(null);
  // Initialize loading to true if we have a workflow ID to fetch (not 'new')
  const [isLoadingFromDb, setIsLoadingFromDb] = useState<boolean>(() => 
    !!workflowIdFromUrl && workflowIdFromUrl !== 'new'
  );
  const { isAutoSaving, autoSaveGeneratedWorkflow } = useWorkflowAutosave();
  const persistUploadsImmediately = useCallback(async (_stepId: string) => {
    const state = useWorkflowStore.getState() as any;
    const currentWorkflowId = state.workflowId || workflowId;
    if (!currentWorkflowId) return;
    await autoSaveGeneratedWorkflow({
      workflowId: currentWorkflowId,
      steps: state.steps || steps,
      perform_uploads: true,
    } as any);
  }, [autoSaveGeneratedWorkflow, workflowId, steps]);
  // Keep the latest materialized PlanV2 from refine/execute to enable iterative refinement
  const [graphSpec, setGraphSpec] = useState<any | null>(null);
  const persistWorkflowStepState = useCallback((nextSteps: Step[], nextGraphSpec?: any) => {
    const state = useWorkflowStore.getState() as any;
    const currentWorkflowId = state.workflowId || workflowId;
    if (!currentWorkflowId) return;
    autoSaveGeneratedWorkflow({
      workflowId: currentWorkflowId,
      steps: nextSteps,
      graphSpecOverride: nextGraphSpec ?? graphSpec ?? undefined,
      perform_uploads: false,
      preserveStepData: true,
    });
  }, [autoSaveGeneratedWorkflow, workflowId, graphSpec]);
  // One-time guard to detect when a loaded PlanV2 graph is out of sync with the
  // current workflow steps (e.g., saved UGC templates whose step IDs changed
  // after the plan was compiled). When we detect that no Tool/Export nodes in
  // the plan reference a given button_action/download step.id via
  // metadata.ui_step_id/target_step_id/to_step_id, we mark the graph as dirty
  // so the next execution re-compiles the plan from steps and realigns
  // metadata.ui_step_id with the current step IDs. This prevents execute-plan-v2
  // runs from skipping video.gen.* / voice.gen.* nodes due to step_id_ctx
  // mismatches.
  const [hasCheckedGraphAlignment, setHasCheckedGraphAlignment] = useState(false);
  // Upload/credits modal
  const [quotaModal, setQuotaModal] = useState<{ visible: boolean; title: string; message: string; showSignIn: boolean; showBuy: boolean }>(() => ({ visible: false, title: '', message: '', showSignIn: false, showBuy: false }));
  const hasInitializedRef = useRef(false);
  
  useEffect(() => {
    if (hasCheckedGraphAlignment) return;
    const g = (graphSpec as any)?.graph;
    if (!g || !Array.isArray(g.nodes)) return;

    try {
      const actionableSteps = (steps || []).filter((s: Step) =>
        s && (s.component_type === 'button_action' || s.component_type === 'download')
      );
      if (actionableSteps.length === 0) {
        setHasCheckedGraphAlignment(true);
        return;
      }

      const referenced = new Set<string>();
      for (const n of (g.nodes as any[])) {
        if (!n || typeof n !== 'object') continue;
        const meta: any = (n.metadata ?? n.meta ?? {}) as any;
        const sidMeta = meta.ui_step_id ?? meta.target_step_id ?? meta.step_id ?? (n as any).step_id ?? (n as any).target_step_id;
        if (sidMeta) referenced.add(String(sidMeta));
        const params: any = (n.params ?? {}) as any;
        const toStep = params.to_step_id ?? params.step_id ?? params.target_step_id;
        if (toStep) referenced.add(String(toStep));
      }

      let hasUnmapped = false;
      for (const s of actionableSteps) {
        const sid = String(s.id || '');
        if (!sid) continue;
        if (!referenced.has(sid)) {
          hasUnmapped = true;
          break;
        }
      }

      if (hasUnmapped) {
        try {
          setGraphDirty(true);
        } catch {}
      }
    } catch {}

    setHasCheckedGraphAlignment(true);
  }, [graphSpec, steps, hasCheckedGraphAlignment, setGraphDirty]);

  // Track excluded input media per step (for processing steps to allow deselecting inputs)
  const [excludedInputMediaByStep, setExcludedInputMediaByStep] = useState<Record<string, Set<string>>>({});
  const [inputMediaOrderByStep, setInputMediaOrderByStep] = useState<Record<string, string[]>>({});
  const [excludedPromptLineIndexesByStep, setExcludedPromptLineIndexesByStep] = useState<Record<string, Set<number>>>({});
  const createDefaultTimeline = () => ({
    tracks: [
      { id: 'video', label: 'Video', clips: [] },
      { id: 'image', label: 'Images', clips: [] },
      { id: 'audio', label: 'Audio', clips: [] },
    ],
  });
  const [timelineState, setTimelineState] = useState<any>(() => createDefaultTimeline());
  
  // Track an "effective" results column count (0-3) for dynamic ResultsPanel width
  // 0 means no results yet; for layout we treat 0 like 1 column so the
  // empty state reserves just enough space for a single preview tile.
  const [resultsCount, setResultsCount] = useState<number>(0);

  const inferMimeTypeFromMedia = (m: any): string => {
    const rawPath = String(m?.serverFilePath || m?.uri || m?.url || '').toLowerCase();
    // Strip query string and hash to correctly detect extension (e.g., .mp4?token=... -> .mp4)
    let path = rawPath;
    try {
      const qIdx = path.indexOf('?');
      const hIdx = path.indexOf('#');
      const cutIdx = qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx >= 0 ? qIdx : hIdx;
      if (cutIdx > 0) path = path.slice(0, cutIdx);
    } catch {}
    if (path.endsWith('.mp4') || path.endsWith('.webm') || path.endsWith('.mov') || path.endsWith('.m4v')) return 'video/mp4';
    if (path.endsWith('.mp3')) return 'audio/mpeg';
    if (path.endsWith('.wav')) return 'audio/wav';
    if (path.endsWith('.ogg')) return 'audio/ogg';
    if (path.endsWith('.m4a')) return 'audio/mp4';
    if (path.endsWith('.webp')) return 'image/webp';
    if (path.endsWith('.jpg') || path.endsWith('.jpeg')) return 'image/jpeg';
    if (path.endsWith('.png')) return 'image/png';
    const raw = (m && (m.type || m.mime_type)) as string | undefined;
    if (raw && typeof raw === 'string' && raw.trim().length > 0) return raw;
    return 'image/png';
  };

  // When leaving the workflow page, clear ephemeral client-side state
  // (local stores and localStorage). Persisted workflows can always be
  // rehydrated from Supabase when revisited.
  useEffect(() => {
    return () => {
      try {
        const storeState = useWorkflowStore.getState();
        const stepsForCleanup = storeState.steps || [];
        const selState: any = useSelectionStore.getState?.() || {};
        const paths = new Set<string>();

        const toServerWebPath = (p: string): string => {
          if (!p) return '';
          try {
            if (typeof window !== 'undefined' && p.startsWith(window.location.origin)) {
              return p.replace(window.location.origin, '');
            }

            if (p.startsWith('http://') || p.startsWith('https://')) {
              const u = new URL(p);
              if (typeof window !== 'undefined' && u.origin === window.location.origin && u.pathname.startsWith('/static/')) {
                return decodeURI(u.pathname);
              }

              return p;
            }
          } catch {
          }
          return p;
        };

        const addPath = (p: any) => {
          if (!p || typeof p !== 'string') return;
          const serverPath = toServerWebPath(p);
          if (!serverPath) return;
          if (serverPath.startsWith('/static/') || serverPath.startsWith('static/') || serverPath.startsWith('static://')) {
            paths.add(serverPath);
          }
        };

        (stepsForCleanup || []).forEach((s: any) => {
          const media = Array.isArray(s?.media) ? s.media : [];
          media.forEach((m: any) => {
            addPath(m?.serverFilePath);
            addPath(m?.url);
          });

          const sels = Array.isArray(s?.selections) ? s.selections : [];
          sels.forEach((sel: any) => {
            addPath(sel?.selection_data?.binary_mask_path);
            addPath(sel?.selection_data?.mask_path);
            addPath(sel?.binary_mask_path);
            addPath(sel?.mask_path);
          });
        });

        try {
          const byMedia: Record<string, any[]> = selState.selectionsByMediaId || {};
          Object.values(byMedia || {}).forEach((arr: any) => {
            const sels = Array.isArray(arr) ? (arr as any[]) : [];
            sels.forEach((sel: any) => {
              addPath(sel?.selection_data?.binary_mask_path);
              addPath(sel?.selection_data?.mask_path);
              addPath(sel?.binary_mask_path);
              addPath(sel?.mask_path);
            });
          });
        } catch {}

        const arrPaths = Array.from(paths);
        if (arrPaths.length > 0) {
          cleanupLocalStatic(arrPaths).catch(() => {});
        }
      } catch {}

      try { resetAppState(); } catch {}
    };
  }, []);

  // File upload hook
  const { uploadingStates, uploadErrors, handleFilesChange  } = useFileUpload({
    workflowId,
    isAutoSaving,
    isAnonymous,
    stepUploadedMediaFiles,
    steps,
    onUploadSuccess: addUploadedMediaFiles,
    onSetActiveMedia: setActiveMedia,
    onPersistUploads: persistUploadsImmediately,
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
    const nodeIds = (stepNodeMap && stepNodeMap[stepId]) || [];
    const updates: Record<string, 'success' | 'error' | 'running'> = {};
    nodeIds.forEach(nid => { updates[nid] = status; });
    setNodeStatuses(updates as any);
  }, [stepNodeMap, setNodeStatuses]);

  // Merge refined steps while enforcing data retention rules:
  // - If new steps are appended after existing media/editor steps -> preserve their media/selections
  // - If a step is inserted before/above any media/editor step -> clear media/selections for affected steps and reset their statuses
  const _mergeStepsWithRetention = useCallback((prevSteps: Step[], nextSteps: Step[]) => {
    const prevIds = (prevSteps || []).map(s => s.id);
    const nextIds = (nextSteps || []).map(s => s.id);
    let i = 0;
    const minLen = Math.min(prevIds.length, nextIds.length);
    while (i < minLen && prevIds[i] === nextIds[i]) i++;
    const insertIdx = i; // first divergence index; if equals prev.length, it's an append

    const prevById: Record<string, any> = {};
    for (const s of prevSteps || []) prevById[s.id] = s as any;
    const result: Step[] = (nextSteps || []).map(s => ({ ...s }));

    // Identify steps in prev at/after insertIdx that had image data (generated media) or editor selections
    const toClearIds = new Set<string>();
    for (let k = insertIdx; k < prevSteps.length; k++) {
      const ps: any = prevSteps[k];
      const hadMedia = Array.isArray(ps?.media) && ps.media.length > 0;
      const hadSelections = !!ps?.requires_editor_input && Array.isArray(ps?.selections) && ps.selections.length > 0;
      if (hadMedia || hadSelections) toClearIds.add(ps.id);
    }

    // Apply preservation/clearing
    result.forEach((ns: any, idx) => {
      const ps: any = prevById[ns.id];
      if (!ps) return;
      if (idx < insertIdx) {
        if (Array.isArray(ps.media)) ns.media = ps.media;
        if (Array.isArray(ps.selections)) ns.selections = ps.selections;
        if (ps.preloaded_editor_selections !== undefined) ns.preloaded_editor_selections = ps.preloaded_editor_selections;
      } else if (toClearIds.has(ns.id)) {
        ns.media = [];
        ns.selections = [];
      }
    });

    return { mergedSteps: result, insertIdx, toClearStepIds: Array.from(toClearIds) };
  }, []);

  const stripSelectionsFromMedia = useCallback((srcSteps: Step[]): Step[] => {
    return (srcSteps || []).map((s: any) => {
      const media = Array.isArray(s?.media) ? (s.media as any[]) : null;
      if (!media) return s as Step;
      const cleaned = media.map((m: any) => {
        if (!m || typeof m !== 'object') return m;
        if (typeof (m as any).selected === 'undefined') return m;
        const copy: any = { ...m };
        delete copy.selected;
        return copy;
      });
      return { ...s, media: cleaned } as Step;
    });
  }, []);

  // Helper to completely remove all generated media data from steps (for template updates)
  const stripAllMediaFromSteps = useCallback((srcSteps: Step[]): Step[] => {
    return (srcSteps || []).map((s: any) => {
      const stepCopy = { ...s };
      // Remove the media array entirely to exclude all generated outputs
      delete stepCopy.media;
      return stepCopy as Step;
    });
  }, []);

  // Helper to reset node statuses for a set of steps using a given graphSpec (avoids waiting for stepNodeMap effect)
  const _resetStatusesForSteps = useCallback((gSpec: any, stepIds: string[]) => {
    if (!gSpec || !Array.isArray(gSpec?.graph?.nodes) || !Array.isArray(stepIds) || stepIds.length === 0) return;
    try {
      const ids = new Set(stepIds);
      const updates: Record<string, any> = {};
      const nodes = gSpec.graph.nodes as any[];
      for (const n of nodes) {
        const nid = String(n?.id ?? n?.node_id ?? '');
        if (!nid) continue;
        const meta = (n?.metadata ?? n?.meta ?? {}) as any;
        const sidRaw = meta?.ui_step_id ?? meta?.target_step_id ?? meta?.step_id ?? n?.step_id ?? n?.target_step_id;
        const sid = sidRaw ? String(sidRaw) : '';
        if (sid && ids.has(sid)) updates[nid] = 'idle';
      }
      if (Object.keys(updates).length > 0) setNodeStatuses(updates as any);
    } catch {}
  }, [setNodeStatuses]);

  // Task polling hook
  useTaskPolling({
    onStepSuccess: (stepId: string) => {
      setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'success' }));
      setStepExecutionErrors(prev => ({ ...prev, [stepId]: null }));
      setNodeStatusForStep(stepId, 'success');
      setCompletedSteps(prev => {
        const next = new Set(prev);
        next.add(stepId);
        return next;
      });
    },
    onStepError: (stepId, error) => {
      setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
      setStepExecutionErrors(prev => ({ ...prev, [stepId]: error || 'This step failed. Please try again.' }));
      setNodeStatusForStep(stepId, 'error');
      if (error) {
        setWorkflowError(error);
      }
    },
    onStepRunning: (stepId) => {
      setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'running' }));
      setStepExecutionErrors(prev => ({ ...prev, [stepId]: null }));
      setNodeStatusForStep(stepId, 'running');
    },
  });

  // Track the globally current media to keep MediaLibraryPanel selection in sync
  const { currentMedia } = useMediaStore();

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

      // Persist the latest user-edited inputs by copying stepInputValues
      // into each step's required_parameters.default_value before saving.
      const stepsWithDefaults = (steps as Step[]).map((step: Step) => {
        const inputsForStep: Record<string, any> = (stepInputValues as any)?.[step.id] || {};
        const reqParams = Array.isArray((step as any).required_parameters)
          ? ((step as any).required_parameters as any[])
          : [];
        
        // 1. Update existing parameters
        const updatedParams = reqParams.map((param: any) => {
          const key = param?.key;
          if (!key) return param;
          const val = inputsForStep[key];
          if (val === undefined) return param;
          return { ...param, default_value: val };
        });

        // 2. Add new parameters from inputs (e.g. advanced settings)
        const existingKeys = new Set(updatedParams.map((p: any) => p.key));
        Object.entries(inputsForStep).forEach(([key, value]) => {
          if (!existingKeys.has(key) && value !== undefined && value !== '') {
            updatedParams.push({
              key,
              label: key,
              default_value: value,
            });
          }
        });

        return { ...(step as any), required_parameters: updatedParams } as Step;
      });

      const stepsForSave = stripSelectionsFromMedia(stepsWithDefaults as Step[]);
      const payload = {
        name: desiredName,
        request: {
          user_request: initialRequest || currentRequest || '',
          refinement_requests: refinementRequests || [],
        },
        steps: stepsForSave,
        graph_spec: graphSpec || undefined,
        perform_uploads: true,
        timeline: timelineState,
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
        try {
          useWorkflowStore.getState().setHasPersistedData(true);
          useWorkflowStore.getState().setHasUnsavedChanges(false);
        } catch {}

        // After a successful save with perform_uploads=true, the backend may offload
        // /static/processed outputs to durable storage and rewrite media.url/serverFilePath
        // while deleting the original local files. To avoid broken "View" links for
        // already-executed steps, patch only media URLs from the saved workflow back
        // into the in-memory steps while preserving rich mask/selection data.
        try {
          const savedStepsAny = (saved as any)?.steps;
          if (Array.isArray(savedStepsAny) && savedStepsAny.length > 0) {
            const currentSteps = steps as any[];
            const mergedSteps = currentSteps.map((localStep: any) => {
              try {
                const sid = String(localStep?.id || '');
                if (!sid) return localStep;
                const savedStep = savedStepsAny.find((s: any) => String(s?.id || '') === sid);
                if (!savedStep) return localStep;

                const localMedia = Array.isArray(localStep.media) ? (localStep.media as any[]) : null;
                const savedMedia = Array.isArray((savedStep as any).media) ? ((savedStep as any).media as any[]) : [];
                if (!localMedia || savedMedia.length === 0) return localStep;

                const savedByKey = new Map<string, any>();
                for (const sm of savedMedia) {
                  if (!sm) continue;
                  const key = String(sm.id || sm.media_id || sm.serverFileId || sm.url || '').trim();
                  if (!key) continue;
                  if (!savedByKey.has(key)) savedByKey.set(key, sm);
                }

                const patchedMedia = localMedia.map((m: any, idx: number) => {
                  const key = String(m?.id || m?.media_id || m?.serverFileId || m?.url || '').trim();
                  let match = key ? savedByKey.get(key) : null;
                  // Fallback: if no key-based match, align by index when possible.
                  if (!match && idx < savedMedia.length) {
                    match = savedMedia[idx];
                  }
                  if (!match) return m;
                  const next = { ...m } as any;
                  if (typeof match.url === 'string' && match.url) {
                    next.url = match.url;
                  }
                  if (typeof match.serverFilePath === 'string' && match.serverFilePath) {
                    next.serverFilePath = match.serverFilePath;
                  }
                  if ((match as any).storage_ref) {
                    next.storage_ref = (match as any).storage_ref;
                  }
                  if (match.metadata && typeof match.metadata === 'object') {
                    next.metadata = { ...(m.metadata || {}), ...(match.metadata || {}) };
                  }
                  return next;
                });

                return { ...localStep, media: patchedMedia } as Step;
              } catch {
                return localStep;
              }
            });

            setWorkflowStoreSteps(mergedSteps as Step[]);
          }
        } catch (e) {
          console.warn('[handleSaveWorkflow] Failed to patch media URLs from saved workflow:', e);
        }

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
  const { runInpaint: _runInpaint, runUpscale: _runUpscale, runTextToImage: _runTextToImage } = useInpaint();

  // PlanV2 execution hook for action buttons
  const { executeStep: executePlanV2Step, isExecuting: _isPlanExecuting, error: _planExecutionError, cancelExecutionForStep } = usePlanV2Execution();

  // Selected step state for stepper sidebar layout
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  
  // Track which prompt index is being hovered in the results panel (for glow effect on prompts)
  const [hoveredPromptIndex, setHoveredPromptIndex] = useState<number | null>(null);

  // Auto-mask removed from MVP

  // Helper function to check if a step is completed
  const isStepCompleted = useCallback((step: Step): boolean => {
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
        const hasOutputs = Array.isArray((step as any).media) && ((step as any).media as any[]).some((m: any) => !!(m?.before_url || m?.url));
        if (hasOutputs) {
          const currentIdx = steps.findIndex(s => s.id === step.id);
          const nextConsumer = steps.slice(currentIdx + 1).find(s => (
            s.component_type === 'button_action' || s.component_type === 'download' || !!s.requires_editor_input
          ));
          if (nextConsumer) {
            const selectedCount = ((step as any).media as any[]).filter((m: any) => !!m?.selected).length;
            // For non-editor action steps, only enforce selection gating before the first successful run.
            if (selectedCount === 0 && !completedSteps.has(step.id) && !step.requires_editor_input) {
              return false;
            }
          }
        }
      } catch {}
      if (completedSteps.has(step.id)) {
        return true;
      }
      if (step.requires_editor_input) {
        // Editor-like button_action steps are complete once they have selections; no LLM validation gating.
        return !!(step.selections && step.selections.length > 0);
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
  }, [stepNodeMap, nodeStatusById, stepUploadedMediaFiles, stepInputValues, steps, completedSteps]);

  const disabledStepIds = useMemo(() => {
    // Short-circuit: for now, do not disable any steps based on completion logic.
    return new Set<string>();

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
    
    // Special-case: once any selections exist in the workflow, always allow the
    // "Remove Background (AI)" step to be interactive, regardless of other
    // completion heuristics. This ensures that closing the editor with
    // selections immediately activates the Remove Background step.
    // try {
    //   const hasAnySelections = steps.some((s: any) => Array.isArray(s?.selections) && s.selections.length > 0);
    //   if (hasAnySelections) {
    //     const removeStep = steps.find(s => (s.title || '').toLowerCase().includes('remove background'));
    //     if (removeStep) {
    //       disabledIds.delete(removeStep.id);
    //     }
    //   }
    // } catch {}

    return disabledIds;
  }, [steps, stepUploadedMediaFiles, completedSteps, nodeStatusById, stepNodeMap, isStepCompleted]);

  // When node statuses are present, derive completedSteps from them to keep UI in sync with orchestrator
  useEffect(() => {
    if (!nodeStatusById || Object.keys(nodeStatusById).length === 0) return;
    try {
      setCompletedSteps(_prevCompleted => {
        const next = new Set<string>();
        for (const s of steps) {
          const ids = (stepNodeMap && stepNodeMap[s.id]) || [];
          if (ids.length > 0) {
            const allSuccess = ids.every(nid => nodeStatusById?.[nid] === 'success' || nodeStatusById?.[nid] === 'skipped');
            if (allSuccess) {
              next.add(s.id);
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
  }, [visibleSteps, selectedStepId]);

  useEffect(() => {
    if (currentEditorStep) {
      setSelectedStepId(currentEditorStep.id);
    }
  }, [currentEditorStep]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;

      const target = event.target as HTMLElement | null;
      if (target) {
        const tagName = target.tagName?.toLowerCase();
        const isTextInput = tagName === 'input' || tagName === 'textarea' || tagName === 'select';
        const isEditable = target.isContentEditable || Boolean(target.closest('[contenteditable="true"]'));
        const isInsideTextboxRole = Boolean(target.closest('[role="textbox"]'));
        if (isTextInput || isEditable || isInsideTextboxRole) {
          return;
        }
      }

      if (visibleSteps.length <= 1) return;
      const currentIndex = visibleSteps.findIndex((step) => step.id === selectedStepId);
      const fallbackIndex = currentIndex >= 0 ? currentIndex : 0;
      const nextIndex = event.key === 'ArrowUp'
        ? Math.max(0, fallbackIndex - 1)
        : Math.min(visibleSteps.length - 1, fallbackIndex + 1);

      if (nextIndex === fallbackIndex) return;

      const nextStep = visibleSteps[nextIndex];
      if (!nextStep) return;

      event.preventDefault();
      setSelectedStepId(nextStep.id);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [visibleSteps, selectedStepId]);

  const selectedStep = useMemo(() => {
    if (visibleSteps.length === 0) return null;
    return visibleSteps.find(s => s.id === selectedStepId) || visibleSteps[0] || null;
  }, [visibleSteps, selectedStepId]);

  const selectedStepDisplayTitle = useMemo(() => {
    const customHeaderTitle = String(selectedStep?.header_title || '').trim();
    return customHeaderTitle || normalizeStepTitle(selectedStep);
  }, [selectedStep]);

  // setNodeStatusForStep helper is now defined earlier near the hook declarations


  const selectedMediaFilesForStep = useMemo(() => {
    if (!selectedStep) return [] as UploadedMediaFile[];
    const s: any = selectedStep as any;
    // Do not show any results in the right-hand Results panel for editor
    // steps. The editor operates on input media only; its own "results" are
    // masks/selections, not new artifacts.
    if (s.component_type === 'editor' && !(s.media && Array.isArray(s.media) && s.media.length > 0)) {
      return [] as UploadedMediaFile[];
    }
    if (s.media && Array.isArray(s.media) && s.media.length > 0) {
      return s.media.map((m: any) => ({
        id: m.id || m.name,
        file: new File([], m.name, { type: inferMimeTypeFromMedia(m) }),
        url: m.url,
        name: m.name,
        type: inferMimeTypeFromMedia(m),
        serverFilePath: m.serverFilePath,
        before_url: m.before_url,
        gen_group: (m as any)?.gen_group,
        selected: (m as any)?.selected,
        metadata: (m as any)?.metadata,
      } as UploadedMediaFile));
    }
    if (s.component_type === 'button_action') {
      return [] as UploadedMediaFile[];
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
    // Find the first Download step (where we surface the selection requirement)
    const downloadIdx = steps.findIndex(s => s.component_type === 'download');
    if (downloadIdx !== -1) {
      // Consider only steps before the Download step
      const preDownloadSteps = steps.slice(0, downloadIdx);
      // Any generation outputs present across steps?
      const hasAnyOutputs = preDownloadSteps.some((st) => (
        st.component_type === 'button_action' &&
        Array.isArray((st as any).media) &&
        ((st as any).media as any[]).some((m: any) => !!(m?.before_url || m?.url))
      ));
      // Any selections made across any generated outputs in those steps?
      const hasAnySelections = preDownloadSteps.some((st) => {
        if (!(st.component_type === 'button_action' && Array.isArray((st as any).media))) return false;
        const media = ((st as any).media as any[]) || [];
        const stepHasOutputs = media.some((m: any) => !!(m?.before_url || m?.url));
        if (!stepHasOutputs) return false;
        return media.some((m: any) => (m as any)?.selected === true);
      });
      // Only show the warning if there are outputs but no selections anywhere before Download
      if (hasAnyOutputs && !hasAnySelections) {
        const downloadStepId = steps[downloadIdx].id;
        errors[downloadStepId] = 'Please select at least one generated image to continue.';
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

  const handleClearWorkflowData = () => {
    if (!steps || steps.length === 0) return;
    const confirmed = typeof window !== 'undefined'
      ? window.confirm('This will remove all uploaded media, generated outputs, and masks for this workflow. This cannot be undone. Continue?')
      : true;
    if (!confirmed) return;

    setIsClearing(true);
    setSaveError(null);
    setSaveMessage(null);

    handleReset();

    const currentSteps = useWorkflowStore.getState().steps || [];
    const cleanedSteps: Step[] = (currentSteps || []).map((step: any) => {
      const s: any = { ...step };
      if (Array.isArray(s.media)) {
        s.media = [];
      }
      if (Array.isArray(s.selections)) {
        s.selections = [];
      }
      if ('preloaded_editor_selections' in s) {
        s.preloaded_editor_selections = [];
      }
      return s as Step;
    });

    useWorkflowStore.getState().setSteps(cleanedSteps);
    try {
      clearStepSpecificData();
    } catch {}

    if (workflowId) {
      (async () => {
        try {
          await clearWorkflowData(workflowId);
          try {
            setHasPersistedData(false);
          } catch {}
          setSaveMessage('Workflow data cleared.');
        } catch (e: any) {
          console.error('[handleClearWorkflowData] Failed to clear workflow data:', e);
          setSaveError(e?.message || 'Failed to clear workflow data.');
        } finally {
          setIsClearing(false);
          setTimeout(() => setSaveMessage(null), 3000);
        }
      })();
    } else {
      try {
        setHasPersistedData(false);
      } catch {}
      setIsClearing(false);
      setSaveMessage('Workflow data cleared.');
      setTimeout(() => setSaveMessage(null), 3000);
    }
  };
  
  // Load workflow by ID from URL if present to avoid re-creating/saving duplicates
  useEffect(() => {
    // Do not attempt to fetch when the URL param is the sentinel 'new'
    if (!workflowIdFromUrl || workflowIdFromUrl === 'new') return;
    // Guard against StrictMode double-invoke and duplicate initializations
    let cancelled = false;
    
    // Clear any previous load error before starting a new fetch
    setWorkflowLoadError(null);
    setIsLoadingFromDb(true);
    getWorkflow(workflowIdFromUrl)
      .then((wf) => {
        if (cancelled || !wf || !wf.id) return;
        // Derive a safe workflow name and request when request may be structured
        const rawReq: any = (wf as any).request;
        const fallbackName = typeof rawReq === 'string'
          ? rawReq
          : (rawReq && typeof rawReq === 'object' && typeof rawReq.user_request === 'string'
            ? rawReq.user_request
            : 'Workflow');
        loadInitialWorkflow({
          workflowId: wf.id,
          workflowName: (wf as any).name || (wf as any).workflow_name || fallbackName,
          request: rawReq || '',
          steps: (wf as any).steps || [],
          options: { preserveMediaAndSelections: true },
        });
        setStepExecutionStatus({});
        setCompletedSteps(new Set());
        try {
          const incomingTimeline = (wf as any).timeline;
          setTimelineState(incomingTimeline && typeof incomingTimeline === 'object' ? incomingTimeline : createDefaultTimeline());
        } catch {
          setTimelineState(createDefaultTimeline());
        }
        // Rebuild the uploaded media pool for upload steps from persisted step.media
        try {
          const store = useWorkflowStore.getState();
          const currentSteps = store.steps || [];
          currentSteps.forEach((s: any) => {
            if (s && s.component_type === 'upload' && Array.isArray(s.media) && s.media.length > 0) {
              const mapped: UploadedMediaFile[] = (s.media as any[]).map((m: any) => {
                const resolvedUrl = m.url || m.serverFilePath || m.uri || '';
                return {
                  id: m.id || m.serverFileId || m.url || m.serverFilePath || m.uri,
                  file: undefined as any,
                  url: resolvedUrl,
                  name: m.name || m.original_filename || m.id || 'Upload',
                  type: m.type || 'image',
                  serverFilePath: m.serverFilePath || m.url || m.uri,
                  serverFileId: m.serverFileId || m.id || m.url || m.serverFilePath || m.uri,
                  storage_ref: m.storage_ref || m.metadata?.storage_ref,
                  metadata: m.metadata || {},
                };
              });
              if (mapped.length > 0) {
                store.addUploadedMediaFiles(s.id, mapped);
              }
            }
          });
        } catch (e) {
          console.warn('[WorkflowPage] Failed to rebuild upload media pool from steps:', e);
        }
        // Set graph_spec if available
        if ((wf as any).graph_spec) {
          setGraphSpec((wf as any).graph_spec);
          setGraphSpecStore((wf as any).graph_spec);
        }
        try {
          localStorage.setItem('generatedWorkflow', JSON.stringify(wf));
        } catch {}
        hasInitializedRef.current = true;
        setIsLoadingFromDb(false);
      })
      .catch((e: any) => {
        setIsLoadingFromDb(false);
        if (cancelled) return;
        // If the workflow was deleted or does not exist, mark notFound so we
        // can render a friendly message instead of showing a dev error overlay.
        if (e && typeof e.status === 'number' && e.status === 404) {
          setNotFound(true);
          hasInitializedRef.current = true;
        } else {
          const msg = (e && (e.message || (e.body && e.body.detail) || e.detail)) || 'Failed to load workflow. Please check your connection and try again.';
          setWorkflowLoadError(String(msg));
        }
      });

    return () => { cancelled = true };
  }, [workflowIdFromUrl, loadInitialWorkflow, setGraphSpecStore]);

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
            steps: workflowData.steps || [],
            options: { preserveMediaAndSelections: true },
          });
          setStepExecutionStatus({});
          setCompletedSteps(new Set());
          try {
            const incomingTimeline = (workflowData as any).timeline;
            setTimelineState(incomingTimeline && typeof incomingTimeline === 'object' ? incomingTimeline : createDefaultTimeline());
          } catch {
            setTimelineState(createDefaultTimeline());
          }
          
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
                const parsedActiveMedia = JSON.parse(storedActiveMedia) as { stepId: string; mediaId: string };
                if (parsedActiveMedia.stepId && parsedActiveMedia.mediaId && 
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
  }, [initialRequest, steps, setCurrentRequest, fetchNewWorkflowPlan, loadInitialWorkflow, addUploadedMediaFiles, setActiveMedia, workflowIdFromUrl, autoSaveGeneratedWorkflow]);

  // Debug logs removed - they were cluttering console with null values on mount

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

  const handlePrimaryAction = async () => {
    await handleNewWorkflowRequest();
  };

  // The erroneously inserted handleEditStep function is removed. The correct one is below, which sets editingStepId.
  // The actual editor opening is handled by the 'openEditor' function passed to StepCard's onEdit prop.
  const handleSaveStep = (stepId: string, newTitle: string, newDescription: string) => {
    setWorkflowStoreSteps(steps.map(s => s.id === stepId ? { ...s, title: newTitle, description: newDescription } : s));
    setEditingStepId(null)
  }

  const handleRenameCurrentStep = useCallback((newTitle: string) => {
    if (!selectedStep) return;
    const trimmedTitle = newTitle.trim();
    if (!trimmedTitle) return;
    const canonicalTitle = normalizeStepTitle(selectedStep);
    const currentHeaderTitle = String(selectedStep.header_title || '').trim() || canonicalTitle;
    if (trimmedTitle === currentHeaderTitle) return;

    const updatedSteps = steps.map((step) => (
      step.id === selectedStep.id
        ? {
            ...step,
            header_title: trimmedTitle === canonicalTitle ? undefined : trimmedTitle,
          }
        : step
    ));

    setWorkflowStoreSteps(updatedSteps);
    setGraphDirty(true);

    const currentWorkflowId = useWorkflowStore.getState().workflowId || workflowId;
    if (currentWorkflowId) {
      autoSaveGeneratedWorkflow({
        workflowId: currentWorkflowId,
        steps: updatedSteps,
        perform_uploads: false,
        preserveStepData: true,
      });
    }
  }, [selectedStep, steps, setWorkflowStoreSteps, setGraphDirty, workflowId, autoSaveGeneratedWorkflow]);
  
  const _handleEditStep = (stepId: string) => { // This function is for UI state (e.g. inline editing of step title/desc)
    setEditingStepId(stepId);
  };

  const handleDeleteStep = async (stepId: string) => {
    const target = steps.find(step => step.id === stepId);
    if (!target) return;
    const previousSteps = steps;
    const previousSelectedStepId = selectedStepId;
    const previousEditingStepId = editingStepId;
    const previousGraphDirty = graphDirty;
    const updatedSteps = steps.filter(step => step.id !== stepId);

    setWorkflowStoreSteps(updatedSteps);
    if (selectedStepId === stepId) {
      setSelectedStepId(updatedSteps[0]?.id || null);
    }
    if (editingStepId === stepId) {
      setEditingStepId(null)
    }
    if (currentEditorStep?.id === stepId) {
      cancelEditor()
    }
    setGraphDirty(true);

    let nextPlan: any | null = null;
    if (updatedSteps.length > 0) {
      const nextSpec = buildWorkflowSpecFromSteps(updatedSteps);
      if (!nextSpec) {
        setWorkflowStoreSteps(previousSteps);
        setSelectedStepId(previousSelectedStepId);
        setEditingStepId(previousEditingStepId);
        setGraphDirty(previousGraphDirty);
        try {
          alert('This step could not be removed because the remaining workflow could not be rebuilt.');
        } catch {}
        return;
      }

      try {
        const result = await compileWorkflowSpec(nextSpec);
        nextPlan = result.plan || null;
        if (!nextPlan) {
          throw new Error('Compiled plan is missing.');
        }
        if (result.warning) {
          console.warn('[Workflow] compile-spec warning after deleting step:', result.warning);
        }
      } catch (e: any) {
        console.error('[Workflow] Failed to compile workflow after deleting step:', e);
        setWorkflowStoreSteps(previousSteps);
        setSelectedStepId(previousSelectedStepId);
        setEditingStepId(previousEditingStepId);
        setGraphDirty(previousGraphDirty);
        try {
          useWorkflowStore.getState().setError(e?.message || 'Failed to recompile workflow after deleting step.');
        } catch {}
        try {
          alert('This step could not be removed because the remaining workflow failed to recompile.');
        } catch {}
        return;
      }
    }

    setGraphSpec(nextPlan);
    setGraphSpecStore(nextPlan);
    setGraphDirty(false);
    // Persist deletion to Supabase
    if (workflowId) {
      autoSaveGeneratedWorkflow({ steps: updatedSteps, graphSpecOverride: nextPlan, perform_uploads: false, preserveStepData: true });
    }
  }

  type SidebarAddStepKind =
    | 'upload'
    | 'analyze_video'
    | 'chat_agent'
    | 'generate'
    | 'style'
    | 'editor'
    | 'upscale'
    | 'video_generate'
    | 'video_style'
    | 'video_lipsync'
    | 'video_character_replace'
    | 'auto_caption'
    | 'tts'
    | 'download';

  const handleAddStep = (kind: SidebarAddStepKind) => {
    if (isTemplateWorkflow) {
      alert('Step currently not supported by this workflow, please create a new workflow around this step.');
      return;
    }
    // Prevent multiple download steps for now
    if (kind === 'download' && steps.some(s => s.component_type === 'download')) {
      return;
    }

    if (kind === 'analyze_video' && steps.length > 0 && isAnalyzeVideoStep(steps[steps.length - 1])) {
      return;
    }

    // Enforce singleton core generation/stylization steps per workflow.
    const singletonKinds: SidebarAddStepKind[] = ['generate', 'style', 'video_generate', 'video_style', 'video_lipsync', 'video_character_replace'];
    if (singletonKinds.includes(kind)) {
      const exists = steps.some((s: Step) => {
        const title = (s.title || '').toLowerCase();
        const id = (s.id || '').toLowerCase();
        if (kind === 'generate') {
          // Image generate (txt2img) – avoid matching video generates
          if (title.includes('generate images') && !title.includes('video')) return true;
          if (id.includes('generate') && !id.includes('video')) return true;
          return false;
        }
        if (kind === 'style') {
          if (title.includes('apply styles')) return true;
          if (title.includes('style') && !title.includes('video')) return true;
          if (id.includes('style') && !id.includes('video')) return true;
          return false;
        }
        if (kind === 'video_generate') {
          if (title.includes('generate video')) return true;
          if (id.includes('video_generate')) return true;
          return false;
        }
        if (kind === 'video_style') {
          if (title.includes('style video')) return true;
          if (id.includes('video_style')) return true;
          return false;
        }
        if (kind === 'video_lipsync') {
          if (title.includes('lip sync') || title.includes('lipsync')) return true;
          if (id.includes('video_lipsync')) return true;
          return false;
        }
        if (kind === 'video_character_replace') {
          if (title.includes('character replacement')) return true;
          if (id.includes('video_character_replace')) return true;
          return false;
        }
        return false;
      });

      if (exists) {
        return;
      }
    }

    let newStep: Step | undefined;
    const newId = `step_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    if (kind === 'upload') {
      newStep = {
        id: newId,
        title: getCanonicalStepTitle('upload'),
        description: getCanonicalStepDescription('upload'),
        component_type: 'upload',
        required_parameters: [],
        allowed_file_types: ['image', 'video', 'audio'],
        max_files: 8,
        origin: 'manual',
      } as Step;
    } else if (kind === 'analyze_video') {
      const previousMediaSource = [...steps].reverse().find((st) => st.component_type === 'upload');
      newStep = {
        id: newId,
        title: getCanonicalStepTitle('analyze_video'),
        description: getCanonicalStepDescription('analyze_video'),
        component_type: 'button_action',
        required_parameters: [
          { key: 'brand_description', label: 'Brand & Offer Description', default_value: '' },
          { key: 'target_audience', label: 'Target Audience', default_value: '' },
          { key: 'max_scenes', label: 'Max Scenes', default_value: '20' },
        ],
        media_source_step_id: previousMediaSource ? previousMediaSource.id : undefined,
        origin: 'manual',
      } as Step;
    } else if (kind === 'chat_agent') {
      newStep = {
        id: newId,
        title: getCanonicalStepTitle('chat_agent'),
        description: getCanonicalStepDescription('chat_agent'),
        component_type: 'chat_agent',
        required_parameters: [],
        origin: 'manual',
        chat_messages: [],
        chat_agent_draft: null,
      } as Step;
    } else if (kind === 'generate') {
      newStep = {
        id: newId,
        title: getCanonicalStepTitle('generate'),
        description: getCanonicalStepDescription('generate'),
        component_type: 'button_action',
        required_parameters: [
          { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
          { key: 'model_id', label: 'Model', default_value: 'bytedance/seedream-4' },
          { key: 'prompt', label: 'Prompt', default_value: '' },
        ],
        origin: 'manual',
      } as Step;
    } else if (kind === 'style') {
      newStep = {
        id: newId,
        title: getCanonicalStepTitle('style'),
        description: getCanonicalStepDescription('style'),
        component_type: 'button_action',
        required_parameters: [
          { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
          { key: 'model_id', label: 'Model', default_value: 'bytedance/seedream-4' },
          { key: 'prompt', label: 'Prompt', default_value: '' },
        ],
        origin: 'manual',
      } as Step;
    } else if (kind === 'video_generate') {
      newStep = {
        id: newId,
        title: getCanonicalStepTitle('video_generate'),
        description: getCanonicalStepDescription('video_generate'),
        component_type: 'button_action',
        media_type: 'video',
        required_parameters: [
          { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
          { key: 'model_id', label: 'Model', default_value: 'google/veo-3.1-fast' },
          { key: 'prompt', label: 'Prompt', default_value: '' },
        ],
        origin: 'manual',
      } as Step;
    } else if (kind === 'video_style') {
      newStep = {
        id: newId,
        title: getCanonicalStepTitle('video_style'),
        description: getCanonicalStepDescription('video_style'),
        component_type: 'button_action',
        media_type: 'video',
        required_parameters: [
          { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
          { key: 'model_id', label: 'Model', default_value: 'wan-video/wan-2.6-i2v' },
          { key: 'prompt', label: 'Prompt', default_value: '' },
        ],
        origin: 'manual',
      } as Step;
    } else if (kind === 'video_lipsync') {
      newStep = {
        id: newId,
        title: getCanonicalStepTitle('video_lipsync'),
        description: getCanonicalStepDescription('video_lipsync'),
        component_type: 'button_action',
        media_type: 'video',
        required_parameters: [
          { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
          { key: 'model_id', label: 'Model', default_value: 'veed/fabric-1.0' },
        ],
        origin: 'manual',
      } as Step;
    } else if (kind === 'video_character_replace') {
      newStep = {
        id: newId,
        title: getCanonicalStepTitle('video_character_replace'),
        description: getCanonicalStepDescription('video_character_replace'),
        component_type: 'button_action',
        media_type: 'video',
        required_parameters: [
          { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
          { key: 'model_id', label: 'Model', default_value: 'kwaivgi/kling-v2.6-motion-control' },
          { key: 'prompt', label: 'Prompt', default_value: '' },
        ],
        origin: 'manual',
      } as Step;
    } else if (kind === 'auto_caption') {
      newStep = {
        id: newId,
        title: getCanonicalStepTitle('auto_caption'),
        description: getCanonicalStepDescription('auto_caption'),
        component_type: 'button_action',
        media_type: 'video',
        required_parameters: [
          { key: 'provider_id', label: 'Provider ID', default_value: 'replicate' },
          {
            key: 'model_id',
            label: 'Model ID',
            default_value:
              'shreejalmaharjan-27/tiktok-short-captions:46bf1c12c77ad1782d6f87828d4d8ba4d48646b8e1271b490cb9e95ccdbc4504',
          },
        ],
        origin: 'manual',
      } as Step;
    } else if (kind === 'editor') {
      // Editor-only step: opens the image editor for selections/masks
      const previousUpload = [...steps].reverse().find(st => st.component_type === 'upload');
      newStep = {
        id: newId,
        title: getCanonicalStepTitle('editor'),
        description: getCanonicalStepDescription('editor'),
        component_type: 'button_action',
        required_parameters: [],
        requires_editor_input: true,
        editor_mode: 'foreground_selection',
        editor_prompt: 'Draw a selection around the subject or object to keep or remove.',
        media_source_step_id: previousUpload ? previousUpload.id : undefined,
        origin: 'manual',
      } as Step;
    } else if (kind === 'upscale') {
      // AI-powered image upscaling
      newStep = {
        id: newId,
        title: getCanonicalStepTitle('upscale'),
        description: getCanonicalStepDescription('upscale'),
        component_type: 'button_action',
        required_parameters: [
          { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
          { key: 'model_id', label: 'Model', default_value: 'philz1337x/clarity-upscaler' },
        ],
        origin: 'manual',
      } as Step;
    } else if (kind === 'tts') {
      // Voice text-to-speech generation (no uploads required)
      newStep = {
        id: newId,
        title: getCanonicalStepTitle('tts'),
        description: getCanonicalStepDescription('tts'),
        component_type: 'button_action',
        media_type: 'audio',
        required_parameters: [
          { key: 'voice_id', label: 'Voice ID', default_value: '' },
          { key: 'model_id', label: 'Model ID', default_value: getDefaultTtsModelId() },
          { key: 'text', label: 'Script', default_value: '' },
          { key: 'prompt', label: 'Style instructions', default_value: '' },
        ],
        origin: 'manual',
      } as Step;
    } else if (kind === 'download') {
      // download
      newStep = {
        id: newId,
        title: getCanonicalStepTitle('download'),
        description: getCanonicalStepDescription('download'),
        component_type: 'download',
        required_parameters: [],
        origin: 'manual',
      } as Step;
    }

    if (newStep) {
      const updatedSteps = [...steps, newStep];
      const isUploadStep = newStep.component_type === 'upload';
      const currentCase = classifyWorkflowCaseFromSteps(steps || []);
      if (!isUploadStep && currentCase && !classifyWorkflowCaseFromSteps(updatedSteps)) {
        alert('Step currently not supported by this workflow, please create a new workflow around this step.');
        return;
      }
      setWorkflowStoreSteps(updatedSteps);
      setGraphDirty(true);
      // Persist new step to Supabase
      if (workflowId) {
        autoSaveGeneratedWorkflow({ steps: updatedSteps, perform_uploads: false, preserveStepData: true });
      }
    }
  };

  const handleMoveStepUp = (stepId: string) => {
    const idx = steps.findIndex(s => s.id === stepId);
    if (idx <= 0) return;
    const reordered = [...steps];
    const tmp = reordered[idx - 1];
    reordered[idx - 1] = reordered[idx];
    reordered[idx] = tmp;
    const movedStep = steps[idx];
    const isUploadStep = movedStep?.component_type === 'upload';
    const currentCase = classifyWorkflowCaseFromSteps(steps || []);
    if (!isUploadStep && currentCase && !classifyWorkflowCaseFromSteps(reordered)) {
      alert('Step currently not supported by this workflow, please create a new workflow around this step.');
      return;
    }
    setWorkflowStoreSteps(reordered);
    setGraphDirty(true);
    // Persist reorder to Supabase
    if (workflowId) {
      autoSaveGeneratedWorkflow({ steps: reordered, perform_uploads: false, preserveStepData: true });
    }
  };

  const handleMoveStepDown = (stepId: string) => {
    const idx = steps.findIndex(s => s.id === stepId);
    if (idx === -1 || idx >= steps.length - 1) return;
    const reordered = [...steps];
    const tmp = reordered[idx + 1];
    reordered[idx + 1] = reordered[idx];
    reordered[idx] = tmp;
    const movedStep = steps[idx];
    const isUploadStep = movedStep?.component_type === 'upload';
    const currentCase = classifyWorkflowCaseFromSteps(steps || []);
    if (!isUploadStep && currentCase && !classifyWorkflowCaseFromSteps(reordered)) {
      alert(
        'This change would make the workflow structure unsupported. For now you can only reorder steps if the workflow stays within a supported pattern.',
      );
      return;
    }
    setWorkflowStoreSteps(reordered);
    setGraphDirty(true);
    // Persist reorder to Supabase
    if (workflowId) {
      autoSaveGeneratedWorkflow({ steps: reordered, perform_uploads: false, preserveStepData: true });
    }
  };

  const handleReorderSteps = (reordered: Step[]) => {
    if (!Array.isArray(reordered) || reordered.length !== steps.length) return;
    const currentIds = new Set((steps || []).map(s => s.id));
    const reorderedIds = new Set((reordered || []).map(s => s.id));
    if (currentIds.size !== reorderedIds.size) return;
    for (const id of currentIds) {
      if (!reorderedIds.has(id)) return;
    }
    const nonUploadCurrent = (steps || []).filter(s => s.component_type !== 'upload');
    const nonUploadReordered = (reordered || []).filter(s => s.component_type !== 'upload');
    const sameCoreOrder =
      nonUploadCurrent.length === nonUploadReordered.length &&
      nonUploadCurrent.every((s, idx) => s.id === nonUploadReordered[idx].id);

    const currentCase = classifyWorkflowCaseFromSteps(steps || []);
    if (!sameCoreOrder && currentCase && !classifyWorkflowCaseFromSteps(reordered)) {
      alert('Step currently not supported by this workflow, please create a new workflow around this step.');
      return;
    }

    setWorkflowStoreSteps(reordered);
    setGraphDirty(true);
    if (workflowId) {
      autoSaveGeneratedWorkflow({ steps: reordered, perform_uploads: false, preserveStepData: true });
    }
  };

  const isAnalyzeVideoStep = (step?: Step | null): boolean => {
    try {
      if (!step || step.component_type !== 'button_action') return false;
      const req = Array.isArray((step as any)?.required_parameters) ? ((step as any).required_parameters as any[]) : [];
      const keys = new Set(req.map((p: any) => String(p?.key || '')).filter(Boolean));
      return keys.has('max_scenes') && (keys.has('brand_description') || keys.has('target_audience'));
    } catch {
      return false;
    }
  };

  const stepShowsInputMediaList = useCallback((step?: Step | null): boolean => {
    try {
      if (!step || step.component_type !== 'button_action' || step.requires_editor_input) return false;

      const title = String((step as any).title || '').toLowerCase();
      const desc = String((step as any).description || '').toLowerCase();
      const idLower = String((step as any).id || '').toLowerCase();
      const req = Array.isArray((step as any)?.required_parameters) ? ((step as any).required_parameters as any[]) : [];
      const paramKeys = new Set(req.map((p: any) => String(p?.key || '')).filter(Boolean));

      const containsUgcStyleToken =
        title.includes('ugc-style') ||
        desc.includes('ugc-style') ||
        idLower.includes('ugc-style');

      const looksLikeStyle = !containsUgcStyleToken && (
        title.includes('apply styles') ||
        title.includes('style') ||
        title.includes('stylize') ||
        title.includes('blend') ||
        title.includes('composite') ||
        desc.includes('style') ||
        desc.includes('stylize') ||
        desc.includes('blend') ||
        desc.includes('composite') ||
        idLower.includes('style') ||
        idLower.includes('stylize') ||
        idLower.includes('blend') ||
        idLower.includes('composite')
      );

      const isAutoCaptionStep =
        title.includes('auto caption') ||
        title.includes('auto-caption') ||
        title.includes('subtitles') ||
        title.includes('subtitle') ||
        desc.includes('auto caption') ||
        desc.includes('auto-caption') ||
        desc.includes('subtitles') ||
        desc.includes('subtitle');

      const isVideoLipsyncStep =
        title.includes('lip sync') ||
        title.includes('lipsync') ||
        desc.includes('lip sync') ||
        desc.includes('lipsync') ||
        idLower.includes('video_lipsync');

      const isCharacterReplacementStep =
        title.includes('character replacement') ||
        desc.includes('character replacement') ||
        idLower.includes('video_character_replace');

      const isAnalysisStep = paramKeys.has('max_scenes') && (paramKeys.has('brand_description') || paramKeys.has('target_audience'));

      return looksLikeStyle || isVideoLipsyncStep || isCharacterReplacementStep || isAutoCaptionStep || isAnalysisStep;
    } catch {
      return false;
    }
  }, []);

  const buildWorkflowSpecFromSteps = (stepsOverride?: Step[]): WorkflowSpecPayload | null => {
    const stateNow = useWorkflowStore.getState() as any;
    const stepsNow: Step[] = Array.isArray(stepsOverride)
      ? stepsOverride
      : Array.isArray(stateNow?.steps)
        ? (stateNow.steps as Step[])
        : (steps || []);
    const stepInputValuesNow: Record<string, any> = (stateNow?.stepInputValues as any) || (stepInputValues as any) || {};

    const sourceSteps = (stepsNow || []).filter(s => {
      const title = (s.title || '').toLowerCase();
      if (title.includes('execute workflow') || title === 'execute') return false;
      return true;
    });

    if (sourceSteps.length === 0) return null;

    const specSteps: WorkflowStepSpecPayload[] = [];

    const inferSpecKindForStep = (step: Step, index: number, allSteps: Step[]): WorkflowStepKind => {
      const title = (step.title || '').toLowerCase();
      const desc = (step.description || '').toLowerCase();
      const idLower = (step.id || '').toLowerCase();
      const hasUploadBefore = allSteps.slice(0, index).some((s) => s.component_type === 'upload');
      const isCharacterReplacement =
        title.includes('character replacement') ||
        idLower.includes('video_character_replace') ||
        desc.includes('character replacement');

      if (step.component_type === 'upload') return 'upload';
      if (step.component_type === 'download' || title.includes('download')) return 'download';
      if (step.component_type === 'chat_agent') return 'custom_tool';
      if (step.requires_editor_input) return 'custom_tool';
      if (isAnalyzeVideoStep(step)) return 'analyze_video';

      const paramKeys = Array.isArray(step.required_parameters)
        ? (step.required_parameters as any[]).map((p) => String((p as any)?.key || ''))
        : [];

      // Audio/TTS classification: detect TTS steps by presence of voice_id + text parameters
      if (
        step.component_type === 'button_action' &&
        paramKeys.includes('voice_id') &&
        paramKeys.includes('text')
      ) {
        return 'tts';
      }

      // Auto caption classification: video button actions whose title/description mention
      // captions or subtitles.
      if (step.component_type === 'button_action') {
        const looksLikeAutoCaption =
          title.includes('auto caption') ||
          title.includes('auto-caption') ||
          title.includes('subtitles') ||
          title.includes('subtitle') ||
          desc.includes('auto caption') ||
          desc.includes('auto-caption') ||
          desc.includes('subtitles') ||
          desc.includes('subtitle');
        if (looksLikeAutoCaption) {
          return 'auto_caption';
        }
      }

      if (step.component_type === 'button_action' && step.media_type === 'video') {
        const looksLikeVideoStyle =
          title.includes('style video') ||
          title.includes('stylize video') ||
          title.includes('video style') ||
          desc.includes('style video') ||
          desc.includes('stylize video') ||
          desc.includes('video style') ||
          idLower.includes('video_style');
        const looksLikeVideoGenerate =
          title.includes('generate video') ||
          title.includes('create video') ||
          title.includes('text to video') ||
          desc.includes('generate video') ||
          desc.includes('create video') ||
          desc.includes('text prompts') ||
          idLower.includes('video_generate');
        const looksLikeLipsync =
          title.includes('lip sync') ||
          title.includes('lipsync') ||
          idLower.includes('video_lipsync') ||
          desc.includes('lip sync') ||
          desc.includes('lipsync');
        if (looksLikeLipsync) {
          return 'video_lipsync';
        }
        if (isCharacterReplacement) {
          return 'video_style';
        }
        if (looksLikeVideoStyle) {
          return 'video_style';
        }
        if (looksLikeVideoGenerate) {
          return 'video_generate';
        }
        return hasUploadBefore ? 'video_style' : 'video_generate';
      }

      if (step.component_type === 'button_action') {
        const looksLikeStyle =
          title.includes('apply styles') ||
          title.includes('style') ||
          desc.includes('style') ||
          idLower.includes('style');

        const hasImagePromptSchema =
          paramKeys.includes('provider_id') &&
          paramKeys.includes('model_id') &&
          paramKeys.includes('prompt') &&
          step.media_type !== 'video';
        const looksLikeGenerate =
          title.includes('generate image') ||
          title.includes('generate images') ||
          title.includes('create image') ||
          title.includes('text to image') ||
          title.includes('generate') ||
          desc.includes('generate') ||
          desc.includes('create') ||
          idLower.includes('generate');

        if (looksLikeStyle) {
          return 'style';
        }

        if (looksLikeGenerate || (hasImagePromptSchema && idLower.includes('generate'))) {
          return 'generate';
        }

        if (
          title.includes('remove background') ||
          title.includes('remove object') ||
          title.includes('erase') ||
          desc.includes('remove unwanted')
        ) {
          // Retired: removal operations must be handled in the editor.
          return 'custom_tool';
        }
        if (title.includes('upscale') || desc.includes('upscale') || (desc.includes('enhance') && desc.includes('resolution'))) return 'upscale';
        if (title.includes('blend') || desc.includes('blend') || desc.includes('composite')) return 'blend';
        if (hasImagePromptSchema && !looksLikeStyle) {
          return 'generate';
        }

        return hasUploadBefore ? 'style' : 'generate';
      }

      return 'custom_tool';
    };

    sourceSteps.forEach((step, index) => {
      const kind = inferSpecKindForStep(step, index, sourceSteps);
      const prevSpec = specSteps.length > 0 ? specSteps[specSteps.length - 1] : null;
      const input_from = prevSpec && kind !== 'upload' && kind !== 'generate' ? [prevSpec.id] : [];

      if (kind === 'upload') {
        specSteps.push({
          id: step.id,
          kind: 'upload',
          title: step.title || getCanonicalStepTitle('upload'),
          description: step.description || getCanonicalStepDescription('upload'),
          input_from: [],
          ui: {
            component_type: 'upload',
            props: {
              max_files: typeof step.max_files === 'number' ? step.max_files : 8,
              allowed_file_types: Array.isArray(step.allowed_file_types) && step.allowed_file_types.length > 0
                ? step.allowed_file_types
                : ['image', 'video', 'audio'],
            },
          },
        });
        return;
      }

      if (kind === 'analyze_video') {
        specSteps.push({
          id: step.id,
          kind: 'analyze_video',
          title: step.title || getCanonicalStepTitle('analyze_video'),
          description: step.description || getCanonicalStepDescription('analyze_video'),
          input_from,
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Analyze reference',
            },
          },
        });
        return;
      }

      if (kind === 'generate') {
        specSteps.push({
          id: step.id,
          kind: 'generate',
          title: step.title || getCanonicalStepTitle('generate'),
          description: step.description || getCanonicalStepDescription('generate'),
          input_from: [],
          tool: {
            name: 'image.gen.text_to_image_batch',
            params: {
              provider_id: `\${step.${step.id}.provider_id}`,
              model_id: `\${step.${step.id}.model_id}`,
              prompt: `\${step.${step.id}.prompt}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Generate images',
            },
          },
        });
        return;
      }

      if (kind === 'style') {
        const inputsForStep = (stepInputValuesNow as any)[step.id] || {};
        const blendFlagKey = `blend_images_${step.id}`;
        const blendEnabledRaw = inputsForStep[blendFlagKey];
        const blendEnabled = blendEnabledRaw === 'true' || blendEnabledRaw === true;

        const toolName = blendEnabled
          ? 'image.gen.blend_images_batch'
          : 'image.gen.text_to_image_batch';

        const buttonLabel = blendEnabled ? 'Blend images' : 'Generate styles';

        specSteps.push({
          id: step.id,
          kind: 'style',
          title: step.title || getCanonicalStepTitle('style'),
          description: step.description || getCanonicalStepDescription('style'),
          input_from,
          tool: {
            name: toolName,
            params: {
              provider_id: `\${step.${step.id}.provider_id}`,
              model_id: `\${step.${step.id}.model_id}`,
              prompt: `\${step.${step.id}.prompt}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: buttonLabel,
            },
          },
        });
        return;
      }

      if (kind === 'video_generate') {
        const hasUploadBeforeForVideo = sourceSteps.slice(0, index).some((s) => s.component_type === 'upload');
        const videoToolName = hasUploadBeforeForVideo
          ? 'video.gen.image_to_video_batch'
          : 'video.gen.text_to_video_batch';
        specSteps.push({
          id: step.id,
          kind: 'video_generate',
          title: step.title || getCanonicalStepTitle('video_generate'),
          description: step.description || getCanonicalStepDescription('video_generate'),
          input_from: hasUploadBeforeForVideo ? input_from : [],
          tool: {
            name: videoToolName,
            params: {
              provider_id: `\${step.${step.id}.provider_id}`,
              model_id: `\${step.${step.id}.model_id}`,
              prompt: `\${step.${step.id}.prompt}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Generate video',
            },
          },
        });
        return;
      }

      if (kind === 'auto_caption') {
        specSteps.push({
          id: step.id,
          kind: 'auto_caption',
          title: step.title || getCanonicalStepTitle('auto_caption'),
          description: step.description || getCanonicalStepDescription('auto_caption'),
          input_from,
          tool: {
            name: 'video.gen.auto_caption_batch',
            params: {
              provider_id: `\${step.${step.id}.provider_id}`,
              model_id: `\${step.${step.id}.model_id}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Auto caption video',
            },
          },
        });
        return;
      }

      if (kind === 'video_lipsync') {
        specSteps.push({
          id: step.id,
          kind: 'video_lipsync',
          title: step.title || getCanonicalStepTitle('video_lipsync'),
          description: step.description || getCanonicalStepDescription('video_lipsync'),
          input_from,
          tool: {
            name: 'video.gen.video_lipsync_batch',
            params: {
              provider_id: `\${step.${step.id}.provider_id}`,
              model_id: `\${step.${step.id}.model_id}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Lip sync video',
            },
          },
        });
        return;
      }

      if (kind === 'video_style') {
        const title = (step.title || '').toLowerCase();
        const desc = (step.description || '').toLowerCase();
        const idLower = (step.id || '').toLowerCase();
        const isCharacterReplacement =
          title.includes('character replacement') ||
          idLower.includes('video_character_replace') ||
          desc.includes('character replacement');

        const isLipsyncStep =
          title.includes('lip sync') ||
          title.includes('lipsync') ||
          idLower.includes('video_lipsync') ||
          desc.includes('lip sync') ||
          desc.includes('lipsync');

        const toolName = isCharacterReplacement
          ? 'video.gen.video_to_video_kling_motion'
          : isLipsyncStep
            ? 'video.gen.video_lipsync_batch'
            : 'video.gen.image_to_video_batch';

        const defaultTitle = isCharacterReplacement
          ? getCanonicalStepTitle('video_character_replace')
          : isLipsyncStep
            ? getCanonicalStepTitle('video_lipsync')
            : getCanonicalStepTitle('video_style');

        const defaultDescription = isCharacterReplacement
          ? getCanonicalStepDescription('video_character_replace')
          : isLipsyncStep
            ? getCanonicalStepDescription('video_lipsync')
            : getCanonicalStepDescription('video_style');

        const buttonLabel = isCharacterReplacement
          ? 'Character replacement'
          : isLipsyncStep
            ? 'Lip sync video'
            : 'Generate video';

        specSteps.push({
          id: step.id,
          kind: 'video_style',
          title: step.title || defaultTitle,
          description: step.description || defaultDescription,
          input_from,
          tool: {
            name: toolName,
            params: {
              provider_id: `\${step.${step.id}.provider_id}`,
              model_id: `\${step.${step.id}.model_id}`,
              prompt: `\${step.${step.id}.prompt}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: buttonLabel,
            },
          },
        });
        return;
      }

      if (kind === 'blend') {
        specSteps.push({
          id: step.id,
          kind: 'blend',
          title: step.title || 'Blend / Composite Images',
          description: step.description || 'Blend or composite multiple images into a single result.',
          input_from,
          tool: {
            name: 'image.gen.blend_images_batch',
            params: {
              provider_id: `\${step.${step.id}.provider_id}`,
              model_id: `\${step.${step.id}.model_id}`,
              prompt: `\${step.${step.id}.prompt}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Blend images',
            },
          },
        });
        return;
      }

      if (kind === 'upscale') {
        specSteps.push({
          id: step.id,
          kind: 'upscale',
          title: step.title || getCanonicalStepTitle('upscale'),
          description: step.description || getCanonicalStepDescription('upscale'),
          input_from,
          tool: {
            name: 'image.gen.upscale_batch',
            params: {
              provider_id: `\${step.${step.id}.provider_id}`,
              model_id: `\${step.${step.id}.model_id}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Upscale images',
            },
          },
        });
        return;
      }

      if (kind === 'tts') {
        const storeState = useWorkflowStore.getState() as any;
        const inputsForStep = (storeState.stepInputValues || {})[step.id] || {};
        const isVoiceChange = ttsProviderCapabilities.supportsVoiceChange && inputsForStep['voice_change_mode'] === 'true';

        specSteps.push({
          id: step.id,
          kind: 'tts',
          title: step.title || getCanonicalStepTitle('tts'),
          description: step.description || getCanonicalStepDescription('tts'),
          input_from: [],
          tool: {
            name: isVoiceChange ? 'voice.gen.speech_to_speech' : 'voice.gen.text_to_speech',
            params: isVoiceChange
              ? {
                  voice_id: `\${step.${step.id}.voice_id}`,
                  model_id: `\${step.${step.id}.model_id}`,
                }
              : {
                  voice_id: `\${step.${step.id}.voice_id}`,
                  model_id: `\${step.${step.id}.model_id}`,
                  text: `\${step.${step.id}.text}`,
                  prompt: `\${step.${step.id}.prompt}`,
                },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: isVoiceChange ? 'Change voice' : 'Generate audio',
            },
          },
        });
        return;
      }

      if (kind === 'download') {
        specSteps.push({
          id: step.id,
          kind: 'download',
          title: step.title || getCanonicalStepTitle('download'),
          description: step.description || getCanonicalStepDescription('download'),
          input_from,
          ui: {
            component_type: 'download',
            props: {},
          },
        });
        return;
      }

      // Fallback/custom tool (e.g. editor or info-only steps)
      specSteps.push({
        id: step.id,
        kind: 'custom_tool',
        title: step.title || 'Custom step',
        description: step.description || '',
        input_from,
        ui: {
          component_type: step.component_type || 'button_action',
          props: {
            role: step.requires_editor_input ? 'editor' : step.component_type === 'chat_agent' ? 'chat_agent' : undefined,
          },
        },
      });
    });

    return {
      id: workflowId || 'manual_recompiled',
      name: workflowName || 'Manual Workflow',
      version: 1,
      steps: specSteps,
    };
  };

  const recompilePlanFromSteps = async (stepsOverride?: Step[]): Promise<any | null> => {
    const spec = buildWorkflowSpecFromSteps(stepsOverride);
    if (!spec) return null;

    try {
      console.log('[Workflow] Recompiling PlanV2 from current steps...', spec);
      const result = await compileWorkflowSpec(spec);
      const plan = result.plan || null;
      if (!plan) {
        throw new Error('Compiled plan is missing.');
      }
      setGraphSpec(plan);
      setGraphSpecStore(plan);
      setGraphDirty(false);
      if (result.warning) {
        console.warn('[Workflow] compile-spec warning:', result.warning);
      }
      return plan;
    } catch (e: any) {
      console.error('[Workflow] Failed to compile workflow spec from steps:', e);
      try {
        useWorkflowStore.getState().setError(e?.message || 'Failed to compile workflow plan from current steps.');
      } catch {}
      return null;
    }
  };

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
          allowed_file_types: base.allowed_file_types && base.allowed_file_types.length ? base.allowed_file_types : ['image', 'video', 'audio'],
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
    setGraphDirty(true);
  };

  const handleInputChange = (stepId: string, parameterKey: string, value: string) => {
    setStepInputValue(stepId, parameterKey, value);
  };

  const isChatAgentTargetStep = useCallback((step?: Step | null): boolean => {
    if (!step || step.component_type !== 'button_action' || step.requires_editor_input) return false;
    const kind = inferWorkflowDisplayStepKind(step);
    return kind === 'generate'
      || kind === 'style'
      || kind === 'video_generate'
      || kind === 'video_style'
      || kind === 'video_character_replace'
      || kind === 'video_lipsync'
      || kind === 'tts';
  }, []);

  const getChatAgentTargetSteps = useCallback((chatStepId: string): Step[] => {
    const startIndex = steps.findIndex((step) => step.id === chatStepId);
    if (startIndex === -1) return [];
    const result: Step[] = [];
    for (let index = startIndex + 1; index < steps.length; index += 1) {
      const candidate = steps[index];
      if (!candidate) continue;
      if (candidate.component_type === 'chat_agent') break;
      if (isChatAgentTargetStep(candidate)) {
        result.push(candidate);
      }
    }
    return result;
  }, [steps, isChatAgentTargetStep]);

  const persistChatAgentDraft = useCallback((nextSteps: Step[]) => {
    setWorkflowStoreSteps(nextSteps);
    persistWorkflowStepState(nextSteps);
  }, [persistWorkflowStepState, setWorkflowStoreSteps]);

  const handleChatAgentSubmit = useCallback(async (stepId: string, message: string) => {
    const chatStep = steps.find((step) => step.id === stepId);
    if (!chatStep) return;

    const targets = getChatAgentTargetSteps(stepId);
    if (targets.length === 0) {
      setChatAgentErrorByStep((prev) => ({ ...prev, [stepId]: 'Add supported generate, style, video, or TTS steps below this chat step before drafting changes.' }));
      return;
    }

    const createdAt = new Date().toISOString();
    const existingMessages = Array.isArray(chatStep.chat_messages) ? chatStep.chat_messages : [];
    const nextMessages: ChatAgentMessage[] = [
      ...existingMessages,
      { role: 'user', content: message.trim(), created_at: createdAt },
    ];

    const pendingSteps = steps.map((step) => {
      if (step.id !== stepId) return step;
      return {
        ...step,
        chat_messages: nextMessages,
        chat_agent_draft: null,
      } as Step;
    });

    setChatAgentLoadingByStep((prev) => ({ ...prev, [stepId]: true }));
    setChatAgentErrorByStep((prev) => ({ ...prev, [stepId]: null }));
    setWorkflowStoreSteps(pendingSteps);

    try {
      const response = await requestChatAgentRewrite({
        original_task: initialRequest || currentRequest || '',
        rewrite_request: message.trim(),
        current_steps: steps as any[],
        target_step_ids: targets.map((step) => step.id),
        chat_history: nextMessages.map((item) => ({ role: item.role, content: item.content })),
      });

      const assistantMessage = response.assistant_message || `I prepared a draft rewrite for ${response.changes?.length || 0} downstream steps.`;
      const draftSteps = Array.isArray(response.updated_steps) ? (response.updated_steps as Step[]) : [];
      const changes = Array.isArray(response.changes) ? (response.changes as ChatAgentStepChange[]) : [];
      const completedMessages: ChatAgentMessage[] = [
        ...nextMessages,
        { role: 'assistant', content: assistantMessage, created_at: new Date().toISOString() },
      ];

      const nextSteps = pendingSteps.map((step) => {
        if (step.id !== stepId) return step;
        return {
          ...step,
          chat_messages: completedMessages,
          chat_agent_draft: {
            rewrite_request: message.trim(),
            target_step_ids: targets.map((target) => target.id),
            updated_steps: draftSteps,
            changes,
            assistant_message: assistantMessage,
            created_at: createdAt,
          },
        } as Step;
      });

      persistChatAgentDraft(nextSteps);
    } catch (error: any) {
      setChatAgentErrorByStep((prev) => ({ ...prev, [stepId]: error?.message || 'Failed to draft downstream changes.' }));
      setWorkflowStoreSteps(pendingSteps);
    } finally {
      setChatAgentLoadingByStep((prev) => ({ ...prev, [stepId]: false }));
    }
  }, [steps, getChatAgentTargetSteps, initialRequest, currentRequest, persistChatAgentDraft, setWorkflowStoreSteps]);

  const handleChatAgentDiscard = useCallback((stepId: string) => {
    const nextSteps = steps.map((step) => {
      if (step.id !== stepId) return step;
      return {
        ...step,
        chat_agent_draft: null,
      } as Step;
    });
    setChatAgentErrorByStep((prev) => ({ ...prev, [stepId]: null }));
    persistChatAgentDraft(nextSteps);
  }, [steps, persistChatAgentDraft]);

  const handleChatAgentApply = useCallback(async (stepId: string) => {
    const chatStep = steps.find((step) => step.id === stepId);
    const draft = chatStep?.chat_agent_draft;
    if (!chatStep || !draft || !Array.isArray(draft.updated_steps) || draft.updated_steps.length === 0) {
      setChatAgentErrorByStep((prev) => ({ ...prev, [stepId]: 'There is no pending draft to apply.' }));
      return;
    }

    const updatedById = new Map<string, Step>();
    draft.updated_steps.forEach((step) => {
      if (step?.id) updatedById.set(step.id, step as Step);
    });

    const previousSteps = steps;
    const previousInputValues = { ...(useWorkflowStore.getState().stepInputValues || {}) } as Record<string, Record<string, any>>;
    const previousGraph = graphSpec;
    const previousDirty = graphDirty;

    const nextSteps = steps.map((step) => {
      if (step.id === stepId) {
        return {
          ...step,
          chat_agent_draft: null,
        } as Step;
      }
      const updated = updatedById.get(step.id);
      if (!updated) return step;
      return {
        ...step,
        ...updated,
        media: step.media,
        selections: step.selections,
        preloaded_editor_selections: step.preloaded_editor_selections,
      } as Step;
    });

    const nextInputValues: Record<string, Record<string, any>> = { ...previousInputValues };
    updatedById.forEach((updatedStep, updatedStepId) => {
      const currentValues = { ...(nextInputValues[updatedStepId] || {}) };
      if (Array.isArray(updatedStep.required_parameters)) {
        updatedStep.required_parameters.forEach((param: any) => {
          const key = String(param?.key || '');
          if (!key) return;
          currentValues[key] = param?.default_value ?? '';
        });
      }
      if (updatedStep.advanced_defaults && typeof updatedStep.advanced_defaults === 'object') {
        Object.entries(updatedStep.advanced_defaults).forEach(([key, value]) => {
          currentValues[key] = value;
        });
      }
      nextInputValues[updatedStepId] = currentValues;
    });

    setChatAgentLoadingByStep((prev) => ({ ...prev, [stepId]: true }));
    setChatAgentErrorByStep((prev) => ({ ...prev, [stepId]: null }));
    setWorkflowStoreSteps(nextSteps);
    useWorkflowStore.setState({ stepInputValues: nextInputValues, hasUnsavedChanges: true } as any);
    setGraphDirty(true);

    const nextPlan = await recompilePlanFromSteps(nextSteps);
    if (!nextPlan) {
      setWorkflowStoreSteps(previousSteps);
      useWorkflowStore.setState({ stepInputValues: previousInputValues, hasUnsavedChanges: true } as any);
      setGraphSpec(previousGraph);
      setGraphSpecStore(previousGraph);
      setGraphDirty(previousDirty);
      setChatAgentLoadingByStep((prev) => ({ ...prev, [stepId]: false }));
      setChatAgentErrorByStep((prev) => ({ ...prev, [stepId]: 'Failed to compile the workflow after applying the draft. Your previous steps were restored.' }));
      return;
    }

    persistWorkflowStepState(nextSteps, nextPlan);
    setChatAgentLoadingByStep((prev) => ({ ...prev, [stepId]: false }));
  }, [steps, graphSpec, graphDirty, persistWorkflowStepState, setGraphSpecStore, setWorkflowStoreSteps, recompilePlanFromSteps, setGraphDirty]);

  const getAnalysisTargetSteps = (analysisStepId: string): { imageStep?: Step; videoStep?: Step } => {
    const stepIndex = steps.findIndex((s) => s.id === analysisStepId);
    const remainingSteps = stepIndex >= 0 ? steps.slice(stepIndex + 1) : steps;

    let imageStep: Step | undefined;
    let videoStep: Step | undefined;

    for (const candidate of remainingSteps) {
      if (!candidate || candidate.component_type !== 'button_action' || candidate.requires_editor_input) break;
      if (isAnalyzeVideoStep(candidate)) break;
      const req = Array.isArray((candidate as any)?.required_parameters) ? ((candidate as any).required_parameters as any[]) : [];
      const keys = new Set(req.map((p: any) => String(p?.key || '')).filter(Boolean));
      if (!keys.has('prompt')) break;
      const mediaType = String((candidate as any)?.media_type || '').toLowerCase();
      if (mediaType === 'video') {
        if (!videoStep) videoStep = candidate;
      } else {
        if (!imageStep) imageStep = candidate;
      }
    }

    return { imageStep, videoStep };
  };

  const runAnalyzeVideoStep = async (stepId: string): Promise<boolean> => {
    const excludedIds = excludedInputMediaByStep[stepId] || new Set<string>();
    const inputMedia = getInputMediaForStep(stepId);
    const candidateMedia = inputMedia.filter((media) => !excludedIds.has(media.id));
    const fallbackMedia = candidateMedia.length > 0 ? candidateMedia : inputMedia;

    if (!fallbackMedia || fallbackMedia.length === 0) {
      console.warn('[VideoCloning] No upstream reference media found for analysis');
      try { alert('Please upload or select reference media above this step before running analysis.'); } catch {}
      setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
      setNodeStatusForStep(stepId, 'error');
      return false;
    }

    const videoMedia = fallbackMedia.filter((media: any) => {
      const type = String(media?.type || '').toLowerCase();
      const path = String(media?.serverFilePath || media?.url || '').toLowerCase();
      return type === 'video' || type.startsWith('video/') || path.endsWith('.mp4') || path.endsWith('.mov') || path.endsWith('.webm') || path.endsWith('.m4v');
    });
    const imageMedia = fallbackMedia.filter((media: any) => {
      const type = String(media?.type || '').toLowerCase();
      const path = String(media?.serverFilePath || media?.url || media?.name || '').toLowerCase();
      const isVideo = type === 'video' || type.startsWith('video/') || path.endsWith('.mp4') || path.endsWith('.mov') || path.endsWith('.webm') || path.endsWith('.m4v');
      const isAudio = type === 'audio' || type.startsWith('audio/') || path.endsWith('.mp3') || path.endsWith('.wav') || path.endsWith('.m4a') || path.endsWith('.ogg');
      return !isVideo && !isAudio;
    });

    if (videoMedia.length > 0 && imageMedia.length > 0) {
      console.warn('[VideoCloning] Mixed image/video inputs are not supported for a single analysis step');
      try { alert('Analyze Reference Media can process either images or videos, not both in one step. Add another analysis step after this one and the downstream image/video steps.'); } catch {}
      setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
      setNodeStatusForStep(stepId, 'error');
      return false;
    }

    if (videoMedia.length > 1) {
      console.warn('[VideoCloning] Multiple videos selected for analysis');
      try { alert('Analyze Reference Media currently supports one video at a time. Please keep a single video in this analysis step.'); } catch {}
      setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
      setNodeStatusForStep(stepId, 'error');
      return false;
    }

    const toAnalyzeReferenceUri = (media: any): string => {
      const storageRef = media?.storage_ref || media?.metadata?.storage_ref;
      if (storageRef && typeof storageRef === 'object') {
        const bucket = String((storageRef as any).bucket || '').trim();
        const key = String((storageRef as any).key || '').trim().replace(/^\/+/, '');
        if (bucket && key) return `/storage/v1/object/sign/${bucket}/${key}`;
      }
      return String(media?.serverFilePath || media?.url || '').trim();
    };

    const videoUri: string | undefined = videoMedia[0] ? toAnalyzeReferenceUri(videoMedia[0]) || undefined : undefined;
    const imageUris: string[] = imageMedia
      .map((media: any) => toAnalyzeReferenceUri(media))
      .filter(Boolean);

    if (!videoUri && imageUris.length === 0) {
      console.warn('[VideoCloning] Could not determine usable reference media paths');
      try { alert('Could not determine valid reference media paths. Try re-uploading the selected media.'); } catch {}
      setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
      setNodeStatusForStep(stepId, 'error');
      return false;
    }

    const isVideoAnalysis = Boolean(videoUri);

    const storeState: any = useWorkflowStore.getState();
    const inputsForStep: Record<string, any> =
      (storeState.stepInputValues && storeState.stepInputValues[stepId]) || {};
    const brandDescription: string = inputsForStep['brand_description'] || '';
    const targetAudience: string = inputsForStep['target_audience'] || '';
    const maxScenesRaw: any = inputsForStep['max_scenes'];
    let maxScenes = 10;
    if (typeof maxScenesRaw === 'string' && maxScenesRaw.trim()) {
      const parsed = parseInt(maxScenesRaw.trim(), 10);
      if (!Number.isNaN(parsed) && parsed > 0) maxScenes = parsed;
    } else if (typeof maxScenesRaw === 'number' && maxScenesRaw > 0) {
      maxScenes = maxScenesRaw;
    }

    setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'running' }));
    setNodeStatusForStep(stepId, 'running');

    try {
      const response = await fetch('/api/video-clone/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(videoUri ? { video_uri: videoUri } : {}),
          ...(imageUris.length > 0 ? { image_uris: imageUris } : {}),
          brand_description: brandDescription,
          target_audience: targetAudience,
          max_scenes: maxScenes,
          workflow_id: workflowId,
          step_id: stepId,
        })
      });

      const data = await response.json();
      if (!response.ok || !data.success) {
        let errorMsg = data.message || data.error || data.detail || 'Analysis failed';
        if (typeof errorMsg === 'object') {
          try { errorMsg = JSON.stringify(errorMsg); } catch {}
        }
        throw new Error(String(errorMsg));
      }

      // Extract analysis prompts from the response
      const analysis = (data && data.analysis) || {};
      const scenes: any[] = Array.isArray(analysis.scenes) ? analysis.scenes : [];
      const globalStyle: any = (analysis && typeof analysis === 'object' && analysis.global_style) || {};

      const imagePrompts: string[] = [];
      const videoPrompts: string[] = [];

      for (const scene of scenes) {
        if (!scene || typeof scene !== 'object') continue;
        const num = typeof scene.scene_number === 'number' ? scene.scene_number : undefined;
        const label = typeof scene.label === 'string' ? scene.label : '';
        const imagePrompt = typeof scene.image_prompt === 'string' ? scene.image_prompt : '';
        const videoPrompt = typeof scene.video_prompt === 'string' ? scene.video_prompt : '';
        const prefix = num != null ? `Scene ${num}${label ? ` - ${label}` : ''}` : label || 'Scene';
        if (imagePrompt) {
          imagePrompts.push(`${prefix}: ${imagePrompt}`);
        }
        if (videoPrompt) {
          videoPrompts.push(`${prefix}: ${videoPrompt}`);
        }
      }

      if (imagePrompts.length > 0 || videoPrompts.length > 0) {
        setAnalysisPromptsMap(prev => ({
          ...prev,
          [stepId]: { imagePrompts, videoPrompts },
        }));
      }

      const aspectFromAnalysis =
        typeof globalStyle?.aspect_ratio === 'string' && globalStyle.aspect_ratio.trim()
          ? globalStyle.aspect_ratio.trim()
          : isVideoAnalysis ? '9:16' : '';
      const { imageStep, videoStep } = getAnalysisTargetSteps(stepId);
      const imagePromptText = imagePrompts.join('\n');
      const videoPromptText = (videoPrompts.length > 0 ? videoPrompts : imagePrompts).join('\n');

      if (imageStep) {
        if (imagePromptText) {
          handleInputChange(imageStep.id, 'prompt', imagePromptText);
        }
        if (aspectFromAnalysis) {
          handleInputChange(imageStep.id, 'aspect_ratio', aspectFromAnalysis);
        }
      }

      if (isVideoAnalysis && videoStep) {
        if (videoPromptText) {
          handleInputChange(videoStep.id, 'prompt', videoPromptText);
        }
        if (aspectFromAnalysis) {
          handleInputChange(videoStep.id, 'aspect_ratio', aspectFromAnalysis);
        }
      }

      setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'success' }));
      setNodeStatusForStep(stepId, 'success');
      setCompletedSteps(prev => new Set(prev).add(stepId));
      return true;
    } catch (err: any) {
      console.error('[VideoCloning] Analysis error:', err);
      setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
      setNodeStatusForStep(stepId, 'error');
      try {
        const msg = err instanceof Error ? err.message : String(err);
        alert(`Analysis failed: ${msg}`);
      } catch {}
      return false;
    }
  };

  // Define FileUploadResponse interface (assuming structure from workflowService.ts)
  // File upload logic now handled by useFileUpload hook
  // Task polling logic now handled by useTaskPolling hook

  const handleFileDelete = (stepId: string, fileId: string) => {
    if (!String(fileId || '').trim()) {
      console.warn('[handleFileDelete] Skipping delete for empty media identifier');
      return;
    }

    try {
      if (typeof window !== 'undefined') {
        (window as any).__midflowSuppressMediaErrorUntil = Date.now() + 12000;
        (window as any).__midflowMediaErrorHandled = false;
      }
    } catch {}

    // Clear any selections/masks for this media
    try {
      const selectionStore = useSelectionStore.getState();
      selectionStore.clearSelectionsForMedia(fileId);
    } catch (e) {
      console.warn('[handleFileDelete] Failed to clear selections for media:', e);
    }

    // Remove from store (this now also removes from step.media across all steps)
    removeUploadedMediaFile(stepId, fileId);

    const storeState = useWorkflowStore.getState() as any;
    const updatedSteps = storeState.steps as Step[];
    const hasPersistedData = storeState.hasPersistedData === true;

    if (workflowId && hasPersistedData) {
      // Persist deletion to Supabase. The local state is already updated by
      // removeUploadedMediaFile above; we only need the backend to persist
      // the removal so future reloads don't bring the deleted media back.
      // IMPORTANT: Do NOT replace local steps with backend response - the backend
      // may return stale/expired signed URLs which would break all other images.
      (async () => {
        try {
          const result = await clearWorkflowMedia(workflowId, fileId);
          // Only confirm persistence succeeded - do NOT replace steps as local state is correct
          if ((result as any)?.success) {
            useWorkflowStore.setState({ hasPersistedData: true } as any);
          }
          // Graph spec and timeline can be safely updated as they don't contain signed URLs
          if ((result as any)?.graph_spec) {
            setGraphSpec((result as any).graph_spec);
            mergeGraphSpec((result as any).graph_spec);
          }
          const returnedTimeline = (result as any)?.timeline;
          if (returnedTimeline && typeof returnedTimeline === 'object') {
            setTimelineState(returnedTimeline);
          }
        } catch (e) {
          console.error('[handleFileDelete] Failed to clear media in Supabase:', e);
        }
      })();
    } else if (workflowId) {
      // For workflows that have not yet persisted media/masks, autosave the
      // template-only steps so future reloads reflect the deletion.
      autoSaveGeneratedWorkflow({ steps: updatedSteps });
    }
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

    // Update download step to reflect current selection state across all steps
    const downloadStepIdx = nextSteps.findIndex((s: Step) => s.component_type === 'download');
    if (downloadStepIdx !== -1) {
      // Collect ALL selected media from ALL steps (not just the one being toggled)
      const allSelectedAfters: any[] = [];
      nextSteps.forEach((st: any, idx: number) => {
        if (idx === downloadStepIdx) return; // Skip the download step itself
        const stepMedia = Array.isArray(st?.media) ? st.media : [];
        const selectedInStep = stepMedia.filter((m: any) => !!m?.selected && !!(m?.before_url || m?.url));
        allSelectedAfters.push(...selectedInStep);
      });
      
      // Dedupe by URL
      const seen = new Set<string>();
      const combined = allSelectedAfters.filter((m: any) => {
        const key = String(m?.url || m?.id || '');
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      
      console.log(`[handleMediaToggleSelection] Updating download step: ${combined.length} selected items`);
      
      // Explicitly replace download step media (don't merge)
      nextSteps[downloadStepIdx] = {
        ...nextSteps[downloadStepIdx],
        media: combined,
      } as Step;
    }

    if (step.component_type === 'upload') {
      try {
        const mappedUploads: UploadedMediaFile[] = updated.map((m: any) => ({
          id: m.id || m.name,
          file: new File([], m.name || (m.id || 'Upload'), { type: inferMimeTypeFromMedia(m) }),
          url: m.url,
          name: m.name || (m.id || 'Upload'),
          type: inferMimeTypeFromMedia(m),
          serverFilePath: m.serverFilePath || m.url,
          before_url: m.before_url,
          gen_group: (m as any)?.gen_group,
          selected: (m as any)?.selected,
          metadata: (m as any)?.metadata,
        } as UploadedMediaFile));
        addUploadedMediaFiles(step.id, mappedUploads);
      } catch {}
    }
    
    setWorkflowStoreSteps(nextSteps);
  };

  const getSelectedUploadMediaIds = useCallback((uploadStepId: string): string[] => {
    const uploadStep = steps.find(s => s.id === uploadStepId);
    if (!uploadStep || uploadStep.component_type !== 'upload') return [];

    const uploadMedia = Array.isArray((uploadStep as any).media) ? ((uploadStep as any).media as any[]) : [];
    return uploadMedia
      .filter((m: any) => m && m.selected === true)
      .map((m: any) => String(m.id || m.media_id || ''))
      .filter((id: string) => !!id);
  }, [steps]);

  // Compute input media for a step from previous steps
  // This determines what media a processing step will receive as input
  const getInputMediaForStep = useCallback((stepId: string): UploadedMediaFile[] => {
    const stepIdx = steps.findIndex(s => s.id === stepId);
    if (stepIdx <= 0) return [];
    
    const currentStep = steps[stepIdx];
    // Only compute for processing steps (button_action) that are not editors
    if (currentStep.component_type !== 'button_action' || currentStep.requires_editor_input) {
      return [];
    }
    const titleLower = typeof (currentStep as any).title === 'string'
      ? (currentStep as any).title.toLowerCase()
      : '';
    const descLower = typeof (currentStep as any).description === 'string'
      ? (currentStep as any).description.toLowerCase()
      : '';
    const _idLower = (currentStep?.id || '').toLowerCase();
    const preferredSourceStepId = String((currentStep as any)?.media_source_step_id || '').trim();
    const req = Array.isArray((currentStep as any)?.required_parameters) ? ((currentStep as any).required_parameters as any[]) : [];
    const paramKeys = new Set(req.map((p: any) => String(p?.key || '')).filter(Boolean));
    const isAnalysisStep = paramKeys.has('max_scenes') && (paramKeys.has('brand_description') || paramKeys.has('target_audience'));
    const isAudioStep = (currentStep as any)?.media_type === 'audio';
    const aggregateAllUpstreamSelectedMedia = stepShowsInputMediaList(currentStep);
    const isAutoCaptionStep = currentStep && currentStep.component_type === 'button_action'
      && (
        titleLower.includes('auto caption') ||
        titleLower.includes('auto-caption') ||
        titleLower.includes('subtitles') ||
        titleLower.includes('subtitle') ||
        descLower.includes('auto caption') ||
        descLower.includes('auto-caption') ||
        descLower.includes('subtitles') ||
        descLower.includes('subtitle')
      );
    
    let result: UploadedMediaFile[] = [];
    const seenIds = new Set<string>();

    const directInputs = Object.values(stepUploadedMediaFiles[stepId] || {});
    if (directInputs.length > 0 && !aggregateAllUpstreamSelectedMedia) {
      for (const mediaFile of directInputs) {
        if (!seenIds.has(mediaFile.id)) {
          seenIds.add(mediaFile.id);
          result.push(mediaFile);
        }
      }
    }
    
    // Walk backwards to find input sources
    if (result.length === 0 || aggregateAllUpstreamSelectedMedia) {
      for (let i = stepIdx - 1; i >= 0; i--) {
        const prevStep = steps[i] as any;

        if (!isAnalysisStep && preferredSourceStepId && prevStep.id !== preferredSourceStepId) {
          continue;
        }
      
        if (prevStep.component_type === 'upload') {
          // Uploaded media only flows downstream when explicitly selected in the upload step.
          const selectedUploadIds = new Set(getSelectedUploadMediaIds(prevStep.id));
          const uploadedMedia = stepUploadedMediaFiles[prevStep.id] || {};
          for (const mediaFile of Object.values(uploadedMedia)) {
            if (!selectedUploadIds.has(String(mediaFile.id))) continue;
            if (!seenIds.has(mediaFile.id)) {
              seenIds.add(mediaFile.id);
              result.push(mediaFile);
            }
          }
          if (!aggregateAllUpstreamSelectedMedia) {
            break; // Stop at first upload step for non-aggregating consumers.
          }
          continue;
        } else if (prevStep.component_type === 'button_action' && Array.isArray(prevStep.media) && prevStep.media.length > 0) {
          // Output media from a previous processing step - only include SELECTED media.
          // This matches the behavior of downloads steps which only show selected
          // outputs, and keeps auto-caption aligned with the user's explicit
          // selections in upstream steps.
          const selectedMedia: any[] = prevStep.media.filter((m: any) => m && m.selected === true);

          for (const m of selectedMedia) {
            const id = m.id || m.name;
            if (id && !seenIds.has(id) && (m.url || m.serverFilePath)) {
              seenIds.add(id);
              result.push({
                id,
                file: new File([], m.name || 'output.png', { type: inferMimeTypeFromMedia(m) }),
                url: m.url || '',
                name: m.name || 'output.png',
                type: inferMimeTypeFromMedia(m),
                serverFilePath: m.serverFilePath || m.url || '',
                before_url: m.before_url,
                selected: m.selected,
                metadata: m.metadata,
              });
            }
          }
          // Continue looking for more sources if this step used selections from prior media
        } else if (prevStep.requires_editor_input && Array.isArray(prevStep.selections) && prevStep.selections.length > 0) {
          // Editor step with selections - find the media those selections reference
          const mediaIds = new Set(prevStep.selections.map((s: any) => s.mediaId).filter(Boolean));
          for (const mid of mediaIds) {
            // Find this media in stepUploadedMediaFiles
            for (const [_sid, mediaMap] of Object.entries(stepUploadedMediaFiles)) {
              const mf = (mediaMap as Record<string, UploadedMediaFile>)[mid as string];
              if (mf && !seenIds.has(mf.id)) {
                seenIds.add(mf.id);
                result.push(mf);
              }
            }
          }
        }
      }
    }

    if (directInputs.length > 0 && aggregateAllUpstreamSelectedMedia && result.length === 0) {
      for (const mediaFile of directInputs) {
        if (!seenIds.has(mediaFile.id)) {
          seenIds.add(mediaFile.id);
          result.push(mediaFile);
        }
      }
    }
    
    // For audio/TTS steps, only surface video/audio media as valid input media
    // and hide images from the Input Media panel. This keeps the UI aligned
    // with the fact that TTS operates on audio/video context, not images.
    if (isAudioStep && Array.isArray(result) && result.length > 0) {
      result = result.filter(m => {
        const tRaw = (m as any)?.type ?? '';
        const t = String(tRaw || '').toLowerCase();
        if (!t) return false;
        if (t === 'audio' || t.startsWith('audio/')) return true;
        if (t === 'video' || t.startsWith('video/')) return true;
        return false;
      });
    }

    // For auto-caption steps, only surface video media as valid input media
    // so the user can choose which video(s) to caption without seeing images.
    if (isAutoCaptionStep && Array.isArray(result) && result.length > 0) {
      result = result.filter(m => {
        const tRaw = (m as any)?.type ?? '';
        const t = String(tRaw || '').toLowerCase();
        if (t === 'video' || t.startsWith('video/')) return true;

        const path = String((m as any)?.serverFilePath || (m as any)?.url || (m as any)?.name || '').toLowerCase();
        if (!path) return false;
        return path.endsWith('.mp4') || path.endsWith('.webm') || path.endsWith('.mov');
      });
    }

    const order = inputMediaOrderByStep[stepId];
    if (order && order.length > 0) {
      result.sort((a, b) => {
        const ia = order.indexOf(a.id);
        const ib = order.indexOf(b.id);
        if (ia === -1 && ib === -1) return 0;
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      });
    }

    return result;
  }, [steps, stepUploadedMediaFiles, inputMediaOrderByStep, getSelectedUploadMediaIds, stepShowsInputMediaList]);

  // Toggle exclusion of input media for a step
  const handleToggleInputMediaExclusion = useCallback((stepId: string, mediaId: string) => {
    setExcludedInputMediaByStep(prev => {
      const currentSet = prev[stepId] || new Set<string>();
      const newSet = new Set(currentSet);
      if (newSet.has(mediaId)) {
        newSet.delete(mediaId);
      } else {
        newSet.add(mediaId);
      }
      return { ...prev, [stepId]: newSet };
    });
  }, []);

  const handleReorderInputMedia = useCallback((stepId: string, newOrderIds: string[]) => {
    setInputMediaOrderByStep(prev => ({
      ...prev,
      [stepId]: Array.isArray(newOrderIds) ? [...newOrderIds] : [],
    }));
  }, []);

  const handleTogglePromptLineExclusion = useCallback((stepId: string, promptIndex: number) => {
    setExcludedPromptLineIndexesByStep(prev => {
      const currentSet = prev[stepId] || new Set<number>();
      const newSet = new Set(currentSet);
      if (newSet.has(promptIndex)) {
        newSet.delete(promptIndex);
      } else {
        newSet.add(promptIndex);
      }
      return { ...prev, [stepId]: newSet };
    });
  }, []);

  const handleActionClick = async (stepId: string, step: Step, options?: { regenTargetMediaId?: string }) => {
    // Special handling for Video Cloning Analysis Step
    // This step is unique as it calls a specialized endpoint rather than the generic PlanV2 executor
    const isVideoCloningAnalysisStep = isAnalyzeVideoStep(step);
    const stepKind = inferWorkflowDisplayStepKind(step);
    const isUpscaleStep = stepKind === 'upscale';
    const isAutoCaptionStep = stepKind === 'auto_caption';

    if (isVideoCloningAnalysisStep) {
      await runAnalyzeVideoStep(stepId);
      return;
    }

    if (isUpscaleStep || isAutoCaptionStep) {
      const inputMediaForThisStep = getInputMediaForStep(stepId);
      const excludedSet = excludedInputMediaByStep[stepId];
      const includedInputMedia = (inputMediaForThisStep || []).filter((m: any) => !excludedSet || !excludedSet.has(m.id));
      if (includedInputMedia.length === 0) {
        const errorMessage = isAutoCaptionStep
          ? 'Select at least one input video from a previous step before running auto-caption.'
          : 'Select at least one input image from a previous step before running upscale.';
        setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
        setStepExecutionErrors(prev => ({ ...prev, [stepId]: errorMessage }));
        setNodeStatusForStep(stepId, 'error');
        return;
      }
    }

    // For all other action steps, optimistically mark the step as running so
    // the UI can show a loading state immediately while we prepare the
    // payload and dispatch execution to the backend.
    setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'running' }));
    setStepExecutionErrors(prev => ({ ...prev, [stepId]: null }));
    setNodeStatusForStep(stepId, 'running');

    try {
		  // Always base recompile decision on the latest store state, not just
		  // the closure values, so that immediate toggles (e.g. voice_change_mode)
		  // and setGraphDirty(true) on the same click are respected.
		  const wfState = useWorkflowStore.getState() as any;
		  const currentWorkflowId = wfState.workflowId || workflowId;
		  const isEmptyGraph = (v: any): boolean => {
			  if (!v) return true;
			  if (typeof v === 'string') {
				  const s = v.trim();
				  return !s || s === '{}' || s === 'null' || s === 'undefined';
			  }
			  if (typeof v !== 'object') return true;
			  try {
				  return Object.keys(v).length === 0;
			  } catch {
				  return true;
			  }
		  };
		  let planToUse = wfState.graphSpec || graphSpec;
		  if (isEmptyGraph(planToUse)) {
			  planToUse = null;
		  }
		  const isGraphDirty = wfState.graphDirty ?? graphDirty;

		  if (!currentWorkflowId) {
			  throw new Error('Workflow is still loading. Please retry in a moment.');
		  }

		  if (!planToUse || isGraphDirty) {
			  const compiled = await recompilePlanFromSteps();
			  if (!compiled) {
				  setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
				  setNodeStatusForStep(stepId, 'error');
				  return;
			  }
			  planToUse = compiled;
		  }
		
		// ** PlanV2 Execution Path **
		// If graphSpec exists, use the unified PlanV2 executor for all action buttons
		if (planToUse && currentWorkflowId) {
      try {
        console.log(`[handleActionClick] Using PlanV2 execution for step ${stepId}`);
        
        // Helper functions
        const toServerWebPath = (p?: string): string => {
          if (!p) return '';
          try {
            // Handle static:// scheme -> /static/...
            if (p.startsWith('static://')) {
              return `/static/${p.slice('static://'.length)}`;
            }
            if (p.startsWith('http://') || p.startsWith('https://')) {
              return p;
            }
            if (typeof window !== 'undefined' && p.startsWith(window.location.origin)) {
              const rel = p.replace(window.location.origin, '');
              return decodeURI(rel);
            }
          } catch {}
          try {
            return decodeURI(p);
          } catch {
            return p;
          }
        };
        
        const toStaticUri = (p?: string): string => {
          const sp = toServerWebPath(p);
          if (!sp) return '';
          if (sp.startsWith('/static/')) return `static://${sp.slice('/static/'.length)}`;
          if (sp.startsWith('static/')) return `static://${sp.slice('static/'.length)}`;
          return sp;
        };
        
        // Build dataset assets from uploaded media
        const findMediaById = (mediaId: string) => {
          // First check stepUploadedMediaFiles (uploaded media)
          for (const mediaMap of Object.values(stepUploadedMediaFiles)) {
            if (mediaMap && mediaMap[mediaId]) return mediaMap[mediaId];
          }
          // Also check step.media arrays (generated media from AI steps)
          for (const st of steps) {
            const stepMedia = Array.isArray((st as any).media) ? (st as any).media : [];
            const found = stepMedia.find((m: any) => m && (m.id === mediaId || m.media_id === mediaId));
            if (found) return found;
          }
          return undefined;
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
                const mids = getSelectedUploadMediaIds(prev.id);
                if (mids.length > 0) return new Set(mids);
              }
            }
          }
          return new Set<string>();
        };
        
        // Helper to detect whether this button_action step corresponds to a
        // sequential text-to-image tool in the active PlanV2 graph. We inspect
        // the graphSpec for a Tool node whose metadata.ui_step_id matches this
        // step id and whose tool name is image.gen.text_to_image_sequential (or
        // normalized variant).
        const _isSequentialT2iStep = (() => {
          try {
            const g = (planToUse as any)?.graph;
            if (!g || !Array.isArray(g.nodes)) return false;
            for (const n of g.nodes as any[]) {
              if (!n || typeof n !== 'object') continue;
              const uiStepId = String((n.metadata?.ui_step_id ?? '') as string);
              if (!uiStepId || uiStepId !== stepId) continue;
              const toolNameRaw = (n as any).tool;
              if (!toolNameRaw) continue;
              const tStr = String(toolNameRaw);
              const lower = tStr.toLowerCase();
              if (lower.endsWith('image.gen.text_to_image_sequential') || lower === 'image.gen.text_to_image_sequential') {
                return true;
              }
              const norm = lower.split('.').pop();
              if (norm === 'text_to_image_sequential') return true;
            }
          } catch {
            // best-effort only
          }
          return false;
        })();

        // Helper to detect whether this step's PlanV2 nodes are actually fed by
        // the shared Scatter node. Only those steps truly require dataset.assets
        // (and therefore input-media selection) to run. Pure text-to-image
        // generate steps have no scatter->tool edges for their ui_step_id.
        const usesScatterForStep = (() => {
          try {
            const g = (planToUse as any)?.graph;
            if (!g || !Array.isArray(g.edges)) return false;
            let nodeIdsForStep = (stepNodeMap && stepNodeMap[stepId]) || [];
            if (!Array.isArray(nodeIdsForStep) || nodeIdsForStep.length === 0) {
              const graphNodes = Array.isArray(g.nodes) ? g.nodes : [];
              nodeIdsForStep = graphNodes
                .filter((n: any) => String(n?.metadata?.ui_step_id || '') === stepId)
                .map((n: any) => String(n?.id || ''))
                .filter(Boolean);
            }
            if (!Array.isArray(nodeIdsForStep) || nodeIdsForStep.length === 0) return false;
            const nodeSet = new Set(nodeIdsForStep.map(id => String(id)));
            for (const e of g.edges as any[]) {
              if (!e || typeof e !== 'object') continue;
              const fromId = String((e as any).from ?? '');
              const toId = String((e as any).to ?? '');
              if (!fromId || !toId) continue;
              if (fromId === 'scatter' && nodeSet.has(toId)) {
                return true;
              }
            }
          } catch {
            // best-effort only
          }
          return false;
        })();

        // Helper to detect whether this step uses the Kling video-to-video
        // motion-control tool. We use this to enforce a strict input-media
        // requirement (exactly one image and one video) before executing.
        const isKlingVideoToVideoStep = (() => {
          try {
            const g = (planToUse as any)?.graph;
            if (!g || !Array.isArray(g.nodes)) return false;
            for (const n of g.nodes as any[]) {
              if (!n || typeof n !== 'object') continue;
              const uiStepId = String((n.metadata?.ui_step_id ?? '') as string);
              if (!uiStepId || uiStepId !== stepId) continue;
              const toolNameRaw = (n as any).tool;
              if (!toolNameRaw) continue;
              const tStr = String(toolNameRaw);
              const lower = tStr.toLowerCase();
              if (lower === 'video.gen.video_to_video_kling_motion' || lower.endsWith('video.gen.video_to_video_kling_motion')) {
                return true;
              }
              const norm = lower.split('.').pop();
              if (norm === 'video_to_video_kling_motion') return true;
            }
          } catch {
            // best-effort only
          }
          return false;
        })();

        const isLipsyncVideoStep = (() => {
          try {
            const g = (planToUse as any)?.graph;
            if (!g || !Array.isArray(g.nodes)) return false;
            for (const n of g.nodes as any[]) {
              if (!n || typeof n !== 'object') continue;
              const uiStepId = String((n.metadata?.ui_step_id ?? '') as string);
              if (!uiStepId || uiStepId !== stepId) continue;
              const toolNameRaw = (n as any).tool;
              if (!toolNameRaw) continue;
              const lower = String(toolNameRaw).toLowerCase();
              if (lower === 'video.gen.video_lipsync_batch' || lower.endsWith('video.gen.video_lipsync_batch')) {
                return true;
              }
              const norm = lower.split('.').pop();
              if (norm === 'video_lipsync_batch') return true;
            }
          } catch {
            // best-effort only
          }
          return false;
        })();

        // Build datasetAssets with strict priority:
        // 1) Selected media from the immediately previous step (if any)
        // 2) Otherwise, fall back to input images (uploaded media for this step or nearest upload step above)
        const idxForStep = steps.findIndex(s => s.id === stepId);
        const beforeByMediaIdServerPath: Record<string, string> = {};
        let datasetAssets: { media_id: string; image_uri: string; media_type?: 'image' | 'video' | 'audio'; audio_duration_seconds?: number }[] = [];
        const isVideoStep = (step as any)?.media_type === 'video';
        const isAudioStep = (step as any)?.media_type === 'audio';

        // Detect when the per-step Blend images toggle is enabled for this step.
        const blendFlagKey = `blend_images_${stepId}`;
        const storeInputsForStep = (useWorkflowStore.getState().stepInputValues || {}) as any;
        const inputsForStep = storeInputsForStep[stepId] || {};
        const blendEnabledRaw = inputsForStep[blendFlagKey];
        const blendEnabled = blendEnabledRaw === 'true' || blendEnabledRaw === true;
        const isBlendModeStep = step && step.component_type === 'button_action' && blendEnabled;

        const isVoiceChange = ttsProviderCapabilities.supportsVoiceChange && inputsForStep['voice_change_mode'] === 'true';

        const titleLower = step && typeof (step as any).title === 'string'
          ? (step as any).title.toLowerCase()
          : '';
        const idLower = (step?.id || '').toLowerCase();
        const classifyMediaType = (media: any): 'image' | 'video' | 'audio' | null => {
          try {
            const tRaw = (media as any)?.type ?? '';
            const t = String(tRaw || '').toLowerCase();
            if (t === 'image' || t.startsWith('image/')) return 'image';
            if (t === 'video' || t.startsWith('video/')) return 'video';
            if (t === 'audio' || t.startsWith('audio/')) return 'audio';

            const path = String((media as any)?.serverFilePath || (media as any)?.url || (media as any)?.name || '').toLowerCase();
            if (!path) return null;
            if (path.endsWith('.png') || path.endsWith('.jpg') || path.endsWith('.jpeg') || path.endsWith('.webp')) return 'image';
            if (path.endsWith('.mp4') || path.endsWith('.webm') || path.endsWith('.mov') || path.endsWith('.mkv') || path.endsWith('.avi') || path.endsWith('.m4v')) return 'video';
            if (path.endsWith('.mp3') || path.endsWith('.wav') || path.endsWith('.m4a') || path.endsWith('.aac') || path.endsWith('.flac') || path.endsWith('.ogg')) return 'audio';
          } catch {
            return null;
          }
          return null;
        };

        const getMediaDurationSeconds = async (media: any): Promise<number | null> => {
          try {
            const explicit = Number((media as any)?.metadata?.duration);
            if (Number.isFinite(explicit) && explicit > 0) {
              return explicit;
            }

            const mediaType = classifyMediaType(media);
            if (mediaType !== 'audio') {
              return null;
            }

            const src = String((media as any)?.url || '').trim();
            if (!src) {
              return null;
            }

            const duration = await new Promise<number | null>((resolve) => {
              try {
                const audio = document.createElement('audio');
                let settled = false;
                const finish = (value: number | null) => {
                  if (settled) return;
                  settled = true;
                  try {
                    audio.pause();
                    audio.removeAttribute('src');
                    audio.load();
                  } catch {}
                  resolve(value);
                };

                audio.preload = 'metadata';
                audio.onloadedmetadata = () => {
                  const dur = Number(audio.duration);
                  finish(Number.isFinite(dur) && dur > 0 ? dur : null);
                };
                audio.onerror = () => finish(null);
                audio.src = src;
              } catch {
                resolve(null);
              }
            });

            return duration;
          } catch {
            return null;
          }
        };
        
        // Detect composite/blend steps - these need ALL selected input media, not just
        // outputs from the previous step. They aggregate multiple images into one call.
        const isCompositeStep = (
          step && step.component_type === 'button_action'
          && (
            titleLower.includes('composite')
            || titleLower.includes('blend')
            || idLower.includes('blend')
          )
        ) || isBlendModeStep || isVoiceChange;

        // Special validation for Kling character-replacement steps: require
        // exactly one image and one video selected in the Input Media list.
        if (isKlingVideoToVideoStep) {
          try {
            const inputMediaForThisStep = getInputMediaForStep(stepId);
            const excludedSet = excludedInputMediaByStep[stepId];
            const included = (inputMediaForThisStep || []).filter(m => !excludedSet || !excludedSet.has(m.id));

            let imageCount = 0;
            let videoCount = 0;
            for (const m of included as any[]) {
              if (!m) continue;
              const tRaw = (m as any).type ?? '';
              const t = String(tRaw || '').toLowerCase();
              if (!t) continue;
              if (t === 'image' || t.startsWith('image/')) {
                imageCount++;
              } else if (t === 'video' || t.startsWith('video/')) {
                videoCount++;
              }
            }

            if (imageCount !== 1 || videoCount !== 1) {
              console.warn(
                `[handleActionClick] Kling video-to-video step ${stepId}: expected exactly one image and one video, got images=${imageCount}, videos=${videoCount}`,
              );
              try {
                alert('Select exactly one image and one video for this step before running.');
              } catch {}
              setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
              setNodeStatusForStep(stepId, 'error');
              return;
            }
          } catch (e) {
            console.warn('[handleActionClick] Failed to validate input media for Kling video-to-video step:', e);
          }
        }

        if (isLipsyncVideoStep) {
          try {
            const inputMediaForThisStep = getInputMediaForStep(stepId);
            const excludedSet = excludedInputMediaByStep[stepId];
            const included = (inputMediaForThisStep || []).filter(m => !excludedSet || !excludedSet.has(m.id));

            const modelParam = Array.isArray(step.required_parameters)
              ? (step.required_parameters as any[]).find((p: any) => String((p?.key ?? '') as string) === 'model_id')
              : null;
            const selectedLipsyncModelId = String(inputsForStep['model_id'] || modelParam?.default_value || '').trim().toLowerCase();
            const expectsImageAudio = selectedLipsyncModelId === 'veed/fabric-1.0';

            const imageItems = included.filter((m: any) => classifyMediaType(m) === 'image');
            const videoItems = included.filter((m: any) => classifyMediaType(m) === 'video');
            const audioItems = included.filter((m: any) => classifyMediaType(m) === 'audio');

            if (expectsImageAudio) {
              if (included.length !== 2 || imageItems.length !== 1 || audioItems.length !== 1) {
                console.warn(
                  `[handleActionClick] Lipsync step ${stepId}: model=${selectedLipsyncModelId} expected exactly one image and one audio, got total=${included.length}, images=${imageItems.length}, audio=${audioItems.length}`,
                );
                try {
                  alert('Select exactly two input media items for lip sync: one image and one audio file.');
                } catch {}
                setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
                setNodeStatusForStep(stepId, 'error');
                return;
              }
            } else if (included.length !== 2 || videoItems.length !== 1 || audioItems.length !== 1) {
              console.warn(
                `[handleActionClick] Lipsync step ${stepId}: model=${selectedLipsyncModelId || 'unknown'} expected exactly one video and one audio, got total=${included.length}, videos=${videoItems.length}, audio=${audioItems.length}`,
              );
              try {
                alert('Select exactly two input media items for lip sync: one video and one audio file.');
              } catch {}
              setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
              setNodeStatusForStep(stepId, 'error');
              return;
            }
          } catch (e) {
            console.warn('[handleActionClick] Failed to validate input media for lipsync step:', e);
          }
        }

        // Find nearest predecessor step that has media (skipping purely editor/instruction steps).
        // For video steps, we intentionally skip this heuristic and instead rely on the
        // graph-driven input media mapping below so that video_style uses storyboard
        // images from the generate step rather than whatever the immediate previous
        // step produced (e.g., TTS audio).
        let prevMedia: any[] = [];
        let prevStepId: string | undefined;
        if (idxForStep > 0) {
          for (let i = idxForStep - 1; i >= 0; i--) {
             const s = steps[i] as any;
             if (Array.isArray(s.media) && s.media.length > 0) {
               prevMedia = s.media;
               prevStepId = s.id;
               break;
             }
          }
        }

        if (!isVideoStep && prevMedia.length > 0 && prevStepId) {
          const selectedPrev = prevMedia.filter((m: any) => !!(m?.selected));
          if (selectedPrev.length > 0) {
            const assetsFromPrevSelected = selectedPrev.map((m: any, j: number) => {
              const srcUrl = m?.serverFilePath || m?.url || m?.before_url || m?.original_url;
              const image_uri = toStaticUri(srcUrl);
              if (!image_uri) return null;
              const mid = String(m?.id || m?.media_id || datasetAssets[j]?.media_id || `output_${j}`);
              const serverPath = toServerWebPath(srcUrl);
              if (serverPath) beforeByMediaIdServerPath[mid] = serverPath;
              return { media_id: mid, image_uri };
            }).filter(Boolean) as { media_id: string; image_uri: string }[];
            if (assetsFromPrevSelected.length > 0) {
              datasetAssets = assetsFromPrevSelected;
              console.log(`[handleActionClick] Using ${assetsFromPrevSelected.length} selected media from step ${prevStepId} as dataset assets`);
            }
          }
          
          if (datasetAssets.length === 0) {
            const assetsFromPrevAll = prevMedia.map((m: any, j: number) => {
              const srcUrl = m?.serverFilePath || m?.url || m?.before_url || m?.original_url;
              const image_uri = toStaticUri(srcUrl);
              if (!image_uri) return null;
              const mid = String(m?.id || m?.media_id || datasetAssets[j]?.media_id || `output_${j}`);
              const serverPath = toServerWebPath(srcUrl);
              if (serverPath) beforeByMediaIdServerPath[mid] = serverPath;
              return { media_id: mid, image_uri };
            }).filter(Boolean) as { media_id: string; image_uri: string }[];
            if (assetsFromPrevAll.length > 0) {
              datasetAssets = assetsFromPrevAll;
              console.log(`[handleActionClick] No selections detected; using ${assetsFromPrevAll.length} outputs from step ${prevStepId} as dataset assets`);
            }
          }
        }

        // Fallback to input images if no selected media found above
        if (datasetAssets.length === 0) {
          const allowedMediaIds = getAllowedMediaIdsForStep(stepId);
          datasetAssets = Array.from(allowedMediaIds).map(mid => {
            const m = findMediaById(mid);
            if (!m) return null;
            const image_uri = toStaticUri(m.serverFilePath || m.url);
            if (!image_uri) return null;
            // Preserve original upload as before image
            const serverPath = toServerWebPath(m.serverFilePath || m.url);
            if (serverPath) beforeByMediaIdServerPath[mid] = serverPath;
            return { media_id: mid, image_uri };
          }).filter((a): a is { media_id: string; image_uri: string } => !!a);
        }

        // For composite/blend steps and video steps, rebuild datasetAssets from ALL
        // selected input media in the UI. Unlike remove steps, these steps want ALL
        // the images (cutouts + backgrounds) to participate in a single API call.
        if (isCompositeStep || isVideoStep) {
          try {
            const inputMediaForThisStep = getInputMediaForStep(stepId);
            const excludedSet = excludedInputMediaByStep[stepId];
            const included = (inputMediaForThisStep || []).filter(m => !excludedSet || !excludedSet.has(m.id));

            const assetsFromUi = (await Promise.all(included.map(async (m: any) => {
              const image_uri = toStaticUri(m.serverFilePath || m.url);
              if (!image_uri) return null;
              const mid = String(m.id || m.media_id);
              const serverPath = toServerWebPath(m.serverFilePath || m.url);
              const mediaType = classifyMediaType(m);
              const audioDurationSeconds = mediaType === 'audio' ? await getMediaDurationSeconds(m) : null;
              if (serverPath) beforeByMediaIdServerPath[mid] = serverPath;
              return {
                media_id: mid,
                image_uri,
                media_type: mediaType || undefined,
                ...(audioDurationSeconds && audioDurationSeconds > 0 ? { audio_duration_seconds: audioDurationSeconds } : {}),
              };
            }))).filter(Boolean) as { media_id: string; image_uri: string; media_type?: 'image' | 'video' | 'audio'; audio_duration_seconds?: number }[];

            const effectiveAssetsFromUi = (
              isCompositeStep && !isVideoStep && !isAudioStep
                ? assetsFromUi.filter(asset => !asset.media_type || asset.media_type === 'image')
                : assetsFromUi
            );

            if (isVideoStep) {
              const prevCount = datasetAssets.length;
              datasetAssets = effectiveAssetsFromUi;
              console.log(
                `[handleActionClick] Video step ${stepId}: rebuilding dataset assets from currently included UI input media: ${effectiveAssetsFromUi.length} (was ${prevCount})`
              );
            } else if (effectiveAssetsFromUi.length > 0) {
              const prevCount = datasetAssets.length;
              datasetAssets = effectiveAssetsFromUi;
              console.log(
                `[handleActionClick] Composite step ${stepId}: building dataset assets from ALL UI input media: ${effectiveAssetsFromUi.length} (was ${prevCount})`
              );
            }
          } catch (e) {
            console.warn('[handleActionClick] Failed to build dataset assets from UI input media for composite/video step:', e);
          }
        }

        // Apply per-step input media exclusions from the UI for non-remove,
        // non-composite, non-video steps that actually depend on dataset.assets
        // via the Scatter node. Pure generate steps (no scatter->tool edges)
        // should not be blocked when all input media are deselected.
        if (!isCompositeStep && !isVideoStep && usesScatterForStep) {
          try {
            const excludedSet = excludedInputMediaByStep[stepId];
            const inputMediaForThisStep = getInputMediaForStep(stepId);
            if (inputMediaForThisStep && inputMediaForThisStep.length > 0 && excludedSet && excludedSet.size > 0) {
              const allowedIds = new Set(
                inputMediaForThisStep
                  .filter(m => !excludedSet.has(m.id))
                  .map(m => m.id)
              );

              if (allowedIds.size === 0) {
                console.warn(`[handleActionClick] All input media excluded for step ${stepId}. Aborting action.`);
                try { alert('Please select at least one input image for this step.'); } catch {}
                setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
                setNodeStatusForStep(stepId, 'error');
                return;
              }

              const beforeCount = datasetAssets.length;
              datasetAssets = datasetAssets.filter(asset => allowedIds.has(asset.media_id));
              console.log(
                `[handleActionClick] Applied input media exclusions for step ${stepId}: ${beforeCount} -> ${datasetAssets.length} dataset assets`
              );
            }
          } catch (e) {
            console.warn('[handleActionClick] Failed to apply input media exclusions:', e);
          }
        }

        // Finally, sort datasetAssets to match the UI input-media order when possible.
        try {
          const uiInputMedia = getInputMediaForStep(stepId);
          const orderIndex: Record<string, number> = {};
          (uiInputMedia || []).forEach((m, idx) => {
            if (m && m.id) {
              orderIndex[m.id] = idx;
            }
          });
          if (Object.keys(orderIndex).length > 0) {
            datasetAssets.sort((a, b) => {
              const ia = orderIndex[a.media_id];
              const ib = orderIndex[b.media_id];
              if (ia === undefined && ib === undefined) return 0;
              if (ia === undefined) return 1;
              if (ib === undefined) return -1;
              return ia - ib;
            });
          }
        } catch (e) {
          console.warn('[handleActionClick] Failed to sort dataset assets by UI input-media order:', e);
        }

        console.log(`[handleActionClick] Built ${datasetAssets.length} dataset assets`);

        // If this action was triggered via Regenerate on a specific output
        // image, and this is an image-based generation/stylization step
        // (non-video, non-audio, non-remove), override datasetAssets to use
        // the clicked generated image itself as the input asset. This enables
        // iterative refinement based on an existing output instead of always
        // reusing the original/before image, even for composite/blend steps
        // where the normal execution path would aggregate multiple input
        // images.
        //
        // IMPORTANT: For pure sequential text-to-image steps (where the PlanV2
        // graph uses image.gen.text_to_image_sequential for this ui_step_id),
        // we intentionally *skip* this override so that Regenerate re-executes
        // the same sequential chain semantics (init_from_prev / init_from_index)
        // using the current prompts, rather than treating the clicked output as
        // a new standalone init image.
        const regenTargetMediaId = options?.regenTargetMediaId;
        if (
          regenTargetMediaId &&
          !isVideoStep &&
          !isAudioStep
        ) {
          try {
            const thisStepMedia: any[] = Array.isArray((step as any)?.media)
              ? ((step as any).media as any[])
              : [];
            const target = thisStepMedia.find(
              (m: any) => m && String(m.id) === String(regenTargetMediaId),
            );
            if (target) {
              const srcUrl: string =
                target.url ||
                target.serverFilePath ||
                target.uri ||
                target.before_url ||
                target.original_url ||
                '';
              const image_uri = toStaticUri(srcUrl);
              if (image_uri) {
                const mid = String(target.id || target.media_id || regenTargetMediaId);
                const serverPath = toServerWebPath(srcUrl);
                if (serverPath) {
                  beforeByMediaIdServerPath[mid] = serverPath;
                }

                // Build a dataset asset for this regenerate action. For
                // sequential text-to-image steps, we also forward the original
                // t2i_prompt_index/t2i_item_index from the media metadata so
                // the backend can re-run only that specific prompt line.
                const asset: any = { media_id: mid, image_uri };
                try {
                  const tMeta: any = (target as any)?.metadata || {};
                  if (tMeta && typeof tMeta === 'object') {
                    if (tMeta.t2i_prompt_index !== undefined && tMeta.t2i_prompt_index !== null) {
                      asset.t2i_prompt_index = tMeta.t2i_prompt_index;
                    } else if (tMeta.t2i_item_index !== undefined && tMeta.t2i_item_index !== null) {
                      asset.t2i_prompt_index = tMeta.t2i_item_index;
                    } else if (typeof tMeta.source_media_id === 'string') {
                      const m = String(tMeta.source_media_id).match(/_(\d+)$/);
                      if (m && m[1] != null) {
                        const cand = Number(m[1]);
                        if (Number.isFinite(cand) && cand >= 0) {
                          asset.t2i_prompt_index = cand;
                        }
                      }
                    }
                  }
                } catch {
                  // best-effort only; regen will still work, just without
                  // precise prompt-line targeting
                }

                try {
                  if (asset.t2i_prompt_index === undefined || asset.t2i_prompt_index === null) {
                    const idStr = String(target.id || '');
                    const m2 = idStr.match(/_(\d+)$/);
                    if (m2 && m2[1] != null) {
                      const cand2 = Number(m2[1]);
                      if (Number.isFinite(cand2) && cand2 >= 0) {
                        asset.t2i_prompt_index = cand2;
                      }
                    }
                  }
                } catch {}

                asset.regen = true;

                // For regenerate, we intentionally treat this as an
                // image-to-image style operation: the clicked image
                // becomes the sole dataset asset/input image. This
                // ensures downstream tools see an init image instead
                // of running as pure text-to-image or as a multi-image
                // blend.
                datasetAssets = [asset];
                console.log(
                  `[handleActionClick] Regenerate: overriding dataset assets for step ${stepId} to use generated media ${mid}`,
                );
              }
            }
          } catch (e) {
            console.warn(
              '[handleActionClick] Failed to override dataset assets for regenerate:',
              e,
            );
          }
        }

        // Build mapping from original media ids to style output media ids (via metadata.source_media_id)
        const styleChildrenBySource: Record<string, string[]> = {};
        for (const s of steps as any[]) {
          const mediaArr: any[] = Array.isArray((s as any)?.media) ? ((s as any).media as any[]) : [];
          for (const m of mediaArr) {
            const srcId = m?.metadata?.source_media_id;
            const mId = m?.id;
            if (!srcId || !mId) continue;
            if (!styleChildrenBySource[srcId]) styleChildrenBySource[srcId] = [];
            if (!styleChildrenBySource[srcId].includes(mId)) styleChildrenBySource[srcId].push(mId);
          }
        }
        
        // Build verified masks from selections in previous steps (keyed by the mediaId
        // used in the editor, typically the original upload's media id).
        // Shape mirrors /api/workflow/execute: values are either static:// URIs
        // or objects { mask_data, binary_mask_path?: string } so the backend can
        // reconstruct missing mask PNGs from RLE data.
        const currentIdx = steps.findIndex(s => s.id === stepId);
        const verifiedMasksByMedia: Record<string, Array<string | { mask_data: any; binary_mask_path?: string }>> = {};
        for (let i = 0; i < currentIdx; i++) {
          const s = steps[i];
          const sels: any[] = Array.isArray(s?.selections) ? (s.selections as any[]) : [];
          for (const sel of sels) {
            const midRaw = sel?.mediaId || sel?.media_id;
            const mid = typeof midRaw === 'number' ? String(midRaw) : String(midRaw || '');
            const pRaw = sel?.selection_data?.binary_mask_path || sel?.binary_mask_path || sel?.mask_path;
            const md = sel?.mask_data || sel?.selection_data?.mask_data;
            if (!mid || (!pRaw && !md)) continue;
            if (!verifiedMasksByMedia[mid]) verifiedMasksByMedia[mid] = [];
            const pStatic = pRaw ? toStaticUri(pRaw) : '';
            if (md && typeof md === 'object') {
              const entry: { mask_data: any; binary_mask_path?: string } = { mask_data: md };
              if (pStatic) entry.binary_mask_path = pStatic;
              verifiedMasksByMedia[mid].push(entry);
            } else if (pStatic) {
              if (!verifiedMasksByMedia[mid].includes(pStatic)) verifiedMasksByMedia[mid].push(pStatic);
            }
          }
        }

        // Also merge in any selections currently held in the global selection store.
        // This is critical for flows where the editor is working on a mediaId that
        // has not yet been persisted into step.selections (e.g., stylized outputs).
        //
        // IMPORTANT: When a mediaId already has masks coming from persisted
        // step.selections above, we treat those as the source of truth and do NOT
        // add a second copy from the selection store for the same media. This
        // prevents duplicate masks (and therefore duplicate cutout outputs) for a
        // single logical selection.
        try {
          const selState: any = useSelectionStore.getState?.() || {};
          const byMedia: Record<string, any[]> = selState.selectionsByMediaId || {};
          for (const [midKey, sels] of Object.entries(byMedia)) {
            const arr: any[] = Array.isArray(sels) ? (sels as any[]) : [];
            const mid = String(midKey || '');
            // If this mediaId already has masks from step.selections, skip merging
            // from the store to avoid duplicate masks for the same image.
            if (mid && Array.isArray(verifiedMasksByMedia[mid]) && verifiedMasksByMedia[mid].length > 0) {
              continue;
            }
            for (const sel of arr) {
              const pRaw = sel?.selection_data?.binary_mask_path || sel?.binary_mask_path || sel?.mask_path;
              const md = sel?.mask_data || sel?.selection_data?.mask_data;
              if (!mid || (!pRaw && !md)) continue;
              if (!verifiedMasksByMedia[mid]) verifiedMasksByMedia[mid] = [];
              const pStatic = pRaw ? toStaticUri(pRaw) : '';
              if (md && typeof md === 'object') {
                const entry: { mask_data: any; binary_mask_path?: string } = { mask_data: md };
                if (pStatic) entry.binary_mask_path = pStatic;
                verifiedMasksByMedia[mid].push(entry);
              } else if (pStatic) {
                if (!verifiedMasksByMedia[mid].includes(pStatic)) verifiedMasksByMedia[mid].push(pStatic);
              }
            }
          }
        } catch (e) {
          console.warn('[handleActionClick] Failed to merge selections from selection store into verifiedMasksByMedia:', e);
        }

        try {
          for (const [srcId, children] of Object.entries(styleChildrenBySource)) {
            const existing = verifiedMasksByMedia[srcId];
            const hasExisting = Array.isArray(existing) && existing.length > 0;
            if (hasExisting) continue;
            const childList: string[] = Array.isArray(children) ? (children as string[]) : [];
            for (const childId of childList) {
              const childMasks = verifiedMasksByMedia[childId];
              if (Array.isArray(childMasks) && childMasks.length > 0) {
                verifiedMasksByMedia[srcId] = childMasks.slice();
                break;
              }
            }
          }
        } catch (e) {
          console.warn('[handleActionClick] Failed to propagate masks from derived media to source:', e);
        }

        // Align masks to the dataset asset media_ids being sent to the backend.
        // For stylization flows, datasetAssets contain style output IDs, but the
        // masks are keyed by the original upload IDs. For each dataset asset,
        // look up its original source id (if any) and attach masks under the
        // asset's own media_id so execute_plan_v2_dag sees them in
        // run_ctx.verified_masks_by_media keyed by dataset_assets[].media_id.
        const expandedMasksByMedia: Record<string, Array<string | { mask_data: any; binary_mask_path?: string }>> = {};
        for (const asset of datasetAssets) {
          const assetId = asset?.media_id;
          if (!assetId) continue;

          // Find the original id for this asset via styleChildrenBySource mapping
          let origId: string = assetId;
          for (const [srcId, children] of Object.entries(styleChildrenBySource)) {
            if ((children || []).includes(assetId)) {
              origId = srcId;
              break;
            }
          }

          const masksForAsset = (verifiedMasksByMedia[origId] || verifiedMasksByMedia[assetId] || []);
          if (Array.isArray(masksForAsset) && masksForAsset.length > 0) {
            expandedMasksByMedia[assetId] = masksForAsset;
          }
        }

        console.log(`[handleActionClick] Expanded masks for ${Object.keys(expandedMasksByMedia).length} dataset assets`);

        // Build step-scoped input values for this action, merging defaults from
        // required_parameters. In addition to the current step, we also supply
        // inputs for *all* steps so that any ${step.<id>.<key>} placeholders in
        // the PlanV2 graph (e.g. ${step.step_2_style.provider_id}) can be
        // resolved when executing downstream steps.

        // 1) Start with the current step's inputs (including any unsaved edits
        // from the UI) and apply its defaults.
        const currentStepInputs: Record<string, any> = { ...(stepInputValues[stepId] || {}) };
        const reqParams = Array.isArray(step.required_parameters) ? step.required_parameters : [];
        for (const p of reqParams as any[]) {
          const key = String((p?.key ?? '') as string);
          const defVal = p?.default_value;
          if (key && currentStepInputs[key] == null && defVal != null) {
            currentStepInputs[key] = String(defVal);
          }
        }
        if (isLipsyncVideoStep && currentStepInputs['provider_id'] == null) {
          currentStepInputs['provider_id'] = 'replicate';
        }
        // Normalize prompt keys for the active step
        if (currentStepInputs['prompts'] == null && typeof currentStepInputs['prompt'] === 'string') {
          currentStepInputs['prompts'] = currentStepInputs['prompt'];
        }
        if (currentStepInputs['prompt'] == null && typeof currentStepInputs['prompts'] === 'string') {
          currentStepInputs['prompt'] = currentStepInputs['prompts'];
        }

        // 2) Build a full stepInputsToSend map covering every step in the
        // workflow. For each step, merge any existing UI inputs from
        // stepInputValues with its required_parameters.defaults. This ensures
        // that templates like ${step.step_2_style.provider_id} always have a
        // concrete value, even when executing a later step such as
        // later steps.
        const _applyPromptLineFilter = (sid: string, baseInputs: Record<string, any>): Record<string, any> => {
          try {
            const excluded = excludedPromptLineIndexesByStep[sid];
            if (!excluded || excluded.size === 0) return baseInputs;

            const rawPrompt = typeof baseInputs['prompt'] === 'string' ? String(baseInputs['prompt']) : '';
            if (!rawPrompt || !rawPrompt.includes('\n')) return baseInputs;

            const lines = getPromptLineEntries(rawPrompt);

            if (lines.length <= 1) return baseInputs;

            const filtered = lines.filter((line) => !excluded.has(line.rawIndex));
            const nextPrompt = filtered.map((line) => line.rawValue).join('\n');

            // Apply to both keys if present/used.
            const next = { ...baseInputs };
            next['prompt'] = nextPrompt;
            if (typeof next['prompts'] === 'string') next['prompts'] = nextPrompt;
            return next;
          } catch {
            return baseInputs;
          }
        };

        const stepInputsToSend: Record<string, Record<string, any>> = {};
        for (const s of steps as any[]) {
          if (!s || !s.id) continue;
          const sid = String(s.id);
          let baseInputs: Record<string, any> = { ...(stepInputValues[sid] || {}) };
          const sReqParams = Array.isArray(s.required_parameters) ? (s.required_parameters as any[]) : [];
          for (const p of sReqParams) {
            const key = String((p?.key ?? '') as string);
            const defVal = p?.default_value;
            if (key && baseInputs[key] == null && defVal != null) {
              baseInputs[key] = String(defVal);
            }
          }
          baseInputs = _applyPromptLineFilter(sid, baseInputs);
          stepInputsToSend[sid] = baseInputs;
        }

        // 3) Finally, overwrite the current step's entry with the
        // currentStepInputs we just normalized, so any live edits win over
        // stored/default values.
        stepInputsToSend[stepId] = _applyPromptLineFilter(stepId, currentStepInputs);

        try {
          const inputMediaForThisStep = getInputMediaForStep(stepId);
          const excludedSet = excludedInputMediaByStep[stepId];
          const includedInputMedia = (inputMediaForThisStep || []).filter((m: any) => !excludedSet || !excludedSet.has(m.id));
          const currentStepInputsToSend = { ...(stepInputsToSend[stepId] || {}) };

          const firstUriForType = (wantedType: 'image' | 'video' | 'audio'): string | null => {
            for (const media of includedInputMedia) {
              if (classifyMediaType(media) !== wantedType) continue;
              const uri = toStaticUri((media as any)?.serverFilePath || (media as any)?.url || '');
              if (uri) return uri;
            }
            return null;
          };

          const selectedImageUri = firstUriForType('image');
          const selectedVideoUri = firstUriForType('video');
          const selectedAudioUri = firstUriForType('audio');

          if (isKlingVideoToVideoStep) {
            if (selectedImageUri && currentStepInputsToSend['image_uri'] == null) {
              currentStepInputsToSend['image_uri'] = selectedImageUri;
            }
            if (selectedVideoUri && currentStepInputsToSend['video_uri'] == null) {
              currentStepInputsToSend['video_uri'] = selectedVideoUri;
            }
          }

          if (isLipsyncVideoStep) {
            if (selectedImageUri && currentStepInputsToSend['image_uri'] == null) {
              currentStepInputsToSend['image_uri'] = selectedImageUri;
            }
            if (selectedVideoUri && currentStepInputsToSend['video_uri'] == null) {
              currentStepInputsToSend['video_uri'] = selectedVideoUri;
            }
            if (selectedAudioUri && currentStepInputsToSend['audio_uri'] == null) {
              currentStepInputsToSend['audio_uri'] = selectedAudioUri;
            }
          }

          if (isVoiceChange) {
            const selectedVoiceInputUri = selectedAudioUri || selectedVideoUri;
            if (selectedVoiceInputUri && currentStepInputsToSend['input_uri'] == null) {
              currentStepInputsToSend['input_uri'] = selectedVoiceInputUri;
            }
          }

          if (isBlendModeStep || (isCompositeStep && !isVideoStep && !isAudioStep)) {
            const selectedImageUris = includedInputMedia
              .filter((media: any) => classifyMediaType(media) === 'image')
              .map((media: any) => toStaticUri(media?.serverFilePath || media?.url || ''))
              .filter((uri: string) => !!uri);
            if (selectedImageUris.length > 0) {
              currentStepInputsToSend['image_uris'] = selectedImageUris;
            }
          }

          stepInputsToSend[stepId] = currentStepInputsToSend;
        } catch (e) {
          console.warn('[handleActionClick] Failed to enrich step inputs with selected media URIs:', e);
        }

        // Capture the model_id used for this generation so UI rows stay stable even if the picker changes later
        const modelIdForGeneration: string = String(currentStepInputs['model_id'] || '').trim();
        // For pure generation steps (text-to-image) that do not depend on
        // the scatter node and are not blend/composite or video/audio steps,
        // we should ensure datasetAssets is empty unless we are performing a
        // specific regeneration. This prevents the backend from seeing
        // upstream upload assets and confusing them for init_images.
        // Detect steps that inherently require an init_image (style, upscale)
        // so we never accidentally blank their dataset assets even if the
        // scatter-edge detection is stale.
        const isLikelyInitImageStep = titleLower.includes('style') || titleLower.includes('upscale');
        console.log(`[handleActionClick] Pre-execute check: stepId=${stepId} usesScatter=${usesScatterForStep} isVideo=${isVideoStep} isAudio=${isAudioStep} isComposite=${isCompositeStep} isLikelyInitImage=${isLikelyInitImageStep} dataset=${datasetAssets.length} regen=${options?.regenTargetMediaId || 'none'}`);
        if (!isVideoStep && !isAudioStep && !usesScatterForStep && !isLikelyInitImageStep && !isCompositeStep && !options?.regenTargetMediaId) {
          datasetAssets = [];
        }

        // Safety-net: if this step depends on the scatter node (or looks like
        // a style/upscale step) but datasetAssets ended up empty (e.g.,
        // upstream media lookup missed generated media on the first
        // execution), try to populate from the UI-visible input media list.
        // This ensures style/upscale steps that require an init_image always
        // receive their selected input.
        if ((usesScatterForStep || isLikelyInitImageStep) && datasetAssets.length === 0 && !options?.regenTargetMediaId) {
          try {
            const inputMedia = getInputMediaForStep(stepId);
            const excludedSet = excludedInputMediaByStep[stepId];
            const included = (inputMedia || []).filter((m: any) => !excludedSet || !excludedSet.has(m.id));
            if (included.length > 0) {
              datasetAssets = included.map((m: any) => {
                const srcUrl = m?.serverFilePath || m?.url;
                const image_uri = toStaticUri(srcUrl);
                if (!image_uri) return null;
                const mid = String(m.id || m.media_id);
                const serverPath = toServerWebPath(srcUrl);
                if (serverPath) beforeByMediaIdServerPath[mid] = serverPath;
                return { media_id: mid, image_uri };
              }).filter(Boolean) as { media_id: string; image_uri: string }[];
              console.log(`[handleActionClick] Safety-net: populated ${datasetAssets.length} dataset assets from input media for scatter-dependent step ${stepId}`);
            }
          } catch (e) {
            console.warn('[handleActionClick] Safety-net fallback for scatter-dependent step failed:', e);
          }
        }
        // Execute via PlanV2 with real-time artifact streaming
        const streamingApiBase = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
        const streamStamp = Date.now();
        let streamIdx = 0;
        const normalizeMediaAssetRef = (raw: unknown): string => {
          const value = typeof raw === 'string' ? raw.trim() : '';
          if (!value) return '';
          try {
            if (value.startsWith('http://') || value.startsWith('https://')) {
              const u = new URL(value);
              return `${u.origin}${u.pathname}`;
            }
          } catch {
          }
          if (value.startsWith('static://')) return `static:/${value.slice('static://'.length).replace(/^\/+/, '')}`;
          if (value.startsWith('/static/')) return `static:/${value.replace(/^\/+/, '')}`;
          if (value.startsWith('static/')) return `static:/${value}`;
          try {
            return value.split('?')[0]?.split('#')[0] || value;
          } catch {
            return value;
          }
        };
        const buildRunScopedMediaDedupKey = (m: any): string => {
          if (!m) return '';
          const meta = (m as any)?.metadata;
          const runId = typeof meta?.run_id === 'string' ? meta.run_id.trim() : '';
          const itemIndex = meta?.t2i_item_index;
          const promptIndex = meta?.t2i_prompt_index;
          const position = itemIndex !== undefined && itemIndex !== null
            ? `item:${String(itemIndex)}`
            : promptIndex !== undefined && promptIndex !== null
              ? `prompt:${String(promptIndex)}`
              : '';
          const sourceMediaId = typeof meta?.source_media_id === 'string' ? meta.source_media_id.trim() : '';
          const initRef = typeof meta?.t2i_init_image_uri === 'string' ? normalizeMediaAssetRef(meta.t2i_init_image_uri) : '';

          const assetRef = normalizeMediaAssetRef((m as any)?.uri)
            || normalizeMediaAssetRef((m as any)?.serverFilePath)
            || normalizeMediaAssetRef((m as any)?.url);
          const isStreaming = (m as any)?.metadata?.streaming === true;
          const srcRef = initRef || sourceMediaId || assetRef || '';

          if (isStreaming && assetRef) {
            return `asset:${assetRef}`;
          }
          if (runId && position) {
            return srcRef ? `exec:${runId}:${position}:src:${srcRef}` : `exec:${runId}:${position}`;
          }
          if (runId && sourceMediaId) {
            return `exec:${runId}:source:${sourceMediaId}`;
          }
          if (runId && assetRef) {
            return `exec:${runId}:asset:${assetRef}`;
          }

          const storageRef = (m as any)?.storage_ref || (m as any)?.metadata?.storage_ref;
          const storageBucket = typeof storageRef?.bucket === 'string' ? storageRef.bucket.trim() : '';
          const storageKey = typeof storageRef?.key === 'string' ? storageRef.key.trim().replace(/^\/+/, '') : '';
          if (storageKey) {
            const storagePath = storageBucket ? `${storageBucket}/${storageKey}` : storageKey;
            return runId ? `exec:${runId}:storage:${storagePath}` : `storage:${storagePath}`;
          }

          if (assetRef) return `asset:${assetRef}`;
          const id = (m as any)?.id != null ? String((m as any).id) : '';
          if (id) return `id:${id}`;
          return '';
        };
        const result = await executePlanV2Step({
          stepId,
          datasetAssets,
          stepInputValues: stepInputsToSend,
          verifiedMasksByMedia: expandedMasksByMedia,
          beforeByMediaIdServerPath,
          planOverride: planToUse,
          onArtifactReady: (artifact: any) => {
            try {
              if (!artifact || !artifact.uri) return;
              const uri: string = artifact.uri;
              const artType = String(artifact.type || '').toLowerCase();
              if (artType === 'ui/error' || artType === 'ui/export' || artType === 'ui/verify_auto_masks') return;

              // Normalize URI to a web-accessible URL
              let webUrl = uri;
              if (uri.startsWith('static://')) webUrl = `${streamingApiBase}/static/${uri.slice('static://'.length)}`;
              else if (uri.startsWith('/static/')) webUrl = `${streamingApiBase}${uri}`;
              else if (uri.startsWith('static/')) webUrl = `${streamingApiBase}/static/${uri.slice('static/'.length)}`;

              let serverFilePath = uri;
              if (uri.startsWith('static://')) serverFilePath = `/static/${uri.slice('static://'.length)}`;

              // Determine file type
              let fileExt = 'png';
              let mimeType = 'image/png';
              if (artType.startsWith('video/')) { mimeType = artType; fileExt = 'mp4'; }
              else if (artType.startsWith('audio/')) { mimeType = artType; fileExt = 'mp3'; }
              else if (artType === 'image/jpeg' || artType === 'image/jpg') { mimeType = artType; fileExt = 'jpg'; }
              else if (artType === 'image/webp') { mimeType = artType; fileExt = 'webp'; }

              const mediaId = `stream_${stepId}_${streamStamp}_${streamIdx++}`;

              // Build metadata from artifact
              const artMeta = artifact.metadata || {};
              const metadata: any = { step_id: stepId, streaming: true };
              if (typeof artMeta.run_id === 'string' && artMeta.run_id.trim()) metadata.run_id = artMeta.run_id;
              if (artMeta.t2i_item_index !== undefined) metadata.t2i_item_index = artMeta.t2i_item_index;
              if (artMeta.t2i_prompt_index !== undefined) metadata.t2i_prompt_index = artMeta.t2i_prompt_index;
              if (typeof artMeta.t2i_prompt_at_generation === 'string') metadata.t2i_prompt_at_generation = artMeta.t2i_prompt_at_generation;
              if (typeof artMeta.source_media_id === 'string' && artMeta.source_media_id) metadata.source_media_id = artMeta.source_media_id;
              if (typeof artMeta.t2i_init_image_uri === 'string' && artMeta.t2i_init_image_uri) metadata.t2i_init_image_uri = artMeta.t2i_init_image_uri;

              const streamMedia = {
                id: mediaId,
                name: `${mediaId}.${fileExt}`,
                filename: `${mediaId}.${fileExt}`,
                serverFilePath,
                type: mimeType,
                uri,
                url: webUrl,
                gen_group: String(streamStamp),
                selected: false,
                metadata,
              };

              // Append to step media immediately
              const currentSteps = useWorkflowStore.getState().steps || [];
              const updatedSteps = currentSteps.map((s: any) => {
                if (s.id !== stepId) return s;
                const existing = Array.isArray(s.media) ? s.media : [];

                const incomingKey = buildRunScopedMediaDedupKey(streamMedia);
                if (incomingKey) {
                  const alreadyExists = existing.some((m: any) => buildRunScopedMediaDedupKey(m) === incomingKey);
                  if (alreadyExists) return s;
                }

                const merged = [...existing, streamMedia];
                const dedupedByKey = new Map<string, any>();
                for (const m of merged) {
                  const k = buildRunScopedMediaDedupKey(m);
                  if (!k) continue;
                  if (!dedupedByKey.has(k)) dedupedByKey.set(k, m);
                }
                const deduped = Array.from(dedupedByKey.values());
                return { ...s, media: deduped };
              });
              setWorkflowStoreSteps(updatedSteps);
            } catch (streamErr) {
              console.warn('[handleActionClick] streaming artifact error:', streamErr);
            }
          },
        });
        
        if (!result.success) {
          const errMsg = String(result.error || 'PlanV2 execution failed');
          const lower = errMsg.toLowerCase();
          let friendly = errMsg;
          if (lower.includes('init image inputs')) {
            friendly = 'The selected model does not support using a previous image as input. Please choose a model that supports image input or enter a single prompt.';
          } else if (lower.includes('image is required')) {
            friendly = 'The selected model requires an image input. Please upload an image or choose a model that can generate from text alone.';
          } else if (
            isLipsyncVideoStep && (
              lower.includes('certificate_verify_failed') ||
              lower.includes('hostname mismatch') ||
              lower.includes('certificate verify failed') ||
              lower.includes('api.sync.so') ||
              lower.includes('httpx.connecterror') ||
              lower.includes('httpcore.connecterror') ||
              (lower.includes('ssl') && lower.includes('connecterror'))
            )
          ) {
            friendly = 'Lip-sync provider error. Please try again.';
          }
          try { alert(friendly); } catch {}
          setStepExecutionErrors(prev => ({ ...prev, [stepId]: friendly }));
          setWorkflowError(friendly);
          setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
          setNodeStatusForStep(stepId, 'error');
          return;
        }
        const warningMessage = (result as any).warning;
        if (typeof warningMessage === 'string' && warningMessage.trim()) {
          try { alert(warningMessage.trim()); } catch {}
        }
        const executionRunId = typeof (result as any)?.run_id === 'string' ? String((result as any).run_id).trim() : '';
        
        // Extract artifacts from successful result
        const artifacts = (result as any).artifacts || [];
        console.log(`[handleActionClick] PlanV2 execution succeeded, processing ${artifacts.length} artifacts`);

        // Refetch workflow to get Supabase URLs persisted by attach_artifacts_to_workflow.
        // The backend uploads cutout/processed images to Supabase and saves URLs to DB,
        // but artifacts returned here still have static:// URIs. Fetching fresh data
        // ensures we use the durable Supabase URLs instead of now-deleted local files.
        let serverPersistedMedia: any[] | null = null;
        try {
          const currentWfId = useWorkflowStore.getState().workflowId;
          if (currentWfId) {
            const freshWorkflow = await getWorkflow(currentWfId);
            const freshSteps = Array.isArray(freshWorkflow.steps) ? freshWorkflow.steps : [];
            const freshStep = freshSteps.find((s: any) => s?.id === stepId);
            if (freshStep && Array.isArray((freshStep as any).media)) {
              serverPersistedMedia = (freshStep as any).media;
              console.log(`[handleActionClick] Fetched ${serverPersistedMedia?.length || 0} server-persisted media items for step ${stepId}`);
            }
          }
        } catch (refetchErr) {
          console.warn('[handleActionClick] Failed to refetch workflow for Supabase URLs:', refetchErr);
        }

        // Build a quick lookup from artifact URI -> artifact type so we can
        // preserve the true media type (image/png, video/mp4, audio/mpeg, etc)
        // when shaping UI media items from ui/export artifacts.
        const artifactTypeByUri = new Map<string, string>();
        artifacts.forEach((a: any) => {
          if (!a) return;
          const uri: string = typeof a.uri === 'string' ? a.uri : '';
          if (!uri || artifactTypeByUri.has(uri)) return;
          const t = String(a.type || '').toLowerCase();
          if (!t || t === 'ui/export') return;
          artifactTypeByUri.set(uri, t);
        });

        // Process artifacts and update step.media
        const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
        const supabaseBase = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
        const toWebUrl = (p: string): string => {
          if (!p) return p;
          try {
            if (p.startsWith('http://') || p.startsWith('https://')) return p;
            if (supabaseBase && (p.startsWith('/storage/v1/') || p.startsWith('storage/v1/'))) {
              const rel = p.startsWith('/') ? p : `/${p}`;
              return `${supabaseBase.replace(/\/$/, '')}${rel}`;
            }
            if (p.startsWith('static://')) return `${apiBase}/static/${p.slice('static://'.length)}`;
            if (p.startsWith('static/')) return `${apiBase}/static/${p.slice('static/'.length)}`;
            if (p.startsWith('/static/')) return `${apiBase}${p}`;
            if (p.startsWith('http://localhost:8000/static/') || p.startsWith('http://127.0.0.1:8000/static/')) {
              try {
                const u = new URL(p);
                return `${apiBase}${u.pathname}`;
              } catch {
                return p;
              }
            }
            return p;
          } catch { return p; }
        };
        
        // Extract media from ui/export artifacts for this step
        const exportArtifacts = artifacts.filter((a: any) => 
          a && a.type === 'ui/export' && a.metadata?.target_step_id === stepId
        );
        
        let outputMedia: any[] = [];
        
        // Prefer server-persisted media (with Supabase URLs) over building from artifacts.
        // This ensures cutout/processed images use durable URLs instead of deleted local files.
        if (serverPersistedMedia && serverPersistedMedia.length > 0) {
          // Filter to only include media marked as server_persisted (from this execution)
          const newlyPersisted = serverPersistedMedia.filter((m: any) => 
            m?.metadata?.server_persisted === true &&
            (!executionRunId || m?.metadata?.run_id === executionRunId)
          );
          if (newlyPersisted.length > 0) {
            outputMedia = newlyPersisted.map((m: any) => ({
              ...m,
              // Ensure URL fields are set correctly from server response
              url: m.url || m.serverFilePath,
              selected: false,
              metadata: {
                ...(m.metadata || {}),
                // Prefer backend-provided model_id, but fall back to the model used for this execution
                model_id: (m.metadata && (m.metadata as any).model_id) ? (m.metadata as any).model_id : (modelIdForGeneration || undefined),
                run_id: (m.metadata && (m.metadata as any).run_id) ? (m.metadata as any).run_id : executionRunId,
              },
            }));
            console.log(`[handleActionClick] Using ${outputMedia.length} server-persisted media items with Supabase URLs`);
          }
        }
        
        // Fallback: build from artifacts if no server-persisted media available
        if (outputMedia.length === 0 && exportArtifacts.length > 0) {
          const stamp = Date.now();
          exportArtifacts.forEach((art: any, _idx: number) => {
            const mediaUris = Array.isArray(art.metadata?.media) ? art.metadata.media : [];
            // Prefer backend-provided model_id, but fall back to the model_id used for this execution
            const modelIdFromArtifact = (art.metadata?.model_id as string | undefined) || modelIdForGeneration || undefined;
            mediaUris.forEach((uri: string, idx: number) => {
              const mid = datasetAssets[idx]?.media_id || `output_${idx}`;
              const m = findMediaById(mid);
              const beforeUrl = m
                ? toWebUrl(toServerWebPath(m.serverFilePath || m.url))
                : (beforeByMediaIdServerPath[mid] ? toWebUrl(beforeByMediaIdServerPath[mid]) : '');
              const beforeUri = m
                ? toStaticUri(m.serverFilePath || m.url)
                : (beforeByMediaIdServerPath[mid] ? toStaticUri(beforeByMediaIdServerPath[mid]) : '');
              const afterUrl = toWebUrl(uri);
              // Normalize serverFilePath to /static/... format for consistent lookup
              let normalizedServerFilePath = uri;
              if (uri.startsWith('static://')) {
                normalizedServerFilePath = `/static/${uri.slice('static://'.length)}`;
              } else if (uri.startsWith('/static/')) {
                normalizedServerFilePath = uri;
              } else if (uri.startsWith('static/')) {
                normalizedServerFilePath = `/${uri}`;
              }

              const baseId = `${stepId}_${mid}_${stamp}`;

              // Determine media type/extension from underlying artifact type
              const artifactTypeLower = artifactTypeByUri.get(uri) || '';
              const tLower = artifactTypeLower.toLowerCase();
              let fileExt = 'png';
              let mimeType = 'image/png';

              if (tLower.startsWith('audio/')) {
                mimeType = artifactTypeLower || 'audio/mpeg';
                if (tLower === 'audio/wav' || tLower === 'audio/x-wav') {
                  fileExt = 'wav';
                } else if (tLower === 'audio/ogg') {
                  fileExt = 'ogg';
                } else if (tLower === 'audio/mpeg' || tLower === 'audio/mp3') {
                  fileExt = 'mp3';
                } else {
                  fileExt = 'audio';
                }
              } else if (tLower.startsWith('video/')) {
                mimeType = artifactTypeLower || 'video/mp4';
                fileExt = 'mp4';
              } else if (tLower === 'image/jpeg' || tLower === 'image/jpg') {
                mimeType = artifactTypeLower;
                fileExt = 'jpg';
              } else if (tLower === 'image/webp') {
                mimeType = artifactTypeLower;
                fileExt = 'webp';
              } else if (isVideoStep) {
                // Fallback for legacy video steps that may not have explicit type
                mimeType = 'video/mp4';
                fileExt = 'mp4';
              } else if (isAudioStep) {
                // Fallback for legacy audio/TTS steps where artifact type was not
                // captured (should be rare once backend always sets audio/mpeg)
                mimeType = 'audio/mpeg';
                fileExt = 'mp3';
              }

              const baseMetadata: any = {
                step_id: stepId,
                source_media_id: mid,
                model_id: modelIdFromArtifact,
                run_id: executionRunId,
              };

              // Forward any sequential T2I context from artifact metadata so the
              // frontend can understand which prompt/index and init image were
              // used for each output.
              const artMeta: any = (art.metadata || {}) as any;
              if (artMeta && typeof artMeta === 'object') {
                if (artMeta.t2i_item_index !== undefined) baseMetadata.t2i_item_index = artMeta.t2i_item_index;
                if (artMeta.t2i_prompt_index !== undefined) baseMetadata.t2i_prompt_index = artMeta.t2i_prompt_index;
                if (typeof artMeta.t2i_prompt_at_generation === 'string') baseMetadata.t2i_prompt_at_generation = artMeta.t2i_prompt_at_generation;
                if (artMeta.t2i_init_from_prev !== undefined) baseMetadata.t2i_init_from_prev = artMeta.t2i_init_from_prev;
                if (artMeta.t2i_init_from_index !== undefined) baseMetadata.t2i_init_from_index = artMeta.t2i_init_from_index;
                if (typeof artMeta.t2i_init_image_uri === 'string' && artMeta.t2i_init_image_uri) {
                  baseMetadata.t2i_init_image_uri = artMeta.t2i_init_image_uri;
                }
              }

              outputMedia.push({
                id: baseId,
                name: `${baseId}.${fileExt}`,
                filename: `${baseId}.${fileExt}`,
                serverFilePath: normalizedServerFilePath,
                type: mimeType,
                uri,
                url: afterUrl,
                before_uri: beforeUri,
                before_url: beforeUrl,
                gen_group: String(stamp),
                selected: false,
                metadata: baseMetadata,
              });
            });
          });
        }
        
        console.log(`[handleActionClick] Extracted ${outputMedia.length} output media items`);
        
        // Update step.media with outputs (always append, deduping by url/id)
        const latestSteps = (useWorkflowStore.getState().steps || []) as Step[];
        const nextSteps = latestSteps.map(s => {
          if (s.id !== stepId) return s;
          const existing = Array.isArray((s as any).media) ? (s as any).media : [];
          const merged = [...existing, ...outputMedia];
          const dedupedByKey = new Map<string, any>();
          merged.forEach((m: any) => {
            const key = buildRunScopedMediaDedupKey(m);
            if (!key) return;
            const existingMatch = dedupedByKey.get(key);
            if (!existingMatch) {
              dedupedByKey.set(key, m);
              return;
            }
            const existingIsStreaming = existingMatch?.metadata?.streaming === true;
            const incomingIsStreaming = m?.metadata?.streaming === true;
            if (existingIsStreaming && !incomingIsStreaming) {
              dedupedByKey.set(key, {
                ...existingMatch,
                ...m,
                metadata: {
                  ...(existingMatch?.metadata || {}),
                  ...(m?.metadata || {}),
                  streaming: false,
                },
              });
            }
          });
          let deduped = Array.from(dedupedByKey.values());
          if ((outputMedia || []).length > 0 && executionRunId) {
            deduped = deduped.filter((m: any) => !(m?.metadata?.streaming === true && m?.metadata?.run_id === executionRunId));
          }
          return { ...s, media: deduped } as Step;
        });
        const dlIdxAfterPlan = nextSteps.findIndex((s: Step) => s.component_type === 'download');
        if (dlIdxAfterPlan !== -1) {
          const allSelectedAfters = ([] as any[]).concat(
            ...nextSteps.map((st: any) => (Array.isArray(st?.media) ? st.media : []).filter((m: any) => !!m?.selected && !!(m?.before_url || m?.url)))
          );
          const seenDl = new Set<string>();
          const combined = allSelectedAfters.filter((m: any) => {
            const key = String(m?.url || m?.id || '');
            if (!key || seenDl.has(key)) return false;
            seenDl.add(key);
            return true;
          });
          nextSteps[dlIdxAfterPlan] = { ...nextSteps[dlIdxAfterPlan], media: combined } as Step;
        }
        setWorkflowStoreSteps(nextSteps);
        
        setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'success' }));
        setStepExecutionErrors(prev => ({ ...prev, [stepId]: null }));
        setCompletedSteps(prev => new Set(prev).add(stepId));
        // Node status already updated by SSE events in usePlanV2Execution

        try {
          const state = useWorkflowStore.getState();
          const wfId = state.workflowId;
          const hasPersisted = (state as any).hasPersistedData === true;
          if (wfId && hasPersisted) {
            (async () => {
              try {
                const desiredName = (state.workflowName && state.workflowName.trim().length > 0)
                  ? state.workflowName.trim()
                  : (state.currentRequest && state.currentRequest.trim().length > 0)
                    ? state.currentRequest.trim().slice(0, 80)
                    : 'Untitled Workflow';

                // Persist latest user-edited inputs by copying stepInputValues
                // into each step's required_parameters.default_value before saving.
                const inputsMap: Record<string, Record<string, any>> = (state as any).stepInputValues || {};
                const stepsWithDefaults = (nextSteps as Step[]).map((step: Step) => {
                  const inputsForStep: Record<string, any> = inputsMap[step.id] || {};
                  const reqParams = Array.isArray((step as any).required_parameters)
                    ? ((step as any).required_parameters as any[])
                    : [];
                  if (reqParams.length === 0) {
                    return step;
                  }
                  const updatedParams = reqParams.map((param: any) => {
                    const key = param?.key;
                    if (!key) return param;
                    const val = inputsForStep[key];
                    if (val === undefined) return param;
                    return { ...param, default_value: val };
                  });
                  return { ...(step as any), required_parameters: updatedParams } as Step;
                });

                const stepsForSave = stripSelectionsFromMedia(stepsWithDefaults as Step[]);
                const payload: any = {
                  name: desiredName,
                  request: {
                    user_request: state.initialRequest || state.currentRequest || '',
                    refinement_requests: state.refinementRequests || [],
                  },
                  steps: stepsForSave,
                  graph_spec: state.graphSpec || undefined,
                  perform_uploads: true,
                };
                const saved = await updateWorkflow(wfId, payload);
                try {
                  state.setHasUnsavedChanges(false);
                  state.setHasPersistedData(true);
                } catch {}

                // After auto-save with perform_uploads=true, the backend may offload
                // /static/processed outputs to durable storage and rewrite media.url
                // and serverFilePath while deleting the original local files. Patch
                // the in-memory steps so previews and the fullscreen viewer use the
                // durable URLs instead of now-missing /static paths.
                try {
                  const savedStepsAny = (saved as any)?.steps;
                  if (Array.isArray(savedStepsAny) && savedStepsAny.length > 0) {
                    const mergedSteps = (nextSteps as any[]).map((localStep: any) => {
                      try {
                        const sid = String(localStep?.id || '');
                        if (!sid) return localStep;
                        const savedStep = savedStepsAny.find((s: any) => String(s?.id || '') === sid);
                        if (!savedStep) return localStep;

                        const localMedia = Array.isArray(localStep.media) ? (localStep.media as any[]) : null;
                        const savedMedia = Array.isArray((savedStep as any).media) ? ((savedStep as any).media as any[]) : [];
                        if (!localMedia || savedMedia.length === 0) return localStep;

                        const savedByKey = new Map<string, any>();
                        for (const sm of savedMedia) {
                          if (!sm) continue;
                          const key = String(sm.id || sm.media_id || sm.serverFileId || sm.url || '').trim();
                          if (!key) continue;
                          if (!savedByKey.has(key)) savedByKey.set(key, sm);
                        }

                        const patchedMedia = localMedia.map((m: any, idx: number) => {
                          const key = String(m?.id || m?.media_id || m?.serverFileId || m?.url || '').trim();
                          let match = key ? savedByKey.get(key) : null;
                          // Fallback: if no key-based match, align by index when possible.
                          if (!match && idx < savedMedia.length) {
                            match = savedMedia[idx];
                          }
                          if (!match) return m;
                          const next = { ...m } as any;
                          if (typeof match.url === 'string' && match.url) {
                            next.url = match.url;
                          }
                          if (typeof match.serverFilePath === 'string' && match.serverFilePath) {
                            next.serverFilePath = match.serverFilePath;
                          }
                          if ((match as any).storage_ref) {
                            next.storage_ref = (match as any).storage_ref;
                          }
                          if (match.metadata && typeof match.metadata === 'object') {
                            next.metadata = { ...(m.metadata || {}), ...(match.metadata || {}) };
                          }
                          return next;
                        });

                        return { ...localStep, media: patchedMedia } as Step;
                      } catch {
                        return localStep;
                      }
                    });

                    setWorkflowStoreSteps(mergedSteps as Step[]);
                  }
                } catch (patchErr) {
                  console.warn('[handleActionClick] Failed to patch media URLs from auto-saved workflow:', patchErr);
                }
              } catch (e) {
                console.warn('[handleActionClick] Auto-save of workflow data after PlanV2 run failed:', e);
              }
            })();
          }
        } catch {}

        console.log(`[handleActionClick] PlanV2 execution complete for step ${stepId}`);
        return;
      } catch (error: any) {
        console.error(`[handleActionClick] PlanV2 execution error for step ${stepId}:`, error);
        const errMsg = error instanceof Error ? error.message : String(error || 'Failed to execute step');
        setStepExecutionErrors(prev => ({ ...prev, [stepId]: errMsg }));
        setWorkflowError(errMsg);
        setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
        setNodeStatusForStep(stepId, 'error');
        // Do not fall back to legacy heuristics; surface error and exit
        return;
      }
    }
    } catch (preflightError: any) {
      console.error(`[handleActionClick] Pre-execution error for step ${stepId}:`, preflightError);
      const errMsg = preflightError instanceof Error ? preflightError.message : String(preflightError || 'Failed to prepare step execution');
      setStepExecutionErrors(prev => ({ ...prev, [stepId]: errMsg }));
      setWorkflowError(errMsg);
      setStepExecutionStatus(prev => ({ ...prev, [stepId]: 'error' }));
      setNodeStatusForStep(stepId, 'error');
      return;
    }
  };

  const handleRegenerateMedia = (stepId: string, mediaId: string) => {
    const step = steps.find(s => s.id === stepId);
    if (!step) return;
    void handleActionClick(stepId, step, { regenTargetMediaId: mediaId });
  };

  // Editor handlers (openEditor, confirmEditor, cancelEditor) are now provided by useWorkflowEditor hook.
  const openEditor = (step: Step) => {
    const title = String(step.title || '').trim().toLowerCase();
    const wantsEditor = !!step.requires_editor_input || !!step.editor_mode || title.includes('make selection') || title === 'editor';
    if (!wantsEditor) {
      console.warn("[WorkflowPage] Attempted to open editor for a step that doesn't require it:", step.title);
      return;
    }

    const editorStep: Step = step.requires_editor_input
      ? step
      : {
          ...step,
          requires_editor_input: true,
          editor_mode: step.editor_mode || 'foreground_selection',
        };

    const store = useWorkflowStore.getState();
    const storeActiveMedia = store.activeMedia;
    const storeStepUploadedMediaFiles = (store.stepUploadedMediaFiles || {}) as Record<string, Record<string, UploadedMediaFile>>;
    let initialMediaFileForEditor: UploadedMediaFile | null = null;

    // 1) If this editor step already has persisted selections, prefer to open
    //    on the media that actually owns those selections (by mediaId).
    try {
      const selectionMediaIds: string[] = Array.from(
        new Set<string>(
          (Array.isArray((editorStep as any).selections) ? (editorStep as any).selections : [])
            .map((sel: any) => sel && typeof sel.mediaId === 'string' ? sel.mediaId : null)
            .filter((mid: string | null | undefined): mid is string => !!mid)
        )
      );

      if (selectionMediaIds.length > 0) {
        const mediaSourceStepId = (editorStep as any).media_source_step_id as string | undefined;
        const candidateStepIds: string[] = [];

        // Most likely source: explicit media_source_step_id for this editor
        if (mediaSourceStepId && storeStepUploadedMediaFiles[mediaSourceStepId]) {
          candidateStepIds.push(mediaSourceStepId);
        }

        // Also consider this editor step's own uploaded media bucket, if any
        if (storeStepUploadedMediaFiles[editorStep.id]) {
          candidateStepIds.push(editorStep.id);
        }

        // Fallback: search all steps that currently have uploaded media
        for (const sid of Object.keys(storeStepUploadedMediaFiles)) {
          if (!candidateStepIds.includes(sid)) {
            candidateStepIds.push(sid);
          }
        }

        outer: for (const mid of selectionMediaIds) {
          for (const sid of candidateStepIds) {
            const mediaMap = (storeStepUploadedMediaFiles as Record<string, Record<string, UploadedMediaFile>>)[sid] || {};
            const file = mediaMap[mid as string];
            if (file && file.id && (file.url || file.serverFilePath)) {
              initialMediaFileForEditor = file as UploadedMediaFile;
              break outer;
            }
          }
        }
      }
    } catch (e) {
      console.warn('[WorkflowPage] Failed to resolve media for existing selections when opening editor:', e);
    }

    // 2) If no media could be resolved from selections, fall back to the
    //    previous heuristics (active media, media_source_step_id, then back-search).
    if (!initialMediaFileForEditor) {
      if (storeActiveMedia && storeActiveMedia.stepId === editorStep.id && storeActiveMedia.mediaId) {
        initialMediaFileForEditor = storeStepUploadedMediaFiles[editorStep.id]?.[storeActiveMedia.mediaId] || null;
      }

      if (!initialMediaFileForEditor) {
        const currentStepIndex = steps.findIndex(s => s.id === editorStep.id);
        
        // First check media_source_step_id if specified (e.g., editor step after generate)
        const mediaSourceStepId = (editorStep as any).media_source_step_id;
        if (mediaSourceStepId) {
          // Check stepUploadedMediaFiles for the source step
          const sourceStepMedia = storeStepUploadedMediaFiles[mediaSourceStepId];
          if (sourceStepMedia && Object.keys(sourceStepMedia).length > 0) {
            const firstMediaId = Object.keys(sourceStepMedia)[0];
            initialMediaFileForEditor = sourceStepMedia[firstMediaId] || null;
          }
          // Also check step.media array (for generate steps that populate media after execution)
          if (!initialMediaFileForEditor) {
            const sourceStep = steps.find(s => s.id === mediaSourceStepId);
            if (sourceStep && Array.isArray((sourceStep as any).media) && (sourceStep as any).media.length > 0) {
              const firstMedia = (sourceStep as any).media[0];
              // Convert to UploadedMediaFile format
              initialMediaFileForEditor = {
                id: firstMedia.id || `${mediaSourceStepId}_0`,
                name: firstMedia.name || firstMedia.filename || 'generated.png',
                type: firstMedia.type || 'image/png',
                url: firstMedia.url || firstMedia.uri || '',
                serverFilePath: firstMedia.serverFilePath || firstMedia.uri || '',
                preview: firstMedia.url || firstMedia.uri || '',
              } as any;
            }
          }
        }
        
        // Fallback: search backwards for upload steps OR steps with media
        if (!initialMediaFileForEditor && currentStepIndex > -1) {
          for (let i = currentStepIndex - 1; i >= 0; i--) {
            const prevStep = steps[i];
            // Check upload steps
            if (prevStep.component_type === 'upload') {
              const prevStepMedia = storeStepUploadedMediaFiles[prevStep.id];
              if (prevStepMedia && Object.keys(prevStepMedia).length > 0) {
                const firstMediaIdInPrevStep = Object.keys(prevStepMedia)[0];
                initialMediaFileForEditor = prevStepMedia[firstMediaIdInPrevStep] || null;
                if (initialMediaFileForEditor) break;
              }
            }
            // Check any step that has media (e.g., generate step after execution)
            if (Array.isArray((prevStep as any).media) && (prevStep as any).media.length > 0) {
              const firstMedia = (prevStep as any).media[0];
              initialMediaFileForEditor = {
                id: firstMedia.id || `${prevStep.id}_0`,
                name: firstMedia.name || firstMedia.filename || 'generated.png',
                type: firstMedia.type || 'image/png',
                url: firstMedia.url || firstMedia.uri || '',
                serverFilePath: firstMedia.serverFilePath || firstMedia.uri || '',
                preview: firstMedia.url || firstMedia.uri || '',
              } as any;
              if (initialMediaFileForEditor) break;
            }
          }
        }
      }
    }

    if (initialMediaFileForEditor) {
      openEditorFromHook(editorStep, initialMediaFileForEditor);
    } else {
      useWorkflowStore.getState().setError(`Cannot open editor for step "${editorStep.title}": No suitable media file found.`);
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
  const _lastValidatedHashRef = useRef<string>('');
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
    // Auto-validation disabled: do not call validateExecution automatically.
    if (validationTimeoutRef.current) {
      clearTimeout(validationTimeoutRef.current);
    }
    return;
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

    const analysisSteps = steps.filter((step) => isAnalyzeVideoStep(step));
    for (const analysisStep of analysisSteps) {
      const { imageStep, videoStep } = getAnalysisTargetSteps(analysisStep.id);
      const currentStepInputs = (useWorkflowStore.getState() as any)?.stepInputValues || stepInputValues || {};
      const imagePromptValue = imageStep ? String((currentStepInputs[imageStep.id] || {}).prompt || '').trim() : '';
      const videoPromptValue = videoStep ? String((currentStepInputs[videoStep.id] || {}).prompt || '').trim() : '';
      if (completedSteps.has(analysisStep.id) || imagePromptValue || videoPromptValue) {
        continue;
      }
      const ok = await runAnalyzeVideoStep(analysisStep.id);
      if (!ok) {
        setExecutionResult({
          success: false,
          message: 'Workflow execution stopped at the analysis step.',
          error: 'Analyze Reference Media failed. Fix the upstream reference media or analysis inputs and retry.',
        });
        setIsExecuting(false);
        return;
      }
    }

    // Local helpers
    const toServerWebPath = (p?: string): string => {
      if (!p) return '';
      try {
        // Handle static:// scheme -> /static/...
        if (p.startsWith('static://')) {
          return `/static/${p.slice('static://'.length)}`;
        }
        // For HTTP(S) URLs, normalize same-origin /static paths but
        // preserve full remote URLs (e.g., Supabase signed URLs with ?token).
        if (p.startsWith('http://') || p.startsWith('https://')) {
          const u = new URL(p);
          if (typeof window !== 'undefined' && u.origin === window.location.origin && u.pathname.startsWith('/static/')) {
            return decodeURI(u.pathname);
          }
          // Remote host or non-/static same-origin: keep full URL
          return p;
        }
        if (typeof window !== 'undefined' && p.startsWith(window.location.origin)) {
          const rel = p.replace(window.location.origin, '');
          return decodeURI(rel);
        }
      } catch {
        // Fall through to safe default below
      }
      try {
        return decodeURI(p);
      } catch {
        return p;
      }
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
            const mids = getSelectedUploadMediaIds(prev.id);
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
      // First check stepUploadedMediaFiles (uploaded media)
      for (const mediaMap of Object.values(stepUploadedMediaFiles)) {
        if (mediaMap && mediaMap[mediaId]) return mediaMap[mediaId];
      }
      // Also check step.media arrays (generated media from AI steps)
      for (const st of steps) {
        const stepMedia = Array.isArray((st as any).media) ? (st as any).media : [];
        const found = stepMedia.find((m: any) => m && (m.id === mediaId || m.media_id === mediaId));
        if (found) return found;
      }
      return undefined;
    };

    const findSourceStepIdForMedia = (mediaId: string): string | undefined => {
      const uploadStep = steps.find(
        s => s.component_type === 'upload' && !!(stepUploadedMediaFiles[s.id]?.[mediaId])
      );
      return uploadStep?.id;
    };

    const latestStepInputValues = (((useWorkflowStore.getState() as any)?.stepInputValues) || stepInputValues || {}) as Record<string, any>;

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
      const selectionMediaIds: string[] = Array.from(
        new Set<string>(
          (processedSelections || [])
            .map((s: any) => String(s.mediaId || ''))
            .filter((mid: string) => !!mid && (allowedMediaIds.size === 0 || allowedMediaIds.has(mid)))
        )
      );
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

      // Dedupe by id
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
        parameters: latestStepInputValues[step.id] || {},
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
      const wfState = useWorkflowStore.getState() as any;
      const isEmptyGraph = (v: any): boolean => {
        if (!v) return true;
        if (typeof v === 'string') {
          const s = v.trim();
          return !s || s === '{}' || s === 'null' || s === 'undefined';
        }
        if (typeof v !== 'object') return true;
        try {
          return Object.keys(v).length === 0;
        } catch {
          return true;
        }
      };
      const latestGraphSpec = wfState?.graphSpec || graphSpec;
      const graphSpecToSend = isEmptyGraph(latestGraphSpec) ? undefined : latestGraphSpec;
      const result = await executeWorkflow(
        workflowId,
        workflowExecutionData,
        undefined,
        {
          refinement_request: currentRequest || undefined,
          previous_graph_spec: graphSpecToSend,
          graph_spec: graphSpecToSend,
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
          selections: Array.isArray(s.selections) ? s.selections : [],
          media_source_step_id: s.media_source_step_id,
          allowed_file_types: s.allowed_file_types,
          max_files: s.max_files,
          media: Array.isArray(s.media) ? s.media : (Array.isArray(s.uploaded_media) ? s.uploaded_media : []),
        }));

        // Identify the download step in backend payload
        const downloadFromBackend = normalizedSteps.find(ns => ns.component_type === 'download')
          || normalizedSteps[normalizedSteps.length - 1];

        // Identify the UI download step by type
        const uiDownloadStep = steps.find(s => s.component_type === 'download');

        // Identify a review/editor step strictly by requires_editor_input
        const reviewEditorStep = normalizedSteps.find(ns => ns.requires_editor_input === true);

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
          try { 
            if ((result as any).graph_spec) { 
              setGraphSpec((result as any).graph_spec); 
              setGraphSpecStore((result as any).graph_spec);
              mergeGraphSpec((result as any).graph_spec); 
            } 
          } catch {}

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
              type: inferMimeTypeFromMedia(m),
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
              type: inferMimeTypeFromMedia(m),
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

        const executionResults = Array.isArray((result as any).execution_results)
          ? ((result as any).execution_results as any[])
          : [];
        const failedStepEntries = executionResults.filter((entry: any) => {
          if (!entry || typeof entry !== 'object') return false;
          const stepId = entry.step_id;
          return typeof stepId === 'string' && stepId && entry.success === false;
        });
        const failedStepErrors: Record<string, string> = {};
        failedStepEntries.forEach((entry: any) => {
          const sid = String(entry.step_id || '');
          if (!sid || failedStepErrors[sid]) return;
          const msg = typeof entry.message === 'string' && entry.message.trim()
            ? entry.message.trim()
            : (typeof entry.error === 'string' && entry.error.trim() ? entry.error.trim() : 'Step execution failed');
          failedStepErrors[sid] = msg;
        });

        console.log("[WorkflowPage] Backend execution successful. Patched download and review steps (if present).");
        // Stash graph_spec to support subsequent refine passes
        try { 
          if ((result as any).graph_spec) { 
            setGraphSpec((result as any).graph_spec); 
            setGraphSpecStore((result as any).graph_spec);
            mergeGraphSpec((result as any).graph_spec); 
          } 
        } catch {}
        setWorkflowStoreSteps(updatedSteps);
        // Mark all mapped nodes as success to reflect execution completion
        try {
          const statusMap: Record<string, 'success'> = {} as any;
          for (const s of updatedSteps) {
            const ids = (stepNodeMap && stepNodeMap[s.id] && stepNodeMap[s.id].length > 0) ? stepNodeMap[s.id] : [s.id];
            if (failedStepErrors[s.id]) continue;
            ids.forEach(nid => { statusMap[nid] = 'success'; });
          }
          setNodeStatuses(statusMap as any);
        } catch {}
        if (Object.keys(failedStepErrors).length > 0) {
          setStepExecutionStatus(prev => {
            const next = { ...prev };
            Object.keys(failedStepErrors).forEach((sid) => {
              next[sid] = 'error';
            });
            return next;
          });
          setStepExecutionErrors(prev => ({ ...prev, ...failedStepErrors }));
        }
        // Also update legacy completedSteps for sidebar
        const completedStepIds = new Set(updatedSteps
          .map(step => step.id)
          .filter((sid) => !failedStepErrors[sid]));
        setCompletedSteps(completedStepIds);
        console.log('[Workflow] Marked steps as completed:', Array.from(completedStepIds));
        console.log('[Workflow] Updated stepUploadedMediaFiles:', Object.keys(useWorkflowStore.getState().stepUploadedMediaFiles));
        setExecutionResult({
          success: Object.keys(failedStepErrors).length === 0,
          message: Object.keys(failedStepErrors).length === 0
            ? (result.message || 'Workflow executed successfully.')
            : (Object.values(failedStepErrors)[0] || result.message || 'Some workflow steps failed.'),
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
          message: 'An error occurred during execution.',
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

  if (notFound) {
    return (
      <div 
        className="min-h-screen flex flex-col items-center justify-center px-4"
        style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}
      >
        <h1 className="text-2xl font-semibold mb-2" style={{ color: 'var(--editor-text-primary)' }}>Workflow not found</h1>
        <p className="text-sm mb-4 text-center max-w-md" style={{ color: 'var(--editor-text-muted)' }}>
          The workflow you tried to open doesn&apos;t exist or was deleted. Check the URL
          or go back to your workflow list.
        </p>
        <button
          onClick={() => router.push('/dashboard')}
          className="px-4 py-2 rounded-md text-white text-sm font-medium transition-colors duration-200"
          style={{ background: 'var(--editor-accent)' }}
        >
          Back to my workflows
        </button>
      </div>
    );
  }

  if (workflowLoadError && steps.length === 0 && !isLoading && !isLoadingFromDb) {
    return (
      <div
        className="min-h-screen flex flex-col items-center justify-center px-4"
        style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}
      >
        <h1 className="text-2xl font-semibold mb-2" style={{ color: 'var(--editor-text-primary)' }}>Failed to load workflow</h1>
        <p className="text-sm mb-4 text-center max-w-md" style={{ color: 'var(--editor-text-muted)' }}>
          {workflowLoadError}
        </p>
        <div className="flex items-center gap-3 flex-wrap justify-center">
          <button
            onClick={() => {
              if (typeof window !== 'undefined') {
                window.location.reload();
              }
            }}
            className="editor-btn-primary editor-glass-accent h-10 min-h-[2.5rem] px-5 rounded-xl text-sm font-semibold"
          >
            Reload page
          </button>
        </div>
      </div>
    );
  }

  // Show loading state while fetching workflow data
  if ((isLoading || isLoadingFromDb) && steps.length === 0) {
    return (
      <div className="min-h-screen flex flex-col" style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}>
        <Header onReset={handleReset} />
        
        <div className="relative z-10 flex-1 flex items-center justify-center">
          <div className="flex flex-col items-center gap-4">
            {/* Animated loader */}
            <div className="relative">
              <div 
                className="w-16 h-16 rounded-full border-4 animate-spin" 
                style={{ borderColor: 'var(--editor-border)', borderTopColor: 'var(--editor-gradient-start)' }}
              />
              <div 
                className="absolute inset-0 w-16 h-16 rounded-full border-4 border-transparent animate-spin" 
                style={{ animationDirection: 'reverse', animationDuration: '1.5s', borderRightColor: 'var(--editor-gradient-end)' }} 
              />
            </div>
            <div className="text-center">
              <p className="text-lg font-medium mb-1" style={{ color: 'var(--editor-text-primary)' }}>Loading workflow...</p>
              <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>Fetching your workflow data</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <style jsx global>{`
        body.body-no-scroll-when-editor-open {
          overflow: hidden !important;
        }
      `}</style>
      <main 
        className={`
          h-screen
          flex flex-col transition-colors duration-200 relative overflow-hidden
        `}
        style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}
      >
        <Header onReset={handleReset} />
        <div className={`relative z-10 flex flex-col lg:flex-row flex-1 min-h-0 ${isEditorOpen ? 'overflow-hidden' : ''}`}>
          {/* Column 1: Compact stepper sidebar (numbers only) when editor is closed */}
          {!isEditorOpen && (
            <div 
              className="relative flex w-full lg:w-16 shrink-0 overflow-visible z-30 border-b lg:border-b-0 lg:border-r" 
              style={{ borderColor: 'var(--editor-border)', background: 'var(--editor-bg-secondary)' }}
            >
              <StepperSidebar 
                steps={visibleSteps}
                selectedStepId={selectedStepId}
                onSelectStep={setSelectedStepId}
                onAddStep={handleAddStep}
                onDeleteStep={(id) => handleDeleteStep(id)}
                disabledStepIds={disabledStepIds}
                validationErrors={validationErrors}
                uploadingStates={uploadingStates}
                uploadErrors={uploadErrors}
                stepUploadedMediaFiles={stepUploadedMediaFiles}
                completedSteps={completedSteps}
                onMoveStepUp={handleMoveStepUp}
                onMoveStepDown={handleMoveStepDown}
                onReorderSteps={handleReorderSteps}
                compact={true}
                canAddKind={canAddKind}
              />
            </div>
          )}

          {/* Editor Section - on the LEFT when open */}
          {isEditorOpen && editorMediaFile && currentEditorStep && (
            <div className="w-full lg:w-[70%] h-full min-h-0" style={{ background: 'var(--editor-bg-primary)' }}>
              <ModernEditor 
                mediaFile={editorMediaFile}
                currentStepId={currentEditorStep?.id || ''}
                activeTool={editorActiveTool}
                initialSelections={editorInitialSelections || undefined}
                timeline={timelineState}
                onTimelineChange={(updater: (prev: any) => any) => {
                  setTimelineState((prev: any) => {
                    try {
                      if (typeof updater === 'function') {
                        return updater(prev);
                      }
                    } catch {}
                    return typeof updater === 'object' && updater !== null ? updater : prev;
                  });
                }}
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

                    try {
                      const state = useWorkflowStore.getState() as any;
                      const wfId = state.workflowId as string | undefined;

                      const desiredName = (state.workflowName && state.workflowName.trim().length > 0)
                        ? state.workflowName.trim()
                        : (state.currentRequest && state.currentRequest.trim().length > 0)
                          ? state.currentRequest.trim().slice(0, 80)
                          : 'Untitled Workflow';

                      const inputsMap: Record<string, Record<string, any>> = (state as any).stepInputValues || {};
                      const currentSteps = (state.steps || []) as Step[];
                      const stepsWithDefaults = (currentSteps as Step[]).map((step: Step) => {
                        const inputsForStep: Record<string, any> = inputsMap[step.id] || {};
                        const reqParams = Array.isArray((step as any).required_parameters)
                          ? ((step as any).required_parameters as any[])
                          : [];
                        if (reqParams.length === 0) return step;
                        const updatedParams = reqParams.map((param: any) => {
                          const key = param?.key;
                          if (!key) return param;
                          const val = inputsForStep[key];
                          if (val === undefined) return param;
                          return { ...param, default_value: val };
                        });
                        return { ...(step as any), required_parameters: updatedParams } as Step;
                      });

                      const stepsForSave = stripSelectionsFromMedia(stepsWithDefaults as Step[]);
                      const payload: any = {
                        name: desiredName,
                        request: {
                          user_request: state.initialRequest || state.currentRequest || '',
                          refinement_requests: state.refinementRequests || [],
                        },
                        steps: stepsForSave,
                        graph_spec: state.graphSpec || undefined,
                        perform_uploads: true,
                        timeline: timelineState,
                      };

                      // On editor confirm, persist the confirmed output (step.media) to Supabase.
                      // This is the only time editor-derived images should be stored remotely.
                      let saved: any;
                      if (wfId) {
                        try {
                          saved = await updateWorkflow(wfId, payload);
                        } catch (err: any) {
                          if ((err instanceof HttpError && err.status === 404) || (typeof err?.status === 'number' && err.status === 404) || (typeof err?.message === 'string' && err.message.includes('404'))) {
                            saved = await saveWorkflow(payload);
                          } else {
                            throw err;
                          }
                        }
                      } else {
                        saved = await saveWorkflow(payload);
                      }

                      try {
                        if (saved && Array.isArray((saved as any)?.steps)) {
                          const savedStepsAny = (saved as any).steps as any[];
                          const localSteps = (state.steps || []) as any[];
                          const mergedSteps = localSteps.map((localStep: any) => {
                            try {
                              const sid = String(localStep?.id || '');
                              if (!sid) return localStep;
                              const savedStep = savedStepsAny.find((s: any) => String(s?.id || '') === sid);
                              if (!savedStep) return localStep;

                              const localMedia = Array.isArray(localStep.media) ? (localStep.media as any[]) : null;
                              const savedMedia = Array.isArray((savedStep as any).media) ? ((savedStep as any).media as any[]) : [];
                              if (!localMedia || savedMedia.length === 0) return localStep;

                              const savedByKey = new Map<string, any>();
                              for (const sm of savedMedia) {
                                if (!sm) continue;
                                const key = String(sm.id || sm.media_id || sm.serverFileId || sm.url || '').trim();
                                if (!key) continue;
                                if (!savedByKey.has(key)) savedByKey.set(key, sm);
                              }

                              const patchedMedia = localMedia.map((m: any, idx: number) => {
                                const key = String(m?.id || m?.media_id || m?.serverFileId || m?.url || '').trim();
                                let match = key ? savedByKey.get(key) : null;
                                if (!match && idx < savedMedia.length) {
                                  match = savedMedia[idx];
                                }
                                if (!match) return m;
                                const next = { ...m } as any;
                                if (typeof match.url === 'string' && match.url) {
                                  next.url = match.url;
                                }
                                if (typeof match.serverFilePath === 'string' && match.serverFilePath) {
                                  next.serverFilePath = match.serverFilePath;
                                }
                                if ((match as any).storage_ref) {
                                  next.storage_ref = (match as any).storage_ref;
                                }
                                if (match.metadata && typeof match.metadata === 'object') {
                                  next.metadata = { ...(m.metadata || {}), ...(match.metadata || {}) };
                                }
                                return next;
                              });

                              return { ...localStep, media: patchedMedia } as Step;
                            } catch {
                              return localStep;
                            }
                          });

                          setWorkflowStoreSteps(mergedSteps as Step[]);
                        }
                      } catch (patchErr) {
                        console.warn('[WorkflowPage] Failed to patch media URLs after editor confirm save:', patchErr);
                      }

                      try {
                        if (saved && (saved as any).id) {
                          state.setWorkflowId((saved as any).id);
                          state.setWorkflowName((saved as any).name || desiredName);
                        }
                        state.setHasUnsavedChanges(false);
                        state.setHasPersistedData(true);
                      } catch {}
                    } catch (persistErr) {
                      console.warn('[WorkflowPage] Persist after editor confirm failed:', persistErr);
                    }
                    // No auto-validation on editor close; step completion is based solely on selections.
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
                    // No auto-validation on editor cancel; workflow gating is handled via simple selection checks.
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
            <div 
              className="relative order-first flex w-full lg:order-none lg:w-[30%] h-auto max-h-[12.5rem] lg:h-full lg:max-h-none shrink-0 backdrop-blur-sm flex-col overflow-hidden border-b lg:border-b-0"
              style={{ background: 'color-mix(in srgb, var(--editor-bg-primary) 90%, transparent)', borderColor: 'var(--editor-border)', borderLeft: '1px solid var(--editor-border)' }}
            >
              <div className="relative z-10 flex-1 overflow-x-auto overflow-y-hidden lg:overflow-x-hidden lg:overflow-y-auto">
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
            </div>
          ) : (
            /* ── New layout: vertical stack with results as main content, step dock at bottom ── */
            <div className="flex-1 flex flex-col min-h-0 lg:h-full">
              {/* Top: Workflow title / controls bar */}
              <div className="shrink-0 px-2 md:px-4 pt-3 pb-1">
                <WorkflowControls
                  currentRequest={currentRequest}
                  initialRequest={initialRequest}
                  currentStepTitle={selectedStepDisplayTitle}
                  isCurrentStepTitleEditable={!isTemplateWorkflow}
                  workflowAction="create"
                  isDropdownOpen={isDropdownOpen}
                  isLoading={isLoading}
                  isSaving={isSaving}
                  isClearing={isClearing}
                  isPublishing={isPublishing}
                  stepsCount={steps.length}
                  hasExecuted={hasExecuted}
                  hasUnsavedChanges={hasUnsavedChanges}
                  saveError={saveError}
                  saveMessage={saveMessage}
                  dropdownRef={dropdownRef}
                  onChangeRequest={(value) => setCurrentRequest(value)}
                  onPrimaryAction={handlePrimaryAction}
                  onToggleDropdown={() => setIsDropdownOpen(!isDropdownOpen)}
                  onSelectAction={() => {}}
                  onSave={handleSaveWorkflow}
                  onClearData={handleClearWorkflowData}
                  onPublish={handlePublishWorkflow}
                  onRenameCurrentStep={handleRenameCurrentStep}
                  onUpdateTemplate={sourceTemplateId ? handleUpdateTemplate : undefined}
                />
              </div>

              {/* Middle: Results panel fills the remaining space (hidden for chat_agent) */}
              {selectedStep?.component_type !== 'chat_agent' ? (
                <div className="flex-1 min-h-0 overflow-y-auto scrollbar-hide">
                  <div className="w-full h-full">
                    <div className="w-full h-full">
                      <ResultsPanel
                        step={selectedStep}
                        mediaFilesForStep={selectedMediaFilesForStep}
                        onMediaToggleSelection={(mediaId) => selectedStep && handleMediaToggleSelection(selectedStep.id, mediaId)}
                        onFileDelete={(fileId) => selectedStep && handleFileDelete(selectedStep.id, fileId)}
                        onRegenerateMedia={(mediaId) => selectedStep && handleRegenerateMedia(selectedStep.id, mediaId)}
                        onHoverPromptIndex={setHoveredPromptIndex}
                        onResultsCountChange={setResultsCount}
                      />
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Bottom: Step configuration dock (fills remaining space for chat_agent) */}
              <div className={selectedStep?.component_type === 'chat_agent' ? 'flex-1 min-h-0 flex flex-col' : 'shrink-0'}>
                {selectedStep ? (
                  <StepCard
                    key={selectedStep.id}
                    step={selectedStep}
                    stepNumber={(visibleSteps.findIndex(s => s.id === selectedStep.id) + 1) || 1}
                    mediaFilesForStep={selectedMediaFilesForStep}
                    activeMediaFileForStep={selectedActiveMediaFileForStep}
                    onSetActiveMediaForStep={(mediaId: string) => setActiveMedia(selectedStep.id, mediaId)}
                    inputMediaForStep={getInputMediaForStep(selectedStep.id)}
                    excludedInputMediaIds={excludedInputMediaByStep[selectedStep.id]}
                    onToggleInputMediaExclusion={(mediaId) => handleToggleInputMediaExclusion(selectedStep.id, mediaId)}
                    onReorderInputMedia={(newOrderIds) => handleReorderInputMedia(selectedStep.id, newOrderIds)}
                    excludedPromptLineIndexes={excludedPromptLineIndexesByStep[selectedStep.id]}
                    onTogglePromptLineExclusion={(promptIndex) => handleTogglePromptLineExclusion(selectedStep.id, promptIndex)}
                    inputValues={stepInputValues[selectedStep.id] || {}}
                    onInputChange={(paramKey: string, value: string) => handleInputChange(selectedStep.id, paramKey, value)}
                    onFilesChange={(files) => handleFilesChange(selectedStep.id, files)}
                    onFileDelete={(fileId) => handleFileDelete(selectedStep.id, fileId)}
                    onMediaToggleSelection={(mediaId) => handleMediaToggleSelection(selectedStep.id, mediaId)}
                    onEdit={() => setEditingStepId(selectedStep.id)}
                    onOpenEditor={() => openEditor(selectedStep)}
                    onManualMaskCreation={() => handleManualMaskCreation(selectedStep)}
                    onActionClick={() => handleActionClick(selectedStep.id, selectedStep)}
                    onCancelExecution={() => cancelExecutionForStep(selectedStep.id)}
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
                    actionError={stepExecutionErrors[selectedStep.id] || uploadErrors[selectedStep.id] || null}
                    executionStatus={stepExecutionStatus[selectedStep.id] || null}
                    hidePreview={true}
                    resultsPanelColumnCount={resultsCount}
                    hoveredPromptIndex={hoveredPromptIndex}
                    analysisPrompts={analysisPromptsMap[selectedStep.id]}
                    dockMode={true}
                    onChatAgentSubmit={(message) => handleChatAgentSubmit(selectedStep.id, message)}
                    onChatAgentApply={() => handleChatAgentApply(selectedStep.id)}
                    onChatAgentDiscard={() => handleChatAgentDiscard(selectedStep.id)}
                    chatAgentLoading={!!chatAgentLoadingByStep[selectedStep.id]}
                    chatAgentError={chatAgentErrorByStep[selectedStep.id] || null}
                  />
                ) : null}
              </div>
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
          router.push('/dashboard/buy-credits')
        } : undefined}
      />
      <PublishWorkflowDialog
        open={publishDialogOpen}
        candidates={publishPreviewCandidates}
        selectedIds={selectedPublishPreviewIds}
        isPublishing={isPublishing}
        onToggleSelect={togglePublishPreviewSelection}
        onClose={() => {
          if (isPublishing) return
          setPublishDialogOpen(false)
        }}
        onConfirm={() => {
          void handleConfirmPublishWorkflow()
        }}
      />
    </>
  );
}

