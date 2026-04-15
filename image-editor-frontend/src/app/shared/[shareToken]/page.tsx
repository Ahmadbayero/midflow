'use client'

import React from 'react'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import Header from '@/components/Header'
import { useAuth } from '@/context/AuthProvider'
import { duplicateSharedWorkflow, getSharedWorkflow, type SharedWorkflowResolveResponse } from '@/services/workflowService'
import { resetAppState } from '@/utils/stateReset'
import { GlowingEffect } from '@/components/ui/glowing-effect'
import { Loader2, ArrowRight, LogIn } from 'lucide-react'

export default function SharedWorkflowPage() {
  const params = useParams<{ shareToken: string }>()
  const router = useRouter()
  const search = useSearchParams()
  const { user, loading: authLoading, isAnonymous } = useAuth()

  const shareToken = String(params?.shareToken || '')
  const shouldAutoImport = search?.get('import') === '1'
  const isSignedIn = !!user && !isAnonymous

  const [data, setData] = React.useState<SharedWorkflowResolveResponse | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [importing, setImporting] = React.useState(false)
  const importTriggeredRef = React.useRef(false)

  React.useEffect(() => {
    let cancelled = false

    const run = async () => {
      if (!shareToken) {
        setError('Shared workflow link is invalid.')
        setLoading(false)
        return
      }
      try {
        setLoading(true)
        setError(null)
        const resolved = await getSharedWorkflow(shareToken)
        if (!cancelled) {
          setData(resolved)
        }
      } catch (e: any) {
        if (!cancelled) {
          setError(e?.message || 'Failed to load shared workflow')
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    void run()
    return () => {
      cancelled = true
    }
  }, [shareToken])

  const requestText = React.useMemo(() => {
    const req = data?.workflow?.request as any
    if (typeof req === 'string') return req
    if (req && typeof req === 'object') return String(req.user_request || '')
    return ''
  }, [data])

  const handleImport = React.useCallback(async () => {
    if (!shareToken || importing) return

    if (!isSignedIn) {
      const nextPath = `/shared/${encodeURIComponent(shareToken)}?import=1`
      router.push(`/auth?next=${encodeURIComponent(nextPath)}`)
      return
    }

    setImporting(true)
    setError(null)
    try {
      try { resetAppState() } catch {}
      const saved = await duplicateSharedWorkflow(shareToken)
      router.replace(`/workflows/${saved.id}`)
    } catch (e: any) {
      setError(e?.message || 'Failed to import shared workflow')
      importTriggeredRef.current = false
      setImporting(false)
    }
  }, [importing, isSignedIn, router, shareToken])

  React.useEffect(() => {
    if (!shouldAutoImport || authLoading || !isSignedIn || !data || importTriggeredRef.current) return
    importTriggeredRef.current = true
    void handleImport()
  }, [authLoading, data, handleImport, isSignedIn, shouldAutoImport])

  const preview = data?.workflow?.preview
  const createdLabel = data?.workflow?.created_at
    ? new Date(data.workflow.created_at).toLocaleDateString()
    : null

  return (
    <main className="min-h-screen" style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}>
      <Header onReset={() => {}} />

      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="mb-6">
          <div className="inline-flex items-center rounded-full px-3 py-1 text-xs font-medium" style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-secondary)', border: '1px solid var(--editor-border)' }}>
            Shared workflow
          </div>
        </div>

        {loading ? (
          <div className="flex items-center gap-3 rounded-xl p-6" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
            <Loader2 className="h-5 w-5 animate-spin" />
            <span>Loading shared workflow…</span>
          </div>
        ) : error && !data ? (
          <div className="rounded-xl p-6" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
            <h1 className="text-xl font-semibold mb-2">This shared workflow is unavailable</h1>
            <p style={{ color: 'var(--editor-text-muted)' }}>{error}</p>
          </div>
        ) : data ? (
          <div className="grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
            <section className="relative overflow-hidden rounded-2xl p-6" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
              <GlowingEffect
                spread={32}
                proximity={80}
                inactiveZone={0.18}
                borderWidth={1.5}
                movementDuration={0.22}
              />
              <div className="relative z-10">
                <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
                  <div>
                    <h1 className="text-3xl font-semibold tracking-tight">{data.workflow.name || 'Untitled workflow'}</h1>
                    <p className="mt-2 max-w-2xl text-sm" style={{ color: 'var(--editor-text-muted)' }}>
                      Review this workflow, then sign in or create an account to import it into your workspace and run any steps.
                    </p>
                  </div>
                  {createdLabel && (
                    <div className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                      Shared from workflow created {createdLabel}
                    </div>
                  )}
                </div>

                {preview?.src && (
                  <div className="mb-6 overflow-hidden rounded-xl" style={{ border: '1px solid var(--editor-border)', background: 'var(--editor-bg-tertiary)' }}>
                    {preview.kind === 'video' ? (
                      <video src={preview.src} className="w-full aspect-video object-cover" autoPlay muted loop playsInline />
                    ) : (
                      <img src={preview.src} alt={data.workflow.name || 'Shared workflow preview'} className="w-full aspect-video object-cover" />
                    )}
                  </div>
                )}

                {requestText && (
                  <div className="mb-6 rounded-xl p-4" style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}>
                    <div className="text-xs font-medium uppercase tracking-wide mb-2" style={{ color: 'var(--editor-text-muted)' }}>
                      Original request
                    </div>
                    <p className="text-sm whitespace-pre-wrap">{requestText}</p>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => { void handleImport() }}
                    disabled={importing || authLoading}
                    className="inline-flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-medium disabled:opacity-60"
                    style={{ background: 'var(--editor-accent)', color: 'white' }}
                  >
                    {importing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : isSignedIn ? (
                      <ArrowRight className="h-4 w-4" />
                    ) : (
                      <LogIn className="h-4 w-4" />
                    )}
                    {importing ? 'Importing…' : isSignedIn ? 'Import workflow' : 'Sign up / Sign in to use this workflow'}
                  </button>
                  <div className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>
                    You must be signed in before you can run any step in this workflow.
                  </div>
                </div>

                {error && (
                  <div className="mt-4 rounded-lg px-4 py-3 text-sm" style={{ background: 'color-mix(in srgb, var(--editor-error) 10%, transparent)', color: 'var(--editor-error)' }}>
                    {error}
                  </div>
                )}
              </div>
            </section>

            <aside className="rounded-2xl p-6" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-lg font-semibold">Workflow steps</h2>
                <span className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                  {Array.isArray(data.workflow.steps) ? data.workflow.steps.length : 0} steps
                </span>
              </div>

              <div className="space-y-3">
                {(Array.isArray(data.workflow.steps) ? data.workflow.steps : []).map((step: any, index: number) => (
                  <div
                    key={String(step?.id || index)}
                    className="rounded-xl p-4"
                    style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}
                  >
                    <div className="mb-2 flex items-center justify-between gap-3">
                      <div className="text-sm font-medium">{step?.title || `Step ${index + 1}`}</div>
                      <span className="rounded-full px-2 py-0.5 text-[11px] uppercase tracking-wide" style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-muted)', border: '1px solid var(--editor-border)' }}>
                        {String(step?.component_type || 'step').replace(/_/g, ' ')}
                      </span>
                    </div>
                    {step?.description && (
                      <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>{step.description}</p>
                    )}
                  </div>
                ))}
              </div>
            </aside>
          </div>
        ) : null}
      </div>
    </main>
  )
}
