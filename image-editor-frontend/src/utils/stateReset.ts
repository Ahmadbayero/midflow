'use client'

import { useWorkflowStore, useMediaStore, useSelectionStore, useProjectStore } from '@/stores'

/**
 * Centralized app reset: clears persisted localStorage artifacts and in-memory stores.
 * Safe to call from client components before creating/opening workflows.
 */
export function resetAppState(options?: { clearLocalStorage?: boolean }) {
  try {
    if (typeof window !== 'undefined' && (options?.clearLocalStorage ?? true)) {
      const keys = ['userTask', 'generatedWorkflow', 'stepUploadedMediaFiles', 'activeMedia']
      keys.forEach(k => {
        try { window.localStorage.removeItem(k) } catch {}
      })
    }
  } catch {}

  try {
    useWorkflowStore.getState().clearWorkflow()
  } catch {}
  try {
    useMediaStore.getState().clearMedia()
  } catch {}
  try {
    useSelectionStore.getState().clearAllSelections()
  } catch {}
  try {
    useProjectStore.getState().setCurrentProject(null)
  } catch {}
}
