import React, { useEffect, useRef, useState } from 'react';
import { Step } from '../../types/workflow';
import { type PromptLineEntry } from '@/lib/promptLines';

const SOFT_PROMPT_NEWLINE = '\u23CE';

type StepCardDockPromptRowProps = {
  step: Step;
  wantsPrompt: boolean;
  isTtsStep: boolean;
  isVideoLipsyncStep: boolean;
  isVideoStyleStep: boolean;
  isVideoStep: boolean;
  inputValues: Record<string, any>;
  promptParamKeys: string[];
  excludedPromptLineIndexes?: Set<number>;
  onTogglePromptLineExclusion?: (index: number) => void;
  onInputChange: (key: string, value: any) => void;
  setGraphDirty: (dirty: boolean) => void;
  dockCanBlend: boolean;
};

export function StepCardDockPromptRow({
  step,
  wantsPrompt,
  isTtsStep,
  isVideoLipsyncStep,
  isVideoStyleStep,
  isVideoStep,
  inputValues,
  promptParamKeys,
  excludedPromptLineIndexes,
  onTogglePromptLineExclusion,
  onInputChange,
  setGraphDirty,
  dockCanBlend,
}: StepCardDockPromptRowProps): React.ReactElement | null {
  const dockPromptScrollRef = useRef<HTMLDivElement | null>(null);
  const [dockPromptOverflow, setDockPromptOverflow] = useState(false);

  const dockPrimaryPromptKey = promptParamKeys[0] || '';
  const dockRawPromptValue = dockPrimaryPromptKey ? (inputValues[dockPrimaryPromptKey] || '') : '';
  const dockIsCharacterReplacementStep = (() => {
    try {
      const title = String(step.title || '').toLowerCase();
      const desc = String(step.description || '').toLowerCase();
      const stepId = String(step.id || '').toLowerCase();
      return title.includes('character replacement') || desc.includes('character replacement') || stepId.includes('video_character_replace');
    } catch {
      return false;
    }
  })();
  const dockSinglePromptOnly = dockIsCharacterReplacementStep;
  const dockRawLines = dockSinglePromptOnly
    ? [dockRawPromptValue]
    : dockRawPromptValue
      ? dockRawPromptValue.split('\n')
      : [''];
  const dockPromptLines: PromptLineEntry[] = dockSinglePromptOnly
    ? [{ rawIndex: 0, text: dockRawPromptValue.trim(), rawValue: dockRawPromptValue }]
    : dockRawLines.map((line: string, rawIndex: number) => {
        const rawValue = line.split(SOFT_PROMPT_NEWLINE).join('\n');
        return {
          rawIndex,
          text: rawValue.trim(),
          rawValue,
        };
      });

  const dockIsStyleStep = (() => {
    const t = String(step.title || '').toLowerCase();
    const d = String(step.description || '').toLowerCase();
    const sid = String(step.id || '').toLowerCase();
    const looksStyle = t.includes('style') || d.includes('style') || sid.includes('style');
    return step.component_type === 'button_action' && looksStyle && !isVideoStep;
  })();

  const dockIsGenerateStep = (() => {
    const t = String(step.title || '').toLowerCase();
    const d = String(step.description || '').toLowerCase();
    const sid = String(step.id || '').toLowerCase();
    const looksGen = t.includes('generate images') || t === 'generate' || d.includes('generate images') || (sid.includes('generate') && !sid.includes('video'));
    return step.component_type === 'button_action' && looksGen && !isVideoStep;
  })();

  const dockShowChainToggle = dockIsStyleStep || dockIsGenerateStep || isVideoStyleStep;
  const dockChainEnabled = inputValues['chain_prompts'] === 'true';
  const dockBlendKey = `blend_images_${step.id}`;
  const dockBlendEnabled = inputValues[dockBlendKey] === 'true';

  useEffect(() => {
    if (!wantsPrompt || !dockPrimaryPromptKey || isTtsStep) {
      setDockPromptOverflow(false);
      return;
    }

    const el = dockPromptScrollRef.current;
    if (!el) {
      setDockPromptOverflow(false);
      return;
    }

    let frameId: number | null = null;
    let observer: ResizeObserver | null = null;

    const measure = () => {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        const nextOverflow = el.scrollWidth - el.clientWidth > 8;
        setDockPromptOverflow((prev) => (prev === nextOverflow ? prev : nextOverflow));
      });
    };

    measure();
    window.addEventListener('resize', measure);

    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      observer.observe(el);
      Array.from(el.children).forEach((child) => observer?.observe(child as Element));
    }

    return () => {
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [wantsPrompt, dockPrimaryPromptKey, dockPromptLines.length, isTtsStep, step.id]);

  if (isTtsStep || isVideoLipsyncStep || !wantsPrompt || !dockPrimaryPromptKey) {
    return null;
  }

  const dockUpdateLine = (rawIndex: number, newValue: string) => {
    if (dockSinglePromptOnly) {
      onInputChange(dockPrimaryPromptKey, newValue);
      return;
    }
    const safeVal = newValue.replace(/\n/g, SOFT_PROMPT_NEWLINE);
    const updated = [...dockRawLines];
    updated[rawIndex] = safeVal;
    onInputChange(dockPrimaryPromptKey, updated.join('\n'));
  };

  const dockAddLine = () => {
    if (dockSinglePromptOnly) return;
    onInputChange(dockPrimaryPromptKey, [...dockRawLines, ''].join('\n'));
  };

  const dockRemoveLine = (rawIndex: number) => {
    if (dockSinglePromptOnly) return;
    if (dockPromptLines.length <= 1) return;
    onInputChange(dockPrimaryPromptKey, dockRawLines.filter((_line: string, i: number) => i !== rawIndex).join('\n'));
  };

  const dockPromptGapPx = 10;
  const dockAddPromptWidthPx = 112;
  const dockVisiblePromptSlots = Math.min(3, Math.max(1, dockPromptLines.length));
  const dockPromptCardWidth = dockSinglePromptOnly
    ? '100%'
    : dockPromptLines.length <= 3
      ? `calc((100% - ${dockAddPromptWidthPx}px - ${dockPromptGapPx * dockVisiblePromptSlots}px) / ${dockVisiblePromptSlots})`
      : `calc((100% - ${dockAddPromptWidthPx}px - ${dockPromptGapPx * 3}px) / 3)`;

  return (
    <div className="flex w-full items-start gap-3">
      <div className="flex-1 min-w-0">
        <div ref={dockPromptScrollRef} className={`flex w-full gap-2.5 overflow-x-auto overflow-y-hidden scrollbar-hide pr-1 ${dockPromptOverflow || dockSinglePromptOnly ? '' : 'justify-center'}`}>
          {dockPromptLines.map((line: PromptLineEntry, idx: number) => {
            const isExcluded = dockSinglePromptOnly ? false : (excludedPromptLineIndexes ? excludedPromptLineIndexes.has(line.rawIndex) : false);
            return (
              <div
                key={line.rawIndex}
                className="editor-dock-panel relative shrink-0 rounded-[22px] overflow-hidden flex flex-col transition-all"
                style={{
                  width: dockPromptCardWidth,
                  minWidth: dockPromptCardWidth,
                  flexShrink: 0,
                  minHeight: '142px',
                  opacity: isExcluded ? 0.58 : 1,
                }}
              >
                {!dockSinglePromptOnly && (
                  <div className="flex items-center justify-between px-3 pt-2.5 pb-1">
                    <span className="text-[10px] font-semibold rounded-full min-w-5 h-5 px-1.5 flex items-center justify-center" style={{ background: 'color-mix(in srgb, var(--editor-bg-elevated) 86%, transparent)', color: 'var(--editor-text-primary)', border: '1px solid color-mix(in srgb, var(--editor-accent-muted) 16%, var(--editor-border-hover))' }}>{idx + 1}</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onTogglePromptLineExclusion && onTogglePromptLineExclusion(line.rawIndex)}
                        className="w-5 h-5 flex items-center justify-center rounded transition-all"
                        title={isExcluded ? 'Click to include' : 'Click to exclude'}
                        style={{ background: isExcluded ? 'rgba(239,68,68,0.14)' : 'color-mix(in srgb, var(--editor-bg-elevated) 84%, transparent)', color: isExcluded ? '#ef4444' : 'var(--editor-text-secondary)', border: isExcluded ? '1px solid rgba(239,68,68,0.22)' : '1px solid color-mix(in srgb, var(--editor-accent-muted) 12%, var(--editor-border))' }}
                      >
                        {isExcluded
                          ? <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
                          : <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg>
                        }
                      </button>
                      {dockPromptLines.length > 1 && (
                        <button type="button" onClick={() => dockRemoveLine(line.rawIndex)} className="w-5 h-5 flex items-center justify-center rounded hover:text-red-400 hover:bg-red-500/10" style={{ color: 'var(--editor-text-muted)', border: '1px solid color-mix(in srgb, var(--editor-accent-muted) 10%, var(--editor-border))' }} title="Remove prompt">
                          <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
                        </button>
                      )}
                    </div>
                  </div>
                )}
                <textarea
                  value={dockSinglePromptOnly ? line.rawValue : line.rawValue.split(SOFT_PROMPT_NEWLINE).join('\n')}
                  onChange={(e) => dockUpdateLine(line.rawIndex, e.target.value)}
                  placeholder={dockSinglePromptOnly ? 'You can add elements to the screen and achieve motion effects through prompt words.' : idx === 0 ? 'Describe what to generate...' : `Prompt ${idx + 1}...`}
                  className={`w-full flex-1 bg-transparent border-none outline-none text-[15px] leading-6 resize-none scrollbar-auto-hide ${dockSinglePromptOnly ? 'px-4 pt-4 pb-4' : 'px-3 pb-3'}`}
                  style={{ color: 'var(--editor-text-primary)', minHeight: dockSinglePromptOnly ? '118px' : '92px' }}
                  rows={dockSinglePromptOnly ? 5 : 4}
                  onKeyDown={(e) => {
                    if (!dockSinglePromptOnly && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); dockAddLine(); }
                  }}
                />
              </div>
            );
          })}
          {!dockSinglePromptOnly && (
            <button
              type="button"
              onClick={dockAddLine}
              className="editor-dock-panel relative shrink-0 rounded-[22px] overflow-hidden flex flex-col items-center justify-center transition-all text-center"
              style={{
                width: '112px',
                minWidth: '112px',
                flexShrink: 0,
                minHeight: '142px',
              }}
              title="Add prompt"
            >
              <span className="mb-3 flex h-8 w-8 items-center justify-center rounded-full" style={{ background: 'color-mix(in srgb, var(--editor-bg-elevated) 84%, transparent)', color: 'var(--editor-text-primary)', border: '1px solid color-mix(in srgb, var(--editor-accent-muted) 14%, var(--editor-border-hover))' }}>
                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" /></svg>
              </span>
              <span className="text-[11px] font-medium" style={{ color: 'var(--editor-text-secondary)' }}>Add prompt</span>
            </button>
          )}
        </div>
      </div>

      {(dockShowChainToggle || dockIsStyleStep) && (
        <div className={`flex flex-col items-end gap-1.5 shrink-0 pt-1 ${dockPromptOverflow ? 'self-stretch justify-start' : ''}`}>
          {dockShowChainToggle && (
            <button
              type="button"
              onClick={() => {
                const next = dockChainEnabled ? 'false' : 'true';
                if (!dockChainEnabled && dockBlendEnabled) onInputChange(dockBlendKey, 'false');
                onInputChange('chain_prompts', next);
                setGraphDirty(true);
              }}
              className={`${dockChainEnabled ? 'editor-dock-control-active' : 'editor-dock-control'} inline-flex items-center text-[10px] px-2.5 py-1 rounded-full transition-colors whitespace-nowrap`}
              style={{ minWidth: '76px', justifyContent: 'center' }}
            >
              <span className="mr-1.5 inline-flex h-2.5 w-2.5 rounded-full transition-colors" style={{ background: dockChainEnabled ? 'var(--editor-text-primary)' : 'var(--editor-text-muted)' }} />
              <span>Chain</span>
            </button>
          )}
          {dockIsStyleStep && (
            <button
              type="button"
              onClick={() => {
                if (!dockCanBlend) return;
                const next = dockBlendEnabled ? 'false' : 'true';
                if (!dockBlendEnabled && dockChainEnabled) onInputChange('chain_prompts', 'false');
                onInputChange(dockBlendKey, next);
                setGraphDirty(true);
              }}
              disabled={!dockCanBlend}
              className={`${dockBlendEnabled ? 'editor-dock-control-active' : 'editor-dock-control'} inline-flex items-center text-[10px] px-2.5 py-1 rounded-full transition-colors whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed`}
              style={{ minWidth: '76px', justifyContent: 'center' }}
            >
              <span className="mr-1.5 inline-flex h-2.5 w-2.5 rounded-full transition-colors" style={{ background: dockBlendEnabled ? 'var(--editor-text-primary)' : 'var(--editor-text-muted)' }} />
              <span>Blend</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
