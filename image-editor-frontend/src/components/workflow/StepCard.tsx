import React, { useState, useEffect, useMemo } from 'react';
import { Step } from '../../types/workflow';
import { UploadedMediaFile } from '../../types/media'; // Assuming path to UploadedMediaFile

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
  onActionClick: () => void;
  onOpenEditor?: () => void;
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
  onActionClick,
  onOpenEditor,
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
  if (step.component_type === 'button_action') {
    
  }

  useEffect(() => {
    setTitle(step.title);
    setDescription(step.description);
    setLocalType(step.component_type);
    // Logic for uploadedPreviews removed as we now use allUploadedMediaFiles directly for previews
  }, [step, isEditing]);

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
                        className={`relative group aspect-square w-24 h-24 rounded-md cursor-pointer border-2 hover:border-indigo-500 transition-all ${activeMediaFileForStep?.id === mediaFile.id ? 'border-indigo-600 ring-2 ring-indigo-500' : 'border-gray-300 dark:border-gray-600'}`}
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
                      className={`inline-flex items-center px-3 py-1.5 border border-transparent text-xs font-medium rounded-md shadow-sm text-white bg-indigo-600 ${isStepDisabled ? 'opacity-50 cursor-not-allowed' : 'hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 cursor-pointer'} transition-colors`}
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
                    className="relative aspect-square w-24 h-24 rounded-md border-2 border-gray-300 dark:border-gray-600 hover:border-indigo-500 transition-all"
                  >
                    <img
                      src={mediaFile.url}
                      alt={mediaFile.name || `Output file ${mediaFile.id}`}
                      title={mediaFile.name}
                      className="w-full h-full object-cover rounded-md shadow-sm"
                    />
                    <div className="absolute bottom-0 right-0 m-1 bg-white/70 dark:bg-gray-800/70 rounded-full p-0.5">
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 text-indigo-600 dark:text-indigo-400" viewBox="0 0 20 20" fill="currentColor">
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
        // Otherwise, render the normal action button
        
        return (
          <div className="mt-4">
            <button
              onClick={onActionClick}
              disabled={isStepDisabled || !!isActionLoading || executionStatus === 'running' || executionStatus === 'success'}
              className={`w-full px-4 py-2 text-white font-semibold rounded-lg shadow-sm focus:outline-none focus:ring-2 focus:ring-offset-2 dark:focus:ring-offset-gray-800 transition-colors duration-150 disabled:cursor-not-allowed 
                ${executionStatus === 'success' ? 'bg-green-500' : ''}
                ${executionStatus === 'error' ? 'bg-red-500 hover:bg-red-600 focus:ring-red-400' : ''}
                ${!executionStatus || executionStatus === 'running' ? 'bg-blue-500 hover:bg-blue-600 focus:ring-blue-400' : ''}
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
                    <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                  </svg>
                  <span>Completed</span>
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
          </div>
        );
      case 'input_text':
        return (
          <div className="space-y-3">
            {step.required_parameters.map((parameter) => (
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
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md shadow-sm focus:outline-none focus:ring-indigo-500 focus:border-indigo-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white sm:text-sm"
                />
              </div>
            ))}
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
        <div className="h-8 w-8 rounded-full bg-indigo-100 dark:bg-indigo-900 flex items-center justify-center mr-4 mt-1 flex-shrink-0">
          <span className="text-indigo-600 dark:text-indigo-400 font-bold">{stepNumber}</span>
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
                  className="px-3 py-1 text-sm bg-indigo-600 hover:bg-indigo-700 text-white rounded-md"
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
                    className="text-gray-500 hover:text-indigo-600 dark:text-gray-400 dark:hover:text-indigo-400 text-sm"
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
