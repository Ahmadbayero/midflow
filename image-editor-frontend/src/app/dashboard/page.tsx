'use client'

import React from 'react'
import { useRouter } from 'next/navigation'
import Header from '@/components/Header'
import { QuotaModal } from '@/components/workflow/QuotaModal'
import { Button } from '@/components/ui/button'
import { Loader2, PlusCircle, RefreshCcw, Layers } from 'lucide-react'
import { useAuth } from '@/context/AuthProvider'
import { createWorkflowFromTask } from '@/services/workflowActions'
import { saveWorkflow } from '@/services/workflowService'
import { resetAppState } from '@/utils/stateReset'
import { CreditsCard } from '@/components/dashboard/CreditsCard'
import { SavedWorkflowsCard } from '@/components/dashboard/SavedWorkflowsCard'
import { RecentRunsCard } from '@/components/dashboard/RecentRunsCard'
import { NewWorkflowDialog } from '@/components/dashboard/NewWorkflowDialog'

type Run = {
  id: string | null
  workflow_id?: string | null
  status: string
  created_at: string
}

type UserInfo = {
  email?: string | null
  plan?: string | null
}

type CreditsInfo = {
  remaining: number
  uploads: number
  limit: number | null
}

type SavedWorkflow = {
  id: string
  owner_id?: string | null
  name: string
  request?: string
  steps?: any[]
  created_at: string
}

