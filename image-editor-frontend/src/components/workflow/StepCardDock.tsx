import React from 'react';
import { createPortal } from 'react-dom';
import { Step } from '../../types/workflow';
import { UploadedMediaFile } from '../../types/media';
import { inferWorkflowDisplayStepKind } from '../../lib/workflowStepPresentation';
import { getEditorCtaLabel } from '../../lib/workflowStepPresentation';
import { StepCardRichSelect as RichSelect, type RichSelectGroup, type RichSelectOption } from './StepCardRichSelect';
import { StepCardDockPromptRow } from './StepCardDockPromptRow';

const AUDIO_VISUAL_BARS = [0.45, 0.72, 0.56, 0.82, 0.38];

export type StepCardDockProps = {
  step: Step;
  normalizedTitle: string;
  normalizedDescription: string;
  mediaFilesForStep?: UploadedMediaFile[];
  inputMediaForStep?: UploadedMediaFile[];
  excludedInputMediaIds?: Set<string>;
  onToggleInputMediaExclusion?: (id: string) => void;
  onReorderInputMedia?: (newOrderIds: string[]) => void;
  handleInputMediaDragStart?: (id: string) => void;
  handleInputMediaDropOn?: (id: string) => void;
  handleInputMediaDragEnd?: () => void;
  draggingInputMediaId?: string | null;
  excludedPromptLineIndexes?: Set<number>;
  onTogglePromptLineExclusion?: (index: number) => void;
  inputValues: Record<string, any>;
  onInputChange: (key: string, value: any) => void;
  isStepDisabled: boolean;
  hasSelectedInputMedia?: boolean;
  isActionLoading?: boolean;
  actionError?: string | null;
  executionStatus?: string | null;
  promptParamKeys: string[];
  wantsPrompt: boolean;
  showModelPicker: boolean;
  selectableProviders: any[];
  providerDropdownOptions: RichSelectOption[];
  modelDropdownGroups: RichSelectGroup[];
  advancedParams: any[];
  isModelDisabledForCurrentContext: (model: any) => boolean;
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
  resolutionControlWidth: string;
  resolutionControlTitle: string;
  shouldShowAdvancedButton: boolean;
  mounted: boolean;
  isAdvancedOpen: boolean;
  setIsAdvancedOpen: (open: boolean) => void;
  inlineAdvancedParams: any[];
  onActionClick: () => void;
  onOpenEditor?: () => void;
  onCancelExecution?: () => void;
  handleFileUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  resolveMediaUrl: (p?: string) => string;
  preferredMediaSrc: (m: any) => string;
  isTtsStep: boolean;
  ttsSupportsVoiceChange: boolean;
  isVideoLipsyncStep: boolean;
  isAutoCaptionStep: boolean;
  isAnalysisStep: boolean;
  isVideoStyleStep: boolean;
  isVideoStep: boolean;
  isEditorLikeStep: boolean;
  voiceDropdownGroups: RichSelectGroup[];
  isLoadingVoices: boolean;
  voiceError?: string | null;
  setGraphDirty: (dirty: boolean) => void;
  ttsVoiceCatalogKind?: 'eleven_v3' | 'qwen' | 'gemini';
};

