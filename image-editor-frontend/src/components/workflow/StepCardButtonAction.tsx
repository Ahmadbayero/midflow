import React from 'react';
import { createPortal } from 'react-dom';
import { Step } from '../../types/workflow';
import { UploadedMediaFile } from '../../types/media';
import { inferWorkflowDisplayStepKind } from '../../lib/workflowStepPresentation';
import { getEditorCtaLabel } from '../../lib/workflowStepPresentation';
import { StepCardRichSelect as RichSelect, type RichSelectGroup, type RichSelectOption } from './StepCardRichSelect';

type AnalysisPrompts = {
  imagePrompts: string[];
  videoPrompts: string[];
};

type StepCardButtonActionProps = {
  step: Step;
  normalizedTitle: string;
  editorPrompt?: string;
  requiresEditor?: boolean;
  onOpenEditor?: () => void;
  onManualMaskCreation?: () => void;
  isGenerateSelectionsHeuristic: boolean;
  isStepDisabled: boolean;
  isActionLoading?: boolean;
  executionStatus?: string | null;
  isTtsStep: boolean;
  ttsSupportsVoiceChange: boolean;
  inputMediaForStep?: UploadedMediaFile[];
  excludedInputMediaIds?: Set<string>;
  onToggleInputMediaExclusion?: (id: string) => void;
  onReorderInputMedia?: (newOrderIds: string[]) => void;
  handleInputMediaDragStart: (id: string) => void;
  handleInputMediaDropOn: (id: string) => void;
  handleInputMediaDragEnd: () => void;
  draggingInputMediaId: string | null;
  resolveMediaUrl: (p?: string) => string;
  preferredMediaSrc: (m: any) => string;
  handleMediaLoadError: (e: React.SyntheticEvent<HTMLImageElement | HTMLVideoElement | HTMLAudioElement>) => void;
  voiceDropdownGroups: RichSelectGroup[];
  inputValues: Record<string, any>;
  onInputChange: (key: string, value: any) => void;
  isLoadingVoices: boolean;
  voiceError?: string | null;
  hasSelectedInputMedia: boolean;
  setGraphDirty: (dirty: boolean) => void;
  onActionClick: () => void;
  renderActionDock: (content: React.ReactNode, renderFixedDock?: boolean) => React.ReactElement;
  onCancelExecution?: () => void;
  showModelPicker: boolean;
  topControlsContainerRef: React.RefObject<HTMLDivElement | null>;
  selectableProviders: any[];
  providerDropdownOptions: RichSelectOption[];
  modelDropdownGroups: RichSelectGroup[];
  advancedParams: any[];
  isModelDisabledForCurrentContext: (model: any) => boolean;
  shouldSplitTopControlRows: boolean;
  aspectRatioOptions: any[];
  aspectRatioDropdownOptions: RichSelectOption[];
  selectedAspectRatioValue: string;
  durationParam: any;
  durationOptions: any[];
  durationDropdownOptions: RichSelectOption[];
  selectedDurationValue: string;
  resolutionParam: any;
  resolutionOptions: any[];
  resolutionDropdownOptions: RichSelectOption[];
  selectedResolutionValue: string;
  resolutionControlTitle: string;
  resolutionControlWidth: string;
  outputQualityParam: any;
  outputQualityOptions: any[];
  outputQualityDropdownOptions: RichSelectOption[];
  selectedOutputQualityValue: string;
  outputQualityControlWidth: string;
  shouldShowAdvancedButton: boolean;
  setIsAdvancedOpen: (open: boolean) => void;
  isVideoLipsyncStep: boolean;
  isAutoCaptionStep: boolean;
  isAnalysisStep: boolean;
  wantsPrompt: boolean;
  promptParamKeys: string[];
  requiredParameters: any[];
  excludedPromptLineIndexes?: Set<number>;
  onTogglePromptLineExclusion?: (index: number) => void;
  hoveredPromptIndex?: number | null;
  isVideoStyleStep: boolean;
  isVideoStep: boolean;
  videoStyleClientPlan: any;
  setIsVideoStyleConfirmOpen: (open: boolean) => void;
  analysisPrompts?: AnalysisPrompts;
  hidePreview: boolean;
  previewGroups: Array<[string, any[]]>;
  previewMediaGroup: any[];
  previewIndex: number;
  setPreviewIndex: React.Dispatch<React.SetStateAction<number>>;
  setPreviewGroupKey: (key: string) => void;
  setIsPreviewOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isPreviewOpen: boolean;
  mounted: boolean;
  isAudioStep: boolean;
  onMediaToggleSelection?: (id: string) => void;
  onFileDelete?: (id: string) => void;
  softPromptNewline: string;
  ttsVoiceCatalogKind?: 'eleven_v3' | 'qwen' | 'gemini';
};

