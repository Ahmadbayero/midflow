'use client'

import React from 'react'
import { useRouter } from 'next/navigation'
import Header from '@/components/Header'
import { QuotaModal } from '@/components/workflow/QuotaModal'
import { Button } from '@/components/ui/button'
import { Loader2, PlusCircle, Sparkles } from 'lucide-react'
import { useAuth } from '@/context/AuthProvider'
import { supabase } from '@/lib/supabaseClient'
import { createWorkflowFromTask } from '@/services/workflowActions'
import { createWorkflowShareLink } from '@/services/workflowService'
import { resetAppState } from '@/utils/stateReset'
import { SavedWorkflowsCard } from '@/components/dashboard/SavedWorkflowsCard'
import { NewWorkflowDialog } from '@/components/dashboard/NewWorkflowDialog'
import { WorkflowTemplatesDialog } from '@/components/dashboard/WorkflowTemplatesDialog'
import { GlowingEffect } from '@/components/ui/glowing-effect'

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

type WorkflowCreditsAgg = {
  workflow_id: string
  total_credits: number
  run_count: number
  last_run_at?: string | null
}

const CREDITS_PER_PACK = 250
const PRICE_PER_PACK_NGN = 15000
const PRICE_PER_PACK_USD = 10
const MAX_PACK_QUANTITY = 20
const SAVED_WORKFLOWS_CACHE_KEY = 'dashboard_saved_workflows_v1'
const SAVED_WORKFLOWS_CACHE_TTL_MS = 5 * 60 * 1000

const getStatusFromErrorMessage = (message: string): number | null => {
  const match = message.match(/\b(\d{3})\b/)
  if (!match) return null
  const status = Number(match[1])
  return Number.isFinite(status) ? status : null
}

const getFriendlyDashboardMessage = (
  error: any,
  options: { resource: 'workflows' | 'analytics'; background?: boolean }
) => {
  const message = String(error?.message || '')
  const isAbort = error?.name === 'AbortError' || /aborted|timeout/i.test(message)
  const isNetworkError = /failed to fetch|networkerror|load failed/i.test(message)
  const status = getStatusFromErrorMessage(message)

  if (options.resource === 'workflows') {
    if (isAbort) {
      return options.background
        ? 'We could not refresh your workflows. Please check your internet connection. Showing your last loaded results.'
        : 'No internet connection detected. Please check your connection and refresh the page.'
    }

    if (isNetworkError) {
      return options.background
        ? 'We could not refresh your workflows. Please check your internet connection. Showing your last loaded results.'
        : 'We could not load your workflows. Please check your internet connection and refresh the page.'
    }

    if (status === 401 || status === 403) {
      return options.background
        ? 'We could not refresh your workflows right now. Please refresh the page and sign in again if needed.'
        : 'We could not load your workflows right now. Please refresh the page and sign in again if needed.'
    }

    return options.background
      ? 'We could not refresh your workflows right now. Please refresh and try again.'
      : 'We could not load your workflows right now. Please refresh and try again.'
  }

  if (isAbort || isNetworkError) {
    return 'We could not load your analytics. Please check your internet connection and refresh the page.'
  }

  if (status === 401 || status === 403) {
    return 'We could not load your analytics right now. Please refresh the page and sign in again if needed.'
  }

  return 'We could not load your analytics right now. Please refresh and try again.'
}