export function StepCardDock({
  step,
  normalizedTitle,
  normalizedDescription,
  mediaFilesForStep,
  inputMediaForStep,
  excludedInputMediaIds,
  onToggleInputMediaExclusion,
  onReorderInputMedia,
  handleInputMediaDragStart,
  handleInputMediaDropOn,
  handleInputMediaDragEnd,
  draggingInputMediaId,
  excludedPromptLineIndexes,
  onTogglePromptLineExclusion,
  inputValues,
  onInputChange,
  isStepDisabled,
  hasSelectedInputMedia = false,
  isActionLoading,
  actionError,
  executionStatus,
  promptParamKeys,
  wantsPrompt,
  showModelPicker,
  selectableProviders,
  providerDropdownOptions,
  modelDropdownGroups,
  advancedParams,
  isModelDisabledForCurrentContext,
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
  resolutionControlWidth,
  resolutionControlTitle,
  shouldShowAdvancedButton,
  mounted,
  isAdvancedOpen,
  setIsAdvancedOpen,
  inlineAdvancedParams,
  onActionClick,
  onOpenEditor,
  onCancelExecution,
  handleFileUpload,
  resolveMediaUrl,
  preferredMediaSrc,
  isTtsStep,
  ttsSupportsVoiceChange,
  isVideoLipsyncStep,
  isAutoCaptionStep,
  isAnalysisStep,
  isVideoStyleStep,
  isVideoStep,
  isEditorLikeStep,
  voiceDropdownGroups,
  isLoadingVoices,
  voiceError,
  setGraphDirty,
  ttsVoiceCatalogKind,
}: StepCardDockProps): React.ReactElement {
  const actionErrorMessage = typeof actionError === 'string' ? actionError.trim() : '';
  const editorCtaLabel = getEditorCtaLabel(step);

  if (step.component_type === 'upload') {
    return (
      <div className="w-full flex justify-center px-6 pb-4 pt-2">
        <div className="flex items-center gap-3 px-4 py-2.5 rounded-2xl backdrop-blur-xl" style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.08)' }}>
          <span className="text-xs font-medium shrink-0" style={{ color: 'var(--editor-text-muted)' }}>{normalizedTitle}</span>
          {mediaFilesForStep && mediaFilesForStep.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide">
              {mediaFilesForStep.map((mf) => {
                const t = String(mf.type || '').toLowerCase();
                const pathLower = String(mf.serverFilePath || mf.url || mf.name || '').toLowerCase();
                const src = resolveMediaUrl(preferredMediaSrc(mf as any));
                const isVid = t.startsWith('video') || pathLower.endsWith('.mp4') || pathLower.endsWith('.webm') || pathLower.endsWith('.mov');
                const isAud = t.startsWith('audio') || pathLower.endsWith('.mp3') || pathLower.endsWith('.wav') || pathLower.endsWith('.m4a') || pathLower.endsWith('.ogg');
                return (
                  <div key={mf.id} className="w-10 h-10 rounded-lg overflow-hidden shrink-0 cursor-pointer ring-1 ring-white/10" style={{ background: 'rgba(255,255,255,0.05)' }}>
                    {isVid ? <video src={src} className="w-full h-full object-cover" muted playsInline /> : isAud ? <div className="w-full h-full p-1"><div className="editor-audio-card editor-audio-card--compact"><div className="editor-audio-card__glow" /><div className="editor-audio-card__icon"><svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M14 3.23v17.54a3.5 3.5 0 1 1-2-3.15V6.5l8-2v9.77a3.5 3.5 0 1 1-2-3.15V5.06l-4 1v11.56a3.5 3.5 0 1 1-2-3.15V3.73l2-.5Z" /></svg></div><div className="editor-audio-card__visual" aria-hidden="true">{AUDIO_VISUAL_BARS.map((height, index) => <span key={index} className="editor-audio-card__bar" style={{ height: `${Math.round(height * 100)}%` }} />)}</div></div></div> : <img src={src} alt="" className="w-full h-full object-cover" />}
                  </div>
                );
              })}
            </div>
          )}
          <input id={`file-upload-input-dock-${step.id}`} type="file" className="hidden" onChange={handleFileUpload} multiple={!step.max_files || step.max_files > 1} disabled={isStepDisabled} accept={step.allowed_file_types ? step.allowed_file_types.map(t => `${t}/*`).join(',') : '*'} />
          <label htmlFor={`file-upload-input-dock-${step.id}`} className="text-xs shrink-0 cursor-pointer px-3 py-1.5 rounded-xl font-medium transition-colors" style={{ background: 'rgba(255,255,255,0.08)', color: 'var(--editor-text-primary)' }}>
            {mediaFilesForStep && mediaFilesForStep.length > 0 ? 'Add more' : 'Upload'}
          </label>
        </div>
      </div>
    );
  }

  if (step.component_type === 'download') {
    return (
      <div className="w-full flex justify-center px-6 pb-4 pt-2">
        <div className="flex items-center gap-3 px-4 py-2.5 rounded-2xl backdrop-blur-xl" style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.08)' }}>
          <span className="text-xs font-medium shrink-0" style={{ color: 'var(--editor-text-muted)' }}>{normalizedTitle}</span>
          {mediaFilesForStep && mediaFilesForStep.length > 0 && (
            <span className="text-xs" style={{ color: 'var(--editor-text-secondary)' }}>{mediaFilesForStep.length} file{mediaFilesForStep.length !== 1 ? 's' : ''} ready</span>
          )}
        </div>
      </div>
    );
  }

  if (step.component_type !== 'button_action') {
    return (
      <div className="w-full flex justify-center px-6 pb-4 pt-2">
        <div className="flex items-center gap-3 px-4 py-2.5 rounded-2xl backdrop-blur-xl" style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.08)' }}>
          <span className="text-xs font-medium" style={{ color: 'var(--editor-text-muted)' }}>{normalizedTitle}</span>
          <span className="text-xs" style={{ color: 'var(--editor-text-secondary)' }}>{normalizedDescription}</span>
        </div>
      </div>
    );
  }

  const dockIsManualStyle = (() => {
    const t = String(step.title || '').toLowerCase();
    const d = String(step.description || '').toLowerCase();
    const sid = String(step.id || '').toLowerCase();
    const noUgc = !t.includes('ugc-style') && !d.includes('ugc-style') && !sid.includes('ugc-style');
    const looksStyle = noUgc && (t.includes('style') || t.includes('stylize') || t.includes('blend') || t.includes('composite') || d.includes('style') || d.includes('stylize') || d.includes('blend') || d.includes('composite') || sid.includes('style') || sid.includes('blend'));
    return step.component_type === 'button_action' && looksStyle;
  })();
  const dockIsCharReplace = (() => {
    const t = String(step.title || '').toLowerCase();
    const d = String(step.description || '').toLowerCase();
    const sid = String(step.id || '').toLowerCase();
    return t.includes('character replacement') || d.includes('character replacement') || sid.includes('video_character_replace');
  })();
  const dockStepKind = inferWorkflowDisplayStepKind(step);
  const dockIsUpscaleStep = dockStepKind === 'upscale';
  const dockIsCanonicalAutoCaptionStep = dockStepKind === 'auto_caption';
  const dockShowInputMedia = dockIsManualStyle || dockIsCharReplace || dockIsUpscaleStep || isVideoLipsyncStep || isAutoCaptionStep || isAnalysisStep || (isTtsStep && ttsSupportsVoiceChange);
  const dockIsUpscaleBlockedByMissingInputMedia = dockIsUpscaleStep && !hasSelectedInputMedia;
  const dockIsAutoCaptionBlockedByMissingInputMedia = dockIsCanonicalAutoCaptionStep && !hasSelectedInputMedia;
  const dockActionBlockedByMissingInputMedia = dockIsUpscaleBlockedByMissingInputMedia || dockIsAutoCaptionBlockedByMissingInputMedia;
  const dockMissingInputMediaTitle = dockIsUpscaleBlockedByMissingInputMedia
    ? 'Select at least one input image from a previous step before running upscale.'
    : dockIsAutoCaptionBlockedByMissingInputMedia
      ? 'Select at least one input video from a previous step before running auto-caption.'
      : undefined;
  const dockEffectiveInputCount = (inputMediaForStep || []).filter((m) => !excludedInputMediaIds?.has(m.id)).length;
  const dockCanBlend = (() => {
    const t = String(step.title || '').toLowerCase();
    const d = String(step.description || '').toLowerCase();
    const sid = String(step.id || '').toLowerCase();
    const looksStyle = t.includes('style') || d.includes('style') || sid.includes('style');
    return step.component_type === 'button_action' && looksStyle && !isVideoStep && dockEffectiveInputCount >= 2;
  })();
  const ttsVoiceChangeMode = String(inputValues['voice_change_mode'] || '').toLowerCase() === 'true';
  const dockVideoInlineParamOrder = ['generate_audio', 'audio', 'sound', 'keep_original_sound'];
  const dockVideoInlineParams = isVideoStep
    ? dockVideoInlineParamOrder
        .map((key) => (Array.isArray(advancedParams) ? advancedParams.find((param: any) => String(param?.key || '').trim() === key) || null : null))
        .filter(Boolean)
    : [];
  const dockVideoAudioTextParam = dockVideoInlineParams.find((param: any) => String(param?.key || '').trim() === 'audio' && String(param?.type || '').toLowerCase() === 'string') || null;
  const dockVideoBooleanParams = dockVideoInlineParams.filter((param: any) => {
    const key = String(param?.key || '').trim();
    const type = String(param?.type || '').toLowerCase();
    return type === 'boolean' && key !== 'audio';
  });
  const dockLipsyncModelRequirementText = 'Lipsync 2 Pro requires a video and an audio file. Fabric 1.0 (VEED) requires an image and an audio file.';
  const getDockVideoParamLabel = (key: string): string => {
    if (key === 'generate_audio') return 'Audio';
    if (key === 'audio') return 'Audio URL';
    if (key === 'sound') return 'Sound';
    if (key === 'keep_original_sound') return 'Keep sound';
    return key
      .split(/[_-]/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  };
  const getDockVideoBooleanValue = (param: any): boolean => {
    const key = String(param?.key || '').trim();
    const rawValue = key ? inputValues[key] : undefined;
    const value = rawValue === undefined || rawValue === null || rawValue === '' ? param?.default : rawValue;
    if (typeof value === 'boolean') return value;
    const normalized = String(value ?? '').trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on';
  };

  return (
    <div className="w-full">
      <div className="w-full px-6 pb-5 pt-2 space-y-4">
        {inputMediaForStep && inputMediaForStep.length > 0 && dockShowInputMedia && (
          <div className="flex items-center justify-left gap-2">
            <span className="text-[11px] font-medium shrink-0 uppercase tracking-wide" style={{ color: 'var(--editor-text-muted)' }}>Input</span>
            <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide py-0.5">
              {inputMediaForStep.map((mf) => {
                const isExcluded = excludedInputMediaIds?.has(mf.id);
                const t = String(mf.type || '').toLowerCase();
                const pathLower = String(mf.serverFilePath || mf.url || mf.name || '').toLowerCase();
                const isVid = t.startsWith('video') || pathLower.endsWith('.mp4') || pathLower.endsWith('.webm') || pathLower.endsWith('.mov');
                const isAud = t.startsWith('audio') || pathLower.endsWith('.mp3') || pathLower.endsWith('.wav') || pathLower.endsWith('.m4a') || pathLower.endsWith('.ogg');
                const src = resolveMediaUrl(preferredMediaSrc(mf as any));
                return (
                  <div
                    key={mf.id}
                    className="relative w-9 h-9 rounded-lg overflow-hidden shrink-0 cursor-pointer transition-opacity ring-1 ring-white/10"
                    style={{
                      opacity: draggingInputMediaId === mf.id ? 0.6 : isExcluded ? 0.35 : 1,
                      background: 'rgba(255,255,255,0.05)',
                    }}
                    draggable={!!onReorderInputMedia}
                    onDragStart={(e) => {
                      if (!onReorderInputMedia || !handleInputMediaDragStart) return;
                      e.stopPropagation();
                      try {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', mf.id);
                      } catch {}
                      handleInputMediaDragStart(mf.id);
                    }}
                    onDragOver={(e) => {
                      if (!onReorderInputMedia || !draggingInputMediaId) return;
                      e.preventDefault();
                      e.stopPropagation();
                      try {
                        e.dataTransfer.dropEffect = 'move';
                      } catch {}
                    }}
                    onDrop={(e) => {
                      if (!onReorderInputMedia || !handleInputMediaDropOn) return;
                      e.preventDefault();
                      e.stopPropagation();
                      handleInputMediaDropOn(mf.id);
                    }}
                    onDragEnd={() => {
                      handleInputMediaDragEnd?.();
                    }}
                    onClick={() => onToggleInputMediaExclusion && onToggleInputMediaExclusion(mf.id)}
                    title={isExcluded ? 'Excluded — click to include' : 'Included — click to exclude'}
                  >
                    {isVid ? <video src={src} className="w-full h-full object-cover pointer-events-none" muted playsInline draggable={false} /> : isAud ? <div className="w-full h-full p-1 pointer-events-none"><div className="editor-audio-card editor-audio-card--compact"><div className="editor-audio-card__glow" /><div className="editor-audio-card__icon"><svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M14 3.23v17.54a3.5 3.5 0 1 1-2-3.15V6.5l8-2v9.77a3.5 3.5 0 1 1-2-3.15V5.06l-4 1v11.56a3.5 3.5 0 1 1-2-3.15V3.73l2-.5Z" /></svg></div><div className="editor-audio-card__visual" aria-hidden="true">{AUDIO_VISUAL_BARS.map((height, index) => <span key={index} className="editor-audio-card__bar" style={{ height: `${Math.round(height * 100)}%` }} />)}</div></div></div> : <img src={src} alt="" className="w-full h-full object-cover pointer-events-none" draggable={false} />}
                    {isExcluded && <div className="absolute inset-0 flex items-center justify-center bg-black/40"><svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5 text-red-400" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg></div>}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {isTtsStep && (
          <div className="editor-dock-panel rounded-[22px] px-3 py-3">
            <label className="editor-label" htmlFor={`dock-tts-text-${step.id}`}>Script</label>
            <textarea
              id={`dock-tts-text-${step.id}`}
              value={inputValues['text'] || ''}
              onChange={(e) => onInputChange('text', e.target.value)}
              placeholder="Enter the text you want to synthesize into speech, Supports markup tags like [sigh], [laughing], [whispering], [shouting], [extremely fast] for expressive delivery"
              className="w-full resize-none border-none bg-transparent text-sm leading-6 outline-none"
              style={{ color: 'var(--editor-text-primary)', minHeight: '80px' }}
            />
            <p className="mt-2 text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Use tags like [laughs], [excited] with a v3 voice for more expressive delivery.</p>
          </div>
        )}
        <StepCardDockPromptRow step={step} wantsPrompt={wantsPrompt} isTtsStep={isTtsStep} isVideoLipsyncStep={isVideoLipsyncStep} isVideoStyleStep={isVideoStyleStep} isVideoStep={isVideoStep} inputValues={inputValues} promptParamKeys={promptParamKeys} excludedPromptLineIndexes={excludedPromptLineIndexes} onTogglePromptLineExclusion={onTogglePromptLineExclusion} onInputChange={onInputChange} setGraphDirty={setGraphDirty} dockCanBlend={dockCanBlend} />
        <div className="flex items-center gap-2 flex-wrap justify-center pb-1">
          {showModelPicker && (
            <>
              <div className="shrink-0" style={{ width: '8.5rem' }}>
                <RichSelect
                  id={`dock-provider-${step.id}`}
                  value={inputValues['provider_id'] || ''}
                  onChange={(pid) => {
                    onInputChange('provider_id', pid);
                    try {
                      const p = (selectableProviders || []).find((x: any) => x.id === pid) || null;
                      const allModels = (p && Array.isArray(p.models)) ? p.models : [];
                      const chosen = allModels.find((m: any) => !isModelDisabledForCurrentContext(m)) || null;
                      onInputChange('model_id', chosen ? chosen.id : '');
                    } catch {}
                  }}
                  options={providerDropdownOptions}
                  placeholder="Provider"
                  dense
                  menuPlacement="top"
                  appearance="dock"
                  className="h-9 min-h-[2.35rem] rounded-xl"
                />
              </div>
              <div className="shrink-0" style={{ minWidth: '10rem', maxWidth: '16rem' }}>
                <RichSelect
                  id={`dock-model-${step.id}`}
                  value={inputValues['model_id'] || ''}
                  onChange={(newModelId) => {
                    const prevModelId = inputValues['model_id'] || '';
                    if (prevModelId && prevModelId !== newModelId && Array.isArray(advancedParams)) {
                      for (const param of advancedParams as any[]) {
                        if (!param) continue;
                        const key = String((param as any).key || '').trim();
                        if (!key) continue;
                        const curVal = inputValues[key];
                        if (curVal !== undefined && curVal !== '') onInputChange(key, '');
                      }
                    }
                    onInputChange('model_id', newModelId);
                  }}
                  groups={modelDropdownGroups}
                  placeholder="Model"
                  dense
                  menuPlacement="top"
                  menuWidth={290}
                  appearance="dock"
                  className="h-9 min-h-[2.35rem] rounded-xl"
                />
              </div>
            </>
          )}
          {aspectRatioOptions.length > 0 && (
            <div className="shrink-0" style={{ width: '5.5rem' }}>
              <RichSelect id={`dock-ar-${step.id}`} value={selectedAspectRatioValue} onChange={(v) => onInputChange('aspect_ratio', v)} options={aspectRatioDropdownOptions} placeholder="Ratio" dense menuPlacement="top" appearance="dock" className="h-9 min-h-[2.25rem] rounded-xl" />
            </div>
          )}
          {durationParam && durationOptions.length > 0 && (
            <div className="shrink-0" style={{ width: '5rem' }}>
              <RichSelect id={`dock-dur-${step.id}`} value={selectedDurationValue} onChange={(v) => onInputChange(String((durationParam as any).key || 'duration'), v)} options={durationDropdownOptions} placeholder="Dur" dense menuPlacement="top" appearance="dock" className="h-9 min-h-[2.25rem] rounded-xl" />
            </div>
          )}
          {resolutionParam && resolutionOptions.length > 0 && (
            <div className="shrink-0" style={{ width: resolutionControlWidth }}>
              <RichSelect id={`dock-res-${step.id}`} value={selectedResolutionValue} onChange={(v) => onInputChange(String((resolutionParam as any).key || 'resolution'), v)} options={resolutionDropdownOptions} placeholder={resolutionControlTitle} dense menuPlacement="top" appearance="dock" className="h-9 min-h-[2.25rem] rounded-xl" />
            </div>
          )}
          {dockVideoAudioTextParam && (
            <div className="shrink-0" style={{ width: '10.75rem' }}>
              <input
                id={`dock-video-audio-${step.id}`}
                type="text"
                value={inputValues['audio'] === undefined || inputValues['audio'] === null ? String((dockVideoAudioTextParam as any)?.default || '') : String(inputValues['audio'])}
                onChange={(e) => onInputChange('audio', e.target.value)}
                placeholder={getDockVideoParamLabel('audio')}
                disabled={isStepDisabled}
                title={String((dockVideoAudioTextParam as any)?.description || getDockVideoParamLabel('audio'))}
                className="w-full h-9 min-h-[2.25rem] rounded-xl px-3 text-xs outline-none disabled:cursor-not-allowed"
                style={{
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  color: 'var(--editor-text-primary)',
                }}
              />
            </div>
          )}
          {dockVideoBooleanParams.map((param: any) => {
            const key = String(param?.key || '').trim();
            const checked = getDockVideoBooleanValue(param);
            const label = getDockVideoParamLabel(key);
            return (
              <button
                key={key}
                type="button"
                onClick={() => onInputChange(key, checked ? 'false' : 'true')}
                disabled={isStepDisabled}
                aria-pressed={checked}
                title={String(param?.description || label)}
                className={`editor-dock-control shrink-0 h-9 min-h-[2.25rem] px-3 text-xs font-medium disabled:cursor-not-allowed rounded-xl flex items-center justify-center gap-1.5 ${checked ? 'editor-glass-accent-soft text-white' : ''}`}
                style={checked ? undefined : { color: 'var(--editor-text-secondary)' }}
              >
                <span>{label}</span>
                <span className="text-[10px] uppercase tracking-wide opacity-75">{checked ? 'On' : 'Off'}</span>
              </button>
            );
          })}
          {shouldShowAdvancedButton && (
            <button
              type="button"
              onClick={() => setIsAdvancedOpen(true)}
              className="editor-dock-control text-xs shrink-0 flex h-9 min-h-[2.25rem] items-center justify-center rounded-xl transition-colors"
              style={{ width: '2.75rem', padding: 0 }}
              title="Advanced settings"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </button>
          )}
          {isEditorLikeStep && onOpenEditor ? (
            <button
              type="button"
              onClick={onOpenEditor}
              disabled={isStepDisabled}
              className="editor-btn-primary editor-glass-accent shrink-0 h-9 min-h-[2.25rem] px-5 font-semibold text-sm disabled:cursor-not-allowed rounded-xl flex items-center justify-center"
            >
              {editorCtaLabel || normalizedTitle || 'Open Editor'}
            </button>
          ) : isTtsStep ? (
            <div className="flex w-full flex-wrap items-stretch justify-center gap-2">
              <div className="shrink-0" style={{ width: '11rem' }}>
                <RichSelect
                  id={`dock-voice-${step.id}`}
                  value={inputValues['voice_id'] || ''}
                  onChange={(nextValue) => onInputChange('voice_id', nextValue)}
                  groups={voiceDropdownGroups}
                  placeholder={isLoadingVoices ? 'Loading voices…' : 'Select a voice'}
                  disabled={isLoadingVoices}
                  menuPlacement="top"
                  appearance="dock"
                  className="h-11 min-h-[2.25rem] rounded-xl"
                />
                {voiceError && <p className="mt-1 text-xs text-red-400">{voiceError}</p>}
              </div>
              {ttsSupportsVoiceChange && <button
                type="button"
                disabled={isStepDisabled || !!isActionLoading || executionStatus === 'running' || !hasSelectedInputMedia}
                title={!hasSelectedInputMedia ? 'Select at least one input media item to change its voice.' : undefined}
                onClick={() => {
                  if (isStepDisabled || isActionLoading || executionStatus === 'running' || !hasSelectedInputMedia) return;
                  if (!ttsVoiceChangeMode) {
                    onInputChange('voice_change_mode', 'true');
                    setGraphDirty(true);
                  }
                  setTimeout(() => onActionClick(), 0);
                }}
                className="editor-dock-control shrink-0 h-9 min-h-[2.25rem] px-3.5 text-xs font-medium disabled:cursor-not-allowed rounded-xl flex items-center justify-center"
              >
                {executionStatus === 'running' && ttsVoiceChangeMode ? 'Changing voice…' : 'Change Voice'}
              </button>}
              {ttsVoiceCatalogKind === 'gemini' && (
                <div className="flex-1 min-w-[8rem] flex items-center gap-2 rounded-xl px-3" style={{ border: '1px solid var(--editor-border)' }}>
                  <label htmlFor={`dock-tts-style-${step.id}`} className="text-[11px] uppercase tracking-[0.14em] shrink-0" style={{ color: 'var(--editor-text-muted)' }}>Style</label>
                  <input
                    id={`dock-tts-style-${step.id}`}
                    type="text"
                    value={inputValues['prompt'] || ''}
                    onChange={(e) => onInputChange('prompt', e.target.value)}
                    placeholder="e.g., calm, professional"
                    className="w-full bg-transparent text-sm outline-none"
                    style={{ color: 'var(--editor-text-primary)' }}
                  />
                </div>
              )}
              <button
                onClick={() => {
                  if (inputValues['voice_change_mode'] === 'true') {
                    onInputChange('voice_change_mode', 'false');
                    setGraphDirty(true);
                  }
                  setTimeout(() => onActionClick(), 0);
                }}
                disabled={isStepDisabled || !!isActionLoading || executionStatus === 'running' || (ttsSupportsVoiceChange && hasSelectedInputMedia)}
                title={ttsSupportsVoiceChange && hasSelectedInputMedia ? 'To generate voice, deselect all input media.' : undefined}
                className={`${ttsSupportsVoiceChange ? 'flex-1 min-w-[11rem]' : ttsVoiceCatalogKind === 'gemini' ? 'shrink-0' : 'w-full'} h-11 min-h-[2.25rem] text-center font-semibold transition-all duration-200 disabled:cursor-not-allowed rounded-xl ${executionStatus === 'success' ? 'editor-btn-success' : ''} ${executionStatus === 'error' ? 'editor-btn-danger' : ''} ${!executionStatus || executionStatus === 'running' ? 'editor-btn-primary' : ''} ${executionStatus === 'running' || isActionLoading ? 'loading-pulse opacity-90' : ''}`}
              >
                {isActionLoading || executionStatus === 'running'
                  ? <span className="flex items-center justify-center gap-2"><svg className="animate-spin h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path></svg><span>{normalizedTitle}...</span></span>
                  : executionStatus === 'success'
                    ? 'Generate Again'
                    : executionStatus === 'error'
                      ? 'Retry'
                      : normalizedTitle || 'Generate Voice'}
              </button>
            </div>
          ) : (isActionLoading || executionStatus === 'running') ? (
            <div className="flex h-9 shrink-0 items-stretch gap-1">
              <button disabled className="editor-btn-primary h-9 px-4 font-semibold loading-pulse opacity-90 disabled:cursor-not-allowed rounded-l-xl rounded-r-none text-sm flex items-center gap-2">
                <svg className="animate-spin h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path></svg>
                <span>{normalizedTitle}...</span>
              </button>
              {onCancelExecution && (
                <button onClick={(e) => { e.stopPropagation(); onCancelExecution(); }} className="h-9 px-2.5 text-white font-semibold rounded-r-xl rounded-l-none hover:brightness-110 flex items-center justify-center" style={{ background: 'var(--editor-error, #ef4444)' }} title="Cancel">
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
                </button>
              )}
            </div>
          ) : (
            <button onClick={() => { if (dockActionBlockedByMissingInputMedia) return; onActionClick(); }} disabled={isStepDisabled || !!isActionLoading || dockActionBlockedByMissingInputMedia} title={dockMissingInputMediaTitle} className={`shrink-0 h-9 min-h-[2.25rem] px-5 font-semibold text-sm disabled:cursor-not-allowed rounded-xl flex items-center justify-center ${executionStatus === 'success' ? 'editor-btn-success' : executionStatus === 'error' ? 'editor-btn-danger' : 'editor-btn-primary'}`}>
              {executionStatus === 'success' ? 'Re-run' : executionStatus === 'error' ? 'Retry' : normalizedTitle || 'Run'}
            </button>
          )}
        </div>
        {isVideoLipsyncStep && (
          <p className="-mt-1 text-center text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>
            {dockLipsyncModelRequirementText}
          </p>
        )}
        {executionStatus === 'error' && actionErrorMessage && <p className="text-xs text-red-400 text-center">{actionErrorMessage}</p>}
      </div>
      {shouldShowAdvancedButton && mounted && isAdvancedOpen && Array.isArray(inlineAdvancedParams) && inlineAdvancedParams.length > 0 && createPortal(
        <div className="fixed inset-0 z-50">
          <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={() => setIsAdvancedOpen(false)} />
          <div className="absolute inset-0 flex items-center justify-center p-4">
            <div className="relative overflow-hidden w-full max-w-lg max-h-[80vh] overflow-y-auto rounded-2xl backdrop-blur-md" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
              <div className="relative z-10 p-5">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-semibold text-white">Advanced settings</h3>
                  <button type="button" onClick={() => setIsAdvancedOpen(false)} className="text-gray-400 hover:text-white transition-colors" aria-label="Close">
                    <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                      <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                    </svg>
                  </button>
                </div>
                <div className="space-y-3">
                  {inlineAdvancedParams.map((param: any) => {
                    const key = String(param?.key || '').trim();
                    if (!key) return null;
                    const type = String(param?.type || '').toLowerCase();
                    const hasEnum = Array.isArray(param?.enum) && (param.enum as any[]).length > 0;
                    const value = inputValues[key] ?? param?.default ?? '';
                    const paramId = `${step.id}-dock-adv-${key}`;

                    if (type === 'boolean') {
                      const checked = typeof value === 'boolean' ? value : String(value).toLowerCase() === 'true';
                      return (
                        <div key={key} className="flex items-center justify-between gap-2">
                          <label htmlFor={paramId} className="text-sm font-medium text-gray-200">{key}</label>
                          <input id={paramId} type="checkbox" className="h-4 w-4 rounded" checked={checked} onChange={(e) => onInputChange(key, e.target.checked ? 'true' : 'false')} />
                        </div>
                      );
                    }

                    if (hasEnum) {
                      const enumOpts: RichSelectOption[] = [
                        { value: '', label: 'Default' },
                        ...(param.enum as any[]).map((o: any) => ({ value: String(o), label: String(o) })),
                      ];
                      return (
                        <div key={key}>
                          <label htmlFor={paramId} className="block text-sm font-medium text-gray-200 mb-1">{key}</label>
                          <RichSelect id={paramId} value={value === undefined || value === null ? '' : String(value)} onChange={(v) => onInputChange(key, v)} options={enumOpts} placeholder="Default" dense className="w-full" />
                        </div>
                      );
                    }

                    return (
                      <div key={key}>
                        <label htmlFor={paramId} className="block text-sm font-medium text-gray-200 mb-1">{key}</label>
                        <input id={paramId} type={type === 'integer' || type === 'number' ? 'number' : 'text'} value={value === undefined || value === null ? '' : String(value)} onChange={(e) => onInputChange(key, e.target.value)} className="w-full px-3 py-2.5 rounded-lg text-sm" style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-primary)' }} />
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
