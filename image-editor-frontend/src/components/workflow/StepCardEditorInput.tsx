import React from 'react';
import type { Step } from '../../types/workflow';
import { getEditorCtaLabel } from '../../lib/workflowStepPresentation';

type StepCardEditorInputProps = {
  step: Step;
  onOpenEditor?: () => void;
  isStepDisabled?: boolean;
};

export function StepCardEditorInput({ step, onOpenEditor, isStepDisabled }: StepCardEditorInputProps): React.ReactElement {
  const prompt = getEditorCtaLabel(step);
  return (
    <div className="mt-4">
      <button
        onClick={onOpenEditor}
        disabled={isStepDisabled || !onOpenEditor}
        className="w-full editor-btn-primary editor-glass-accent font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {prompt}
      </button>
    </div>
  );
}
