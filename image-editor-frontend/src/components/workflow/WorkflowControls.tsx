'use client'

import React from 'react'
import { Button } from '@/components/ui/button'
import { LoaderIcon, ChevronDownIcon, PlusIcon } from 'lucide-react'

export type WorkflowAction = 'create' | 'refine'

type Props = {
  currentRequest: string
  initialRequest: string
  workflowAction: WorkflowAction
  isDropdownOpen: boolean
  isLoading: boolean
  isSaving: boolean
  stepsCount: number
  hasExecuted?: boolean
  saveError?: string | null
  saveMessage?: string | null
  dropdownRef: React.RefObject<HTMLDivElement | null> | React.MutableRefObject<HTMLDivElement | null>
  onChangeRequest: (value: string) => void
  onPrimaryAction: () => void
  onToggleDropdown: () => void
  onSelectAction: (action: WorkflowAction) => void
  onSave: () => void
}

export default function WorkflowControls(props: Props) {
  const {
    currentRequest,
    initialRequest,
    workflowAction,
    isDropdownOpen,
    isLoading,
    isSaving,
    stepsCount,
    hasExecuted = false,
    saveError,
    saveMessage,
    dropdownRef,
    onChangeRequest,
    onPrimaryAction,
    onToggleDropdown,
    onSelectAction,
    onSave,
  } = props

  const primaryDisabled = isLoading || !currentRequest.trim() || (workflowAction === 'refine' && stepsCount === 0)
  const isRegenerating = isLoading && currentRequest !== initialRequest

  return (
    <div className="mb-8">
      <h2 className="text-2xl font-semibold text-gray-900 dark:text-gray-100 mb-3">Your Workflow Plan</h2>
      <div className="flex items-center gap-2 p-1.5 bg-white/5 dark:bg-gray-900/60 border border-gray-200 dark:border-gray-700 rounded-xl shadow-sm" ref={dropdownRef}>
        <input
          type="text"
          value={currentRequest}
          onChange={(e) => onChangeRequest(e.target.value)}
          onKeyPress={(e) => e.key === 'Enter' && onPrimaryAction()}
          placeholder={workflowAction === 'create' ? 'Describe a new task...' : 'Describe how to refine the current workflow...'}
          className="flex-grow py-3 px-4 bg-transparent text-md text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-0 border-0 placeholder:text-gray-400 dark:placeholder:text-gray-500 placeholder:italic"
          disabled={isLoading}
        />
        <div className="relative flex items-center rounded-lg shadow-md bg-indigo-600 hover:bg-indigo-700 disabled:opacity-70 transition-colors duration-150">
          <Button
            onClick={onPrimaryAction}
            disabled={primaryDisabled}
            className="p-3 text-white rounded-l-md rounded-r-none bg-transparent hover:bg-transparent focus-visible:ring-0 focus-visible:ring-offset-0 h-full"
            aria-label={workflowAction === 'create' ? 'Generate new workflow plan' : 'Refine current workflow plan'}
          >
            {isRegenerating ? (
              <LoaderIcon size={20} className="animate-spin" />
            ) : (
              workflowAction === 'create' ? 'Create' : 'Refine'
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            disabled={isLoading}
            onClick={onToggleDropdown}
            className="p-3 text-white rounded-r-md rounded-l-none border-l border-indigo-500 hover:bg-indigo-700/80 bg-transparent hover:bg-transparent focus-visible:ring-0 focus-visible:ring-offset-0 h-full"
            aria-label="Select workflow action"
          >
            <ChevronDownIcon size={20} />
          </Button>
          {isDropdownOpen && (
            <div className="absolute top-full right-0 mt-2 w-64 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-md shadow-lg z-20">
              <button
                onClick={() => onSelectAction('create')}
                className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center"
              >
                <PlusIcon className="mr-2 h-4 w-4" /> Create New Workflow
              </button>
              <button
                onClick={() => onSelectAction('refine')}
                disabled={stepsCount === 0}
                title={hasExecuted ? 'Refining after execution will restart and you will lose progress.' : undefined}
                className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <LoaderIcon className="mr-2 h-4 w-4" /> Refine Current Workflow
              </button>
            </div>
          )}
        </div>
        <Button
          variant="outline"
          onClick={onSave}
          disabled={isSaving || isLoading || stepsCount === 0}
          className="ml-1"
        >
          {isSaving ? (
            <span className="flex items-center"><LoaderIcon size={16} className="animate-spin mr-2" />Saving…</span>
          ) : (
            'Save Workflow'
          )}
        </Button>
      </div>
      {saveError && (
        <div className="mt-2 text-sm text-red-600 dark:text-red-400">{saveError}</div>
      )}
      {saveMessage && (
        <div className="mt-2 text-sm text-green-600 dark:text-green-400">{saveMessage}</div>
      )}
    </div>
  )
}
