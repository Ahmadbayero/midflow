'use client'

import React, { useEffect, useState, useMemo, Suspense } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import { useAuth } from '@/context/AuthProvider'
import { createWorkflowFromManualTool, type ManualToolKind, createWorkflowFromTask } from '@/services/workflowActions'

const PENDING_MANUAL_TOOL_KIND_KEY = 'pending_manual_tool_kind'
const PENDING_TASK_REQUEST_KEY = 'pending_task_request'

function VerifyContent() {
  const search = useSearchParams()
  const router = useRouter()
  const email = useMemo(() => search?.get('email') || '', [search])
  const nextParam = useMemo(() => search?.get('next') || '/', [search])

  const { session, loading } = useAuth()
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Clean up the next URL and ensure it doesn't try to redirect to an external site
  const next = useMemo(() => {
    if (!nextParam || !nextParam.startsWith('/')) return '/'
    return nextParam
  }, [nextParam])

  useEffect(() => {
    if (loading) return
    
    // If we have a session, the user successfully verified their email
    if (session) {
      setChecking(true)
      
      let cancelled = false
      ;(async () => {
        let pendingToolKind: ManualToolKind | null = null
        let pendingTaskRequest: string | null = null
        try {
          const rawTool = window.localStorage.getItem(PENDING_MANUAL_TOOL_KIND_KEY)
          if (rawTool) {
            pendingToolKind = rawTool as ManualToolKind
            window.localStorage.removeItem(PENDING_MANUAL_TOOL_KIND_KEY)
          }
          
          const rawTask = window.localStorage.getItem(PENDING_TASK_REQUEST_KEY)
          if (rawTask) {
            pendingTaskRequest = rawTask
            window.localStorage.removeItem(PENDING_TASK_REQUEST_KEY)
          }
        } catch {}

        if (pendingTaskRequest) {
          try {
            const saved = await createWorkflowFromTask(pendingTaskRequest)
            if (!cancelled) {
              router.replace(`/workflows/${saved.id}`)
            }
            return
          } catch (e: any) {
            if (!cancelled) {
              setError(e?.message || 'Failed to generate the workflow from your request after sign-in')
              // Fallback to the next route after a short delay
              setTimeout(() => {
                if (!cancelled) router.replace(next)
              }, 2000)
            }
            return
          }
        }

        if (pendingToolKind) {
          try {
            const saved = await createWorkflowFromManualTool(pendingToolKind)
            if (!cancelled) {
              router.replace(`/workflows/${saved.id}`)
            }
            return
          } catch (e: any) {
            if (!cancelled) {
              setError(e?.message || 'Failed to open the selected tool after sign-in')
              // Fallback to the next route after a short delay
              setTimeout(() => {
                if (!cancelled) router.replace(next)
              }, 2000)
            }
            return
          }
        }

        if (!cancelled) {
          router.replace(next)
        }
      })()

      return () => {
        cancelled = true
      }
    }
  }, [session, loading, next, router])

  return (
    <div className="w-full max-w-md rounded-lg shadow p-6 text-center" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
      <h1 className="text-2xl font-semibold mb-2" style={{ color: 'var(--editor-text-primary)' }}>Verify your email</h1>
      <p className="text-sm mb-4" style={{ color: 'var(--editor-text-muted)' }}>
        We've sent a verification link to {email || 'your email address'}. After verifying, you'll be signed in and can continue.
      </p>
      <button
        onClick={() => router.replace(next)}
        className="w-full py-2 rounded text-white font-medium"
        style={{ background: 'var(--editor-accent)' }}
      >
        Continue
      </button>
    </div>
  )
}

export default function VerifyPage() {
  return (
    <div className="min-h-screen flex items-center justify-center px-4" style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}>
      <Suspense fallback={<div className="w-full max-w-md rounded-lg shadow p-6 text-center" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>Loading...</div>}>
        <VerifyContent />
      </Suspense>
    </div>
  )
}
