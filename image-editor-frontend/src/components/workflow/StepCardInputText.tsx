import React from 'react';
import { Step } from '../../types/workflow';
import { StepCardRichSelect as RichSelect, type RichSelectGroup, type RichSelectOption } from './StepCardRichSelect';
import { getPromptLineEntries, type PromptLineEntry } from '@/lib/promptLines';

type StepCardInputTextProps = {
  step: Step;
  showModelPicker: boolean;
  topControlsContainerRef: React.RefObject<HTMLDivElement | null>;
  inputValues: Record<string, any>;
  onInputChange: (key: string, value: any) => void;
  selectableProviders: any[];
  providerDropdownOptions: RichSelectOption[];
  modelDropdownGroups: RichSelectGroup[];
  isModelDisabledForCurrentContext: (model: any) => boolean;
  advancedParams: any[];
  isVideoLipsyncStep: boolean;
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
  excludedPromptLineIndexes?: Set<number>;
  onTogglePromptLineExclusion?: (index: number) => void;
  requiredParameters: any[];
};

export function StepCardInputText({
  step,
  showModelPicker,
  topControlsContainerRef,
  inputValues,
  onInputChange,
  selectableProviders,
  providerDropdownOptions,
  modelDropdownGroups,
  isModelDisabledForCurrentContext,
  advancedParams,
  isVideoLipsyncStep,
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
  excludedPromptLineIndexes,
  onTogglePromptLineExclusion,
  requiredParameters,
}: StepCardInputTextProps): React.ReactElement {
  return (
    <div className="space-y-4 mt-4">
      {showModelPicker && (
        <div ref={topControlsContainerRef} className="space-y-4">
          <div className="grid grid-cols-[minmax(8rem,0.42fr)_minmax(0,1fr)] items-start gap-3">
            <div>
              <label htmlFor={`provider-${step.id}`} className="editor-label">Provider</label>
              <RichSelect id={`provider-${step.id}`} value={inputValues['provider_id'] || ''} onChange={(pid) => { onInputChange('provider_id', pid); try { const p = (selectableProviders || []).find((x: any) => x.id === pid) || null; const allModels = (p && Array.isArray(p.models)) ? p.models : []; const chosen = allModels.find((m: any) => !isModelDisabledForCurrentContext(m)) || null; onInputChange('model_id', chosen ? chosen.id : ''); } catch {} }} options={providerDropdownOptions} placeholder="Select a provider" dense />
            </div>
            <div>
              <label htmlFor={`model-${step.id}`} className="editor-label">Model</label>
              <div className="flex items-stretch gap-2 min-w-0">
                <div className="flex-1 min-w-0">
                  <RichSelect id={`model-${step.id}`} value={inputValues['model_id'] || ''} onChange={(newModelId) => { const prevModelId = inputValues['model_id'] || ''; if (prevModelId && prevModelId !== newModelId && Array.isArray(advancedParams)) { for (const param of advancedParams as any[]) { if (!param) continue; const key = String((param as any).key || '').trim(); if (!key) continue; const curVal = inputValues[key]; if (curVal !== undefined && curVal !== '') { onInputChange(key, ''); } } } onInputChange('model_id', newModelId); }} groups={modelDropdownGroups} placeholder="Select a model" className="min-w-0" dense={isVideoLipsyncStep} />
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
              {durationParam && durationOptions.length > 0 && <div className="shrink-0" style={{ width: '5rem' }}><RichSelect id={`duration-${step.id}`} value={selectedDurationValue} onChange={(nextValue) => onInputChange(String((durationParam as any).key || 'duration'), nextValue)} options={durationDropdownOptions} placeholder="Duration" dense /></div>}
              {resolutionParam && resolutionOptions.length > 0 && <div className="shrink-0" style={{ width: resolutionControlWidth }}><RichSelect id={`resolution-${step.id}`} value={selectedResolutionValue} onChange={(nextValue) => onInputChange(String((resolutionParam as any).key || 'resolution'), nextValue)} options={resolutionDropdownOptions} placeholder={resolutionControlTitle} dense /></div>}
              {resolutionParam && resolutionOptions.length === 0 && selectedResolutionValue && <div className="shrink-0" style={{ width: resolutionControlWidth }}><input id={`resolution-${step.id}`} type="text" value={selectedResolutionValue} onChange={(e) => onInputChange(String((resolutionParam as any).key || 'resolution'), e.target.value)} placeholder={resolutionControlTitle} className="w-full min-h-[50px] rounded-2xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-white/10" style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }} /></div>}
              {outputQualityParam && outputQualityOptions.length > 0 && selectedOutputQualityValue && <div className="shrink-0" style={{ width: outputQualityControlWidth }}><RichSelect id={`output-quality-${step.id}`} value={selectedOutputQualityValue} onChange={(nextValue) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), nextValue)} options={outputQualityDropdownOptions} placeholder="Quality" dense /></div>}
              {outputQualityParam && outputQualityOptions.length === 0 && selectedOutputQualityValue && <div className="shrink-0" style={{ width: outputQualityControlWidth }}><input id={`output-quality-${step.id}`} type="number" value={selectedOutputQualityValue} min={typeof (outputQualityParam as any)?.minimum === 'number' ? (outputQualityParam as any).minimum : undefined} max={typeof (outputQualityParam as any)?.maximum === 'number' ? (outputQualityParam as any).maximum : undefined} onChange={(e) => onInputChange(String((outputQualityParam as any).key || 'output_quality'), e.target.value)} placeholder="Quality" className="h-[50px] w-full rounded-2xl px-3 text-sm focus:outline-none focus:ring-2 focus:ring-white/10" style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }} /></div>}
              {shouldShowAdvancedButton && <div className="flex-1 min-w-[2.75rem]"><button type="button" onClick={() => setIsAdvancedOpen(true)} className="editor-btn-secondary text-xs flex h-full min-h-[50px] w-full items-center justify-center" style={{ padding: 0, background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }} title="Advanced settings"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg></button></div>}
            </div>
          )}
          <div>
            <label htmlFor={`prompt-${step.id}`} className="editor-label">Prompt</label>
            <textarea id={`prompt-${step.id}`} value={inputValues['prompt'] || ''} onChange={(e) => onInputChange('prompt', e.target.value)} placeholder="Enter prompt (one line per output)" className="editor-textarea editor-prompt-field" />
            {(() => {
              const lines = getPromptLineEntries(inputValues['prompt']);
              const canToggle = typeof onTogglePromptLineExclusion === 'function';
              if (!canToggle) return null;
              if (!lines || lines.length <= 1) return null;
              return (
                <div className="mt-3 rounded-lg bg-white/[0.02] p-3">
                  <div className="text-xs font-semibold text-gray-300">Prompt Lines</div>
                  <div className="mt-2 space-y-2">
                    {lines.map((line: PromptLineEntry, idx: number) => {
                      const isExcluded = excludedPromptLineIndexes ? excludedPromptLineIndexes.has(line.rawIndex) : false;
                      return <button key={`${step.id}-prompt-line-${line.rawIndex}`} type="button" onClick={() => onTogglePromptLineExclusion && onTogglePromptLineExclusion(line.rawIndex)} className={`w-full flex items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${isExcluded ? 'bg-white/[0.03] opacity-60' : 'bg-white/[0.06] hover:bg-white/[0.10]'} `} title={isExcluded ? 'Excluded from processing' : 'Included in processing'}><div className={`mt-0.5 h-4 w-4 rounded ${isExcluded ? 'bg-transparent' : 'bg-emerald-400/20'}`} /><div className="min-w-0"><div className="text-xs text-gray-200 truncate">{`#${idx + 1}: ${line.text}`}</div></div></button>;
                    })}
                  </div>
                  <div className="mt-2 text-[11px] text-gray-500">Toggle lines to include/exclude them from the next run.</div>
                </div>
              );
            })()}
          </div>
        </div>
      )}
      {requiredParameters.filter(p => { const k = String((p as any)?.key || ''); if (['provider_id', 'model_id', 'prompt'].includes(k)) return false; if (advancedParams.some((ap: any) => String(ap?.key || '') === k)) return false; return true; }).map((parameter) => (
        <div key={parameter.key}>
          <label htmlFor={parameter.key} className="editor-label">{parameter.label}</label>
          <input type="text" id={parameter.key} name={parameter.key} value={inputValues[parameter.key] || ''} onChange={(e) => onInputChange(parameter.key, e.target.value)} placeholder={`Enter ${parameter.label.toLowerCase()}`} className="editor-input" />
        </div>
      ))}
    </div>
  );
}
