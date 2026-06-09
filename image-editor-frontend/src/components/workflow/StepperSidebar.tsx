"use client";

import React, { useState, useRef, useEffect, useMemo } from "react";
import {
  Upload as UploadIcon,
  Download as DownloadIcon,
  FileText as FileTextIcon,
  Info as InfoIcon,
  MessageSquare as MessageSquareIcon,
  Play as PlayIcon,
  Image as ImageIcon,
  AlertCircle as AlertCircleIcon,
  Loader as LoaderIcon,
  CheckCircle as CheckCircleIcon,
  Plus as PlusIcon,
  ChevronDown as ChevronDownIcon,
  ArrowUp as ArrowUpIcon,
  ArrowDown as ArrowDownIcon,
  Maximize as MaximizeIcon,
  Trash2 as Trash2Icon,
} from "lucide-react";
import { Step } from "../../types/workflow";
import { UploadedMediaFile } from "../../types/media";
import { inferWorkflowDisplayStepKind, normalizeStepTitle } from '@/lib/workflowStepPresentation';

type BuilderLikeStepKind =
  | 'upload'
  | 'analyze_video'
  | 'chat_agent'
  | 'generate'
  | 'style'
  | 'editor'
  | 'upscale'
  | 'video_generate'
  | 'video_style'
  | 'video_character_replace'
  | 'video_lipsync'
  | 'auto_caption'
  | 'tts'
  | 'download';

export interface StepperSidebarProps {
  steps: Step[];
  selectedStepId: string | null;
  onSelectStep: (id: string) => void;
  onDeleteStep: (id: string) => void;
  disabledStepIds: Set<string>;
  validationErrors: Record<string, string>;
  uploadingStates: Record<string, boolean>;
  uploadErrors: Record<string, string | null>;
  stepUploadedMediaFiles: Record<string, Record<string, UploadedMediaFile>>;
  completedSteps: Set<string>;
  onAddStep?: (kind: BuilderLikeStepKind) => void;
  onMoveStepUp?: (id: string) => void;
  onMoveStepDown?: (id: string) => void;
  onReorderSteps?: (steps: Step[]) => void;
  /** When true, renders a compact stepper showing only step numbers */
  compact?: boolean;
  /** Optional map of which step kinds are currently allowed by the workflow classifier */
  canAddKind?: Partial<Record<BuilderLikeStepKind, boolean>>;
};

function stepTypeIcon(type?: Step["component_type"]) {
  switch (type) {
    case "upload":
      return <UploadIcon className="h-4 w-4" />;
    case "download":
      return <DownloadIcon className="h-4 w-4" />;
    case "input_text":
      return <FileTextIcon className="h-4 w-4" />;
    case "display_info":
      return <InfoIcon className="h-4 w-4" />;
    case "button_action":
      return <PlayIcon className="h-4 w-4" />;
    default:
      return <ImageIcon className="h-4 w-4" />;
  }
}