export default function DashboardPage() {
  const router = useRouter()
  const { user: authUser, loading: authLoading, isAnonymous } = useAuth()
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
  const [buyDialogOpen, setBuyDialogOpen] = React.useState<boolean>(false)
  const [buyQuantity, setBuyQuantity] = React.useState<number>(1)
  const [buyDialogError, setBuyDialogError] = React.useState<string | null>(null)
  const [creating, setCreating] = React.useState<boolean>(false)
  const creatingRef = React.useRef<boolean>(false)
  const [dialogOpen, setDialogOpen] = React.useState<boolean>(false)
  const [newTask, setNewTask] = React.useState<string>('')
  const [templatesOpen, setTemplatesOpen] = React.useState<boolean>(false)
  const [quotaModal, setQuotaModal] = React.useState<{ visible: boolean; title: string; message: string; showSignIn: boolean; showBuy: boolean }>({ visible: false, title: '', message: '', showSignIn: false, showBuy: false })
  const [workflowCredits, setWorkflowCredits] = React.useState<WorkflowCreditsAgg[] | null>(null)
  const [analyticsError, setAnalyticsError] = React.useState<string | null>(null)
  const savedWorkflowsReqIdRef = React.useRef(0)

  const authFetch = React.useCallback(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const doFetch = async () => {
      const headers = new Headers(init.headers || {})
      try {
        const { data } = await supabase.auth.getSession()
        const token = data?.session?.access_token
        if (token) headers.set('Authorization', `Bearer ${token}`)
      } catch {}
      return fetch(input, { ...init, headers })
    }

    let res = await doFetch()
    if (res.status === 401 || res.status === 403) {
      try {
        await supabase.auth.refreshSession()
      } catch {}
      res = await doFetch()
    }
    return res
  }, [])

  const fetchRuns = React.useCallback(async () => {
    try {
      setLoading(true)
      setError(null)
      const res = await authFetch(`/api/runs`)
      if (!res.ok) throw new Error(`Failed to load runs: ${res.status}`)
      const data: Run[] = await res.json()
      setRuns(data)
    } catch (e: any) {
      setError(e.message || 'Failed to fetch')
      setRuns(prev => prev ?? [])
    } finally {
      setLoading(false)
    }
  }, [authFetch])

  const fetchWorkflowCredits = React.useCallback(async () => {
    try {
      setAnalyticsError(null)
      const res = await authFetch(`/api/analytics/credits-by-workflow`)
      if (!res.ok) throw new Error(`Failed to load analytics: ${res.status}`)
      const data: WorkflowCreditsAgg[] = await res.json()
      setWorkflowCredits(data)
    } catch (e: any) {
      setAnalyticsError(getFriendlyDashboardMessage(e, { resource: 'analytics' }))
      setWorkflowCredits(prev => prev)
    }
  }, [authFetch])
  // Fetch authenticated user and credits via Next.js proxy route
  const fetchUser = React.useCallback(async () => {
    try {
      setUserLoading(true)
      const res = await authFetch(`/api/auth/me`, { cache: 'no-store' })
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
  }, [authFetch])

  const fetchSavedWorkflows = React.useCallback(async (options?: { background?: boolean }) => {
    let timeoutId: any = null
    const reqId = ++savedWorkflowsReqIdRef.current
    try {
      if (!options?.background) {
        setSavedLoading(true)
      }
      setSavedError(null)
      // Use proxy route to centralize token handling (guest tokens, cookies)
      const controller = new AbortController()
      const timeoutMs = 45000
      const res = await Promise.race<Response>([
        authFetch(`/api/workflows?lightweight=true`, { signal: controller.signal }),
        new Promise<Response>((_, reject) => {
          timeoutId = setTimeout(() => {
            try { controller.abort() } catch {}
            const err: any = new Error('timeout')
            err.name = 'AbortError'
            reject(err)
          }, timeoutMs)
        }),
      ])
      if (!res.ok) throw new Error(`Failed to load workflows: ${res.status}`)
      const data: SavedWorkflow[] = await res.json()
      if (reqId !== savedWorkflowsReqIdRef.current) return
      setSavedWorkflows(data)
      try {
        if (typeof window !== 'undefined') {
          const payload = { items: data, updatedAt: Date.now() }
          window.localStorage.setItem(SAVED_WORKFLOWS_CACHE_KEY, JSON.stringify(payload))
        }
      } catch {}
    } catch (e: any) {
      if (reqId !== savedWorkflowsReqIdRef.current) return

      const msg = getFriendlyDashboardMessage(e, { resource: 'workflows', background: options?.background })
      setSavedError(msg)

      setSavedWorkflows(prev => {
        // If we already have something on screen, never wipe it due to a transient timeout.
        if (options?.background) return prev
        if (Array.isArray(prev) && prev.length > 0) return prev
        return []
      })
    } finally {
      try {
        if (timeoutId) clearTimeout(timeoutId)
      } catch {}
      if (!options?.background) {
        if (reqId === savedWorkflowsReqIdRef.current) {
          setSavedLoading(false)
        }
      }
    }
  }, [authFetch])

  const deleteWorkflow = React.useCallback(async (workflowId: string) => {
    const res = await authFetch(`/api/workflows/${workflowId}`, { method: 'DELETE' })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data?.error || `Failed to delete workflow: ${res.status}`)
    }
    setSavedWorkflows(prev => {
      const next = prev?.filter(wf => wf.id !== workflowId) ?? null
      try {
        if (typeof window !== 'undefined') {
          const items = next || []
          const payload = { items, updatedAt: Date.now() }
          window.localStorage.setItem(SAVED_WORKFLOWS_CACHE_KEY, JSON.stringify(payload))
        }
      } catch {}
      return next
    })
  }, [authFetch])

  const shareWorkflow = React.useCallback(async (workflowId: string) => {
    const data = await createWorkflowShareLink(workflowId)
    const shareUrl = typeof window !== 'undefined'
      ? `${window.location.origin}${data.share_path}`
      : data.share_path

    if (typeof window !== 'undefined' && navigator?.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(shareUrl)
        return
      } catch {}
    }

    if (typeof window !== 'undefined') {
      window.prompt('Copy this shared workflow link', shareUrl)
    }
  }, [])

  const renameWorkflow = React.useCallback(async (workflowId: string, newName: string) => {
    const res = await authFetch(`/api/workflows/${workflowId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data?.error || `Failed to rename workflow: ${res.status}`)
    }
    setSavedWorkflows(prev => {
      const next = prev?.map(wf => wf.id === workflowId ? { ...wf, name: newName } : wf) ?? null
      try {
        if (typeof window !== 'undefined') {
          const items = next || []
          const payload = { items, updatedAt: Date.now() }
          window.localStorage.setItem(SAVED_WORKFLOWS_CACHE_KEY, JSON.stringify(payload))
        }
      } catch {}
      return next
    })
  }, [authFetch])

  React.useEffect(() => {
    if (authLoading) return
    // Ensure we clear any stale workflow/editor state when landing on dashboard
    try { resetAllStateAndStorage(); } catch {}
    let hadCached = false
    try {
      if (typeof window !== 'undefined') {
        const raw = window.localStorage.getItem(SAVED_WORKFLOWS_CACHE_KEY)
        if (raw) {
          const parsed: any = JSON.parse(raw)
          const now = Date.now()
          if (
            parsed &&
            Array.isArray(parsed.items) &&
            typeof parsed.updatedAt === 'number' &&
            now - parsed.updatedAt < SAVED_WORKFLOWS_CACHE_TTL_MS
          ) {
            const items = parsed.items as SavedWorkflow[]
            if (items.length > 0) {
              setSavedWorkflows(items)
              hadCached = true
            }
          }
        }
      }
    } catch {}
    fetchRuns()
    fetchUser()
    // Always fetch the latest workflows from the backend on mount so a
    // full page refresh never relies solely on cached data.
    fetchSavedWorkflows({ background: hadCached })
    fetchWorkflowCredits()
  }, [authLoading, fetchRuns, fetchSavedWorkflows, fetchUser, fetchWorkflowCredits])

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

  // Auto-poll runs if any are recently active (running / pending / started)
  React.useEffect(() => {
    const ACTIVE_WINDOW_MS = 30 * 60 * 1000 // 30 minutes
    const now = Date.now()

    const hasActiveRecentRuns = runs?.some(r => {
      const status = r.status?.toLowerCase() || ''
      if (!['running', 'pending', 'started'].includes(status)) return false
      const createdAt = r.created_at ? new Date(r.created_at).getTime() : 0
      return createdAt && (now - createdAt) < ACTIVE_WINDOW_MS
    })

    if (!hasActiveRecentRuns) return

    const interval = setInterval(() => {
      fetchRuns()
    }, 15000) // Poll every 15 seconds when there are active recent runs

    return () => clearInterval(interval)
  }, [runs, fetchRuns])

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

  const handleBuyCredits = React.useCallback(() => {
    // Anonymous/guest users must upgrade before purchasing credits
    if (isAnonymous) {
      const next = encodeURIComponent('/dashboard')
      router.push(`/auth?next=${next}`)
      return
    }
    setBuyDialogError(null)
    setBuyQuantity(1)
    setBuyDialogOpen(true)
  }, [isAnonymous, router])

  const confirmBuyCredits = React.useCallback(async () => {
    try {
      let quantity = Math.floor(Number(buyQuantity) || 1)
      if (quantity < 1) quantity = 1
      if (quantity > MAX_PACK_QUANTITY) quantity = MAX_PACK_QUANTITY

      setBuyLoading(true)
      setBuyDialogError(null)

      const resp = await authFetch('/api/billing/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quantity }),
      })
      const text = await resp.text()
      let data: any
      try { data = JSON.parse(text) } catch { data = { message: text } }
      if (!resp.ok) {
        throw new Error(data?.error || data?.message || `Checkout failed (${resp.status})`)
      }
      const url = data?.url
      if (url) {
        setBuyDialogOpen(false)
        window.location.assign(url)
      } else {
        throw new Error('No checkout URL returned')
      }
    } catch (e: any) {
      setBuyDialogError(e?.message || 'Failed to start checkout')
    } finally {
      setBuyLoading(false)
    }
  }, [authFetch, buyQuantity])

  // Removed automatic anonymous sign-in to prevent granting new free credits after sign-out.
  // Guests can still try features from the home page or explicit CTAs.

  // Helper: clear all persisted artifacts and in-memory stores before opening/creating workflows
  const resetAllStateAndStorage = React.useCallback(() => {
    try { resetAppState(); } catch {}
  }, [])

  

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
    <main 
      className="min-h-screen flex flex-col relative overflow-hidden"
      style={{ background: 'var(--editor-bg-primary)' }}
    >
      {/* Subtle radial gradient background */}
      <div className="fixed inset-0 z-0" style={{ background: 'radial-gradient(ellipse 80% 50% at 50% -10%, rgba(139,92,246,0.08), transparent 60%), var(--editor-bg-primary)' }} />

      <Header onReset={() => {}} />

      <div className="relative z-10 flex-1 py-6 sm:py-8">
        <div className="container mx-auto px-4 sm:px-6 max-w-6xl">
          {/* Hero section */}
          <div className="mb-8 sm:mb-10">
            <h1 
              className="text-2xl sm:text-3xl font-semibold tracking-tight mb-1.5"
              style={{ color: 'var(--editor-text-primary)' }}
            >Workflow Library</h1>
            <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>Create, manage, and reuse your AI media workflows.</p>
          </div>

          {/* New Workflow CTA */}
          <div className="mb-6 sm:mb-8">
            <button 
              onClick={() => !creating && setDialogOpen(true)}
              className="relative w-full rounded-xl p-4 sm:p-5 text-left transition-all duration-200 overflow-hidden group"
              style={{ 
                background: 'var(--editor-bg-secondary)', 
                border: '1px solid var(--editor-border)',
              }}
            >
              <GlowingEffect
                spread={34}
                proximity={82}
                inactiveZone={0.16}
                borderWidth={1.5}
                movementDuration={0.22}
              />
              <div className="relative z-10 flex items-center gap-3">
                <div 
                  className="flex items-center justify-center w-10 h-10 rounded-xl shrink-0 transition-transform duration-200 group-hover:scale-105"
                  style={{ background: 'linear-gradient(135deg, var(--editor-gradient-start), var(--editor-gradient-end))' }}
                >
                  <PlusCircle className="w-5 h-5 text-white" />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 
                    className="font-medium text-[15px]"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >Create New Workflow</h3>
                  <p className="text-sm mt-0.5" style={{ color: 'var(--editor-text-muted)' }}>Describe what you want to do</p>
                </div>
                <Sparkles className="w-4 h-4 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity duration-200" style={{ color: 'var(--editor-accent)' }} />
              </div>
            </button>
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

          {/* Stats row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-10">
            {/* Credits stat */}
            <div 
              className="relative overflow-hidden rounded-xl p-5"
              style={{ 
                background: 'var(--editor-bg-secondary)', 
                border: '1px solid var(--editor-border)',
              }}
            >
              <GlowingEffect
                spread={30}
                proximity={78}
                inactiveZone={0.14}
                borderWidth={1.5}
                movementDuration={0.2}
              />
              <div className="relative z-10">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-medium uppercase tracking-wider" style={{ color: 'var(--editor-text-muted)' }}>Credits</span>
                  <span className="text-xs px-2 py-0.5 rounded-full" style={{ background: 'var(--editor-accent-subtle)', color: 'var(--editor-accent)' }}>{user?.plan || 'free'}</span>
                </div>
                <div className="flex items-baseline gap-1 mb-4">
                  <span className="text-3xl font-semibold tracking-tight" style={{ color: 'var(--editor-text-primary)' }}>{credits?.remaining ?? '—'}</span>
                  <span className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>remaining</span>
                </div>
                <div className="flex items-center gap-3">
                  <Button 
                    size="sm" 
                    variant="outline" 
                    onClick={handleBuyCredits} 
                    disabled={buyLoading}
                    className="rounded-lg text-xs font-medium"
                    style={{
                      background: 'var(--editor-accent-subtle)',
                      border: '1px solid rgba(139,92,246,0.25)',
                      color: 'var(--editor-accent)',
                    }}
                  >
                    {buyLoading ? <Loader2 className="animate-spin mr-1.5 h-3 w-3" /> : null} Buy credits
                  </Button>
                  <span className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                    250 credits ≅ $10 ≅ CNY74 ≅ ₦15000
                  </span>
                </div>
                <div className="mt-3 pt-3" style={{ borderTop: '1px solid var(--editor-border)' }}>
                  <span className="text-xs truncate block max-w-full" style={{ color: 'var(--editor-text-muted)' }}>
                    {userLoading ? 'Loading...' : user?.email ? user.email : (authUser ? 'Guest account' : 'Not signed in')}
                  </span>
                </div>
              </div>
            </div>
            {/* Analytics card */}
            <div 
              className="relative overflow-hidden rounded-xl p-5 cursor-pointer transition-all duration-200 group"
              style={{ 
                background: 'var(--editor-bg-secondary)', 
                border: '1px solid var(--editor-border)',
              }}
              role="button"
              tabIndex={0}
              onClick={() => router.push('/analytics')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  router.push('/analytics')
                }
              }}
            >
              <GlowingEffect
                spread={34}
                proximity={80}
                inactiveZone={0.18}
                borderWidth={1.5}
                movementDuration={0.22}
              />
              <div className="relative z-10">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-medium uppercase tracking-wider" style={{ color: 'var(--editor-text-muted)' }}>Recent Activity</span>
                  <span className="text-xs opacity-0 group-hover:opacity-100 transition-opacity" style={{ color: 'var(--editor-accent)' }}>View all &rarr;</span>
                </div>
                <div className="space-y-2.5">
                  {analyticsError && (
                    <div className="text-xs" style={{ color: 'var(--editor-error)' }}>{analyticsError}</div>
                  )}
                  {workflowCredits && workflowCredits.length > 0 && savedWorkflows && savedWorkflows.length > 0 ? (
                    workflowCredits
                      .slice()
                      .sort((a, b) => {
                        const aTime = a.last_run_at ? new Date(a.last_run_at).getTime() : 0
                        const bTime = b.last_run_at ? new Date(b.last_run_at).getTime() : 0
                        return bTime - aTime
                      })
                      .slice(0, 3)
                      .map(row => {
                        const wf = savedWorkflows.find(w => w.id === row.workflow_id)
                        const name = wf?.name || 'Untitled workflow'
                        return (
                          <div key={row.workflow_id} className="flex items-center justify-between py-1">
                            <span className="text-sm truncate max-w-[60%]" style={{ color: 'var(--editor-text-secondary)' }} title={name}>{name}</span>
                            <span className="text-xs tabular-nums" style={{ color: 'var(--editor-text-muted)' }}>
                              {row.total_credits > 0 ? `${row.total_credits} cr` : '0 cr'}
                            </span>
                          </div>
                        )
                      })
                  ) : (
                    <div className="text-sm py-4 text-center" style={{ color: 'var(--editor-text-muted)' }}>No activity yet</div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Saved Workflows section */}
          <div className="mb-8">
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-base sm:text-lg font-semibold tracking-tight" style={{ color: 'var(--editor-text-primary)' }}>Saved Workflows</h2>
              {savedWorkflows && savedWorkflows.length > 0 && (
                <span className="text-xs tabular-nums" style={{ color: 'var(--editor-text-muted)' }}>{savedWorkflows.length} workflow{savedWorkflows.length !== 1 ? 's' : ''}</span>
              )}
            </div>
            {savedError && <div className="text-sm mb-3" style={{ color: 'var(--editor-error)' }}>{savedError}</div>}
            <SavedWorkflowsCard
              savedWorkflows={savedWorkflows}
              savedLoading={savedLoading}
              savedError={savedError}
              runs={runs}
              onOpenWorkflow={(wfId) => {
                resetAllStateAndStorage();
                router.push(`/workflows/${wfId}`);
              }}
              onDeleteWorkflow={deleteWorkflow}
              onRenameWorkflow={renameWorkflow}
              onShareWorkflow={shareWorkflow}
            />
          </div>

        </div>
      </div>
    </main>

		{buyDialogOpen && (
			<div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'var(--editor-overlay)' }}>
				<div
					className="relative overflow-hidden w-full max-w-md rounded-xl shadow-2xl p-6"
					style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}
				>
					<GlowingEffect
						spread={30}
						proximity={88}
						inactiveZone={0.14}
						borderWidth={1.5}
						movementDuration={0.22}
					/>
					<div className="relative z-10">
						<h3 className="text-lg font-semibold mb-2" style={{ color: 'var(--editor-text-primary)' }}>Buy credits</h3>
						<p className="text-sm mb-3" style={{ color: 'var(--editor-text-muted)' }}>
							Each pack is ₦15,000 for {CREDITS_PER_PACK} credits (≈ ${PRICE_PER_PACK_USD.toLocaleString()}). Choose how many packs you want to purchase.
						</p>
						<div className="mb-3">
							<label className="text-sm block mb-1" style={{ color: 'var(--editor-text-primary)' }}>Quantity (packs)</label>
							<input
								type="number"
								min={1}
								max={MAX_PACK_QUANTITY}
								value={buyQuantity}
								onChange={e => setBuyQuantity(Number(e.target.value) || 1)}
								className="w-24 rounded border px-2 py-1 text-sm bg-transparent"
								style={{ borderColor: 'var(--editor-border)', color: 'var(--editor-text-primary)' }}
							/>
						</div>
						{(() => {
							let quantity = Math.floor(Number(buyQuantity) || 1)
							if (quantity < 1) quantity = 1
							if (quantity > MAX_PACK_QUANTITY) quantity = MAX_PACK_QUANTITY
							const totalCredits = quantity * CREDITS_PER_PACK
							const totalNgn = quantity * PRICE_PER_PACK_NGN
							const totalUsd = quantity * PRICE_PER_PACK_USD
							return (
								<p className="text-sm mb-2" style={{ color: 'var(--editor-text-muted)' }}>
									You will purchase <span className="font-medium" style={{ color: 'var(--editor-text-primary)' }}>{totalCredits.toLocaleString()} credits </span>
									 for <span className="font-medium" style={{ color: 'var(--editor-text-primary)' }}>₦{totalNgn.toLocaleString()} </span>
									  ≈ <span className="font-medium" style={{ color: 'var(--editor-text-primary)' }}>${totalUsd.toLocaleString()}</span>.
								</p>
							)
						})()}
						{buyDialogError && (
							<p className="text-xs mb-2" style={{ color: 'var(--editor-error)' }}>{buyDialogError}</p>
						)}
						<div className="mt-4 flex items-center justify-end gap-2">
							<button
								className="px-4 py-2 rounded-lg border text-sm font-medium transition-colors duration-150"
								style={{ borderColor: 'var(--editor-border)', color: 'var(--editor-text-secondary)', background: 'transparent' }}
								onClick={() => setBuyDialogOpen(false)}
							>
								Cancel
							</button>
							<button
								className="px-4 py-2 rounded-lg text-sm font-medium flex items-center justify-center transition-colors duration-150"
								style={{ background: 'linear-gradient(135deg, var(--editor-gradient-start), var(--editor-gradient-end))', color: 'var(--editor-accent-text)' }}
								onClick={confirmBuyCredits}
								disabled={buyLoading}
							>
								{buyLoading && <Loader2 className="animate-spin mr-2 h-3 w-3" />} Continue to payment
							</button>
						</div>
					</div>
				</div>
			</div>
		)}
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
    <WorkflowTemplatesDialog
      open={templatesOpen}
      creating={creating}
      onOpenChange={setTemplatesOpen}
      onUseTemplate={async (task: string) => {
        await createWorkflowForTask(task)
        setTemplatesOpen(false)
      }}
    />
    </>
  )
}
