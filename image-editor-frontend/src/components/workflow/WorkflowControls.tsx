'use client'

import React from 'react'

export type WorkflowAction = 'create' | 'refine'

type Props = {
  currentRequest: string
  initialRequest: string
  currentStepTitle?: string | null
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
    isSaving,
    stepsCount,
    saveError,
    saveMessage,
    onPublish,
    onRenameCurrentStep,
    isPublishing,
  } = props

  const hasSteps = stepsCount > 0
  const displayStepTitle = (currentStepTitle || '').trim() || 'Untitled Step'
  const [isEditingTitle, setIsEditingTitle] = React.useState(false)
  const [draftTitle, setDraftTitle] = React.useState(displayStepTitle)
  const skipBlurCommitRef = React.useRef(false)

  React.useEffect(() => {
    if (!isEditingTitle) {
      setDraftTitle(displayStepTitle)
    }
  }, [displayStepTitle, isEditingTitle])

  const beginTitleEdit = () => {
    if (!hasSteps || !onRenameCurrentStep) return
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
        <div className="flex min-w-0 flex-col items-center gap-1">
          <span className="text-[10px] font-medium uppercase tracking-[0.18em]" style={{ color: 'var(--editor-text-muted)' }}>
            Current step
          </span>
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
              className="w-[min(32rem,70vw)] rounded-xl px-4 py-2 text-center text-base font-medium outline-none transition-all"
              style={{
                background: 'color-mix(in srgb, var(--editor-bg-elevated) 82%, transparent)',
                border: '1px solid color-mix(in srgb, var(--editor-accent-muted) 28%, var(--editor-border-hover))',
                boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 10px 30px rgba(0, 0, 0, 0.18)',
                color: 'var(--editor-text-primary)',
                backdropFilter: 'blur(18px)',
                WebkitBackdropFilter: 'blur(18px)',
              }}
            />
          ) : (
            <button
              type="button"
              onClick={beginTitleEdit}
              disabled={!hasSteps || !onRenameCurrentStep}
              title={hasSteps ? 'Click to rename this step' : undefined}
              className="max-w-[32rem] truncate rounded-xl px-4 py-2 text-base font-medium transition-all"
              style={{
                background: hasSteps ? 'color-mix(in srgb, var(--editor-bg-elevated) 76%, transparent)' : 'transparent',
                border: hasSteps ? '1px solid color-mix(in srgb, var(--editor-accent-muted) 18%, var(--editor-border))' : '1px solid transparent',
                boxShadow: hasSteps ? 'inset 0 1px 0 rgba(255, 255, 255, 0.05)' : 'none',
                color: hasSteps ? 'var(--editor-text-primary)' : 'var(--editor-text-muted)',
                cursor: hasSteps ? 'text' : 'default',
                backdropFilter: hasSteps ? 'blur(16px)' : undefined,
                WebkitBackdropFilter: hasSteps ? 'blur(16px)' : undefined,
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
