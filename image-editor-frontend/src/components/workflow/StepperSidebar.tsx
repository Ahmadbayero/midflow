"use client";

import React from "react";
import {
  Upload as UploadIcon,
  Download as DownloadIcon,
  FileText as FileTextIcon,
  Info as InfoIcon,
  Play as PlayIcon,
  Image as ImageIcon,
  AlertCircle as AlertCircleIcon,
  Loader as LoaderIcon,
  CheckCircle as CheckCircleIcon,
} from "lucide-react";
import { Trash2 as TrashIcon } from "lucide-react";
import { Step } from "../../types/workflow";
import { UploadedMediaFile } from "../../types/media";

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
}: StepperSidebarProps) {
  return (
    <aside className="h-full w-full bg-white dark:bg-gray-900">
      <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-800">
        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">
          Steps
        </h3>
      </div>
      <ol className="divide-y divide-gray-100 dark:divide-gray-800">
        {steps.map((step, idx) => {
          const isSelected = step.id === selectedStepId;
          const isDisabled = disabledStepIds.has(step.id);
          const hasValidationError = Boolean(validationErrors[step.id]);
          const isUploading = Boolean(uploadingStates[step.id]);
          const hasUploadError = Boolean(uploadErrors[step.id]);
          const isCompleted = completedSteps.has(step.id);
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
            <li key={step.id} className="group">
              <div className={`${isSelected ? "bg-gray-800/40" : "hover:bg-gray-800/60"} transition-colors` }>
                <div className="flex items-center gap-2 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => onSelectStep(step.id)}
                    className={`${isDisabled ? "opacity-60 cursor-not-allowed" : "cursor-pointer"} flex items-center gap-3 text-left flex-1`}
                    aria-current={isSelected ? "step" : undefined}
                  >
                    <span
                      className={
                        `flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ` +
                        `${isSelected ? "bg-gray-700 text-white" : "bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-200"}`
                      }
                    >
                      {idx + 1}
                    </span>
                    <span className="flex items-center gap-2 text-sm text-gray-800 dark:text-gray-200">
                      {stepTypeIcon(step.component_type)}
                      <span className="line-clamp-1">
                        {step.title || step.component_type || `Step ${idx + 1}`}
                      </span>
                    </span>
                    <span className="ml-auto flex items-center gap-2">
                      {isUploading && (
                        <LoaderIcon className="h-4 w-4 animate-spin text-gray-400" />
                      )}
                      {hasValidationError && (
                        <AlertCircleIcon className="h-4 w-4 text-red-500" />
                      )}
                      {hasUploadError && (
                        <AlertCircleIcon className="h-4 w-4 text-red-500" />
                      )}
                      {isCompleted && !hasValidationError && !hasUploadError && !isUploading && (
                        <CheckCircleIcon className="h-4 w-4 text-emerald-500" />
                      )}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onDeleteStep(step.id); }}
                    className="opacity-0 group-hover:opacity-100 transition-opacity text-gray-400 hover:text-red-600 p-1"
                    aria-label={`Delete ${step.title || `Step ${idx + 1}`}`}
                  >
                    <TrashIcon className="h-4 w-4" />
                  </button>
                </div>
                {step.component_type === 'upload' && (
                  <div className="px-12 pb-3 -mt-1">
                    {requiresUpload ? (
                      <p className="text-[11px] text-amber-600 dark:text-amber-400">Upload required</p>
                    ) : (
                      <p className="text-[11px] text-gray-500 dark:text-gray-400">{isUploadOptional ? 'Optional – you can skip this upload' : ''}</p>
                    )}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}
