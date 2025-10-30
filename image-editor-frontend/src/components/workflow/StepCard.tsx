import React, { useState, useEffect, useMemo } from 'react';
import { Step } from '../../types/workflow';
import { UploadedMediaFile } from '../../types/media'; // Assuming path to UploadedMediaFile
import { useInpaint } from '../../hooks/useInpaint';

export interface StepCardProps {
  step: Step;
  stepNumber: number;
  isEditing: boolean;
  onEdit: () => void;
  onSave: (id: string, title: string, desc: string) => void;
  onDelete: () => void;
  // Optional: change step type locally (planner will reconcile)
  onChangeType?: (newType: Step["component_type"]) => void;
  inputValues: Record<string, string>;
  onInputChange: (parameterKey: string, value: string) => void;
  mediaFilesForStep?: UploadedMediaFile[]; // New: Media files for this specific step
  activeMediaFileForStep?: UploadedMediaFile | null; // New: The active media file for this step
  onSetActiveMediaForStep?: (mediaId: string) => void; // New: Action to set active media for this step
  onFilesChange: (files: File[]) => void; // For new uploads
  onFileDelete?: (fileId: string) => void; // To delete an uploaded file
  onMediaToggleSelection?: (mediaId: string) => void; // Toggle selection state for Fill outputs
  onActionClick: () => void;
  onOpenEditor?: () => void;
  onManualMaskCreation?: () => void; // New: For manual mask creation option
  validationError?: string; 
  isEditorOpen?: boolean;
  refiningStepId?: string | null;
  allSteps?: Step[];
  isStepDisabledByUpload?: boolean;
  // New: per-step action state for long-running operations
  isActionLoading?: boolean;
  actionError?: string | null;
  executionStatus?: 'running' | 'success' | 'error' | null;
}

