'use client'

import React from 'react'
import { useRouter } from 'next/navigation'
import Header from '@/components/Header'
import { Loader2, ArrowLeft, BarChart3 } from 'lucide-react'
import { supabase } from '@/lib/supabaseClient'

type Run = {
  id: string | null
  workflow_id?: string | null
  status: string
  created_at: string
  // Optional fields that may be present on the runs table
  kind?: string | null
  provider?: string | null
  provider_model_id?: string | null
  credits_used?: number | null
  [key: string]: any
}

type WorkflowSummary = {
  id: string
  name: string
  created_at?: string
}

type WorkflowCreditsAgg = {
  workflow_id: string
  total_credits: number
  run_count: number
  last_run_at?: string | null
}

export default function AnalyticsPage() {
  const router = useRouter()
  const [runs, setRuns] = React.useState<Run[] | null>(null)
  const [workflowCredits, setWorkflowCredits] = React.useState<WorkflowCreditsAgg[] | null>(null)
  const [workflows, setWorkflows] = React.useState<WorkflowSummary[] | null>(null)
  const [loading, setLoading] = React.useState<boolean>(true)
  const [error, setError] = React.useState<string | null>(null)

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

  React.useEffect(() => {
    let cancelled = false

    async function load() {
      try {
        setLoading(true)
        setError(null)

        const controller = new AbortController()
        const timeoutMs = 45000
        let timeoutId: any = null
        const req = Promise.all([
          authFetch('/api/runs', { signal: controller.signal }),
          authFetch('/api/analytics/credits-by-workflow', { signal: controller.signal }),
          authFetch('/api/workflows?lightweight=true', { signal: controller.signal }),
        ])
        const [runsRes, wfAggRes, workflowsRes] = await Promise.race([
          req,
          new Promise<any>((_, reject) => {
            timeoutId = setTimeout(() => {
              try { controller.abort() } catch {}
              const err: any = new Error('timeout')
              err.name = 'AbortError'
              reject(err)
            }, timeoutMs)
          }),
        ]).finally(() => {
          try { if (timeoutId) clearTimeout(timeoutId) } catch {}
        })

        if (!runsRes.ok) throw new Error(`Failed to load runs: ${runsRes.status}`)
        if (!wfAggRes.ok) throw new Error(`Failed to load workflow analytics: ${wfAggRes.status}`)
        if (!workflowsRes.ok) throw new Error(`Failed to load workflows: ${workflowsRes.status}`)

        const [runsData, wfAggData, workflowsData] = await Promise.all([
          runsRes.json(),
          wfAggRes.json(),
          workflowsRes.json(),
        ])

        if (cancelled) return
        setRuns(runsData || [])
        setWorkflowCredits(wfAggData || [])
        setWorkflows(workflowsData || [])
      } catch (e: any) {
        if (cancelled) return
        const isAbort = e?.name === 'AbortError' || /aborted/i.test(String(e?.message || ''))
        setError(isAbort ? 'Loading analytics timed out. Please refresh and try again.' : (e?.message || 'Failed to load analytics'))
        // Keep last loaded data instead of wiping the page on transient failures.
        setRuns(prev => prev)
        setWorkflowCredits(prev => prev)
        setWorkflows(prev => prev)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    load()
    return () => {
      cancelled = true
    }
  }, [authFetch])

  const workflowNameById = React.useMemo(() => {
    const map = new Map<string, string>()
    if (workflows) {
      for (const wf of workflows) {
        map.set(wf.id, wf.name || 'Untitled workflow')
      }
    }
    return map
  }, [workflows])
  const [selectedWorkflowId, setSelectedWorkflowId] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!selectedWorkflowId && workflowCredits && workflowCredits.length > 0) {
      setSelectedWorkflowId(workflowCredits[0].workflow_id)
    }
  }, [selectedWorkflowId, workflowCredits])

  const filteredRuns = React.useMemo(() => {
    if (!runs || !selectedWorkflowId) return [] as Run[]
    return runs
      .filter((r) => r.workflow_id && String(r.workflow_id) === String(selectedWorkflowId))
      .slice()
      .sort((a, b) => {
        const aTime = a.created_at ? new Date(a.created_at).getTime() : 0
        const bTime = b.created_at ? new Date(b.created_at).getTime() : 0
        return bTime - aTime
      })
  }, [runs, selectedWorkflowId])

  const getRunToolLabel = React.useCallback((run: Run): string => {
    const provider = (run.provider || '').toString().trim()
    const model = (run.provider_model_id || '').toString().trim()
    const kind = (run.kind || '').toString().trim()
    const status = (run.status || '').toString().trim().toLowerCase()

    if (provider && model) return `${provider} / ${model}`
    if (model) return model
    if (status === 'failed') {
      if (!kind || kind === 'plan_v2') return 'Failed execution'
      return `Failed ${kind.replace(/_/g, ' ')}`
    }
    if (kind) return kind.replace(/_/g, ' ')
    return '—'
  }, [])

  return (
    <main
      className="min-h-screen flex flex-col relative overflow-hidden"
      style={{ background: 'var(--editor-bg-primary)' }}
    >
      <div className="fixed inset-0 z-0" style={{ background: 'var(--editor-bg-primary)' }} />

      <Header onReset={() => {}} />

      <div className="relative z-10 flex-1 py-6 sm:py-8">
        <div className="container mx-auto px-4 sm:px-6 max-w-6xl">
          <div className="flex items-center justify-between mb-6 sm:mb-8">
            <div>
              <h1
                className="text-2xl sm:text-3xl font-bold mb-1"
                style={{ color: 'var(--editor-text-primary)' }}
              >
                Analytics
              </h1>
              <p className="text-sm sm:text-base" style={{ color: 'var(--editor-text-muted)' }}>
                See where your credits are going across workflows and AI tools.
              </p>
            </div>
            <button
              type="button"
              onClick={() => router.push('/dashboard')}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors"
              style={{
                background: 'var(--editor-bg-secondary)',
                border: '1px solid var(--editor-border)',
                color: 'var(--editor-text-primary)',
              }}
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to dashboard
            </button>
          </div>

          {error && (
            <div className="mb-4 text-sm" style={{ color: 'var(--editor-error)' }}>
              {error}
            </div>
          )}

          {loading ? (
            <div className="flex items-center gap-2 text-sm" style={{ color: 'var(--editor-text-muted)' }}>
              <Loader2 className="h-4 w-4 animate-spin" /> Loading analytics…
            </div>
          ) : (
            <div className="space-y-6 sm:space-y-8">
              {/* Credits by workflow */}
              <section
                className="rounded-lg p-4 sm:p-5"
                style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}
              >
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <BarChart3 className="w-4 h-4" style={{ color: 'var(--editor-accent)' }} />
                    <h2 className="text-sm sm:text-base font-medium" style={{ color: 'var(--editor-text-primary)' }}>
                      Credits by workflow
                    </h2>
                  </div>
                  <span className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                    All time
                  </span>
                </div>

                {(!workflowCredits || workflowCredits.length === 0) ? (
                  <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>
                    No workflow activity yet. Run a workflow to see credits usage.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="min-w-full text-xs sm:text-sm">
                      <thead>
                        <tr className="border-b" style={{ borderColor: 'var(--editor-border)' }}>
                          <th className="text-left py-2 pr-4 font-medium" style={{ color: 'var(--editor-text-muted)' }}>Workflow</th>
                          <th className="text-right py-2 px-2 font-medium" style={{ color: 'var(--editor-text-muted)' }}>Runs</th>
                          <th className="text-right py-2 px-2 font-medium" style={{ color: 'var(--editor-text-muted)' }}>Total credits</th>
                          <th className="text-right py-2 pl-2 font-medium" style={{ color: 'var(--editor-text-muted)' }}>Last run</th>
                        </tr>
                      </thead>
                      <tbody>
                        {workflowCredits
                          .slice()
                          .sort((a, b) => (b.total_credits || 0) - (a.total_credits || 0))
                          .map((row) => {
                            const name = workflowNameById.get(row.workflow_id) || 'Untitled workflow'
                            const lastRun = row.last_run_at ? new Date(row.last_run_at) : null
                            const isSelected = selectedWorkflowId && String(selectedWorkflowId) === String(row.workflow_id)
                            return (
                              <tr
                                key={row.workflow_id}
                                className="border-b last:border-b-0 cursor-pointer"
                                style={{
                                  borderColor: 'var(--editor-border)',
                                  background: isSelected ? 'var(--editor-bg-tertiary)' : 'transparent',
                                }}
                                onClick={() => setSelectedWorkflowId(row.workflow_id)}
                                role="button"
                                tabIndex={0}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault()
                                    setSelectedWorkflowId(row.workflow_id)
                                  }
                                }}
                              >
                                <td className="py-2 pr-4">
                                  <span className="block truncate max-w-[220px] sm:max-w-xs" style={{ color: 'var(--editor-text-primary)' }} title={name}>
                                    {name}
                                  </span>
                                </td>
                                <td className="py-2 px-2 text-right" style={{ color: 'var(--editor-text-secondary)' }}>
                                  {row.run_count ?? 0}
                                </td>
                                <td className="py-2 px-2 text-right" style={{ color: 'var(--editor-text-secondary)' }}>
                                  {row.total_credits ? `${row.total_credits.toLocaleString()} credit${row.total_credits === 1 ? '' : 's'}` : '0'}
                                </td>
                                <td className="py-2 pl-2 text-right" style={{ color: 'var(--editor-text-secondary)' }}>
                                  {lastRun
                                    ? `${lastRun.toLocaleDateString()} · ${lastRun.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                                    : '—'}
                                </td>
                              </tr>
                            )
                          })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
              <section
                className="rounded-lg p-4 sm:p-5"
                style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}
              >
                <div className="flex items-center justify-between mb-3">
                  <div className="flex flex-col">
                    <span className="text-sm sm:text-base font-medium" style={{ color: 'var(--editor-text-primary)' }}>
                      Runs for selected workflow
                    </span>
                    <span className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                      Click a workflow row above to filter.
                    </span>
                  </div>
                  <span className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                    {selectedWorkflowId ? (workflowNameById.get(selectedWorkflowId) || 'Untitled workflow') : 'None selected'}
                  </span>
                </div>

                {!selectedWorkflowId ? (
                  <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>
                    Select a workflow in the table above to see its run history.
                  </p>
                ) : (!runs || runs.length === 0) ? (
                  <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>
                    No runs recorded yet.
                  </p>
                ) : (filteredRuns.length === 0 ? (
                  <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>
                    No runs found for this workflow.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="min-w-full text-xs sm:text-sm">
                      <thead>
                        <tr className="border-b" style={{ borderColor: 'var(--editor-border)' }}>
                          <th className="text-left py-2 pr-4 font-medium" style={{ color: 'var(--editor-text-muted)' }}>Run ID</th>
                          <th className="text-left py-2 px-2 font-medium" style={{ color: 'var(--editor-text-muted)' }}>Status</th>
                          <th className="text-left py-2 px-2 font-medium" style={{ color: 'var(--editor-text-muted)' }}>Tool</th>
                          <th className="text-right py-2 px-2 font-medium" style={{ color: 'var(--editor-text-muted)' }}>Credits</th>
                          <th className="text-right py-2 pl-2 font-medium" style={{ color: 'var(--editor-text-muted)' }}>Started at</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredRuns.map((run) => {
                          const created = run.created_at ? new Date(run.created_at) : null
                          const creditsRaw = (run as any).credits_used
                          let credits = 0
                          try {
                            credits = Number(creditsRaw || 0)
                            if (!Number.isFinite(credits)) credits = 0
                          } catch {
                            credits = 0
                          }
                          return (
                            <tr key={run.id || Math.random().toString(36)} className="border-b last:border-b-0" style={{ borderColor: 'var(--editor-border)' }}>
                              <td className="py-2 pr-4" style={{ color: 'var(--editor-text-primary)' }}>
                                <span className="block truncate max-w-[180px]" title={run.id || undefined}>
                                  {run.id || '—'}
                                </span>
                              </td>
                              <td className="py-2 px-2" style={{ color: 'var(--editor-text-secondary)' }}>
                                {(run.status || '').toString()}
                              </td>
                              <td className="py-2 px-2" style={{ color: 'var(--editor-text-secondary)' }}>
                                <span className="block truncate max-w-[220px]" title={getRunToolLabel(run)}>
                                  {getRunToolLabel(run)}
                                </span>
                              </td>
                              <td className="py-2 px-2 text-right" style={{ color: 'var(--editor-text-secondary)' }}>
                                {credits ? `${credits.toLocaleString()} credit${credits === 1 ? '' : 's'}` : '0'}
                              </td>
                              <td className="py-2 pl-2 text-right" style={{ color: 'var(--editor-text-secondary)' }}>
                                {created
                                  ? `${created.toLocaleDateString()} · ${created.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                                  : '—'}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                ))}
              </section>
            </div>
          )}
        </div>
      </div>
    </main>
  )
}