export default function DashboardPage() {
  const router = useRouter()
  const { user: authUser, loading: authLoading, isAnonymous, signInAnonymously } = useAuth()
  const [runs, setRuns] = React.useState<Run[] | null>(null)
  const [loading, setLoading] = React.useState<boolean>(true)
  const [error, setError] = React.useState<string | null>(null)
  const [user, setUser] = React.useState<UserInfo | null>(null)
  const [userLoading, setUserLoading] = React.useState<boolean>(false)
  const [credits, setCredits] = React.useState<CreditsInfo | null>(null)
  const [savedWorkflows, setSavedWorkflows] = React.useState<SavedWorkflow[] | null>(null)
  const [savedLoading, setSavedLoading] = React.useState<boolean>(false)
  const [savedError, setSavedError] = React.useState<string | null>(null)
  const [buyLoading, setBuyLoading] = React.useState<boolean>(false)
  const [creating, setCreating] = React.useState<boolean>(false)
  const creatingRef = React.useRef<boolean>(false)
  const [dialogOpen, setDialogOpen] = React.useState<boolean>(false)
  const [newTask, setNewTask] = React.useState<string>('')
  const [quotaModal, setQuotaModal] = React.useState<{ visible: boolean; title: string; message: string; showSignIn: boolean; showBuy: boolean }>({ visible: false, title: '', message: '', showSignIn: false, showBuy: false })

  const fetchRuns = React.useCallback(async () => {
    try {
      setLoading(true)
      setError(null)
      const res = await fetch(`/api/runs`)
      if (!res.ok) throw new Error(`Failed to load runs: ${res.status}`)
      const data: Run[] = await res.json()
      setRuns(data)
    } catch (e: any) {
      setError(e.message || 'Failed to fetch')
      setRuns([])
    } finally {
      setLoading(false)
    }
  }, [])
  // Fetch authenticated user and credits via Next.js proxy route
  const fetchUser = React.useCallback(async () => {
    try {
      setUserLoading(true)
      const res = await fetch(`/api/auth/me`, { cache: 'no-store' })
      if (!res.ok) {
        setUser(null)
        setCredits(null)
        return
      }
      const data = await res.json()
      setUser(data?.user ? { email: data.user.email, plan: data.user.plan } : null)
      setCredits(data?.credits ?? null)
    } catch {
      setUser(null)
      setCredits(null)
    } finally {
      setUserLoading(false)
    }
  }, [])

  const fetchSavedWorkflows = React.useCallback(async () => {
    try {
      setSavedLoading(true)
      setSavedError(null)
      // Use proxy route to centralize token handling (guest tokens, cookies)
      const res = await fetch(`/api/workflows`)
      if (!res.ok) throw new Error(`Failed to load workflows: ${res.status}`)
      const data: SavedWorkflow[] = await res.json()
      setSavedWorkflows(data)
    } catch (e: any) {
      setSavedError(e.message || 'Failed to load saved workflows')
      setSavedWorkflows([])
    } finally {
      setSavedLoading(false)
    }
  }, [])

  React.useEffect(() => {
    // Ensure we clear any stale workflow/editor state when landing on dashboard
    try { resetAllStateAndStorage(); } catch {}
    fetchRuns()
    fetchUser()
    fetchSavedWorkflows()
  }, [fetchRuns, fetchSavedWorkflows, fetchUser])

  React.useEffect(() => {
    const handler = () => {
      fetchUser()
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('credits-updated', handler)
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('credits-updated', handler)
      }
    }
  }, [fetchUser])

  React.useEffect(() => {
    // Re-fetch user/credits whenever the Supabase auth state changes (sign-in/out)
    if (!authLoading) {
      fetchUser()
    }
  }, [authLoading, authUser?.id, fetchUser])

  // Auto-start checkout if query indicates purchase intent
  React.useEffect(() => {
    try {
      const url = new URL(window.location.href)
      if (url.searchParams.get('purchase') === 'credits' && !buyLoading) {
        handleBuyCredits()
      }
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleBuyCredits = React.useCallback(async () => {
    try {
      setBuyLoading(true)
      const resp = await fetch('/api/billing/checkout', { method: 'POST' })
      const text = await resp.text()
      let data: any
      try { data = JSON.parse(text) } catch { data = { message: text } }
      if (!resp.ok) {
        throw new Error(data?.error || data?.message || `Checkout failed (${resp.status})`)
      }
      const url = data?.url
      if (url) {
        window.location.assign(url)
      } else {
        throw new Error('No checkout URL returned')
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to start checkout')
    } finally {
      setBuyLoading(false)
    }
  }, [])

  // Removed automatic anonymous sign-in to prevent granting new free credits after sign-out.
  // Guests can still try features from the home page or explicit CTAs.

  // Helper: clear all persisted artifacts and in-memory stores before opening/creating workflows
  const resetAllStateAndStorage = React.useCallback(() => {
    try { resetAppState(); } catch {}
  }, [])

  // Create a blank workflow for step-by-step building
  const createBlankWorkflow = React.useCallback(async () => {
    try {
      if (creatingRef.current) return
      creatingRef.current = true
      setCreating(true)
      setError(null)

      resetAllStateAndStorage()
      
      // Create a workflow with a minimal placeholder step so backend accepts it
      const saved = await saveWorkflow({
        name: 'Untitled Workflow',
        request: {
          user_request: 'Custom step-by-step workflow',
          refinement_requests: []
        },
        steps: [
          {
            id: 'step_0_placeholder',
            title: 'Start building your workflow',
            description: 'Use the builder to add your first real step (e.g., Upload, Editor, Remove Background, Download).',
            component_type: 'display_info',
            required_parameters: []
          }
        ],
        graph_spec: {},
        perform_uploads: false,
      })

      if (!saved?.id) throw new Error('Failed to save blank workflow')
      router.push(`/workflows/${saved.id}`)
    } catch (e: any) {
      const msg = e?.message || 'Could not create blank workflow.'
      if (/Authentication required/i.test(msg) || /401/.test(msg)) {
        const next = encodeURIComponent('/dashboard')
        router.push(`/auth?next=${next}`)
      } else {
        setError(msg)
        alert(msg)
      }
    } finally {
      creatingRef.current = false
      setCreating(false)
    }
  }, [router, resetAllStateAndStorage])

  // Create a new workflow given a task string
  const createWorkflowForTask = React.useCallback(async (task: string) => {
    try {
      if (creatingRef.current) return
      creatingRef.current = true
      setCreating(true)
      setError(null)

      resetAllStateAndStorage()
      const saved = await createWorkflowFromTask(task)
      router.push(`/workflows/${saved.id}`)
    } catch (e: any) {
      const msg = e?.message || 'Could not create a new workflow.'
      if (/Authentication required/i.test(msg) || /401/.test(msg)) {
        const next = encodeURIComponent('/dashboard')
        router.push(`/auth?next=${next}`)
      } else {
        // Insufficient credits -> show QuotaModal instead of alert
        const isCredits = /insufficient credits/i.test(msg) || /forbidden/i.test(msg) || /403/.test(msg)
        if (isCredits) {
          setQuotaModal({
            visible: true,
            title: 'Out of credits',
            message: msg || 'Insufficient credits. Upgrade to continue.',
            showSignIn: !!isAnonymous,
            showBuy: !isAnonymous,
          })
        } else {
          setError(msg)
          alert(msg)
        }
      }
    } finally {
      setCreating(false)
      creatingRef.current = false
    }
  }, [resetAllStateAndStorage, router])

  const onConfirmCreate = React.useCallback(async () => {
    const task = newTask.trim()
    if (!task || creating) return
    await createWorkflowForTask(task)
    setDialogOpen(false)
    setNewTask('')
  }, [newTask, creating, createWorkflowForTask])

  return (
    <>
    <main className="min-h-screen flex flex-col bg-gray-50 dark:bg-gray-900">
      <Header onReset={() => {}} />

      <div className="container mx-auto px-4 py-6 max-w-6xl space-y-6">
        {/* Top actions */}
        <div className="flex items-center justify-between">
          <h2 className="text-2xl font-semibold">Dashboard</h2>
          <div className="flex items-center gap-2">
            <Button onClick={() => setDialogOpen(true)} disabled={creating}>
              <PlusCircle className="mr-2" /> New workflow
            </Button>
            <Button 
              onClick={createBlankWorkflow} 
              disabled={creating}
              variant="secondary"
              title="Build a workflow step by step"
            >
              <Layers className="mr-2" /> Build from scratch
            </Button>
            <Button variant="outline" onClick={fetchRuns} disabled={loading}>
              {loading ? <Loader2 className="animate-spin mr-2" /> : <RefreshCcw className="mr-2" />} Refresh
            </Button>
          </div>
        </div>

        {/* New Workflow Dialog */}
        <NewWorkflowDialog
          open={dialogOpen}
          newTask={newTask}
          creating={creating}
          onOpenChange={setDialogOpen}
          onTaskChange={setNewTask}
          onConfirm={onConfirmCreate}
        />

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <CreditsCard
            credits={credits}
            user={user}
            userLoading={userLoading}
            authUser={authUser}
            buyLoading={buyLoading}
            onBuyCredits={handleBuyCredits}
          />

          <SavedWorkflowsCard
            savedWorkflows={savedWorkflows}
            savedLoading={savedLoading}
            savedError={savedError}
            onRefresh={fetchSavedWorkflows}
            onOpenWorkflow={(wfId) => {
              resetAllStateAndStorage();
              router.push(`/workflows/${wfId}`);
            }}
          />
        </div>

        <RecentRunsCard
          runs={runs}
          loading={loading}
          error={error}
        />
      </div>
    </main>
    <QuotaModal
      visible={quotaModal.visible}
      title={quotaModal.title}
      message={quotaModal.message}
      showSignIn={quotaModal.showSignIn}
      showBuy={quotaModal.showBuy}
      onClose={() => setQuotaModal(m => ({ ...m, visible: false }))}
      onSignIn={quotaModal.showSignIn ? () => {
        setQuotaModal(m => ({ ...m, visible: false }))
        const next = encodeURIComponent('/dashboard')
        router.push(`/auth?next=${next}`)
      } : undefined}
      onBuy={quotaModal.showBuy ? () => {
        setQuotaModal(m => ({ ...m, visible: false }))
        router.push('/dashboard?purchase=credits')
      } : undefined}
    />
    </>
  )
}