export function StepCard({
  step,
  stepNumber,
  isEditing,
  onEdit,
  onSave,
  onDelete,
  onChangeType,
  inputValues,
  onInputChange,
  mediaFilesForStep,
  activeMediaFileForStep,
  onSetActiveMediaForStep,
  onFilesChange,
  onFileDelete,
  onMediaToggleSelection,
  onActionClick,
  onOpenEditor,
  onManualMaskCreation,
  validationError,
  isEditorOpen,
  refiningStepId,
  allSteps,
  isStepDisabledByUpload,
  isActionLoading,
  actionError,
  executionStatus,
}: StepCardProps): React.ReactElement {
  const typeOptions = useMemo(() => (
    [
      { value: 'upload', label: 'Upload' },
      { value: 'input_text', label: 'Input' },
      { value: 'button_action', label: 'Action' },
      { value: 'display_info', label: 'Info' },
      { value: 'download', label: 'Download' },
    ]
  ), []);
  const [title, setTitle] = useState(step.title);
  const [description, setDescription] = useState(step.description);
  const [localType, setLocalType] = useState<Step["component_type"]>(step.component_type);
  // const [uploadedPreviews, setUploadedPreviews] = useState<string[]>([]); // Removed, will use allUploadedMediaFiles directly
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [previewGroupKey, setPreviewGroupKey] = useState<string | null>(null);
  const [showAllModels, setShowAllModels] = useState(false);
  // Group media by generation key for Fill step comparisons
  const previewGroups = useMemo(() => {
    const previewSourceRaw = (Array.isArray((step as any)?.media) && ((step as any).media as any[]).length > 0)
      ? ((step as any).media as any[])
      : (Array.isArray(mediaFilesForStep) ? mediaFilesForStep : []);
    const items = previewSourceRaw.filter((m: any) => !!(m as any)?.before_url);
    const groups: Record<string, any[]> = {};
    for (const it of items) {
      const key = String((it as any)?.gen_group ?? '0');
      if (!groups[key]) groups[key] = [];
      groups[key].push(it);
    }
    // Order groups ascending by numeric value when possible
    const entries = Object.entries(groups).sort((a, b) => {
      const an = Number(a[0]);
      const bn = Number(b[0]);
      if (!Number.isNaN(an) && !Number.isNaN(bn)) return an - bn;
      return String(a[0]).localeCompare(String(b[0]));
    });
    return entries;
  }, [mediaFilesForStep]);
  const previewMediaGroup = useMemo(() => {
    const found = previewGroups.find(([k]) => k === previewGroupKey);
    return found ? (found[1] || []) : [];
  }, [previewGroups, previewGroupKey]);

  const isFillStep = useMemo(() => {
    const t = (step.title || '').toLowerCase();
    const id = (step.id || '').toLowerCase();
    const hasFillParams = Array.isArray(step.required_parameters) && step.required_parameters.some(p => ['provider_id','model_id','prompt'].includes((p.key || '').toString()));
    return step.component_type === 'button_action' && (
      hasFillParams ||
      t.includes('fill or replace background') ||
      t.includes('fill background') ||
      id.includes('fill_background')
    );
  }, [step]);
  const isModelConfigStep = useMemo(() => {
    const t = (step.title || '').toLowerCase();
    const hasModelParams = Array.isArray(step.required_parameters) && step.required_parameters.some(p => ['provider_id','model_id','prompt'].includes((p.key || '').toString()))
    return step.component_type === 'input_text' && (t.includes('ai fill settings') || hasModelParams);
  }, [step]);
  const isUpscaleStep = useMemo(() => {
    const t = (step.title || '').toLowerCase();
    const id = (step.id || '').toLowerCase();
    return (
      t.includes('upscale') || t.includes('super resolution') || t.includes('super-resolution') ||
      id.includes('upscale') || id.includes('super_res')
    );
  }, [step]);
  const isGenerateImagesStep = useMemo(() => {
    const t = (step.title || '').toLowerCase();
    const id = (step.id || '').toLowerCase();
    return step.component_type === 'button_action' && (t.includes('generate images') || id.includes('generate_images'));
  }, [step]);
  const showModelPicker = useMemo(() => (isFillStep || isModelConfigStep || isUpscaleStep || isGenerateImagesStep), [isFillStep, isModelConfigStep, isUpscaleStep, isGenerateImagesStep]);
  const { providers, fetchProviders } = useInpaint();
  useEffect(() => {
    if (isFillStep || isModelConfigStep || isUpscaleStep || isGenerateImagesStep) {
      fetchProviders().catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFillStep, isModelConfigStep, isUpscaleStep, isGenerateImagesStep]);
  useEffect(() => {
    if (!isFillStep && !isModelConfigStep && !isUpscaleStep && !isGenerateImagesStep) return;
    const hasProvider = !!inputValues['provider_id'];
    const hasModel = !!inputValues['model_id'];
    if (!hasProvider && Array.isArray(providers) && providers.length > 0) {
      const preferred = providers.find(p => p.id === 'replicate') || providers[0];
      if (preferred) {
        onInputChange('provider_id', preferred.id);
        const desired = isUpscaleStep ? 'upscale' : (isGenerateImagesStep ? 'generate' : 'inpaint');
        const firstModel = (preferred.models && preferred.models.length > 0) ? preferred.models.find((mm: any) => (mm.default_for || []).includes(desired)) || preferred.models[0] : undefined;
        if (firstModel && !hasModel) onInputChange('model_id', firstModel.id);
      }
    }
  }, [providers, isFillStep, isModelConfigStep, isUpscaleStep, isGenerateImagesStep, inputValues, onInputChange]);

  const isStepDisabled = useMemo(() => {
    if (isEditorOpen || isStepDisabledByUpload) return true;
    if (refiningStepId && allSteps && allSteps.length > 0) {
      const refiningStepIndex = allSteps.findIndex(s => s.id === refiningStepId);
      const currentStepIndex = allSteps.findIndex(s => s.id === step.id);
      if (refiningStepIndex !== -1 && currentStepIndex !== -1 && currentStepIndex > refiningStepIndex) {
        return true;
      }
    }
    return false;
  }, [isEditorOpen, isStepDisabledByUpload, refiningStepId, allSteps, step.id]);

  // Log received step prop
  // console.log(`StepCard [${step.id} - ${step.title}]: Received step props:`, JSON.stringify(step, null, 2));
  const requiresEditor = step.requires_editor_input;
  const editorMode = step.editor_mode;
  const editorPrompt = step.editor_prompt;
  // Heuristic: identify 'Generate Selections' type steps even if the planner didn't set supports_manual_mask_creation
  const isGenerateSelectionsHeuristic = useMemo(() => {
    const t = (step.title || '').toLowerCase();
    const id = (step.id || '').toLowerCase();
    return step.component_type === 'button_action' && (
      id.includes('generate_selections') ||
      id.includes('generate_masks') ||
      (t.includes('generate') && (t.includes('selection') || t.includes('mask')))
    );
  }, [step]);
  if (step.component_type === 'button_action') {
    
  }

  useEffect(() => {
    setTitle(step.title);
    setDescription(step.description);
    setLocalType(step.component_type);
    // Logic for uploadedPreviews removed as we now use allUploadedMediaFiles directly for previews
  }, [step, isEditing]);

  useEffect(() => {
    if (!isPreviewOpen) return;
    const onKey = (e: any) => {
      const len = previewMediaGroup.length;
      if (len === 0) return;
      if (e.key === 'ArrowRight') {
        setPreviewIndex((i) => (i + 1) % len);
      } else if (e.key === 'ArrowLeft') {
        setPreviewIndex((i) => (i - 1 + len) % len);
      } else if (e.key === 'Escape') {
        setIsPreviewOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isPreviewOpen, previewMediaGroup.length]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      let filesArray = Array.from(e.target.files);
      if (step.max_files && filesArray.length > step.max_files) {
        // Optionally, alert the user or handle the error more gracefully
        alert(`You can only upload a maximum of ${step.max_files} file(s).`);
        filesArray = filesArray.slice(0, step.max_files);
      }
      onFilesChange(filesArray);
    }
  };

  const handleSave = () => {
    onSave(step.id, title, description);
  };

  const renderComponentByType = (): React.ReactElement | null => {
    switch (step.component_type) {
      case 'upload':
        return (
          <div className="mt-3">

            {/* Hidden file input, targeted by labels below */}
            <input
              id={`file-upload-input-${step.id}`}
              type="file"
              className="hidden"
              onChange={handleFileUpload}
              multiple={!step.max_files || step.max_files > 1}
              disabled={isStepDisabled}
              accept={step.allowed_file_types ? step.allowed_file_types.map(type => `${type}/*`).join(',') : '*'}
            />

            {/* Display restrictions to the user */}
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
              {step.allowed_file_types ? `Allowed types: ${step.allowed_file_types.join(', ')}. ` : ''}
              {step.max_files ? `Max files: ${step.max_files}.` : ''}
            </p>

            {(!mediaFilesForStep || mediaFilesForStep.length === 0) ? (
              // Initial large dropzone if no files are uploaded
              <label
                htmlFor={`file-upload-input-${step.id}`}
                className={`flex flex-col items-center justify-center w-full h-32 border-2 border-gray-300 border-dashed rounded-lg ${isStepDisabled ? 'cursor-not-allowed bg-gray-100 dark:bg-gray-800' : 'cursor-pointer bg-gray-50 dark:hover:bg-bray-800 dark:bg-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:hover:border-gray-500 dark:hover:bg-gray-600'}`}
              >
                <div className="flex flex-col items-center justify-center pt-5 pb-6">
                  <svg className={`w-8 h-8 mb-4 ${isStepDisabled ? 'text-gray-400 dark:text-gray-500' : 'text-gray-500 dark:text-gray-400'}`} aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 20 16">
                    <path stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 13h3a3 3 0 0 0 0-6h-.025A5.56 5.56 0 0 0 16 6.5 5.5 5.5 0 0 0 5.207 5.021C5.137 5.017 5.071 5 5 5a4 4 0 0 0 0 8h2.167M10 15V6m0 0L8 8m2-2 2 2"/>
                  </svg>
                  <p className={`mb-2 text-sm ${isStepDisabled ? 'text-gray-400 dark:text-gray-500' : 'text-gray-500 dark:text-gray-400'}`}>
                    <span className="font-semibold">Click to upload</span> or drag and drop
                  </p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    Images or documents
                  </p>
                </div>
              </label>
            ) : (
              // Previews and 'Add More Files' button if files are already uploaded
              <div className="mt-2">
                <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Uploaded Media:</h4>
                {mediaFilesForStep && mediaFilesForStep.length > 0 && (
                  <div className="flex flex-wrap gap-3 mb-3">
                    {mediaFilesForStep.map((mediaFile) => (
                      <div 
                        key={mediaFile.id} 
                        className={`relative group aspect-square w-24 h-24 rounded-md cursor-pointer border-2 transition-all ${activeMediaFileForStep?.id === mediaFile.id ? 'border-gray-600 ring-2 ring-gray-500' : 'border-gray-300 dark:border-gray-600 hover:border-gray-500'}`}
                        onClick={() => !isStepDisabled && onSetActiveMediaForStep && onSetActiveMediaForStep(mediaFile.id)}
                      >
                        {onFileDelete && (
                          <button 
                            onClick={(e) => { 
                              e.stopPropagation(); 
                              onFileDelete(mediaFile.id); 
                            }} 
                            className="absolute top-0 right-0 z-10 p-0.5 bg-red-600 text-white rounded-full opacity-0 group-hover:opacity-100 transition-opacity duration-200 hover:bg-red-700 -mt-1 -mr-1"
                            aria-label="Delete file"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                            </svg>
                          </button>
                        )}
                        <img 
                          src={mediaFile.url} 
                          alt={mediaFile.name || `Uploaded file ${mediaFile.id}`}
                          title={mediaFile.name}
                          className="w-full h-full object-cover rounded-md shadow-sm"
                        />
                        {activeMediaFileForStep?.id === mediaFile.id && (
                          <div className="absolute inset-0 flex items-center justify-center bg-black bg-opacity-30 rounded-md">
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8 text-white" viewBox="0 0 20 20" fill="currentColor">
                              <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                            </svg>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <div className="mt-3 flex justify-start">
                  {(!step.max_files || (mediaFilesForStep && mediaFilesForStep.length < step.max_files)) && (
                    <label 
                      htmlFor={`file-upload-input-${step.id}`}
                      className={`inline-flex items-center px-3 py-1.5 border border-transparent text-xs font-medium rounded-md shadow-sm text-white bg-gray-700 ${isStepDisabled ? 'opacity-50 cursor-not-allowed' : 'hover:bg-gray-600 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500 cursor-pointer'} transition-colors`}
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" className="-ml-0.5 mr-1.5 h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                      </svg>
                      {step.max_files === 1 ? 'Change Upload' : 'Add More Files'}
                    </label>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      case 'editor_input':
        // Editor-only step: UI to open the editor is rendered below based on requires_editor_input
        // Return null here to avoid the 'Unknown component type' warning block
        return null;
      case 'download':
        return (
          <div className="mt-3">
            {mediaFilesForStep && mediaFilesForStep.length > 0 ? (
              <div className="flex flex-wrap gap-3">
                {mediaFilesForStep.map((mediaFile) => (
                  <a
                    key={mediaFile.id}
                    href={mediaFile.url}
                    download
                    target="_blank"
                    rel="noopener noreferrer"
                    className="relative aspect-square w-24 h-24 rounded-md border-2 border-gray-300 dark:border-gray-600 hover:border-gray-500 transition-all"
                  >
                    <img
                      src={mediaFile.url}
                      alt={mediaFile.name || `Output file ${mediaFile.id}`}
                      title={mediaFile.name}
                      className="w-full h-full object-cover rounded-md shadow-sm"
                    />
                    <div className="absolute bottom-0 right-0 m-1 bg-white/70 dark:bg-gray-800/70 rounded-full p-0.5">
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 text-gray-400" viewBox="0 0 20 20" fill="currentColor">
                        <path fillRule="evenodd" d="M3 5a2 2 0 012-2h10a2 2 0 012 2v6a2 2 0 01-2 2h-3l-2 3-2-3H5a2 2 0 01-2-2V5z" clipRule="evenodd" />
                      </svg>
                    </div>
                  </a>
                ))}
              </div>
            ) : (
              <p className="text-sm text-gray-500 dark:text-gray-400">No output files generated.</p>
            )}
          </div>
        );
      case 'button_action':
        if (requiresEditor && onOpenEditor) {
          // If editor input is required, this button's job is to open the editor.
          
          return (
            <div className="mt-4">
              <button
                onClick={onOpenEditor} 
                className="w-full px-4 py-2 bg-green-500 hover:bg-green-600 text-white font-semibold rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-green-400 focus:ring-offset-2 dark:focus:ring-offset-gray-800 transition-colors duration-150"
              >
                {editorPrompt || step.title || 'Provide Input'}
              </button>
            </div>
          );
        }

        if (onManualMaskCreation && (step.supports_manual_mask_creation || isGenerateSelectionsHeuristic)) {
          return (
            <div className="mt-4">
              <button
                onClick={onManualMaskCreation}
                disabled={isStepDisabled || !!isActionLoading || executionStatus === 'running'}
                className="w-full px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white font-semibold rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-gray-500 focus:ring-offset-2 dark:focus:ring-offset-gray-800 transition-colors duration-150 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Create Selections Manually
              </button>
            </div>
          );
        }

        // Otherwise, render the normal action button
        
        return (
          <div className="mt-4">
            {showModelPicker && (
              <><div className="mb-3 grid grid-cols-1 md:grid-cols-2 gap-2">
                <div>
                  <label htmlFor={`provider-${step.id}`} className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">Provider</label>
                  <select
                    id={`provider-${step.id}`}
                    value={inputValues['provider_id'] || ''}
                    onChange={(e) => {
                      const pid = e.target.value;
                      onInputChange('provider_id', pid);
                      try {
                        const p = (providers || []).find((x: any) => x.id === pid);
                        const desired = isUpscaleStep ? 'upscale' : 'inpaint';
                        const m = p && p.models && p.models.length ? (p.models.find((mm: any) => (mm.default_for || []).includes(desired)) || p.models[0]) : null;
                        if (m) onInputChange('model_id', m.id);
                      } catch { }
                    } }
                    className="w-full px-2 py-1 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-xs"
                  >
                    <option value="" disabled>Select a provider</option>
                    {(providers || []).map((p: any) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor={`model-${step.id}`} className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">Model</label>
                  <select
                    id={`model-${step.id}`}
                    value={inputValues['model_id'] || ''}
                    onChange={(e) => onInputChange('model_id', e.target.value)}
                    className="w-full px-2 py-1 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-xs"
                  >
                    {(() => {
                      const pid = inputValues['provider_id'];
                      const p = (providers || []).find((x: any) => x.id === pid) || (providers || [])[0];
                      const allModels = (p && Array.isArray(p.models)) ? p.models : [];
                      const desiredModes: string[] = isUpscaleStep ? ['upscale'] : (isGenerateImagesStep ? ['generate','txt2img','text','text-to-image'] : ['inpaint','edit']);
                      const models = showAllModels || isGenerateImagesStep ? allModels : allModels.filter((m: any) => Array.isArray(m?.modes) && m.modes.some((mm: string) => desiredModes.includes(mm)));
                      return models.map((m: any) => (
                        <option key={m.id} value={m.id}>{m.name || m.id}</option>
                      ));
                    })()}
                  </select>
                </div>
              </div>{!isUpscaleStep && (<div className="md:col-span-1">
                  <label htmlFor={`${isGenerateImagesStep ? `prompts-${step.id}` : `prompt-${step.id}`}`} className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">{isGenerateImagesStep ? 'Prompts (one per line)' : 'Prompt'}</label>
                  <textarea
                    id={`${isGenerateImagesStep ? `prompts-${step.id}` : `prompt-${step.id}`}`}
                    value={isGenerateImagesStep ? (inputValues['prompts'] || '') : (inputValues['prompt'] || '')}
                    onChange={(e) => onInputChange(isGenerateImagesStep ? 'prompts' : 'prompt', e.target.value)}
                    placeholder={isGenerateImagesStep ? 'Write each prompt on a new line' : 'Describe the new background'}
                    className="w-full px-2 py-1 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-xs" />
                </div>)}</>
              
            )}
            {showModelPicker && (
              <div className="mt-2 flex items-center gap-2">
                <input
                  id={`show-all-models-${step.id}`}
                  type="checkbox"
                  checked={showAllModels}
                  onChange={(e) => setShowAllModels(e.target.checked)}
                  className="h-3 w-3 text-gray-600 border-gray-300 rounded"
                />
                <label htmlFor={`show-all-models-${step.id}`} className="text-xs text-gray-500 dark:text-gray-400">Show all models</label>
              </div>
            )}
            <button
              onClick={onActionClick}
              disabled={isStepDisabled || !!isActionLoading || executionStatus === 'running'}
              className={`w-full px-4 py-2 text-white font-semibold rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-offset-2 dark:focus:ring-offset-gray-800 transition-colors duration-150 disabled:cursor-not-allowed 
                ${executionStatus === 'success' ? 'bg-emerald-600 hover:bg-emerald-500 focus:ring-emerald-400' : ''}
                ${executionStatus === 'error' ? 'bg-red-500 hover:bg-red-600 focus:ring-red-400' : ''}
                ${!executionStatus || executionStatus === 'running' ? 'bg-gray-700 hover:bg-gray-600 focus:ring-gray-500' : ''}
                ${executionStatus === 'running' || isActionLoading ? 'disabled:opacity-75' : 'disabled:opacity-50'}`
              }
            >
              {isActionLoading || executionStatus === 'running' ? (
                <span className="flex items-center justify-center gap-2">
                  <svg className="animate-spin h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path>
                  </svg>
                  <span>{step.title}...</span>
                </span>
              ) : executionStatus === 'success' ? (
                 <span className="flex items-center justify-center gap-2">
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M4 4a1 1 0 011 1v3a1 1 0 102 0V6.414l2.293 2.293a1 1 0 001.414-1.414L8.414 5H10a1 1 0 100-2H5a1 1 0 00-1 1zm12 12a1 1 0 01-1 1h-5a1 1 0 110-2h1.586l-2.293-2.293a1 1 0 011.414-1.414L14 13.586V12a1 1 0 112 0v4z" clipRule="evenodd" />
                  </svg>
                  <span>Generate Again</span>
                </span>
              ) : executionStatus === 'error' ? (
                <span className="flex items-center justify-center gap-2">
                   <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                     <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                   </svg>
                  <span>Error - Retry?</span>
                </span>
              ) : (
                <span>{step.title}</span>
              )}
            </button>
            {(isActionLoading || executionStatus === 'running') && (
              <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">Executing action. This may take a moment...</p>
            )}
            {(actionError || executionStatus === 'error') && !isActionLoading && executionStatus !== 'running' && (
              <p className="mt-2 text-xs text-red-600 dark:text-red-400">{actionError || 'An error occurred during execution.'}</p>
            )}

            {/* Before/After preview for AI Fill, grouped by generation rows */}
            {previewGroups.length > 0 && (
              <div className="mt-5">
                <div className="flex items-center justify-between mb-2">
                  <h4 className="text-sm font-medium text-gray-800 dark:text-gray-200">Before / After</h4>
                  {(() => {
                    const allItems = previewGroups.flatMap(([_, items]) => items);
                    const selectedCount = allItems.filter((m: any) => (m as any)?.selected).length;
                    const totalCount = allItems.length;
                    return selectedCount > 0 ? (
                      <span className="text-xs px-2 py-1 bg-gray-800 text-gray-300 rounded-full font-medium">
                        {selectedCount} of {totalCount} selected
                      </span>
                    ) : totalCount > 0 ? (
                      <span className="text-xs px-2 py-1 bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400 rounded-full">
                        Select images to continue
                      </span>
                    ) : null;
                  })()}
                </div>
                <div className="space-y-4">
                  {previewGroups.map(([gkey, items], gi) => {
                    const firstItem = items[0];
                    const meta = (firstItem as any)?.metadata;
                    return (
                    <div key={gkey} className="space-y-2">
                      <div className="flex items-center justify-between">
                        <div className="text-xs text-gray-500 dark:text-gray-400">Generation {gi + 1}</div>
                        {meta && (
                          <div className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-2">
                            <span className="font-medium">{meta.model_id?.split('/').pop() || meta.model_id}</span>
                            
                          </div>
                        )}
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {items.map((m: any, i: number) => (
                          <div key={m.id} className="relative border border-gray-200 dark:border-gray-700 rounded-md overflow-hidden group">
                            {(m as any)?.selected && (
                              <div className="absolute top-2 right-2 z-20 bg-gray-700 text-white rounded-full p-1">
                                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                  <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                                </svg>
                              </div>
                            )}
                            <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity z-10 flex items-center justify-center gap-3">
                              <button
                                onClick={() => { setPreviewGroupKey(String(gkey)); setPreviewIndex(i); setIsPreviewOpen(true); }}
                                className="px-3 py-2 bg-white/90 hover:bg-white text-gray-900 rounded-md text-sm font-medium flex items-center gap-1"
                              >
                                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                  <path d="M10 12a2 2 0 100-4 2 2 0 000 4z" />
                                  <path fillRule="evenodd" d="M.458 10C1.732 5.943 5.522 3 10 3s8.268 2.943 9.542 7c-1.274 4.057-5.064 7-9.542 7S1.732 14.057.458 10zM14 10a4 4 0 11-8 0 4 4 0 018 0z" clipRule="evenodd" />
                                </svg>
                                Preview
                              </button>
                              {onMediaToggleSelection && (
                                <button
                                  onClick={() => onMediaToggleSelection(m.id)}
                                  className={`px-3 py-2 rounded-md text-sm font-medium flex items-center gap-1 ${
                                    (m as any)?.selected 
                                      ? 'bg-gray-700 hover:bg-gray-600 text-white' 
                                      : 'bg-white/90 hover:bg-white text-gray-900'
                                  }`}
                                >
                                  {(m as any)?.selected ? (
                                    <>
                                      <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                        <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                                      </svg>
                                      Selected
                                    </>
                                  ) : (
                                    <>
                                      <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                        <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-11a1 1 0 10-2 0v3.586L7.707 9.293a1 1 0 00-1.414 1.414l3 3a1 1 0 001.414 0l3-3a1 1 0 00-1.414-1.414L11 10.586V7z" clipRule="evenodd" />
                                      </svg>
                                      Select
                                    </>
                                  )}
                                </button>
                              )}
                            </div>
                            <div className="grid grid-cols-2 cursor-pointer" onClick={() => { setPreviewGroupKey(String(gkey)); setPreviewIndex(i); setIsPreviewOpen(true); }}>
                              <div className="p-2 bg-gray-50 dark:bg-gray-800">
                                <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">Before</div>
                                <img src={m.before_url} alt="Before" className="w-full h-40 object-cover rounded" />
                              </div>
                              <div className="p-2 bg-gray-50 dark:bg-gray-800">
                                <div className="text-xs text-gray-500 dark:text-gray-400 mb-1">After</div>
                                <img src={m.url} alt="After" className="w-full h-40 object-cover rounded" />
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );})}
                </div>
                {isPreviewOpen && previewMediaGroup.length > 0 && (
                  <div className="fixed inset-0 z-50">
                    <div className="absolute inset-0 bg-black/80" onClick={() => setIsPreviewOpen(false)} />
                    <div className="absolute inset-0 flex items-center justify-center p-4">
                      <div className="relative max-w-5xl w-full">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-gray-900 p-3 rounded-lg">
                          <div>
                            <div className="text-xs text-gray-300 mb-1">Before</div>
                            <img src={(previewMediaGroup[previewIndex] as any)?.before_url} alt="Before" className="w-full max-h-[70vh] object-contain rounded" />
                          </div>
                          <div>
                            <div className="text-xs text-gray-300 mb-1">After</div>
                            <img src={(previewMediaGroup[previewIndex] as any)?.url} alt="After" className="w-full max-h-[70vh] object-contain rounded" />
                          </div>
                        </div>
                        <button
                          className="absolute left-0 top-1/2 -translate-y-1/2 p-3 bg-white/20 hover:bg-white/30 text-white rounded-full"
                          onClick={(e) => { e.stopPropagation(); const len = previewMediaGroup.length; if (len) setPreviewIndex((i) => (i - 1 + len) % len); }}
                          aria-label="Previous"
                        >
                          <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
                        </button>
                        <button
                          className="absolute right-0 top-1/2 -translate-y-1/2 p-3 bg-white/20 hover:bg-white/30 text-white rounded-full"
                          onClick={(e) => { e.stopPropagation(); const len = previewMediaGroup.length; if (len) setPreviewIndex((i) => (i + 1) % len); }}
                          aria-label="Next"
                        >
                          <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                        </button>
                        <button
                          className="absolute top-0 right-0 mt-2 mr-2 p-2 bg-white/20 hover:bg-white/30 text-white rounded"
                          onClick={() => setIsPreviewOpen(false)}
                          aria-label="Close"
                        >
                          <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      case 'input_text':
        if (isModelConfigStep) {
          const remainingParams = (step.required_parameters || []).filter(p => !['provider_id','model_id','prompt'].includes((p.key || '').toString()));
          return (
            <div className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                <div>
                  <label htmlFor={`provider-${step.id}`} className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">Provider</label>
                  <select
                    id={`provider-${step.id}`}
                    value={inputValues['provider_id'] || ''}
                    onChange={(e) => {
                      const pid = e.target.value;
                      onInputChange('provider_id', pid);
                      try {
                        const p = (providers || []).find((x: any) => x.id === pid);
                        const m = p && p.models && p.models.length ? (p.models.find((mm: any) => (mm.default_for || []).includes('inpaint')) || p.models[0]) : null;
                        if (m) onInputChange('model_id', m.id);
                      } catch {}
                    }}
                    className="w-full px-2 py-1 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-xs"
                  >
                    <option value="" disabled>Select a provider</option>
                    {(providers || []).map((p: any) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor={`model-${step.id}`} className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">Model</label>
                  <select
                    id={`model-${step.id}`}
                    value={inputValues['model_id'] || ''}
                    onChange={(e) => onInputChange('model_id', e.target.value)}
                    className="w-full px-2 py-1 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-xs"
                  >
                    {(() => {
                      const pid = inputValues['provider_id'];
                      const p = (providers || []).find((x: any) => x.id === pid) || (providers || [])[0];
                      const models = (p && Array.isArray(p.models)) ? p.models : [];
                      return models.map((m: any) => (
                        <option key={m.id} value={m.id}>{m.name || m.id}</option>
                      ));
                    })()}
                  </select>
                </div>
                <div className="md:col-span-1">
                  <label htmlFor={`prompt-${step.id}`} className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">Prompt</label>
                  <input
                    id={`prompt-${step.id}`}
                    type="text"
                    value={inputValues['prompt'] || ''}
                    onChange={(e) => onInputChange('prompt', e.target.value)}
                    placeholder="Describe the new background"
                    className="w-full px-2 py-1 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-white text-xs"
                  />
                </div>
              </div>
              {remainingParams.map((parameter) => (
                <div key={parameter.key}>
                  <label htmlFor={parameter.key} className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    {parameter.label}
                  </label>
                  <input
                    type="text"
                    id={parameter.key}
                    name={parameter.key}
                    value={inputValues[parameter.key] || ''}
                    onChange={(e) => onInputChange(parameter.key, e.target.value)}
                    placeholder={`Enter ${parameter.label.toLowerCase()}`}
                    className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm focus:outline-none focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white sm:text-sm"
                  />
                </div>
              ))}
            </div>
          );
        }
        return (
          <div className="space-y-3">
            {step.required_parameters.map((parameter) => {
              // Use textarea for prompt fields that mention multiple images/prompts
              const isMultiLinePrompt = (
                (parameter.key === 'prompt' || parameter.key === 'prompt_per_image') &&
                (parameter.label.toLowerCase().includes('each image') || 
                 parameter.label.toLowerCase().includes('separate prompt') ||
                 parameter.label.toLowerCase().includes('per image') ||
                 parameter.label.toLowerCase().includes('line break'))
              );
              
              return (
                <div key={parameter.key}>
                  <label htmlFor={parameter.key} className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    {parameter.label}
                  </label>
                  {isMultiLinePrompt ? (
                    <textarea
                      id={parameter.key}
                      name={parameter.key}
                      value={inputValues[parameter.key] || ''}
                      onChange={(e) => onInputChange(parameter.key, e.target.value)}
                      placeholder="Enter one prompt per line for each image"
                      rows={3}
                      className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm focus:outline-none focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white sm:text-sm"
                    />
                  ) : (
                    <input
                      type="text"
                      id={parameter.key}
                      name={parameter.key}
                      value={inputValues[parameter.key] || ''}
                      onChange={(e) => onInputChange(parameter.key, e.target.value)}
                      placeholder={`Enter ${parameter.label.toLowerCase()}`}
                      className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm focus:outline-none focus:ring-gray-500 focus:border-gray-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white sm:text-sm"
                    />
                  )}
                </div>
              );
            })}
          </div>
        );
      case 'display_info':
        return (
          <div className="mt-3 p-3 bg-gray-50 dark:bg-gray-700 rounded-md">
            <h4 className="text-md font-semibold text-gray-800 dark:text-gray-200">{step.title}</h4>
            <p className="text-sm text-gray-600 dark:text-gray-400">{step.description}</p>
          </div>
        );
      default:
        return (
          <div className="mt-3 p-3 bg-yellow-50 dark:bg-yellow-700 rounded-md">
            <p className="text-sm text-yellow-700 dark:text-yellow-200">Unknown component type: {step.component_type}</p>
          </div>
        );
    }
  };

  return (
        <div className={`bg-white dark:bg-gray-800 rounded-lg shadow border border-gray-100 dark:border-gray-700 overflow-hidden ${isStepDisabled ? 'opacity-50' : ''}`}>
      <div className="flex items-start p-4">
        <div className="h-8 w-8 rounded-full bg-gray-800 flex items-center justify-center mr-4 mt-1 flex-shrink-0">
          <span className="text-gray-200 font-bold">{stepNumber}</span>
        </div>
        <div className="flex-1">
          {isEditing ? (
            <div className="space-y-3">
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                placeholder="Step Title"
              />
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-900 dark:text-white h-24"
                placeholder="Step Description"
              />
              <div className="flex justify-end space-x-2">
                <button
                  onClick={() => {
                    setTitle(step.title);
                    setDescription(step.description);
                    onEdit();
                  }}
                  className="px-3 py-1 text-sm border border-gray-300 dark:border-gray-600 rounded-md text-gray-700 dark:text-gray-300"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSave}
                  className="px-3 py-1 text-sm bg-gray-700 hover:bg-gray-600 text-white rounded-md"
                >
                  Save
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white">{step.title}</h3>
                <div className="flex items-center space-x-2 ml-4">
                  {/* Change type control */}
                  {onChangeType && (
                    <div className="flex items-center space-x-1">
                      <label htmlFor={`type-${step.id}`} className="sr-only">Change type</label>
                      <select
                        id={`type-${step.id}`}
                        value={localType}
                        onChange={(e) => {
                          const newVal = e.target.value as Step["component_type"]; 
                          setLocalType(newVal);
                          onChangeType(newVal);
                        }}
                        className="text-xs px-2 py-1 border border-gray-300 dark:border-gray-600 rounded-md bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200"
                      >
                        {typeOptions.map(opt => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  <button 
                    onClick={onEdit} 
                    className="text-gray-500 hover:text-gray-300 dark:text-gray-400 dark:hover:text-gray-200 text-sm"
                  >
                    Edit
                  </button>
                  <button 
                    onClick={onDelete} 
                    className="text-gray-500 hover:text-red-600 dark:text-gray-400 dark:hover:text-red-600 text-sm"
                  >
                    Delete
                  </button>
                </div>
              </div>
              <p className="mt-1 text-gray-600 dark:text-gray-400">{step.description}</p>
              {renderComponentByType()}
              {validationError && (
                <div className="mt-3 p-2 bg-red-50 dark:bg-red-900/20 border border-red-100 dark:border-red-800 rounded-md">
                  <p className="text-sm text-red-600 dark:text-red-400 flex items-center">
                    <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                    </svg>
                    {validationError}
                  </p>
                </div>
              )}
              {requiresEditor && onOpenEditor && step.component_type !== 'button_action' && (
                <div className="mt-4">
                  <button
                    onClick={onOpenEditor}
                    disabled={isStepDisabled}
                    className="w-full px-4 py-2 bg-green-500 hover:bg-green-600 text-white font-semibold rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-green-400 focus:ring-offset-2 dark:focus:ring-offset-gray-800 transition-colors duration-150 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {editorPrompt || 'Provide Input'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
