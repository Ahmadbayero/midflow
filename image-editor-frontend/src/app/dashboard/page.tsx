'use client'

import React from 'react'
import { useRouter } from 'next/navigation'
import { QuotaModal } from '@/components/workflow/QuotaModal'
import PublishWorkflowDialog from '@/components/workflow/PublishWorkflowDialog'
import { PlusCircle, Sparkles } from 'lucide-react'
import { useAuth } from '@/context/AuthProvider'
import { supabase } from '@/lib/supabaseClient'
import { createWorkflowFromTask, createWorkflowFromToolsOrdered, type ManualToolKind } from '@/services/workflowActions'
import { createWorkflowShareLink } from '@/services/workflowService'
import { listMyMarketplaceTemplates, publishMarketplaceTemplate } from '@/services/templateService'
import {
  buildSupabasePublicUrlFromRef,
  collectWorkflowPreviewCandidates,
  inferPreviewKind,
  MAX_MARKETPLACE_PREVIEWS,
  normalizePreviewRaw,
  normalizeStorageRef,
  pickDefaultWorkflowPreviewCandidate,
  resolveMediaUrl,
  toWorkflowPublishPreview,
  type WorkflowPreviewCandidate,
} from '@/lib/workflowPreview'
import { resetAppState } from '@/utils/stateReset'
import { SavedWorkflowsCard } from '@/components/dashboard/SavedWorkflowsCard'
import { NewWorkflowDialog } from '@/components/dashboard/NewWorkflowDialog'
import { GlowingEffect } from '@/components/ui/glowing-effect'
import type { Template, WorkflowRequestPayload } from '@/types/workflow'

type Run = {
  id: string | null
  workflow_id?: string | null
  status: string
  created_at: string
}

type SavedWorkflow = {
  id: string
  owner_id?: string | null
  name: string
  request?: string | WorkflowRequestPayload
  steps?: any[]
  preview?: any
  created_at: string
}
const SAVED_WORKFLOWS_CACHE_KEY = 'dashboard_saved_workflows_v1'
const SAVED_WORKFLOWS_CACHE_TTL_MS = 5 * 60 * 1000

const buildDashboardPreviewCandidate = (preview: any, label: string): WorkflowPreviewCandidate | null => {
  try {
    const storageRef = normalizeStorageRef(preview?.storage_ref)
    const explicitSrc = String(preview?.src || '').trim()
    const rawValue = String(preview?.raw || '').trim()
    const normalizedRaw = rawValue ? normalizePreviewRaw(rawValue) : ''
    const storageUrl = storageRef ? buildSupabasePublicUrlFromRef(storageRef) : ''
    const src = explicitSrc || resolveMediaUrl(normalizedRaw || rawValue || storageUrl)
    if (!src) return null
    const normalizedSrc = normalizePreviewRaw(src)
    const raw = normalizedRaw || rawValue || normalizedSrc || src
    const id = storageRef ? `${storageRef.bucket}/${storageRef.key}` : (raw || normalizedSrc || src)
    if (!id) return null
    return {
      id,
      kind: preview?.kind === 'video' ? 'video' : inferPreviewKind(raw || src, preview),
      raw,
      src,
      storage_ref: storageRef,
      label,
      stepTitle: label,
    }
  } catch {
    return null
  }
}

const buildDashboardPreviewCandidates = (previews: any[] | undefined, labelPrefix: string) => {
  return (Array.isArray(previews) ? previews : [])
    .map((preview, index) => buildDashboardPreviewCandidate(preview, index === 0 ? labelPrefix : `${labelPrefix} ${index + 1}`))
    .filter(Boolean) as WorkflowPreviewCandidate[]
}

const mergeDashboardPreviewCandidates = (...groups: Array<WorkflowPreviewCandidate[] | WorkflowPreviewCandidate | null | undefined>) => {
  const output: WorkflowPreviewCandidate[] = []
  const seen = new Set<string>()
  for (const group of groups) {
    const items = Array.isArray(group) ? group : group ? [group] : []
    for (const item of items) {
      if (!item?.id || seen.has(item.id)) continue
      seen.add(item.id)
      output.push(item)
    }
  }
  return output
}

const getStatusFromErrorMessage = (message: string): number | null => {
  const match = message.match(/\b(\d{3})\b/)
  if (!match) return null
  const status = Number(match[1])
  return Number.isFinite(status) ? status : null
}

