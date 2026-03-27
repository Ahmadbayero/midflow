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
  } = props

  const hasSteps = stepsCount > 0

  return (
    <div className="mb-6 flex items-center justify-between gap-4">
      <div className="min-w-0">
        <h2 className="text-base font-medium truncate" style={{ color: 'var(--editor-text-secondary)' }}>
          {initialRequest || 'Untitled Workflow'}
        </h2>
      </div>
      <div className="flex items-center gap-3 text-xs">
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
        {/* <button
          type="button"
          onClick={onSave}
          disabled={isSaving || !hasSteps}
          className="inline-flex items-center px-3 py-1.5 rounded-md text-xs font-medium transition-colors"
          style={{
            background: isSaving || !hasSteps ? 'var(--editor-bg-tertiary)' : 'var(--editor-accent)',
            border: `1px solid ${isSaving || !hasSteps ? 'var(--editor-border)' : 'var(--editor-accent)'}`,
            color: isSaving || !hasSteps ? 'var(--editor-text-muted)' : 'white',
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
        </button> */}
        {/*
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
        */}
      </div>
    </div>
  )
}
