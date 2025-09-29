'use client'

import React from 'react'
import { useRouter } from 'next/navigation'
import Header from '@/components/Header'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Loader2, Play, PlusCircle, RefreshCcw } from 'lucide-react'
import { useAuth } from '@/context/AuthProvider'
import { generateWorkflow, saveWorkflow } from '@/services/workflowService'
import { Dialog, DialogHeader, DialogTitle, DialogDescription, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { useWorkflowStore, useMediaStore, useSelectionStore, useProjectStore } from '@/stores'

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

  // moved below resetAllStateAndStorage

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
    try {
      // Clear persisted localStorage artifacts
      if (typeof window !== 'undefined') {
        const keys = ['userTask', 'generatedWorkflow', 'stepUploadedMediaFiles', 'activeMedia']
        keys.forEach(k => localStorage.removeItem(k))
      }

      // Reset in-memory stores to ensure a clean slate
      useWorkflowStore.getState().clearWorkflow()
      useMediaStore.getState().clearMedia()
      useSelectionStore.getState().clearAllSelections()
      useProjectStore.getState().setCurrentProject(null)
    } catch {}
  }, [])

  // Create a new workflow given a task string
  const createWorkflowForTask = React.useCallback(async (task: string) => {
    try {
      if (creatingRef.current) return
      creatingRef.current = true
      setCreating(true)
      setError(null)

      resetAllStateAndStorage()

      // 1) Generate steps
      const gen = await generateWorkflow(task)
      if (!gen.success || !gen.steps || gen.steps.length === 0) {
        throw new Error(gen.error || gen.message || 'Failed to generate workflow steps')
      }

      // 2) Save with structured request
      const saved = await saveWorkflow({
        name: task,
        request: { user_request: task, refinement_requests: [] },
        steps: gen.steps,
        graph_spec: (gen as any).graph_spec || {},
        perform_uploads: false,
      })
      if (!saved?.id) throw new Error('Failed to save workflow')

      // 3) Navigate
      router.push(`/workflows/${saved.id}`)
    } catch (e: any) {
      const msg = e?.message || 'Could not create a new workflow.'
      if (/Authentication required/i.test(msg) || /401/.test(msg)) {
        const next = encodeURIComponent('/dashboard')
        router.push(`/auth?next=${next}`)
      } else {
        setError(msg)
        alert(msg)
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
            <Button variant="outline" onClick={fetchRuns} disabled={loading}>
              {loading ? <Loader2 className="animate-spin mr-2" /> : <RefreshCcw className="mr-2" />} Refresh
            </Button>
          </div>
        </div>

        {/* New Workflow Dialog */}
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogHeader>
            <DialogTitle>Start a new workflow</DialogTitle>
            <DialogDescription>
              Describe your media editing task. We will generate and save a workflow automatically.
            </DialogDescription>
          </DialogHeader>
          <DialogContent>
            <label htmlFor="new-workflow-task" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
              Task description
            </label>
            <input
              id="new-workflow-task"
              type="text"
              value={newTask}
              onChange={(e) => setNewTask(e.target.value)}
              placeholder="e.g. Remove backgrounds from product photos"
              className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              disabled={creating}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (!creatingRef.current) onConfirmCreate();
                }
              }}
            />
            <div className="text-xs text-gray-500 dark:text-gray-400">Examples:</div>
            <div className="grid grid-cols-2 gap-2">
              {[
                'Remove background from product photos',
                'Blur faces in video footage',
                'Add watermark to all images',
                'Crop videos to Instagram format',
              ].map((ex) => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => setNewTask(ex)}
                  className="text-left px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-sm"
                  disabled={creating}
                >
                  {ex}
                </button>
              ))}
            </div>
          </DialogContent>
          <DialogFooter>
            <button
              type="button"
              className="px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
              onClick={() => setDialogOpen(false)}
              disabled={creating}
            >
              Cancel
            </button>
            <button
              type="button"
              className={`px-4 py-2 rounded-lg text-white ${creating ? 'bg-indigo-400' : 'bg-indigo-600 hover:bg-indigo-700'} flex items-center justify-center gap-2`}
              onClick={onConfirmCreate}
              disabled={creating || !newTask.trim()}
            >
              {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              {creating ? 'Creating…' : 'Create workflow'}
            </button>
          </DialogFooter>
        </Dialog>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Credits */}
          <Card>
            <CardHeader>
              <CardTitle>Credits</CardTitle>
              <CardDescription>Your available processing credits</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex items-end gap-2">
                <div className="text-3xl font-bold">{credits?.remaining ?? '—'}</div>
                <div className="text-gray-500">{user?.plan || 'free'}</div>
              </div>
              <div className="mt-2 text-sm text-gray-600 dark:text-gray-400">
                {userLoading
                  ? 'Loading user…'
                  : user?.email
                    ? `Signed in as ${user.email}`
                    : (authUser ? 'Signed in as Anonymous' : 'Not signed in')}
              </div>
              {credits && (
                <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  Uploads: {credits.uploads}{credits.limit ? ` / ${credits.limit}` : ''}
                </div>
              )}
              <div className="mt-4">
                <Button variant="outline" size="sm" onClick={handleBuyCredits} disabled={buyLoading}>
                  {buyLoading ? <Loader2 className="animate-spin mr-2" /> : null} Buy credits
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Saved Workflows */}
          <Card className="md:col-span-2">
            <CardHeader>
              <CardTitle>Saved workflows</CardTitle>
              <CardDescription>Create, name and reuse common flows</CardDescription>
            </CardHeader>
            <CardContent>
              {savedError && (
                <div className="text-sm text-red-500 mb-2">{savedError}</div>
              )}
              {savedLoading ? (
                <div className="flex items-center gap-2 text-sm text-gray-500">
                  <Loader2 className="animate-spin" /> Loading workflows…
                </div>
              ) : savedWorkflows && savedWorkflows.length > 0 ? (
                <div className="divide-y divide-gray-200/60 dark:divide-gray-700/60">
                  {savedWorkflows.map((wf) => (
                    <div key={wf.id} className="py-3 flex items-center justify-between">
                      <div>
                        <div className="text-sm font-medium">{wf.name || `Workflow ${typeof wf.id === 'string' ? wf.id.slice(0,8) : '—'}`}</div>
                        <div className="text-xs text-gray-500">{new Date(wf.created_at).toLocaleString()}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            resetAllStateAndStorage();
                            router.push(`/workflows/${wf.id}`);
                          }}
                        >
                          <Play className="mr-1" /> Open
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-sm text-gray-500">No saved workflows yet.</div>
              )}
              <div className="mt-3">
                <Button variant="outline" size="sm" onClick={fetchSavedWorkflows} disabled={savedLoading}>
                  {savedLoading ? <Loader2 className="animate-spin mr-2" /> : <RefreshCcw className="mr-2" />} Refresh
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Recent runs */}
        <Card>
          <CardHeader>
            <CardTitle>Recent runs</CardTitle>
            <CardDescription>Track status and open results</CardDescription>
          </CardHeader>
          <CardContent>
            {error && (
              <div className="text-sm text-red-500 mb-3">{error}</div>
            )}
            {loading ? (
              <div className="flex items-center gap-2 text-sm text-gray-500">
                <Loader2 className="animate-spin" /> Loading runs…
              </div>
            ) : runs && runs.length > 0 ? (
              <div className="divide-y divide-gray-200/60 dark:divide-gray-700/60">
                {runs.map((run) => (
                  <div key={run.id} className="py-3 flex items-center justify-between">
                    <div>
                      <div className="text-sm font-medium">Run {typeof run.id === 'string' ? run.id.slice(0, 8) : '—'}</div>
                      <div className="text-xs text-gray-500">Workflow: {typeof run.workflow_id === 'string' ? run.workflow_id.slice(0, 8) : '—'} · {new Date(run.created_at).toLocaleString()}</div>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-xs rounded-full px-2 py-1 border bg-gray-100 dark:bg-gray-800">
                        {run.status}
                      </span>
                      <Button variant="ghost" size="sm">
                        <Play className="mr-1" /> Open
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-sm text-gray-500">No runs yet. Start a new workflow to see progress here.</div>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  )
}
