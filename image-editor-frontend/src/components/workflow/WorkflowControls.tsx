'use client'

import React from 'react'

export type WorkflowAction = 'create' | 'refine'

type Props = {
  currentRequest: string
  initialRequest: string
  currentStepTitle?: string | null
  isCurrentStepTitleEditable?: boolean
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
  onRenameCurrentStep?: (title: string) => void
  isPublishing?: boolean
  onUpdateTemplate?: () => void
}

export default function WorkflowControls(props: Props) {
  const {
    currentStepTitle,
    isCurrentStepTitleEditable = true,
    isSaving,
    stepsCount,
    saveError,
    saveMessage,
    onPublish,
    onRenameCurrentStep,
    isPublishing,
  } = props

  const hasSteps = stepsCount > 0
  const canEditCurrentStepTitle = hasSteps && isCurrentStepTitleEditable && !!onRenameCurrentStep
  const displayStepTitle = (currentStepTitle || '').trim() || 'Untitled Step'
  const [isEditingTitle, setIsEditingTitle] = React.useState(false)
  const [draftTitle, setDraftTitle] = React.useState(displayStepTitle)
  const skipBlurCommitRef = React.useRef(false)

  React.useEffect(() => {
    if (!isEditingTitle) {
      setDraftTitle(displayStepTitle)
    }
  }, [displayStepTitle, isEditingTitle])

  React.useEffect(() => {
    if (!canEditCurrentStepTitle && isEditingTitle) {
      setIsEditingTitle(false)
    }
  }, [canEditCurrentStepTitle, isEditingTitle])

  const beginTitleEdit = () => {
    if (!canEditCurrentStepTitle) return
    setDraftTitle(displayStepTitle)
    setIsEditingTitle(true)
  }

  const commitTitleEdit = () => {
    const nextTitle = draftTitle.trim() || displayStepTitle
    if (onRenameCurrentStep && nextTitle !== displayStepTitle) {
      onRenameCurrentStep(nextTitle)
    }
    setDraftTitle(nextTitle)
    setIsEditingTitle(false)
  }

  const cancelTitleEdit = () => {
    skipBlurCommitRef.current = true
    setDraftTitle(displayStepTitle)
    setIsEditingTitle(false)
  }

  return (
    <div className="mb-1 grid grid-cols-[1fr_auto_1fr] items-center gap-4">
      <div />
      <div className="min-w-0 justify-self-center text-center">
        <div className="flex min-w-0 flex-col items-center">
          {isEditingTitle ? (
            <input
              autoFocus
              value={draftTitle}
              onChange={(event) => setDraftTitle(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
              onBlur={() => {
                if (skipBlurCommitRef.current) {
                  skipBlurCommitRef.current = false
                  return
                }
                commitTitleEdit()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commitTitleEdit()
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  cancelTitleEdit()
                }
              }}
              className="w-[min(60rem,82vw)] bg-transparent px-0 py-0 text-center text-base font-medium outline-none"
              style={{
                color: 'var(--editor-text-primary)',
                border: 'none',
                boxShadow: 'none',
              }}
            />
          ) : (
            <button
              type="button"
              onClick={beginTitleEdit}
              disabled={!canEditCurrentStepTitle}
              title={canEditCurrentStepTitle ? 'Click to rename this step' : undefined}
              className="max-w-[60rem] truncate bg-transparent px-0 py-0 text-base font-medium transition-opacity"
              style={{
                color: hasSteps ? 'var(--editor-text-primary)' : 'var(--editor-text-muted)',
                cursor: canEditCurrentStepTitle ? 'text' : 'default',
                border: 'none',
                boxShadow: 'none',
                background: 'transparent',
                opacity: canEditCurrentStepTitle ? 1 : 0.9,
              }}
            >
              {displayStepTitle}
            </button>
          )}
        </div>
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
        {/*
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
        */}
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
        {/*
        {onUpdateTemplate && (
          <button
            type="button"
            onClick={onUpdateTemplate}
            className="inline-flex items-center px-3 py-1.5 rounded-md text-xs font-medium transition-colors"
            style={{
              background: 'var(--editor-bg-tertiary)',
              border: '1px solid var(--editor-error)',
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
