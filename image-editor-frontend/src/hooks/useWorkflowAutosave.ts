'use client'

import { useRef, useState } from 'react'
import { useWorkflowStore } from '@/stores/workflowStore'
import { saveWorkflow, updateWorkflow, HttpError } from '@/services/workflowService'
import type { Step } from '@/types/workflow'

export type AutoSaveOptions = {
  name?: string
  request?: string | { user_request: string; refinement_requests: string[] }
  steps?: Step[]
  graphSpecOverride?: any
  persistToLocalStorage?: boolean
}

export function useWorkflowAutosave() {
  const [isAutoSaving, setIsAutoSaving] = useState(false)
  const autoSaveInFlightRef = useRef(false)

  const autoSaveGeneratedWorkflow = async (options?: AutoSaveOptions) => {
    const state = useWorkflowStore.getState()
    const stepsToSave = options?.steps ?? state.steps
    if (!stepsToSave || stepsToSave.length === 0) return
    if (autoSaveInFlightRef.current) return
    autoSaveInFlightRef.current = true

    setIsAutoSaving(true)
    try {
      const desiredName = (options?.name && options.name.trim().length > 0)
        ? options.name.trim()
        : (state.workflowName && state.workflowName.trim().length > 0)
          ? state.workflowName.trim()
          : (options?.request && (typeof options.request === 'string' ? options.request : options.request.user_request)?.trim().length > 0)
            ? (typeof options.request === 'string' ? options.request : options.request.user_request).trim().slice(0, 80)
            : (state.currentRequest && state.currentRequest.trim().length > 0)
              ? state.currentRequest.trim().slice(0, 80)
              : 'Untitled Workflow'

      const payload: any = {
        name: desiredName,
        request: {
          user_request: state.initialRequest || state.currentRequest || '',
          refinement_requests: state.refinementRequests || [],
        },
        steps: stepsToSave,
        graph_spec: options?.graphSpecOverride ?? state.graphSpec ?? undefined,
        perform_uploads: false,
      }

      // Try UPDATE first if workflowId exists, but fall back to CREATE if not found
      let saved: any
      if (state.workflowId) {
        try {
          saved = await updateWorkflow(state.workflowId, payload)
        } catch (error: any) {
          if ((error instanceof HttpError && error.status === 404) || (typeof error?.status === 'number' && error.status === 404) || (typeof error?.message === 'string' && error.message.includes('404'))) {
            saved = await saveWorkflow(payload)
          } else {
            throw error
          }
        }
      } else {
        saved = await saveWorkflow(payload)
      }

      if (saved && saved.id) {
        useWorkflowStore.getState().setWorkflowId(saved.id)
        useWorkflowStore.getState().setWorkflowName(saved.name || desiredName)
        try {
          const persist = options?.persistToLocalStorage !== false
          if (persist) {
            localStorage.setItem('generatedWorkflow', JSON.stringify(saved))
          }
        } catch {}
      } else {
        console.warn('[useWorkflowAutosave] Auto-save completed but response was unexpected:', saved)
      }
    } catch (e) {
      console.error('[useWorkflowAutosave] Auto-save failed:', e)
    } finally {
      setIsAutoSaving(false)
      autoSaveInFlightRef.current = false
    }
  }

  return { isAutoSaving, autoSaveGeneratedWorkflow }
}