export function StepCardButtonAction({
  step,
  normalizedTitle,
  editorPrompt,
  requiresEditor,
  onOpenEditor,
  onManualMaskCreation,
  isGenerateSelectionsHeuristic,
  isStepDisabled,
  isActionLoading,
  executionStatus,
  isTtsStep,
  ttsSupportsVoiceChange,
  inputMediaForStep,
  excludedInputMediaIds,
  onToggleInputMediaExclusion,
  onReorderInputMedia,
  handleInputMediaDragStart,
  handleInputMediaDropOn,
  handleInputMediaDragEnd,
  draggingInputMediaId,
  resolveMediaUrl,
  preferredMediaSrc,
  handleMediaLoadError,
  voiceDropdownGroups,
  inputValues,
  onInputChange,
  isLoadingVoices,
  voiceError,
  hasSelectedInputMedia,
  setGraphDirty,
  onActionClick,
  renderActionDock,
  onCancelExecution,
  showModelPicker,
  topControlsContainerRef,
  selectableProviders,
  providerDropdownOptions,
  modelDropdownGroups,
  advancedParams,
  isModelDisabledForCurrentContext,
  shouldSplitTopControlRows,
  aspectRatioOptions,
  aspectRatioDropdownOptions,
  selectedAspectRatioValue,
  durationParam,
  durationOptions,
  durationDropdownOptions,
  selectedDurationValue,
  resolutionParam,
  resolutionOptions,
  resolutionDropdownOptions,
  selectedResolutionValue,
  resolutionControlTitle,
  resolutionControlWidth,
  outputQualityParam,
  outputQualityOptions,
  outputQualityDropdownOptions,
  selectedOutputQualityValue,
  outputQualityControlWidth,
  shouldShowAdvancedButton,
  setIsAdvancedOpen,
  isVideoLipsyncStep,
  isAutoCaptionStep,
  isAnalysisStep,
  wantsPrompt,
  promptParamKeys,
  requiredParameters,
  excludedPromptLineIndexes,
  onTogglePromptLineExclusion,
  hoveredPromptIndex,
  isVideoStyleStep,
  isVideoStep,
  videoStyleClientPlan,
  setIsVideoStyleConfirmOpen,
  analysisPrompts,
  hidePreview,
  previewGroups,
  previewMediaGroup,
  previewIndex,
  setPreviewIndex,
  setPreviewGroupKey,
  setIsPreviewOpen,
  isPreviewOpen,
  mounted,
  isAudioStep,
  onMediaToggleSelection,
  onFileDelete,
  softPromptNewline,
  ttsVoiceCatalogKind,
}: StepCardButtonActionProps): React.ReactElement {
  const editorCtaLabel = getEditorCtaLabel(step);
  if (requiresEditor && onOpenEditor) {
    return (
      <div className="mt-4">
        <button onClick={onOpenEditor} className="w-full editor-btn-primary editor-glass-accent">
          <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
          </svg>
          {editorCtaLabel || editorPrompt || normalizedTitle || 'Open Editor'}
        </button>
      </div>
    );
  }

  if (onManualMaskCreation && (step.supports_manual_mask_creation || isGenerateSelectionsHeuristic)) {
    return (
      <div className="mt-4">
        <button onClick={onManualMaskCreation} disabled={isStepDisabled || !!isActionLoading || executionStatus === 'running'} className="w-full editor-btn-secondary">
          <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6zM16 13a1 1 0 011-1h2a1 1 0 011 1v6a1 1 0 01-1 1h-2a1 1 0 01-1-1v-6z" />
          </svg>
          Create Selections Manually
        </button>
      </div>
    );
  }

  if (isTtsStep) {
    return (
      <div className="mt-4 space-y-4">
        {ttsSupportsVoiceChange && inputMediaForStep && inputMediaForStep.length > 0 && (
          <div className="mb-5 p-4 rounded-lg" style={{ background: 'var(--editor-bg-tertiary)' }}>
            <div className="flex items-center justify-between mb-3">
              <h4 className="section-header mb-0">Input Media ({inputMediaForStep.filter(m => !excludedInputMediaIds?.has(m.id)).length} of {inputMediaForStep.length} selected)</h4>
              <span className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>Click to exclude from voice changing</span>
            </div>
            <div className="flex flex-wrap gap-3">
              {inputMediaForStep.map((mediaFile) => {
                const isExcluded = excludedInputMediaIds?.has(mediaFile.id);
                const tRaw = mediaFile.type || '';
                const t = String(tRaw || '').toLowerCase();
                const pathLower = String(mediaFile.serverFilePath || mediaFile.url || mediaFile.name || '').toLowerCase();
                const looksVideoByExt = pathLower.endsWith('.mp4') || pathLower.endsWith('.webm') || pathLower.endsWith('.mov');
                const looksAudioByExt = pathLower.endsWith('.mp3') || pathLower.endsWith('.wav') || pathLower.endsWith('.m4a') || pathLower.endsWith('.ogg');
                const isVideoItem = t.startsWith('video') || looksVideoByExt;
                const isAudioItem = t.startsWith('audio') || looksAudioByExt;
                const src = resolveMediaUrl(preferredMediaSrc(mediaFile as any));
                return (
                  <div key={mediaFile.id} className={`media-thumb w-20 h-20 ${isExcluded ? 'media-thumb-excluded' : ''}`} draggable={!!onReorderInputMedia} onDragStart={() => handleInputMediaDragStart(mediaFile.id)} onDragOver={(e) => { if (!draggingInputMediaId) return; e.preventDefault(); }} onDrop={() => handleInputMediaDropOn(mediaFile.id)} onDragEnd={handleInputMediaDragEnd} onClick={() => onToggleInputMediaExclusion && onToggleInputMediaExclusion(mediaFile.id)} title={isExcluded ? 'Click to include in voice changing' : 'Click to exclude from voice changing'}>
                    {isVideoItem ? <video src={src} className="w-full h-full object-cover pointer-events-none" playsInline muted loop onError={handleMediaLoadError} draggable={false} /> : isAudioItem ? <div className="w-full h-full flex items-center justify-center px-1 pointer-events-none"><audio src={src} className="w-full" controls onError={handleMediaLoadError} /></div> : <img src={src} alt={mediaFile.name || `Input file ${mediaFile.id}`} className="w-full h-full object-cover pointer-events-none" onError={handleMediaLoadError} draggable={false} />}
                    {isExcluded && <div className="absolute inset-0 flex items-center justify-center bg-red-500/40 rounded-lg"><svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 text-red-400" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg></div>}
                    {!isExcluded && <div className="absolute top-1.5 right-1.5 rounded-full p-0.5 opacity-0 group-hover:opacity-100 transition-opacity" style={{ background: 'var(--editor-text-muted)', color: 'var(--editor-bg-primary)' }}><svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg></div>}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <div className="flex items-center gap-2">
            <RichSelect id={`voice-${step.id}`} value={inputValues['voice_id'] || ''} onChange={(nextValue) => onInputChange('voice_id', nextValue)} className="editor-select flex-1" disabled={isLoadingVoices} groups={voiceDropdownGroups} placeholder={isLoadingVoices ? 'Loading voices…' : 'Select a voice'} />
          </div>
          {voiceError && <p className="mt-1 text-xs text-red-400">{voiceError}</p>}
        </div>
        <div>
          <label className="editor-label" htmlFor={`tts-text-${step.id}`}>Script</label>
          <textarea id={`tts-text-${step.id}`} value={inputValues['text'] || ''} onChange={(e) => onInputChange('text', e.target.value)} placeholder="Enter the text you want to synthesize into speech" className="editor-textarea" rows={6} />
          <p className="mt-1 text-xs" style={{ color: 'var(--editor-text-muted)' }}>Use tags like [laughs], [excited] with a v3 voice for more expressive delivery.</p>
        </div>

        {ttsVoiceCatalogKind === 'gemini' && (
          <div>
            <label className="editor-label" htmlFor={`tts-prompt-${step.id}`}>Style instructions</label>
            <textarea
              id={`tts-prompt-${step.id}`}
              value={inputValues['prompt'] || ''}
              onChange={(e) => onInputChange('prompt', e.target.value)}
              placeholder="e.g., Say this in a calm, professional tone"
              className="editor-textarea"
              rows={3}
            />
            <p className="mt-1 text-xs" style={{ color: 'var(--editor-text-muted)' }}>Optional style guidance for speech delivery (tone, pace, accent, emotion).</p>
          </div>
        )}

        {renderActionDock(
          <div className="flex items-center justify-between gap-3">
            {ttsSupportsVoiceChange && <button type="button" disabled={isStepDisabled || !!isActionLoading || executionStatus === 'running' || !hasSelectedInputMedia} title={!hasSelectedInputMedia ? 'Select at least one input media item to change its voice.' : undefined} onClick={() => { if (isStepDisabled || isActionLoading || executionStatus === 'running' || !hasSelectedInputMedia) return; if (inputValues['voice_change_mode'] !== 'true') { onInputChange('voice_change_mode', 'true'); setGraphDirty(true); } setTimeout(() => onActionClick(), 0); }} className="editor-btn-secondary text-xs px-3 py-1.5">{executionStatus === 'running' ? 'Changing voice…' : 'Change Input Voice to Selected Voice'}</button>}
            <button onClick={() => { if (inputValues['voice_change_mode'] === 'true') { onInputChange('voice_change_mode', 'false'); setGraphDirty(true); } setTimeout(() => onActionClick(), 0); }} disabled={isStepDisabled || !!isActionLoading || executionStatus === 'running' || (ttsSupportsVoiceChange && hasSelectedInputMedia)} title={ttsSupportsVoiceChange && hasSelectedInputMedia ? 'To generate voice, deselect all input media.' : undefined} className={`text-center font-semibold transition-all duration-200 disabled:cursor-not-allowed ${ttsSupportsVoiceChange ? 'flex-1' : 'w-full'} ${executionStatus === 'success' ? 'editor-btn-success' : ''} ${executionStatus === 'error' ? 'editor-btn-danger' : ''} ${!executionStatus || executionStatus === 'running' ? 'editor-btn-primary' : ''} ${executionStatus === 'running' || isActionLoading ? 'loading-pulse opacity-90' : ''}`}>
              {isActionLoading || executionStatus === 'running' ? <span className="flex items-center justify-center gap-2"><svg className="animate-spin h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path></svg><span>{normalizedTitle}...</span></span> : executionStatus === 'success' ? <span className="flex items-center justify-center gap-2"><svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4 4a1 1 0 011 1v3a1 1 0 102 0V6.414l2.293 2.293a1 1 0 001.414-1.414L8.414 5H10a1 1 0 100-2H5a1 1 0 00-1 1zm12 12a1 1 0 01-1 1h-5a1 1 0 110-2h1.586l-2.293-2.293a1 1 0 011.414-1.414L14 13.586V12a1 1 0 112 0v4z" clipRule="evenodd" /></svg><span>Generate Again</span></span> : executionStatus === 'error' ? <span className="flex items-center justify-center gap-2"><svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" /></svg><span>Something went wrong - Retry?</span></span> : <span>{normalizedTitle}</span>}
            </button>
          </div>
        )}
      </div>
    );
  }

  const isManualStyleStepForInputMedia = (() => {
    const title = String(step.title || '').toLowerCase();
    const desc = String(step.description || '').toLowerCase();
    const idLower = String(step.id || '').toLowerCase();
    const containsUgcStyleToken = title.includes('ugc-style') || desc.includes('ugc-style') || idLower.includes('ugc-style');
    const looksLikeStyle = !containsUgcStyleToken && (title.includes('apply styles') || title.includes('style') || title.includes('stylize') || title.includes('blend') || title.includes('composite') || desc.includes('style') || desc.includes('stylize') || desc.includes('blend') || desc.includes('composite') || idLower.includes('style') || idLower.includes('stylize') || idLower.includes('blend') || idLower.includes('composite'));
    return step.component_type === 'button_action' && looksLikeStyle;
  })();
  const isCharacterReplacementStep = (() => {
    const title = String(step.title || '').toLowerCase();
    const desc = String(step.description || '').toLowerCase();
    const idLower = String(step.id || '').toLowerCase();
    return title.includes('character replacement') || desc.includes('character replacement') || idLower.includes('video_character_replace');
  })();
  const stepKind = inferWorkflowDisplayStepKind(step);
  const isUpscaleStep = stepKind === 'upscale';
  const isCanonicalAutoCaptionStep = stepKind === 'auto_caption';
  const showInputMediaList = isManualStyleStepForInputMedia || isCharacterReplacementStep || isUpscaleStep || isVideoLipsyncStep || isAutoCaptionStep || isAnalysisStep;
  const isUpscaleBlockedByMissingInputMedia = isUpscaleStep && !hasSelectedInputMedia;
  const isAutoCaptionBlockedByMissingInputMedia = isCanonicalAutoCaptionStep && !hasSelectedInputMedia;
  const actionBlockedByMissingInputMedia = isUpscaleBlockedByMissingInputMedia || isAutoCaptionBlockedByMissingInputMedia;
  const missingInputMediaTitle = isUpscaleBlockedByMissingInputMedia
    ? 'Select at least one input image from a previous step before running upscale.'
    : isAutoCaptionBlockedByMissingInputMedia
      ? 'Select at least one input video from a previous step before running auto-caption.'
      : undefined;

  return (
    <div className="mt-4">
      {inputMediaForStep && inputMediaForStep.length > 0 && showInputMediaList && (
        <div className="mb-5 p-4 rounded-lg" style={{ background: 'var(--editor-bg-tertiary)' }}>
          <div className="flex items-center justify-between mb-3">
            <h4 className="section-header mb-0">Input Media ({inputMediaForStep.filter(m => !excludedInputMediaIds?.has(m.id)).length} of {inputMediaForStep.length} selected)</h4>
          </div>
          <div className="flex flex-wrap gap-3">
            {inputMediaForStep.map((mediaFile) => {
              const isExcluded = excludedInputMediaIds?.has(mediaFile.id);
              const tRaw = mediaFile.type || '';
              const t = String(tRaw || '').toLowerCase();
              const pathLower = String(mediaFile.serverFilePath || mediaFile.url || mediaFile.name || '').toLowerCase();
              const looksVideoByExt = pathLower.endsWith('.mp4') || pathLower.endsWith('.webm') || pathLower.endsWith('.mov');
              const looksAudioByExt = pathLower.endsWith('.mp3') || pathLower.endsWith('.wav') || pathLower.endsWith('.m4a') || pathLower.endsWith('.ogg');
              const isVideoItem = t.startsWith('video') || looksVideoByExt;
              const isAudioItem = t.startsWith('audio') || looksAudioByExt;
              const src = resolveMediaUrl(preferredMediaSrc(mediaFile as any));
              return (
                <div key={mediaFile.id} className={`media-thumb w-20 h-20 ${isExcluded ? 'media-thumb-excluded' : ''}`} draggable={!!onReorderInputMedia} onDragStart={() => handleInputMediaDragStart(mediaFile.id)} onDragOver={(e) => { if (!draggingInputMediaId) return; e.preventDefault(); }} onDrop={() => handleInputMediaDropOn(mediaFile.id)} onDragEnd={handleInputMediaDragEnd} onClick={() => onToggleInputMediaExclusion && onToggleInputMediaExclusion(mediaFile.id)} title={isExcluded ? 'Click to include in processing' : 'Click to exclude from processing'}>
                  {isVideoItem ? <video src={src} className="w-full h-full object-cover pointer-events-none" playsInline muted loop onError={handleMediaLoadError} draggable={false} /> : isAudioItem ? <div className="w-full h-full flex items-center justify-center px-1 pointer-events-none"><audio src={src} className="w-full" controls onError={handleMediaLoadError} /></div> : <img src={src} alt={mediaFile.name || `Input file ${mediaFile.id}`} className="w-full h-full object-cover pointer-events-none" onError={handleMediaLoadError} draggable={false} />}
                  {isExcluded && <div className="absolute inset-0 flex items-center justify-center bg-red-500/40 rounded-lg"><svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 text-red-400" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg></div>}
                  {!isExcluded && <div className="absolute top-1.5 right-1.5 rounded-full p-0.5 opacity-0 group-hover:opacity-100 transition-opacity" style={{ background: 'var(--editor-text-muted)', color: 'var(--editor-bg-primary)' }}><svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg></div>}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {showModelPicker && (
        <>
          <div ref={topControlsContainerRef} className="mb-4 grid grid-cols-1 gap-3">
            <div className="grid grid-cols-[minmax(8rem,0.42fr)_minmax(0,1fr)] items-start gap-3">
              <div>
                <RichSelect id={`provider-${step.id}`} value={inputValues['provider_id'] || ''} onChange={(pid) => { onInputChange('provider_id', pid); try { const p = (selectableProviders || []).find((x: any) => x.id === pid) || null; const allModels = (p && Array.isArray(p.models)) ? p.models : []; const chosen = allModels.find((m: any) => !isModelDisabledForCurrentContext(m)) || null; onInputChange('model_id', chosen ? chosen.id : ''); } catch {} }} options={providerDropdownOptions} placeholder="Select a provider" dense />
              </div>
              <div>
                <div className="flex items-stretch gap-2 min-w-0">
                  <div className="flex-1 min-w-0">
                    <RichSelect id={`model-${step.id}`} value={inputValues['model_id'] || ''} onChange={(newModelId) => { const prevModelId = inputValues['model_id'] || ''; if (prevModelId && prevModelId !== newModelId && Array.isArray(advancedParams)) { for (const param of advancedParams as any[]) { if (!param) continue; const key = String((param as any).key || '').trim(); if (!key) continue; const curVal = inputValues[key]; if (curVal !== undefined && curVal !== '') { onInputChange(key, ''); } } } onInputChange('model_id', newModelId); }} groups={modelDropdownGroups} placeholder="Select a model" className="min-w-0" />
                  </div>
                  {!shouldSplitTopControlRows && aspectRatioOptions.length > 0 && <div className="shrink-0" style={{ width: '5.5rem' }}><RichSelect id={`aspect-ratio-${step.id}`} value={selectedAspectRatioValue} onChange={(nextValue) => onInputChange('aspect_ratio', nextValue)} options={aspectRatioDropdownOptions} placeholder="Aspect ratio" dense /></div>}
                  {!shouldSplitTopControlRows && durationParam && durationOptions.length > 0 && <div className="shrink-0" style={{ width: '5rem' }}><RichSelect id={`duration-${step.id}`} value={selectedDurationValue} onChange={(nextValue) => onInputChange(String((durationParam as any).key || 'duration'), nextValue)} options={durationDropdownOptions} placeholder="Duration" dense /></div>}
                  {!shouldSplitTopControlRows && resolutionParam && resolutionOptions.length > 0 && <div className="shrink-0" style={{ width: resolutionControlWidth }}><RichSelect id={`resolution-${step.id}`} value={selectedResolutionValue} onChange={(nextValue) => onInputChange(String((resolutionParam as any).key || 'resolution'), nextValue)} options={resolutionDropdownOptions} placeholder={resolutionControlTitle} dense /></div>}
                  {!shouldSplitTopControlRows && resolutionParam && resolutionOptions.length === 0 && selectedResolutionValue && <div className="shrink-0" style={{ width: resolutionControlWidth }}><input id={`resolution-${step.id}`} type="text" value={selectedResolutionValue} onChange={(e) => onInputChange(String((resolutionParam as any).key || 'resolution'), e.target.value)} placeholder={resolutionControlTitle} className="w-full min-h-[50px] rounded-2xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-white/10" style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }} /></div>}
                  {!shouldSplitTopControlRows && outputQualityParam && outputQualityOptions.length > 0 && selectedOutputQualityValue && <div className="shrink-0" style={{ width: outputQualityControlWidth }}><RichSelect id={`output-quality-${step.id}`} value={selectedOutputQualityValue} onChange={(nextValue) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), nextValue)} options={outputQualityDropdownOptions} placeholder="Quality" dense /></div>}
                  {!shouldSplitTopControlRows && outputQualityParam && outputQualityOptions.length === 0 && selectedOutputQualityValue && <div className="shrink-0" style={{ width: outputQualityControlWidth }}><input id={`output-quality-${step.id}`} type="number" value={selectedOutputQualityValue} min={typeof (outputQualityParam as any)?.minimum === 'number' ? (outputQualityParam as any).minimum : undefined} max={typeof (outputQualityParam as any)?.maximum === 'number' ? (outputQualityParam as any).maximum : undefined} onChange={(e) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), e.target.value)} placeholder="Quality" className="h-[50px] w-full rounded-2xl px-3 text-sm focus:outline-none focus:ring-2 focus:ring-white/10" style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }} /></div>}
                  {!shouldSplitTopControlRows && shouldShowAdvancedButton && <button type="button" onClick={() => setIsAdvancedOpen(true)} className="editor-btn-secondary text-xs shrink-0 flex items-center justify-center" style={{ width: '2.75rem', padding: 0, background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }} title="Advanced settings"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg></button>}
                </div>
              </div>
            </div>
            {shouldSplitTopControlRows && (aspectRatioOptions.length > 0 || (durationParam && durationOptions.length > 0) || (resolutionParam && (resolutionOptions.length > 0 || selectedResolutionValue)) || (outputQualityParam && selectedOutputQualityValue) || shouldShowAdvancedButton) && (
              <div className="flex flex-wrap items-stretch gap-2">
                {aspectRatioOptions.length > 0 && <div className="flex-1 min-w-[5.5rem]"><RichSelect id={`aspect-ratio-${step.id}`} value={selectedAspectRatioValue} onChange={(nextValue) => onInputChange('aspect_ratio', nextValue)} options={aspectRatioDropdownOptions} placeholder="Aspect ratio" dense /></div>}
                {durationParam && durationOptions.length > 0 && <div className="flex-1 min-w-[5rem]"><RichSelect id={`duration-${step.id}`} value={selectedDurationValue} onChange={(nextValue) => onInputChange(String((durationParam as any).key || 'duration'), nextValue)} options={durationDropdownOptions} placeholder="Duration" dense /></div>}
                {resolutionParam && resolutionOptions.length > 0 && <div className="flex-1" style={{ minWidth: resolutionControlWidth }}><RichSelect id={`resolution-${step.id}`} value={selectedResolutionValue} onChange={(nextValue) => onInputChange(String((resolutionParam as any).key || 'resolution'), nextValue)} options={resolutionDropdownOptions} placeholder={resolutionControlTitle} dense /></div>}
                {resolutionParam && resolutionOptions.length === 0 && selectedResolutionValue && <div className="flex-1" style={{ minWidth: resolutionControlWidth }}><input id={`resolution-${step.id}`} type="text" value={selectedResolutionValue} onChange={(e) => onInputChange(String((resolutionParam as any).key || 'resolution'), e.target.value)} placeholder={resolutionControlTitle} className="w-full min-h-[50px] rounded-2xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-white/10" style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }} /></div>}
                {outputQualityParam && outputQualityOptions.length > 0 && selectedOutputQualityValue && <div className="flex-1" style={{ minWidth: outputQualityControlWidth }}><RichSelect id={`output-quality-${step.id}`} value={selectedOutputQualityValue} onChange={(nextValue) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), nextValue)} options={outputQualityDropdownOptions} placeholder="Quality" dense /></div>}
                {outputQualityParam && outputQualityOptions.length === 0 && selectedOutputQualityValue && <div className="flex-1" style={{ minWidth: outputQualityControlWidth }}><input id={`output-quality-${step.id}`} type="number" value={selectedOutputQualityValue} min={typeof (outputQualityParam as any)?.minimum === 'number' ? (outputQualityParam as any).minimum : undefined} max={typeof (outputQualityParam as any)?.maximum === 'number' ? (outputQualityParam as any).maximum : undefined} onChange={(e) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), e.target.value)} placeholder="Quality" className="h-[50px] w-full rounded-2xl px-3 text-sm focus:outline-none focus:ring-2 focus:ring-white/10" style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }} /></div>}
                {shouldShowAdvancedButton && <div className="flex-1 min-w-[2.75rem]"><button type="button" onClick={() => setIsAdvancedOpen(true)} className="editor-btn-secondary text-xs flex h-full min-h-[50px] w-full items-center justify-center" style={{ padding: 0, background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }} title="Advanced settings"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg></button></div>}
              </div>
            )}
          </div>
          {!isVideoLipsyncStep && wantsPrompt && promptParamKeys.length > 0 && (
            <div className="space-y-4 mt-4">
              {promptParamKeys.map((paramKey: string) => {
                const params = Array.isArray(step.required_parameters) ? (step.required_parameters as any[]) : [];
                const meta = params.find((p: any) => String((p?.key ?? '') as string) === paramKey) as any;
                const label = (meta?.label as string) || 'Prompt';
                const id = `${step.id}-${paramKey}`;
                const placeholder = meta?.default_value ? String(meta.default_value) : 'Describe what to generate or the operation to perform';
                const isStyleStep = (() => {
                  const title = String(step.title || '').toLowerCase();
                  const desc = String(step.description || '').toLowerCase();
                  const idLower = String(step.id || '').toLowerCase();
                  const looksLikeStyle = title.includes('apply styles') || title.includes('style') || desc.includes('style') || idLower.includes('style');
                  return step.component_type === 'button_action' && looksLikeStyle && !isVideoStep;
                })();
                const isGenerateStep = (() => {
                  const title = String(step.title || '').toLowerCase();
                  const desc = String(step.description || '').toLowerCase();
                  const idLower = String(step.id || '').toLowerCase();
                  const looksLikeGenerate = title.includes('generate images') || title === 'generate' || title.includes('generate images') || desc.includes('generate images') || (idLower.includes('generate') && !idLower.includes('video'));
                  return step.component_type === 'button_action' && looksLikeGenerate && !isVideoStep;
                })();
                const chainFlagKey = 'chain_prompts';
                const chainEnabled = inputValues[chainFlagKey] === 'true';
                const blendFlagKey = `blend_images_${step.id}`;
                const blendEnabled = inputValues[blendFlagKey] === 'true';
                const effectiveInputCount = (inputMediaForStep || []).filter((m: UploadedMediaFile) => !excludedInputMediaIds?.has(m.id)).length;
                const canBlend = isStyleStep && effectiveInputCount >= 2;
                const showChainToggle = isStyleStep || isGenerateStep || isVideoStyleStep;
                const showBlendToggle = isStyleStep;
                const handleToggleChain = () => { const nextVal = chainEnabled ? 'false' : 'true'; if (!chainEnabled && blendEnabled) { onInputChange(blendFlagKey, 'false'); } onInputChange(chainFlagKey, nextVal); setGraphDirty(true); };
                const handleToggleBlend = () => { if (!canBlend) return; const nextVal = blendEnabled ? 'false' : 'true'; if (!blendEnabled && chainEnabled) { onInputChange(chainFlagKey, 'false'); } onInputChange(blendFlagKey, nextVal); setGraphDirty(true); };
                return (
                  <div key={paramKey}>
                    <div className="flex items-center justify-between mb-1">
                      <label htmlFor={id} className="editor-label mb-0">{label}</label>
                      {showChainToggle && <div className="flex items-center gap-2 ml-2"><button type="button" onClick={handleToggleChain} className="inline-flex items-center text-xs px-2 py-1 rounded-full transition-colors" title={chainEnabled ? 'Generate each prompt sequentially, using the previous image as the starting point for the next.' : 'Turn on to chain prompts so each new style builds on the previous image instead of starting from scratch.'} style={{ background: chainEnabled ? 'var(--editor-accent-subtle)' : 'var(--editor-bg-tertiary)', color: 'var(--editor-text-secondary)' }}><span className="mr-1 inline-flex h-3 w-6 rounded-full transition-colors relative" style={{ background: chainEnabled ? 'var(--editor-text-muted)' : 'var(--editor-bg-secondary)' }}><span className={`absolute top-0.5 h-2 w-2 rounded-full bg-white transform transition-transform ${chainEnabled ? 'translate-x-3' : 'translate-x-0.5'}`} /></span>Chain prompts</button>{showBlendToggle && <button type="button" onClick={handleToggleBlend} disabled={!canBlend} className="inline-flex items-center text-xs px-2 py-1 rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed" style={{ background: blendEnabled ? 'var(--editor-accent-subtle)' : 'var(--editor-bg-tertiary)', color: 'var(--editor-text-secondary)' }} title={canBlend ? 'Blend all selected input images into a single composite result using a multi-image model.' : 'Add at least two input images (and don\'t exclude them) to enable blending.'}><span className="mr-1 inline-flex h-3 w-6 rounded-full transition-colors relative" style={{ background: blendEnabled ? 'var(--editor-text-muted)' : 'var(--editor-bg-secondary)' }}><span className={`absolute top-0.5 h-2 w-2 rounded-full bg-white transform transition-transform ${blendEnabled ? 'translate-x-3' : 'translate-x-0.5'}`} /></span>Blend images</button>}</div>}
                    </div>
                    {(() => {
                      const rawValue = inputValues[paramKey] || '';
                      const lines = rawValue ? rawValue.split('\n') : [''];
                      const updateLine = (index: number, newValue: string) => { const safeVal = newValue.replace(/\n/g, softPromptNewline); const updated = [...lines]; updated[index] = safeVal; onInputChange(paramKey, updated.join('\n')); };
                      const addLine = () => { const updated = [...lines, '']; onInputChange(paramKey, updated.join('\n')); };
                      const removeLine = (index: number) => { if (lines.length <= 1) return; const updated = lines.filter((_line: string, i: number) => i !== index); onInputChange(paramKey, updated.join('\n')); };
                      return <div className="space-y-2">{lines.map((line: string, idx: number) => { const isHighlighted = hoveredPromptIndex === idx; const isExcluded = excludedPromptLineIndexes ? excludedPromptLineIndexes.has(idx) : false; return <div key={idx} className="rounded-lg transition-all duration-200" style={{ background: isHighlighted ? 'var(--editor-accent-subtle)' : isExcluded ? 'var(--editor-bg-secondary)' : 'var(--editor-bg-tertiary)', opacity: isExcluded ? 0.7 : 1, transform: isHighlighted ? 'translateY(-1px)' : 'translateY(0)' }}><div className="flex items-center justify-between px-3 pt-2 pb-1"><span className="flex-shrink-0 w-6 h-6 flex items-center justify-center rounded-full text-xs font-medium" style={{ background: isHighlighted ? 'var(--editor-text-primary)' : 'var(--editor-bg-secondary)', color: isHighlighted ? 'var(--editor-bg-primary)' : 'var(--editor-text-muted)' }}>{idx + 1}</span><div className="flex items-center gap-1.5"><button type="button" onClick={() => onTogglePromptLineExclusion && onTogglePromptLineExclusion(idx)} className="w-6 h-6 flex items-center justify-center rounded-md transition-all hover:scale-110" title={isExcluded ? 'Excluded from processing – click to include this prompt again' : 'Included in processing – click to exclude this prompt'} style={{ background: isExcluded ? '#fee2e2' : '#d1fae5', color: isExcluded ? '#ef4444' : '#10b981' }}>{isExcluded ? <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg> : <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg>}</button>{lines.length > 1 && <button type="button" onClick={() => removeLine(idx)} className="w-6 h-6 flex items-center justify-center rounded-md hover:text-red-400 hover:bg-red-500/10 transition-all hover:scale-110" style={{ color: 'var(--editor-text-muted)' }} title="Remove this prompt"><svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg></button>}</div></div><div className="px-3 pb-3"><textarea id={idx === 0 ? id : `${id}-${idx}`} value={line.split(softPromptNewline).join('\n')} onChange={(e) => updateLine(idx, e.target.value)} placeholder={idx === 0 ? placeholder : `Prompt ${idx + 1}...`} className="w-full bg-transparent border-none outline-none text-[15px] leading-6 resize-y min-h-[80px] scrollbar-auto-hide" style={{ color: 'var(--editor-text-primary)' }} rows={4} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addLine(); } }} /></div></div>; })}<button type="button" onClick={addLine} className="w-full py-2 px-3 rounded-lg text-sm hover:opacity-80 transition-colors flex items-center justify-center gap-2" style={{ color: 'var(--editor-text-muted)' }}><svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" /></svg>Add another prompt</button>{isVideoStyleStep && videoStyleClientPlan && <div className="mt-1 text-xs rounded-md px-2 py-1" style={{ background: 'var(--editor-bg-tertiary)', color: videoStyleClientPlan.error ? '#fca5a5' : 'var(--editor-text-muted)' }}>{videoStyleClientPlan.error ? `Video style: ${videoStyleClientPlan.error}` : videoStyleClientPlan.summary}</div>}</div>;
                    })()}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {renderActionDock(
        <>
          {(isActionLoading || executionStatus === 'running') ? (
            <div className="flex gap-1.5 w-full">
              <button disabled className="flex-1 font-semibold transition-all duration-200 editor-btn-primary loading-pulse opacity-90 disabled:cursor-not-allowed rounded-l-lg rounded-r-none"><span className="flex items-center justify-center gap-2"><svg className="animate-spin h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path></svg><span>{normalizedTitle}...</span></span></button>
              {onCancelExecution && <button onClick={(e) => { e.stopPropagation(); onCancelExecution(); }} className="px-3 text-white font-semibold transition-all duration-200 rounded-r-lg rounded-l-none hover:brightness-110" style={{ background: 'var(--editor-error, #ef4444)' }} title="Cancel execution (1 credit fee)"><svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg></button>}
            </div>
          ) : (
            <button onClick={() => { const plan: any = videoStyleClientPlan; const hasPlanError = isVideoStyleStep && plan && plan.ok === false && typeof plan.error === 'string' && plan.error.length > 0; if (hasPlanError || actionBlockedByMissingInputMedia) { return; } const isComplexVideoStyle = isVideoStyleStep && plan && plan.ok && typeof plan.promptCount === 'number' && typeof plan.imageCount === 'number' && plan.promptCount > 1 && plan.imageCount > 1; if (isComplexVideoStyle) { setIsVideoStyleConfirmOpen(true); return; } onActionClick(); }} disabled={isStepDisabled || !!isActionLoading || actionBlockedByMissingInputMedia || (isVideoStyleStep && videoStyleClientPlan !== null && videoStyleClientPlan.ok === false)} title={missingInputMediaTitle} className={`w-full font-semibold transition-all duration-200 disabled:cursor-not-allowed ${executionStatus === 'success' ? 'editor-btn-success' : ''} ${executionStatus === 'error' ? 'editor-btn-danger' : ''} ${!executionStatus ? 'editor-btn-primary' : ''}`}>{executionStatus === 'success' ? <span className="flex items-center justify-center gap-2"><svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4 4a1 1 0 011 1v3a1 1 0 102 0V6.414l2.293 2.293a1 1 0 001.414-1.414L8.414 5H10a1 1 0 100-2H5a1 1 0 00-1 1zm12 12a1 1 0 01-1 1h-5a1 1 0 110-2h1.586l-2.293-2.293a1 1 0 011.414-1.414L14 13.586V12a1 1 0 112 0v4z" clipRule="evenodd" /></svg><span>Generate Again</span></span> : executionStatus === 'error' ? <span className="flex items-center justify-center gap-2"><svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" /></svg><span>Something went wrong - Retry?</span></span> : <span>{normalizedTitle}</span>}</button>
          )}
          {(isActionLoading || executionStatus === 'running') && <p className="mt-2 text-xs" style={{ color: 'var(--editor-text-muted)' }}>Executing action. This may take a moment...</p>}
        </>,
        true
      )}

      {analysisPrompts && (analysisPrompts.imagePrompts.length > 0 || analysisPrompts.videoPrompts.length > 0) && (
        <div className="mt-6 p-4 rounded-lg" style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}>
          <h4 className="text-sm font-medium mb-3" style={{ color: 'var(--editor-text-primary)' }}>Analysis Results — Copy prompts below</h4>
          {analysisPrompts.imagePrompts.length > 0 && <div className="mb-4"><div className="flex items-center justify-between mb-2"><span className="text-xs font-medium" style={{ color: 'var(--editor-text-secondary)' }}>Image Prompts</span><button type="button" onClick={() => { const text = analysisPrompts.imagePrompts.join('\n'); navigator.clipboard.writeText(text); }} className="text-xs px-2 py-1 rounded transition-colors hover:opacity-80" style={{ background: 'var(--editor-accent-subtle)', color: 'var(--editor-accent)' }}>Copy all</button></div><div className="space-y-2">{analysisPrompts.imagePrompts.map((prompt: string, idx: number) => <div key={idx} className="group flex items-start gap-2 p-2 rounded text-sm" style={{ background: 'var(--editor-bg-secondary)' }}><span className="flex-shrink-0 w-5 h-5 flex items-center justify-center rounded-full text-xs font-medium" style={{ background: 'var(--editor-accent-subtle)', color: 'var(--editor-accent)' }}>{idx + 1}</span><p className="flex-1 text-xs" style={{ color: 'var(--editor-text-primary)' }}>{prompt}</p><button type="button" onClick={() => navigator.clipboard.writeText(prompt)} className="flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded" style={{ color: 'var(--editor-text-muted)' }} title="Copy prompt"><svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"><path d="M8 3a1 1 0 011-1h2a1 1 0 110 2H9a1 1 0 01-1-1z" /><path d="M6 3a2 2 0 00-2 2v11a2 2 0 002 2h8a2 2 0 002-2V5a2 2 0 00-2-2 3 3 0 01-3 3H9a3 3 0 01-3-3z" /></svg></button></div>)}</div></div>}
          {analysisPrompts.videoPrompts.length > 0 && <div><div className="flex items-center justify-between mb-2"><span className="text-xs font-medium" style={{ color: 'var(--editor-text-secondary)' }}>Video Prompts</span><button type="button" onClick={() => { const text = analysisPrompts.videoPrompts.join('\n'); navigator.clipboard.writeText(text); }} className="text-xs px-2 py-1 rounded transition-colors hover:opacity-80" style={{ background: 'var(--editor-accent-subtle)', color: 'var(--editor-accent)' }}>Copy all</button></div><div className="space-y-2">{analysisPrompts.videoPrompts.map((prompt: string, idx: number) => <div key={idx} className="group flex items-start gap-2 p-2 rounded text-sm" style={{ background: 'var(--editor-bg-secondary)' }}><span className="flex-shrink-0 w-5 h-5 flex items-center justify-center rounded-full text-xs font-medium" style={{ background: 'var(--editor-accent-subtle)', color: 'var(--editor-accent)' }}>{idx + 1}</span><p className="flex-1 text-xs" style={{ color: 'var(--editor-text-primary)' }}>{prompt}</p><button type="button" onClick={() => navigator.clipboard.writeText(prompt)} className="flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded" style={{ color: 'var(--editor-text-muted)' }} title="Copy prompt"><svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"><path d="M8 3a1 1 0 011-1h2a1 1 0 110 2H9a1 1 0 01-1-1z" /><path d="M6 3a2 2 0 00-2 2v11a2 2 0 002 2h8a2 2 0 002-2V5a2 2 0 00-2-2 3 3 0 01-3 3H9a3 3 0 01-3-3z" /></svg></button></div>)}</div></div>}
        </div>
      )}

      {!hidePreview && previewGroups.length > 0 && (
        <div className="mt-5">
          <div className="flex items-center justify-between mb-2"><h4 className="text-sm font-medium" style={{ color: 'var(--editor-text-primary)' }}>Results</h4>{(() => { const allItems = previewGroups.flatMap(([_, items]) => items); const selectedCount = allItems.filter((m: any) => (m as any)?.selected).length; const totalCount = allItems.length; const firstItem: any = allItems[0] || null; const meta: any = firstItem && (firstItem as any).metadata ? (firstItem as any).metadata : {}; const metaModelId: string = (meta && meta.model_id) || ''; const modelIdRaw: string = String(metaModelId || '').trim(); const modelLabel: string = modelIdRaw ? (modelIdRaw.split('/').pop() || modelIdRaw) : ''; const rightLabel = selectedCount > 0 ? `${selectedCount} of ${totalCount} selected` : (totalCount > 0 ? 'Select images to continue' : ''); if (!rightLabel && !modelLabel) return null; return <div className="flex flex-col items-end gap-1 text-right">{rightLabel && <span className={`text-xs px-2 py-1 rounded-full ${selectedCount > 0 ? 'bg-gray-800 text-gray-300 font-medium' : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400'}`}>{rightLabel}</span>}</div>; })()}</div>
          <div className="space-y-4">
            {previewGroups.map(([gkey, items], gi) => { const firstItem = items[0]; const meta = (firstItem as any)?.metadata; return <div key={gkey} className="space-y-2"><div className="flex items-center justify-between"><div className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-2"><span>Generation {gi + 1}</span>{meta && meta.model_id && <span className="text-gray-400 dark:text-gray-500">·</span>}{meta && meta.model_id && <span className="font-medium">{meta.model_id.split('/').pop() || meta.model_id}</span>}</div></div><div className="grid grid-cols-1 md:grid-cols-2 gap-4">{items.map((m: any, i: number) => { const typeLower = String((m as any)?.type || '').toLowerCase(); const isVideoItem = isVideoStep || typeLower.startsWith('video'); const isAudioItem = isAudioStep || typeLower.startsWith('audio'); return <div key={m.id} className="relative rounded-xl overflow-hidden group" style={{ background: 'var(--editor-bg-tertiary)' }}>{(m as any)?.selected && <div className="absolute top-2 right-2 z-20 rounded-full p-1" style={{ background: 'var(--editor-text-muted)', color: 'var(--editor-bg-primary)' }}><svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg></div>}<div className="absolute inset-0 bg-black/70 backdrop-blur-sm opacity-0 group-hover:opacity-100 transition-all z-10 flex items-center justify-center gap-3"><button onClick={() => { setPreviewGroupKey(String(gkey)); setPreviewIndex(i); setIsPreviewOpen(true); }} className="px-3 py-2 bg-white/10 hover:bg-white/20 text-white rounded-lg text-sm font-medium flex items-center gap-1.5 transition-all"><svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"><path d="M10 12a2 2 0 100-4 2 2 0 000 4z" /><path fillRule="evenodd" d="M.458 10C1.732 5.943 5.522 3 10 3s8.268 2.943 9.542 7c-1.274 4.057-5.064 7-9.542 7S1.732 14.057.458 10zM14 10a4 4 0 11-8 0 4 4 0 018 0z" clipRule="evenodd" /></svg>Preview</button>{onMediaToggleSelection && <button onClick={() => onMediaToggleSelection(m.id)} className="px-3 py-2 rounded-lg text-sm font-medium flex items-center gap-1.5 transition-all" style={(m as any)?.selected ? { background: 'var(--editor-text-primary)', color: 'var(--editor-bg-primary)' } : { background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-secondary)' }}>{(m as any)?.selected ? <><svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg>Selected</> : <><svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-11a1 1 0 10-2 0v3.586L7.707 9.293a1 1 0 00-1.414 1.414l3 3a1 1 0 001.414 0l3-3a1 1 0 00-1.414-1.414L11 10.586V7z" clipRule="evenodd" /></svg>Select</>}</button>}{onFileDelete && <button onClick={(e) => { e.stopPropagation(); onFileDelete(String(m.id)); }} className="px-3 py-2 rounded-lg text-sm font-medium flex items-center gap-1.5 bg-red-600/80 hover:bg-red-700 text-white transition-all"><svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2h.293l.853 9.447A2 2 0 007.14 17h5.72a2 2 0 001.994-1.553L15.707 6H16a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zm-1 6a1 1 0 112 0v6a1 1 0 11-2 0V8zm4 0a1 1 0 112 0v6a1 1 0 11-2 0V8z" clipRule="evenodd" /></svg>Delete</button>}</div><div className={`grid grid-cols-1 ${((m as any)?.before_url ? 'md:grid-cols-2' : 'md:grid-cols-1')} cursor-pointer`} onClick={() => { setPreviewGroupKey(String(gkey)); setPreviewIndex(i); setIsPreviewOpen(true); }}>{((m as any)?.before_url) && <div className="p-2" data-before-col><img src={resolveMediaUrl(m.before_url)} alt="Before" className="w-full h-40 object-cover rounded-lg" onError={(e) => { try { const container = (e.currentTarget as HTMLImageElement).closest('[data-before-col]') as HTMLElement | null; if (container) { container.style.display = 'none'; const grid = container.parentElement as HTMLElement | null; if (grid) { grid.classList.remove('md:grid-cols-2'); grid.classList.add('md:grid-cols-1'); } } } catch {} }} /></div>}<div className="p-2">{isVideoItem ? <video src={resolveMediaUrl(preferredMediaSrc(m))} className="w-full h-40 object-cover rounded-lg" controls playsInline muted loop /> : isAudioItem ? <div className="w-full flex flex-col items-start justify-center gap-2"><audio src={resolveMediaUrl(preferredMediaSrc(m))} className="w-full" controls />{m.name && <div className="text-xs text-gray-500 truncate" title={m.name}>{m.name}</div>}</div> : <img src={resolveMediaUrl(preferredMediaSrc(m))} alt="After" className="w-full h-40 object-cover rounded-lg" />}</div></div></div>; })}</div></div>; })}
          </div>
          {mounted && isPreviewOpen && previewMediaGroup.length > 0 && createPortal(<div className="fixed inset-0 z-50"><div className="absolute inset-0 bg-black/90 backdrop-blur-sm" onClick={() => setIsPreviewOpen(false)} /><div className="absolute inset-0 flex items-center justify-center p-1 md:p-2"><div className="relative w-[96vw] max-w-[2000px] h-[94vh]"><div className={`relative grid grid-cols-1 ${((previewMediaGroup[previewIndex] as any)?.before_url ? 'md:grid-cols-2' : 'md:grid-cols-1')} gap-4 h-full min-h-0 rounded-2xl p-4 md:p-6`} style={{ background: '#050507', border: '1px solid var(--editor-border)' }}>{((previewMediaGroup[previewIndex] as any)?.before_url) && <div className="relative w-full h-full min-h-0 rounded-xl overflow-hidden" style={{ background: 'transparent' }} data-before-col><img src={resolveMediaUrl((previewMediaGroup[previewIndex] as any)?.before_url)} alt="Before" className="absolute inset-0 w-full h-full object-contain" onError={(e) => { try { const container = (e.currentTarget as HTMLImageElement).closest('[data-before-col]') as HTMLElement | null; if (container) { container.style.display = 'none'; const grid = container.parentElement as HTMLElement | null; if (grid) { grid.classList.remove('md:grid-cols-2'); grid.classList.add('md:grid-cols-1'); } } } catch {} }} /></div>}<div className="relative w-full h-full min-h-0 rounded-xl overflow-hidden" style={{ background: 'transparent' }}><div className="absolute top-3 left-3 z-10 flex items-center gap-2">{onFileDelete && <button onClick={(e) => { e.stopPropagation(); const current = previewMediaGroup[previewIndex] as any; if (current && current.id) { onFileDelete(String(current.id)); } setIsPreviewOpen(false); }} className="text-xs px-2.5 py-1.5 rounded-full bg-red-600/80 hover:bg-red-700 text-white border border-red-500/80">Delete</button>}</div>{(() => { const current: any = previewMediaGroup[previewIndex] as any; const tLower = String(current?.type || '').toLowerCase(); const isVideoPreviewItem = isVideoStep || tLower.startsWith('video'); const isAudioPreviewItem = isAudioStep || tLower.startsWith('audio'); if (isVideoPreviewItem) { return <video src={resolveMediaUrl(preferredMediaSrc(current))} className="absolute inset-0 w-full h-full object-contain" controls playsInline autoPlay muted loop />; } if (isAudioPreviewItem) { return <div className="absolute inset-0 w-full h-full flex flex-col items-center justify-center gap-4"><audio src={resolveMediaUrl(preferredMediaSrc(current))} className="w-full max-w-xl" controls autoPlay />{current?.name && <div className="text-xs text-gray-400 truncate max-w-xl" title={current.name}>{current.name}</div>}</div>; } return <img src={resolveMediaUrl(preferredMediaSrc(current))} alt="After" className="absolute inset-0 w-full h-full object-contain" />; })()}</div></div><button className="absolute left-4 top-1/2 -translate-y-1/2 p-3 bg-white/10 hover:bg-white/20 text-white rounded-full backdrop-blur-sm border border-white/10 transition-all" onClick={(e) => { e.stopPropagation(); const len = previewMediaGroup.length; if (len) setPreviewIndex((i) => (i - 1 + len) % len); }} aria-label="Previous"><svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg></button><button className="absolute right-4 top-1/2 -translate-y-1/2 p-3 bg-white/10 hover:bg-white/20 text-white rounded-full backdrop-blur-sm border border-white/10 transition-all" onClick={(e) => { e.stopPropagation(); const len = previewMediaGroup.length; if (len) setPreviewIndex((i) => (i + 1) % len); }} aria-label="Next"><svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg></button><button className="absolute top-4 right-4 p-2.5 bg-white/10 hover:bg-white/20 text-white rounded-full backdrop-blur-sm border border-white/10 transition-all" onClick={() => setIsPreviewOpen(false)} aria-label="Close"><svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg></button></div></div></div>, typeof document !== 'undefined' ? document.body : (null as any))}
        </div>
      )}

      {requiredParameters.filter((p: any) => { const k = String((p as any)?.key || ''); if (['provider_id', 'model_id', 'prompt'].includes(k)) return false; if (advancedParams.some((ap: any) => String(ap?.key || '') === k)) return false; return true; }).map((parameter: any) => <div key={parameter.key}><label htmlFor={parameter.key} className="editor-label">{parameter.label}</label><input type="text" id={parameter.key} name={parameter.key} value={inputValues[parameter.key] || ''} onChange={(e) => onInputChange(parameter.key, e.target.value)} placeholder={`Enter ${parameter.label.toLowerCase()}`} className="editor-input" /></div>)}
    </div>
  );
}