export default function StepperSidebar({
  steps,
  selectedStepId,
  onSelectStep,
  onDeleteStep,
  disabledStepIds,
  validationErrors,
  uploadingStates,
  uploadErrors,
  stepUploadedMediaFiles,
  completedSteps,
  onAddStep,
  onMoveStepUp,
  onMoveStepDown,
  onReorderSteps,
  compact = false,
  canAddKind,
}: StepperSidebarProps) {
  const [isAddOpen, setIsAddOpen] = useState(false);
  const addMenuRef = useRef<HTMLDivElement | null>(null);
  const [draggingStepId, setDraggingStepId] = useState<string | null>(null);
  const [dragOverInfo, setDragOverInfo] = useState<{ stepId: string; position: 'above' | 'below' } | null>(null);

  const existingKinds = useMemo(() => {
    const kinds = new Set<BuilderLikeStepKind>();
    try {
      for (const s of steps || []) {
        const inferred = inferWorkflowDisplayStepKind(s);
        if (inferred && inferred !== 'download') kinds.add(inferred);
      }
    } catch {}
    return kinds;
  }, [steps]);

  const isAnalyzeStep = (step?: Step | null): boolean => {
    try {
      if (!step || step.component_type !== 'button_action') return false;
      const req = Array.isArray((step as any)?.required_parameters) ? ((step as any).required_parameters as any[]) : [];
      const keys = new Set(req.map((p: any) => String(p?.key || '')).filter(Boolean));
      const title = String(step.title || '').toLowerCase();
      const id = String(step.id || '').toLowerCase();
      return (
        (keys.has('max_scenes') && (keys.has('brand_description') || keys.has('target_audience'))) ||
        title.includes('analyze reference media') ||
        title.includes('analyze video') ||
        id.includes('analyze_video')
      );
    } catch {
      return false;
    }
  };

  const isAnalyzeAppendBlocked = Boolean(steps?.length) && isAnalyzeStep(steps[steps.length - 1]);

  const canReorder = Boolean(onReorderSteps) && (steps?.length || 0) > 1;

  const clearDragState = () => {
    setDraggingStepId(null);
    setDragOverInfo(null);
  };

  const handleTrashDragOver = (e: React.DragEvent) => {
    if (!canReorder || !draggingStepId) return;
    e.preventDefault();
    try {
      e.dataTransfer.dropEffect = 'move';
    } catch {}
    setDragOverInfo(null);
  };

  const handleTrashDrop = (e: React.DragEvent) => {
    if (!canReorder || !draggingStepId) return;
    e.preventDefault();
    const stepId = draggingStepId;
    clearDragState();
    onDeleteStep(stepId);
  };

  const handleDragStart = (e: React.DragEvent, stepId: string) => {
    if (!canReorder) return;
    setDraggingStepId(stepId);
    setDragOverInfo(null);
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('text/plain', stepId);
    } catch {}
  };

  const handleDragOver = (e: React.DragEvent, stepId: string) => {
    if (!canReorder) return;
    if (!draggingStepId) return;
    if (draggingStepId === stepId) return;
    e.preventDefault();
    try {
      e.dataTransfer.dropEffect = 'move';
    } catch {}

    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const midpoint = rect.top + rect.height / 2;
    const position: 'above' | 'below' = e.clientY > midpoint ? 'below' : 'above';
    setDragOverInfo({ stepId, position });
  };

  const handleDrop = (e: React.DragEvent, stepId: string) => {
    if (!canReorder) return;
    if (!draggingStepId) return;
    e.preventDefault();

    const fromIdx = steps.findIndex((s) => s.id === draggingStepId);
    const overIdx = steps.findIndex((s) => s.id === stepId);
    if (fromIdx === -1 || overIdx === -1 || fromIdx === overIdx) {
      clearDragState();
      return;
    }

    const position = dragOverInfo && dragOverInfo.stepId === stepId ? dragOverInfo.position : 'above';
    let destIdx = overIdx + (position === 'below' ? 1 : 0);

    const reordered = [...steps];
    const [moved] = reordered.splice(fromIdx, 1);
    if (!moved) {
      clearDragState();
      return;
    }

    if (fromIdx < destIdx) destIdx -= 1;
    destIdx = Math.max(0, Math.min(reordered.length, destIdx));
    reordered.splice(destIdx, 0, moved);

    onReorderSteps?.(reordered);
    clearDragState();
  };

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (addMenuRef.current && !addMenuRef.current.contains(event.target as Node)) {
        setIsAddOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  const trashActive = Boolean(draggingStepId);

  // Compact mode: render minimal stepper with just numbers
  if (compact) {
    return (
      <aside className="w-full flex flex-row lg:flex-col lg:h-full overflow-visible" style={{ background: 'transparent' }}>
        <div className="px-2 py-2 lg:py-4 border-r lg:border-r-0 lg:border-b flex items-center justify-center relative" style={{ borderColor: 'var(--editor-border)' }}>
          {onAddStep && (
            <div className="relative" ref={addMenuRef}>
              <button
                type="button"
                onClick={() => setIsAddOpen((prev) => !prev)}
                className="flex items-center justify-center w-8 h-8 rounded-lg border transition-all duration-200"
                style={{
                  borderColor: 'var(--editor-border)',
                  color: 'var(--editor-text-primary)',
                  background: 'var(--editor-bg-tertiary)',
                }}
                title="Add Step"
              >
                <PlusIcon className="h-4 w-4" />
              </button>
              {isAddOpen && (
                <div className="absolute left-full ml-2 top-0 w-130 rounded-xl z-[100] py-2 overflow-hidden grid grid-cols-3 gap-1" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
                  <button type="button" onClick={() => { setIsAddOpen(false); onAddStep && onAddStep("upload"); }} className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors" style={{ color: 'var(--editor-text-primary)' }}>
                    <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}><UploadIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} /></div>
                    <div className="flex flex-col text-left"><span className="font-medium">Upload Media</span><span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Add a media upload step</span></div>
                  </button>
                  <button
                    type="button"
                    disabled={isAnalyzeAppendBlocked || canAddKind?.analyze_video === false}
                    title={
                      isAnalyzeAppendBlocked
                        ? 'Add image or video steps after this analysis step before adding another analysis step.'
                        : canAddKind?.analyze_video === false
                          ? 'Step currently not supported by this workflow, please create a new workflow around this step.'
                          : ''
                    }
                    onClick={() => {
                      if (isAnalyzeAppendBlocked || canAddKind?.analyze_video === false) return;
                      setIsAddOpen(false);
                      onAddStep && onAddStep("analyze_video");
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-accent-subtle)' }}><PlayIcon className="h-4 w-4" style={{ color: 'var(--editor-accent)' }} /></div>
                    <div className="flex flex-col text-left"><span className="font-medium">Analyze Reference Media</span><span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Analyze upstream media and fill prompts</span></div>
                  </button>
                  <button
                    type="button"
                    disabled={canAddKind?.chat_agent === false}
                    title={
                      canAddKind?.chat_agent === false
                        ? 'Step currently not supported by this workflow, please create a new workflow around this step.'
                        : ''
                    }
                    onClick={() => {
                      if (canAddKind?.chat_agent === false) return;
                      setIsAddOpen(false);
                      onAddStep && onAddStep("chat_agent");
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-accent-subtle)' }}><MessageSquareIcon className="h-4 w-4" style={{ color: 'var(--editor-accent)' }} /></div>
                    <div className="flex flex-col text-left"><span className="font-medium">Story Chat Agent</span><span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Chat to rewrite prompts below</span></div>
                  </button>
                  <button
                    type="button"
                    disabled={existingKinds.has('generate') || canAddKind?.generate === false}
                    title={
                      existingKinds.has('generate')
                        ? 'Only one Generate Images step is allowed per workflow'
                        : canAddKind?.generate === false
                          ? 'Step currently not supported by this workflow, please create a new workflow around this step.'
                          : ''
                    }
                    onClick={() => {
                      if (existingKinds.has('generate') || canAddKind?.generate === false) return;
                      setIsAddOpen(false);
                      onAddStep && onAddStep("generate");
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}><PlayIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} /></div>
                    <div className="flex flex-col text-left"><span className="font-medium">Generate Images</span><span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Generate images from text</span></div>
                  </button>
                  <button
                    type="button"
                    disabled={existingKinds.has('style') || canAddKind?.style === false}
                    title={
                      existingKinds.has('style')
                        ? 'Only one Apply Styles step is allowed per workflow'
                        : canAddKind?.style === false
                          ? 'Step currently not supported by this workflow, please create a new workflow around this step.'
                          : ''
                    }
                    onClick={() => {
                      if (existingKinds.has('style') || canAddKind?.style === false) return;
                      setIsAddOpen(false);
                      onAddStep && onAddStep("style");
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}><ImageIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} /></div>
                    <div className="flex flex-col text-left"><span className="font-medium">Apply Styles</span><span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Apply styles to uploaded or generated images</span></div>
                  </button>
                  <button
                    type="button"
                    disabled={existingKinds.has('video_generate') || canAddKind?.video_generate === false}
                    title={
                      existingKinds.has('video_generate')
                        ? 'Only one Generate Video step is allowed per workflow'
                        : canAddKind?.video_generate === false
                          ? 'Step currently not supported by this workflow, please create a new workflow around this step.'
                          : ''
                    }
                    onClick={() => {
                      if (existingKinds.has('video_generate') || canAddKind?.video_generate === false) return;
                      setIsAddOpen(false);
                      onAddStep && onAddStep("video_generate");
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}><PlayIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} /></div>
                    <div className="flex flex-col text-left"><span className="font-medium">Generate Video</span><span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Generate videos from text</span></div>
                  </button>
                  <button
                    type="button"
                    disabled={existingKinds.has('video_style') || canAddKind?.video_style === false}
                    title={
                      existingKinds.has('video_style')
                        ? 'Only one Style Video step is allowed per workflow'
                        : canAddKind?.video_style === false
                          ? 'Step currently not supported by this workflow, please create a new workflow around this step.'
                          : ''
                    }
                    onClick={() => {
                      if (existingKinds.has('video_style') || canAddKind?.video_style === false) return;
                      setIsAddOpen(false);
                      onAddStep && onAddStep("video_style");
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-accent-subtle)' }}>
                      <ImageIcon className="h-4 w-4" style={{ color: 'var(--editor-accent)' }} />
                    </div>
                    <div className="flex flex-col text-left">
                      <span className="font-medium">Style Video</span>
                      <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Animate or stylize into videos</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    disabled={existingKinds.has('video_character_replace') || canAddKind?.video_character_replace === false}
                    title={
                      existingKinds.has('video_character_replace')
                        ? 'Only one Character Replacement step is allowed per workflow'
                        : canAddKind?.video_character_replace === false
                          ? 'Step currently not supported by this workflow, please create a new workflow around this step.'
                          : ''
                    }
                    onClick={() => {
                      if (existingKinds.has('video_character_replace') || canAddKind?.video_character_replace === false) return;
                      setIsAddOpen(false);
                      onAddStep && onAddStep("video_character_replace");
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-accent-subtle)' }}>
                      <ImageIcon className="h-4 w-4" style={{ color: 'var(--editor-accent)' }} />
                    </div>
                    <div className="flex flex-col text-left">
                      <span className="font-medium">Character Replacement (Kling)</span>
                      <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Swap a character in video with Kling</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    disabled={existingKinds.has('video_lipsync') || canAddKind?.video_lipsync === false}
                    title={
                      existingKinds.has('video_lipsync')
                        ? 'Only one Lip Sync Video step is allowed per workflow'
                        : canAddKind?.video_lipsync === false
                          ? 'Step currently not supported by this workflow, please create a new workflow around this step.'
                          : ''
                    }
                    onClick={() => {
                      if (existingKinds.has('video_lipsync') || canAddKind?.video_lipsync === false) return;
                      setIsAddOpen(false);
                      onAddStep && onAddStep("video_lipsync");
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}>
                      <PlayIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
                    </div>
                    <div className="flex flex-col text-left">
                      <span className="font-medium">Lip Sync Video</span>
                      <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Sync lip movements in video to an audio track</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    disabled={canAddKind?.auto_caption === false}
                    title={
                      canAddKind?.auto_caption === false
                        ? 'Step currently not supported by this workflow, please create a new workflow around this step.'
                        : ''
                    }
                    onClick={() => {
                      if (canAddKind?.auto_caption === false) return;
                      setIsAddOpen(false);
                      onAddStep && onAddStep("auto_caption");
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}><PlayIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} /></div>
                    <div className="flex flex-col text-left">
                      <span className="font-medium">Auto Caption Video</span>
                      <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Automatically add captions/subtitles</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    disabled={canAddKind?.editor === false}
                    title={
                      canAddKind?.editor === false
                        ? 'Step currently not supported by this workflow, please create a new workflow around this step.'
                        : ''
                    }
                    onClick={() => {
                      if (canAddKind?.editor === false) return;
                      setIsAddOpen(false);
                      onAddStep && onAddStep("editor");
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}><FileTextIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} /></div>
                    <div className="flex flex-col text-left">
                      <span className="font-medium">Editor</span>
                      <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Add a selection/mask editor step</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    disabled={canAddKind?.tts === false}
                    title={
                      canAddKind?.tts === false
                        ? 'Step currently not supported by this workflow, please create a new workflow around this step.'
                        : ''
                    }
                    onClick={() => {
                      if (canAddKind?.tts === false) return;
                      setIsAddOpen(false);
                      onAddStep && onAddStep("tts");
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}>
                      <PlayIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
                    </div>
                    <div className="flex flex-col text-left">
                      <span className="font-medium">Generate Voice</span>
                      <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Turn text into audio narration</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    disabled={canAddKind?.upscale === false}
                    title={
                      canAddKind?.upscale === false
                        ? 'Step currently not supported by this workflow, please create a new workflow around this step.'
                        : ''
                    }
                    onClick={() => {
                      if (canAddKind?.upscale === false) return;
                      setIsAddOpen(false);
                      onAddStep && onAddStep("upscale");
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}><MaximizeIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} /></div>
                    <div className="flex flex-col text-left">
                      <span className="font-medium">Upscale Images</span>
                      <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Enhance image resolution</span>
                    </div>
                  </button>
                  {/* <div className="border-t border-white/[0.06] my-2 mx-3 col-span-2" /> */}
                  <button
                    type="button"
                    disabled={canAddKind?.download === false}
                    title={
                      canAddKind?.download === false
                        ? 'Only one Download step is allowed per workflow'
                        : ''
                    }
                    onClick={() => {
                      if (canAddKind?.download === false) return;
                      setIsAddOpen(false);
                      onAddStep && onAddStep("download");
                    }}
                    className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}><DownloadIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} /></div>
                    <div className="flex flex-col text-left">
                      <span className="font-medium">Download</span>
                      <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Add a download step</span>
                    </div>
                  </button>
                </div>
              )}
            </div>
            )}
          </div>
        <ol className="py-2 lg:py-3 px-2 lg:px-0 flex-1 flex flex-row lg:flex-col items-center justify-center gap-1 overflow-x-auto lg:overflow-x-visible overflow-y-visible lg:overflow-y-auto">
          {steps.map((step, idx) => {
            const isSelected = step.id === selectedStepId;
            const isDisabled = disabledStepIds.has(step.id);
            const hasValidationError = Boolean(validationErrors[step.id]);
            const isUploading = Boolean(uploadingStates[step.id]);
            const hasUploadError = Boolean(uploadErrors[step.id]);
            const isCompleted = completedSteps.has(step.id);
            const isDragging = draggingStepId === step.id;
            const isDragOver = dragOverInfo?.stepId === step.id && draggingStepId !== step.id;

            return (
              <li key={step.id} className="relative group">
                <div className="flex items-center justify-center">
                  <button
                    type="button"
                    draggable={canReorder}
                    onDragStart={(e) => handleDragStart(e, step.id)}
                    onDragOver={(e) => handleDragOver(e, step.id)}
                    onDrop={(e) => handleDrop(e, step.id)}
                    onDragEnd={clearDragState}
                    onClick={() => onSelectStep(step.id)}
                    className={`relative flex items-center justify-center w-10 h-10 rounded-xl text-sm font-bold transition-all duration-200 group-hover:w-11 ${
                      isDisabled ? 'opacity-60 cursor-not-allowed' : (canReorder ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer')
                    } ${
                      isSelected
                        ? ''
                        : ''
                    } ${isDragging ? 'opacity-60' : ''}`}
                    style={isSelected 
                      ? { background: 'color-mix(in srgb, var(--editor-bg-elevated) 90%, transparent)', color: 'var(--editor-text-primary)', border: '1px solid color-mix(in srgb, var(--editor-accent-muted) 16%, var(--editor-border-hover))' }
                      : { background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-muted)' }
                    }
                    aria-current={isSelected ? 'step' : undefined}
                    title={normalizeStepTitle(step) || `Step ${idx + 1}`}
                  >
                    {idx + 1}
                    {/* Status indicators */}
                    {(isUploading || hasValidationError || hasUploadError || isCompleted) && (
                      <span className="absolute -top-1 -right-1">
                        {isUploading && <LoaderIcon className="h-3.5 w-3.5 animate-spin" style={{ color: 'var(--editor-text-muted)' }} />}
                        {!isUploading && (hasValidationError || hasUploadError) && <AlertCircleIcon className="h-3.5 w-3.5 text-red-400" />}
                        {!isUploading && !hasValidationError && !hasUploadError && isCompleted && <CheckCircleIcon className="h-3.5 w-3.5" style={{ color: 'var(--editor-text-muted)' }} />}
                      </span>
                    )}
                  </button>
                </div>
                {/* Connector line */}
                {idx < steps.length - 1 && (
                  <div className="absolute left-full top-1/2 -translate-y-1/2 w-1 h-0.5 lg:left-1/2 lg:-translate-x-1/2 lg:top-full lg:translate-y-0 lg:h-1 lg:w-0.5 bg-white/10" />
                )}
              </li>
            );
          })}
        </ol>
        <div className="px-2 py-2 lg:px-0 lg:py-3 flex items-center justify-center">
          <div
            onDragOver={handleTrashDragOver}
            onDrop={handleTrashDrop}
            onDragEnd={clearDragState}
            className="flex items-center justify-center w-10 h-10 rounded-xl transition-all duration-200"
            style={trashActive
              ? { background: 'rgba(239, 68, 68, 0.14)', color: '#fca5a5', border: '1px solid rgba(239, 68, 68, 0.28)' }
              : { background: 'color-mix(in srgb, var(--editor-bg-elevated) 88%, transparent)', color: 'var(--editor-text-muted)', border: '1px solid color-mix(in srgb, var(--editor-accent-muted) 12%, var(--editor-border))' }}
            title={trashActive ? 'Drop here to delete this step' : 'Drag a step here to delete it'}
          >
            <Trash2Icon className="h-4 w-4" />
          </div>
        </div>
      </aside>
    );
  }

  // Full mode: original stepper with titles
  return (
    <aside className="h-full w-full flex flex-col" style={{ background: 'transparent' }}>
      <div className="px-5 py-4 border-b flex items-center justify-between" style={{ borderColor: 'var(--editor-border)' }}>
        <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--editor-text-muted)' }}>
          Workflow Steps
        </h3>
        {onAddStep && (
          <div className="relative" ref={addMenuRef}>
            <button
              type="button"
              onClick={() => setIsAddOpen((prev) => !prev)}
              className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs transition-all duration-200"
              style={{
                borderColor: 'var(--editor-border)',
                color: 'var(--editor-text-primary)',
                background: 'var(--editor-bg-tertiary)',
              }}
            >
              <PlusIcon className="h-3.5 w-3.5" />
              <span>Add Step</span>
              <ChevronDownIcon className="h-3.5 w-3.5" />
            </button>
            {isAddOpen && (
              <div className="absolute right-0 mt-2 w-80 rounded-xl z-20 py-2 overflow-hidden grid grid-cols-2 gap-1" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddOpen(false);
                    onAddStep && onAddStep("upload");
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}>
                    <UploadIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
                  </div>
                  <div className="flex flex-col text-left">
                    <span className="font-medium">Upload Media</span>
                    <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Add a media upload step</span>
                  </div>
                </button>
                <button
                  type="button"
                  disabled={isAnalyzeAppendBlocked || canAddKind?.analyze_video === false}
                  title={
                    isAnalyzeAppendBlocked
                      ? 'Add image or video steps after this analysis step before adding another analysis step.'
                      : canAddKind?.analyze_video === false
                        ? 'Step not supported by current workflow, please create a new workflow around this step.'
                        : ''
                  }
                  onClick={() => {
                    if (isAnalyzeAppendBlocked || canAddKind?.analyze_video === false) return;
                    setIsAddOpen(false);
                    onAddStep && onAddStep("analyze_video");
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-accent-subtle)' }}>
                    <PlayIcon className="h-4 w-4" style={{ color: 'var(--editor-accent)' }} />
                  </div>
                  <div className="flex flex-col text-left">
                    <span className="font-medium">Analyze Reference Media</span>
                    <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Analyze upstream media and fill prompts</span>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddOpen(false);
                    onAddStep && onAddStep("generate");
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}>
                    <PlayIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
                  </div>
                  <div className="flex flex-col text-left">
                    <span className="font-medium">Generate Images</span>
                    <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Generate images from text</span>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddOpen(false);
                    onAddStep && onAddStep("style");
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}>
                    <ImageIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
                  </div>
                  <div className="flex flex-col text-left">
                    <span className="font-medium">Apply Styles</span>
                    <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Apply styles to uploaded or generated images</span>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddOpen(false);
                    onAddStep && onAddStep("video_generate");
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}>
                    <PlayIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
                  </div>
                  <div className="flex flex-col text-left">
                    <span className="font-medium">Generate Video</span>
                    <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Generate videos from text</span>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddOpen(false);
                    onAddStep && onAddStep("video_style");
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-accent-subtle)' }}>
                    <ImageIcon className="h-4 w-4" style={{ color: 'var(--editor-accent)' }} />
                  </div>
                  <div className="flex flex-col text-left">
                    <span className="font-medium">Style Video</span>
                    <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Animate or stylize into videos</span>
                  </div>
                </button>
                <button
                  type="button"
                  disabled={existingKinds.has('video_character_replace') || canAddKind?.video_character_replace === false}
                  title={
                    existingKinds.has('video_character_replace')
                      ? 'Only one Character Replacement step is allowed per workflow'
                      : canAddKind?.video_character_replace === false
                        ? 'Step not supported by current workflow, please create a new workflow around this step.'
                        : ''
                  }
                  onClick={() => {
                    if (existingKinds.has('video_character_replace') || canAddKind?.video_character_replace === false) return;
                    setIsAddOpen(false);
                    onAddStep && onAddStep("video_character_replace");
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-accent-subtle)' }}>
                    <ImageIcon className="h-4 w-4" style={{ color: 'var(--editor-accent)' }} />
                  </div>
                  <div className="flex flex-col text-left">
                    <span className="font-medium">Character Replacement (Kling)</span>
                    <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Swap a character in video with Kling</span>
                  </div>
                </button>
                <button
                  type="button"
                  disabled={existingKinds.has('video_lipsync') || canAddKind?.video_lipsync === false}
                  title={
                    existingKinds.has('video_lipsync')
                      ? 'Only one Lip Sync Video step is allowed per workflow'
                      : canAddKind?.video_lipsync === false
                        ? 'Step not supported by current workflow, please create a new workflow around this step.'
                        : ''
                  }
                  onClick={() => {
                    if (existingKinds.has('video_lipsync') || canAddKind?.video_lipsync === false) return;
                    setIsAddOpen(false);
                    onAddStep && onAddStep("video_lipsync");
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}>
                    <PlayIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
                  </div>
                  <div className="flex flex-col text-left">
                    <span className="font-medium">Lip Sync Video</span>
                    <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Sync lip movements in video to an audio track</span>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddOpen(false);
                    onAddStep && onAddStep("auto_caption");
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}>
                    <PlayIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
                  </div>
                  <div className="flex flex-col text-left">
                    <span className="font-medium">Auto Caption Video</span>
                    <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Automatically add captions/subtitles</span>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddOpen(false);
                    onAddStep && onAddStep("editor");
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}>
                    <FileTextIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
                  </div>
                  <div className="flex flex-col text-left">
                    <span className="font-medium">Editor</span>
                    <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Add a selection/mask editor step</span>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddOpen(false);
                    onAddStep && onAddStep("tts");
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}>
                    <PlayIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
                  </div>
                  <div className="flex flex-col text-left">
                    <span className="font-medium">Generate Voice</span>
                    <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Turn text into audio narration</span>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddOpen(false);
                    onAddStep && onAddStep("upscale");
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}>
                    <MaximizeIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
                  </div>
                  <div className="flex flex-col text-left">
                    <span className="font-medium">Upscale Images</span>
                    <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Enhance image resolution</span>
                  </div>
                </button>
                <div className="border-t border-white/[0.06] my-2 mx-3" />
                <button
                  type="button"
                  onClick={() => {
                    setIsAddOpen(false);
                    onAddStep && onAddStep("download");
                  }}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-white/5 transition-colors"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <div className="h-8 w-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--editor-bg-tertiary)' }}>
                    <DownloadIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
                  </div>
                  <div className="flex flex-col text-left">
                    <span className="font-medium">Download</span>
                    <span className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Add a download step</span>
                  </div>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      <ol className="py-2">
        {steps.map((step, idx) => {
          const isSelected = step.id === selectedStepId;
          const isDisabled = disabledStepIds.has(step.id);
          const hasValidationError = Boolean(validationErrors[step.id]);
          const isUploading = Boolean(uploadingStates[step.id]);
          const hasUploadError = Boolean(uploadErrors[step.id]);
          const isCompleted = completedSteps.has(step.id);
          const isDragging = draggingStepId === step.id;
          const isDragOver = dragOverInfo?.stepId === step.id && draggingStepId !== step.id;
          const isUploadOptional = (() => {
            try { if ((step as any)?.optional === true) return true; } catch {}
            const t = (step.title || '').toLowerCase();
            const d = (step.description || '').toLowerCase();
            return t.includes('optional') || d.includes('optional') || d.includes('you may skip') || d.includes('skip this step');
          })();
          const requiresUpload =
            step.component_type === "upload" && !isUploadOptional &&
            (!stepUploadedMediaFiles[step.id] ||
              Object.keys(stepUploadedMediaFiles[step.id]).length === 0);

          return (
            <li key={step.id} className="group px-3 py-1">
              <div className={`rounded-xl transition-all duration-200 ${isDragging ? 'opacity-60' : ''}`} style={isSelected ? { background: 'var(--editor-accent-subtle)', border: '1px solid var(--editor-border)' } : { border: '1px solid transparent' }}>
                <div className="flex items-center gap-3 px-4 py-3">
                  <button
                    type="button"
                    draggable={canReorder}
                    onDragStart={(e) => handleDragStart(e, step.id)}
                    onDragOver={(e) => handleDragOver(e, step.id)}
                    onDrop={(e) => handleDrop(e, step.id)}
                    onDragEnd={clearDragState}
                    onClick={() => onSelectStep(step.id)}
                    className={`${isDisabled ? "opacity-60 cursor-not-allowed" : (canReorder ? "cursor-grab active:cursor-grabbing" : "cursor-pointer")} flex items-center gap-3 text-left flex-1`}
                    aria-current={isSelected ? "step" : undefined}
                  >
                    <span
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold transition-all"
                      style={isSelected 
                        ? { background: 'color-mix(in srgb, var(--editor-bg-elevated) 90%, transparent)', color: 'var(--editor-text-primary)', border: '1px solid color-mix(in srgb, var(--editor-accent-muted) 16%, var(--editor-border-hover))' }
                        : { background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-muted)' }
                      }
                    >
                      {idx + 1}
                    </span>
                    <span className="flex items-center gap-2 text-sm" style={{ color: 'var(--editor-text-primary)' }}>
                      <span style={{ color: 'var(--editor-text-muted)' }}>
                        {stepTypeIcon(step.component_type)}
                      </span>
                      <span className="line-clamp-1 font-medium">
                        {normalizeStepTitle(step) || step.component_type || `Step ${idx + 1}`}
                      </span>
                    </span>
                    <span className="ml-auto flex items-center gap-2">
                      {isUploading && (
                        <LoaderIcon className="h-4 w-4 animate-spin" style={{ color: 'var(--editor-text-muted)' }} />
                      )}
                      {hasValidationError && (
                        <AlertCircleIcon className="h-4 w-4 text-red-400" />
                      )}
                      {hasUploadError && (
                        <AlertCircleIcon className="h-4 w-4 text-red-400" />
                      )}
                      {isCompleted && !hasValidationError && !hasUploadError && !isUploading && (
                        <CheckCircleIcon className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
                      )}
                    </span>
                  </button>
                  {(onMoveStepUp || onMoveStepDown) && (
                    <div className="flex flex-col items-center gap-0.5 ml-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      {onMoveStepUp && idx > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onMoveStepUp(step.id);
                          }}
                          className="text-gray-500 hover:text-gray-200 p-1 hover:bg-gray-700/50 rounded transition-colors"
                          aria-label="Move step up"
                        >
                          <ArrowUpIcon className="h-3 w-3" />
                        </button>
                      )}
                      {onMoveStepDown && idx < steps.length - 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onMoveStepDown(step.id);
                          }}
                          className="text-gray-500 hover:text-gray-200 p-1 hover:bg-gray-700/50 rounded transition-colors"
                          aria-label="Move step down"
                        >
                          <ArrowDownIcon className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {step.component_type === 'upload' && (
                  <div className="px-14 pb-3 -mt-1">
                    {requiresUpload ? (
                      <p className="text-[11px] text-amber-400 font-medium">Upload required</p>
                    ) : (
                      <p className="text-[11px] text-gray-500">{isUploadOptional ? 'Optional – you can skip this upload' : ''}</p>
                    )}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <div className="px-4 py-4 mt-auto">
        <div
          onDragOver={handleTrashDragOver}
          onDrop={handleTrashDrop}
          onDragEnd={clearDragState}
          className="flex items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-medium transition-all duration-200"
          style={trashActive
            ? { background: 'rgba(239, 68, 68, 0.14)', color: '#fca5a5', border: '1px solid rgba(239, 68, 68, 0.28)' }
            : { background: 'color-mix(in srgb, var(--editor-bg-elevated) 90%, transparent)', color: 'var(--editor-text-muted)', border: '1px solid color-mix(in srgb, var(--editor-accent-muted) 12%, var(--editor-border))' }}
          title={trashActive ? 'Drop here to delete this step' : 'Drag a step into the bin to delete it'}
        >
          <Trash2Icon className="h-4 w-4" />
          <span>{trashActive ? 'Drop to delete step' : 'Drag step to bin'}</span>
        </div>
      </div>
    </aside>
  );
}