const getFriendlyDashboardMessage = (
  error: any,
  options: { resource: 'workflows'; background?: boolean }
) => {
  const message = String(error?.message || '')
  const isAbort = error?.name === 'AbortError' || /aborted|timeout/i.test(message)
  const isNetworkError = /failed to fetch|networkerror|load failed/i.test(message)
  const status = getStatusFromErrorMessage(message)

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

export default function DashboardPage() {
  const router = useRouter()
  const { loading: authLoading, isAnonymous } = useAuth()
  const [runs, setRuns] = React.useState<Run[] | null>(null)
  const [savedWorkflows, setSavedWorkflows] = React.useState<SavedWorkflow[] | null>(null)
  const [savedLoading, setSavedLoading] = React.useState<boolean>(false)
  const [savedError, setSavedError] = React.useState<string | null>(null)
  const [myMarketplaceTemplates, setMyMarketplaceTemplates] = React.useState<Template[]>([])
  const [publishingWorkflowId, setPublishingWorkflowId] = React.useState<string | null>(null)
  const [publishDialogOpen, setPublishDialogOpen] = React.useState<boolean>(false)
  const [pendingPublishWorkflowId, setPendingPublishWorkflowId] = React.useState<string | null>(null)
  const [publishPreviewCandidates, setPublishPreviewCandidates] = React.useState<WorkflowPreviewCandidate[]>([])
  const [selectedPublishPreviewIds, setSelectedPublishPreviewIds] = React.useState<string[]>([])
  const [creating, setCreating] = React.useState<boolean>(false)
  const creatingRef = React.useRef<boolean>(false)
  const [dialogOpen, setDialogOpen] = React.useState<boolean>(false)
  const [newTask, setNewTask] = React.useState<string>('')
  const [quotaModal, setQuotaModal] = React.useState<{ visible: boolean; title: string; message: string; showSignIn: boolean; showBuy: boolean }>({ visible: false, title: '', message: '', showSignIn: false, showBuy: false })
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
      const res = await authFetch(`/api/runs`)
      if (!res.ok) throw new Error(`Failed to load runs: ${res.status}`)
      const data: Run[] = await res.json()
      setRuns(data)
    } catch {
      setRuns(prev => prev ?? [])
    }
  }, [authFetch])

  const fetchMyMarketplaceTemplates = React.useCallback(async () => {
    try {
      const data = await listMyMarketplaceTemplates()
      setMyMarketplaceTemplates(Array.isArray(data) ? data : [])
    } catch {
      setMyMarketplaceTemplates([])
    }
  }, [])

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

  const resetAllStateAndStorage = React.useCallback(() => {
    try { resetAppState(); } catch {}
  }, [])

  const marketplaceByWorkflowId = React.useMemo(() => {
    const out: Record<string, { templateId?: string; status?: string | null; isPublished: boolean }> = {}
    for (const template of myMarketplaceTemplates || []) {
      const workflowId = String(template.source_workflow_id || '').trim()
      if (!workflowId) continue
      const status = String(template.status || '').trim().toLowerCase()
      out[workflowId] = {
        templateId: template.marketplace_template_id || template.id,
        status,
        isPublished: status === 'published',
      }
    }
    return out
  }, [myMarketplaceTemplates])

  const selectedPublishPreview = React.useMemo(
    () => selectedPublishPreviewIds.map((id) => publishPreviewCandidates.find((candidate) => candidate.id === id) || null).filter(Boolean) as WorkflowPreviewCandidate[],
    [publishPreviewCandidates, selectedPublishPreviewIds],
  )

  const togglePublishPreviewSelection = React.useCallback((id: string) => {
    setSelectedPublishPreviewIds((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id)
      if (current.length >= MAX_MARKETPLACE_PREVIEWS) return current
      return [...current, id]
    })
  }, [])

  const fetchWorkflowDetail = React.useCallback(async (workflowId: string): Promise<SavedWorkflow | null> => {
    const res = await authFetch(`/api/workflows/${workflowId}`)
    const text = await res.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { error: text } }
    if (!res.ok) {
      throw new Error(data?.detail || data?.error || data?.message || `Failed to load workflow: ${res.status}`)
    }
    const workflow = (data && typeof data === 'object' && data.workflow && typeof data.workflow === 'object')
      ? data.workflow
      : data
    if (!workflow || typeof workflow !== 'object') return null
    setSavedWorkflows((prev) => {
      if (!Array.isArray(prev)) return prev
      return prev.map((item) => (item.id === workflowId ? { ...item, ...workflow } : item))
    })
    return workflow as SavedWorkflow
  }, [authFetch])

  const openPublishDialogForWorkflow = React.useCallback(async (workflowId: string) => {
    const workflowSummary = (savedWorkflows || []).find((item) => item.id === workflowId)
    let workflow = workflowSummary
    if (workflowSummary) {
      try {
        const hydratedWorkflow = await fetchWorkflowDetail(workflowId)
        if (hydratedWorkflow) {
          workflow = { ...workflowSummary, ...hydratedWorkflow }
        }
      } catch {}
    }
    if (!workflow) return false
    const currentTemplate = (myMarketplaceTemplates || []).find((template) => String(template.source_workflow_id || '').trim() === workflowId)
    const existingTemplatePreviews = mergeDashboardPreviewCandidates(
      buildDashboardPreviewCandidates(currentTemplate?.previews, 'Current discover preview'),
      buildDashboardPreviewCandidate(currentTemplate?.preview, 'Current discover preview'),
    )
    const persistedPreview = buildDashboardPreviewCandidate(workflow.preview, 'Saved workflow preview')
    const workflowCandidates = collectWorkflowPreviewCandidates(Array.isArray(workflow.steps) ? workflow.steps : [])
    const candidates = mergeDashboardPreviewCandidates(existingTemplatePreviews, persistedPreview, workflowCandidates)
    if (candidates.length === 0) {
      setSavedError('Generate or upload the image/video you want people to see before publishing this workflow.')
      return false
    }
    const fallback = existingTemplatePreviews[0]
      || persistedPreview
      || pickDefaultWorkflowPreviewCandidate(candidates)
      || candidates[0]
      || null
    const initialSelectedIds = existingTemplatePreviews.length > 0
      ? existingTemplatePreviews.map((candidate) => candidate.id).slice(0, MAX_MARKETPLACE_PREVIEWS)
      : fallback?.id
        ? [fallback.id]
        : []
    setPendingPublishWorkflowId(workflowId)
    setPublishPreviewCandidates(candidates)
    setSelectedPublishPreviewIds(initialSelectedIds)
    setSavedError(null)
    setPublishDialogOpen(true)
    return true
  }, [fetchWorkflowDetail, myMarketplaceTemplates, savedWorkflows])

  const closePublishDialog = React.useCallback(() => {
    if (publishingWorkflowId) return
    setPublishDialogOpen(false)
    setPendingPublishWorkflowId(null)
    setPublishPreviewCandidates([])
    setSelectedPublishPreviewIds([])
  }, [publishingWorkflowId])

  const handleTogglePublish = React.useCallback(async (workflowId: string) => {
    const workflow = (savedWorkflows || []).find((item) => item.id === workflowId)
    if (!workflow || publishingWorkflowId) return

    const current = marketplaceByWorkflowId[workflowId]
    const isPublished = !!current?.isPublished
    const requestValue = workflow.request
    const description = typeof requestValue === 'string'
      ? requestValue.trim()
      : String(requestValue?.user_request || '').trim()

    if (!isPublished) {
      setPublishingWorkflowId(workflowId)
      setSavedError(null)
      try {
        const opened = await openPublishDialogForWorkflow(workflowId)
        if (!opened) {
          setSavedError('This workflow is no longer available to publish.')
        }
      } catch (error: any) {
        setSavedError(error?.message || 'Failed to load workflow previews.')
      } finally {
        setPublishingWorkflowId(null)
      }
      return
    }

    setPublishingWorkflowId(workflowId)
    setSavedError(null)
    try {
      await publishMarketplaceTemplate({
        workflow_id: workflowId,
        template_id: current?.templateId,
        title: String(workflow.name || '').trim() || 'Untitled Creator Workflow',
        description: description || String(workflow.name || '').trim() || 'Untitled Creator Workflow',
        status: isPublished ? 'draft' : 'published',
      })
      await fetchMyMarketplaceTemplates()
    } catch (error: any) {
      setSavedError(error?.message || `Failed to ${isPublished ? 'unpublish' : 'publish'} workflow.`)
    } finally {
      setPublishingWorkflowId(null)
    }
  }, [fetchMyMarketplaceTemplates, marketplaceByWorkflowId, openPublishDialogForWorkflow, publishingWorkflowId, savedWorkflows])

  const handleConfirmPublishWorkflow = React.useCallback(async () => {
    const workflowId = pendingPublishWorkflowId
    if (!workflowId) return
    const workflow = (savedWorkflows || []).find((item) => item.id === workflowId)
    if (!workflow) {
      setSavedError('This workflow is no longer available to publish.')
      return
    }
    if (selectedPublishPreview.length === 0) {
      setSavedError('Choose at least one image or video users should see before publishing this workflow.')
      return
    }
    const primaryPreview = selectedPublishPreview[0]

    const current = marketplaceByWorkflowId[workflowId]
    const requestValue = workflow.request
    const description = typeof requestValue === 'string'
      ? requestValue.trim()
      : String(requestValue?.user_request || '').trim()

    setPublishingWorkflowId(workflowId)
    setSavedError(null)
    try {
      await publishMarketplaceTemplate({
        workflow_id: workflowId,
        template_id: current?.templateId,
        title: String(workflow.name || '').trim() || 'Untitled Creator Workflow',
        description: description || String(workflow.name || '').trim() || 'Untitled Creator Workflow',
        preview: toWorkflowPublishPreview(primaryPreview),
        previews: selectedPublishPreview.map((candidate) => toWorkflowPublishPreview(candidate)),
        status: 'published',
      })
      await fetchMyMarketplaceTemplates()
      setPublishDialogOpen(false)
      setPendingPublishWorkflowId(null)
      setPublishPreviewCandidates([])
      setSelectedPublishPreviewIds([])
    } catch (error: any) {
      setSavedError(error?.message || 'Failed to publish workflow.')
    } finally {
      setPublishingWorkflowId(null)
    }
  }, [fetchMyMarketplaceTemplates, marketplaceByWorkflowId, pendingPublishWorkflowId, savedWorkflows, selectedPublishPreview])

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
    // Always fetch the latest workflows from the backend on mount so a
    // full page refresh never relies solely on cached data.
    fetchSavedWorkflows({ background: hadCached })
    fetchMyMarketplaceTemplates()
  }, [authLoading, fetchMyMarketplaceTemplates, fetchRuns, fetchSavedWorkflows, resetAllStateAndStorage])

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

  // Removed automatic anonymous sign-in to prevent granting new free credits after sign-out.
  // Guests can still try features from the home page or explicit CTAs.

  

  // Create a new workflow given a task string
  const createWorkflowForTask = React.useCallback(async (task: string) => {
    try {
      if (creatingRef.current) return
      creatingRef.current = true
      setCreating(true)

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
          alert(msg)
        }
      }
    } finally {
      setCreating(false)
      creatingRef.current = false
    }
  }, [isAnonymous, resetAllStateAndStorage, router])

  // Create a new workflow from an ordered list of tools, with optional user request
  const createWorkflowForToolsOrdered = React.useCallback(async (tools: ManualToolKind[], userRequest: string) => {
    try {
      if (creatingRef.current) return
      creatingRef.current = true
      setCreating(true)

      resetAllStateAndStorage()
      const saved = await createWorkflowFromToolsOrdered(tools, userRequest || '')
      router.push(`/workflows/${saved.id}`)
    } catch (e: any) {
      const msg = e?.message || 'Could not create a new workflow.'
      if (/Authentication required/i.test(msg) || /401/.test(msg)) {
        const next = encodeURIComponent('/dashboard')
        router.push(`/auth?next=${next}`)
      } else {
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
          alert(msg)
        }
      }
    } finally {
      setCreating(false)
      creatingRef.current = false
    }
  }, [isAnonymous, resetAllStateAndStorage, router])

  const onConfirmCreate = React.useCallback(async () => {
    const task = newTask.trim()
    if (!task || creating) return
    await createWorkflowForTask(task)
    setDialogOpen(false)
    setNewTask('')
  }, [newTask, creating, createWorkflowForTask])

  return (
    <>
      <div className="py-2 sm:py-4">
        <div className="w-full">
          {/* Hero section */}
          <div className="mb-8 sm:mb-10">
            <h1 
              className="text-2xl sm:text-3xl font-semibold tracking-tight mb-1.5"
              style={{ color: 'var(--editor-text-primary)' }}
            >Workflows</h1>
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
                  style={{ background: 'linear-gradient(180deg, color-mix(in srgb, var(--editor-bg-elevated) 90%, transparent) 0%, color-mix(in srgb, var(--editor-accent-muted) 10%, var(--editor-bg-elevated)) 100%)', border: '1px solid color-mix(in srgb, var(--editor-accent-muted) 18%, var(--editor-border-hover))', color: 'var(--editor-text-primary)' }}
                >
                  <PlusCircle className="w-5 h-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 
                    className="font-medium text-[15px]"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >Create New Workflow</h3>
                  <p className="text-sm mt-0.5" style={{ color: 'var(--editor-text-muted)' }}>Describe what you want to do</p>
                </div>
                <Sparkles className="w-4 h-4 shrink-0 opacity-60 group-hover:opacity-100 transition-opacity duration-200" style={{ color: 'color-mix(in srgb, var(--editor-text-secondary) 70%, var(--editor-accent) 30%)' }} />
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
            onConfirmWithTools={async (tools) => {
              await createWorkflowForToolsOrdered(tools, newTask.trim())
              setDialogOpen(false)
              setNewTask('')
            }}
          />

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
              publishStateByWorkflowId={marketplaceByWorkflowId}
              onTogglePublish={handleTogglePublish}
              publishingWorkflowId={publishingWorkflowId}
            />
          </div>

        </div>
      </div>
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
        router.push('/dashboard/buy-credits')
      } : undefined}
    />
    <PublishWorkflowDialog
      open={publishDialogOpen}
      candidates={publishPreviewCandidates}
      selectedIds={selectedPublishPreviewIds}
      isPublishing={!!publishingWorkflowId}
      onToggleSelect={togglePublishPreviewSelection}
      onClose={closePublishDialog}
      onConfirm={() => {
        void handleConfirmPublishWorkflow()
      }}
    />
    </>
  )
}
