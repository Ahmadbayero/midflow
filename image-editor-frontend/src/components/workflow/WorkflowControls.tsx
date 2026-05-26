'use client'

import React from 'react'

export type WorkflowAction = 'create' | 'refine'

type Props = {
  currentRequest: string
  initialRequest: string
  workflowAction: WorkflowAction
  isDropdownOpen: boolean
  isLoading: boolean
  isSaving: boolean
  isClearing?: boolean
  stepsCount: number
  hasExecuted?: boolean
  hasUnsavedChanges?: boolean
  saveError?: string | null
  saveMessage?: string | null
  dropdownRef: React.RefObject<HTMLDivElement | null> | React.MutableRefObject<HTMLDivElement | null>
  onChangeRequest: (value: string) => void
  onPrimaryAction: () => void
  onToggleDropdown: () => void
  onSelectAction: (action: WorkflowAction) => void
  onSave: () => void
  onClearData: () => void
  onPublish?: () => void
  isPublishing?: boolean
  onUpdateTemplate?: () => void
}

export default function WorkflowControls(props: Props) {
  const {
    initialRequest,
    isSaving,
    isClearing,
    stepsCount,
    hasUnsavedChanges,
    saveError,
    saveMessage,
    onSave,
    onClearData,
    onPublish,
    isPublishing,
    onUpdateTemplate,
  } = props

  const hasSteps = stepsCount > 0

  return (
    <div className="mb-1 grid grid-cols-[1fr_auto_1fr] items-center gap-4">
      <div />
      <div className="min-w-0 justify-self-center text-center">
        <h2 className="text-base font-medium truncate" style={{ color: 'var(--editor-text-secondary)' }}>
          {initialRequest || 'Untitled Workflow'}
        </h2>
      </div>
      <div className="flex items-center justify-self-end gap-3 text-xs">
        {saveError && (
          <span className="whitespace-nowrap max-w-xs truncate" style={{ color: 'var(--editor-error)' }}>
            {saveError}
          </span>
        )}
        {!saveError && saveMessage && (
          <span className="whitespace-nowrap max-w-xs truncate" style={{ color: 'var(--editor-success)' }}>
            {saveMessage}
          </span>
        )}
        {isSaving && !saveMessage && !saveError && (
          <span className="whitespace-nowrap" style={{ color: 'var(--editor-text-muted)' }}>Saving…</span>
        )}
        {isPublishing && !saveMessage && !saveError && (
          <span className="whitespace-nowrap" style={{ color: 'var(--editor-text-muted)' }}>Publishing…</span>
        )}
        <button
          type="button"
          onClick={onSave}
          disabled={isSaving || !hasSteps}
          className="inline-flex items-center px-3 py-1.5 rounded-md text-xs font-medium transition-colors"
          style={{
            background: isSaving || !hasSteps ? 'var(--editor-bg-tertiary)' : 'color-mix(in srgb, var(--editor-accent) 18%, var(--editor-bg-secondary))',
            border: `1px solid ${isSaving || !hasSteps ? 'var(--editor-border)' : 'color-mix(in srgb, var(--editor-accent) 42%, var(--editor-border))'}`,
            color: isSaving || !hasSteps ? 'var(--editor-text-muted)' : 'var(--editor-text-primary)',
            cursor: isSaving || !hasSteps ? 'not-allowed' : 'pointer',
          }}
        >
          {isSaving ? 'Saving…' : 'Save workflow data'}
        </button>
        <button
          type="button"
          onClick={onClearData}
          disabled={isClearing || !hasSteps}
          className="inline-flex items-center px-3 py-1.5 rounded-md text-xs font-medium transition-colors"
          style={{
            background: 'var(--editor-bg-tertiary)',
            border: '1px solid var(--editor-border)',
            color: isClearing || !hasSteps ? 'var(--editor-text-muted)' : 'var(--editor-text-secondary)',
            cursor: isClearing || !hasSteps ? 'not-allowed' : 'pointer',
          }}
        >
          {isClearing ? 'Clearing…' : 'Clear data'}
        </button>
        {onPublish && (
          <button
            type="button"
            onClick={onPublish}
            disabled={isPublishing || !hasSteps}
            className="inline-flex items-center px-3 py-1.5 rounded-md text-xs font-medium transition-colors"
            style={{
              background: isPublishing || !hasSteps ? 'var(--editor-bg-tertiary)' : 'color-mix(in srgb, var(--editor-accent) 12%, var(--editor-bg-secondary))',
              border: `1px solid ${isPublishing || !hasSteps ? 'var(--editor-border)' : 'color-mix(in srgb, var(--editor-accent) 34%, var(--editor-border))'}`,
              color: isPublishing || !hasSteps ? 'var(--editor-text-muted)' : 'var(--editor-text-primary)',
              cursor: isPublishing || !hasSteps ? 'not-allowed' : 'pointer',
            }}
          >
            {isPublishing ? 'Publishing…' : 'Publish workflow'}
          </button>
        )}
        {onUpdateTemplate && (
          <button
            type="button"
            onClick={onUpdateTemplate}
            className="inline-flex items-center px-3 py-1.5 rounded-md text-xs font-medium transition-colors"
            style={{
              background: 'var(--editor-bg-tertiary)',
              border: '1px solid var(--editor-error)', // Red border to indicate dangerous/dev action
              color: 'var(--editor-error)',
              cursor: 'pointer',
            }}
          >
            Update Template (Dev)
          </button>
        )}
      </div>
    </div>
  )
}
