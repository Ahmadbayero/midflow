'use client'

import React from 'react'
import { Coins, Loader2, Sparkles } from 'lucide-react'
import { getCreatorMarketplaceAnalytics } from '@/services/templateService'
import type { CreatorMarketplaceAnalytics, CreatorMarketplaceTemplateAnalytics } from '@/types/workflow'

const formatCredits = (value: number | null | undefined) => {
  const num = Number(value || 0)
  return Number.isFinite(num) ? num.toLocaleString(undefined, { maximumFractionDigits: 1 }) : '0'
}

export default function DashboardEarnPage() {
  const [data, setData] = React.useState<CreatorMarketplaceAnalytics | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    let cancelled = false

    async function load() {
      try {
        setLoading(true)
        setError(null)
        const result = await getCreatorMarketplaceAnalytics()
        if (cancelled) return
        setData(result)
      } catch (e: any) {
        if (cancelled) return
        setError(e?.message || 'Failed to load creator earnings.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [])

  const summary = data?.summary
  const templateRows = React.useMemo<CreatorMarketplaceTemplateAnalytics[]>(() => {
    return Array.isArray(data?.template_earnings) ? data.template_earnings : []
  }, [data])

  return (
    <div className="py-2 sm:py-4">
      <div className="w-full">
        <div className="mb-8 sm:mb-10">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight mb-1.5" style={{ color: 'var(--editor-text-primary)' }}>
            Earn
          </h1>
          <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>
            See the net credits your workflows have earned for you after MidFlow takes its split.
          </p>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 text-sm" style={{ color: 'var(--editor-text-muted)' }}>
            <Loader2 className="h-4 w-4 animate-spin" /> Loading creator earnings…
          </div>
        ) : (
          <div className="space-y-6">
            {error && (
              <div className="text-sm" style={{ color: 'var(--editor-error)' }}>
                {error}
              </div>
            )}

            <section
              className="rounded-2xl p-5 sm:p-6"
              style={{ background: 'color-mix(in srgb, var(--editor-bg-secondary) 88%, transparent)', border: '1px solid var(--editor-border)', backdropFilter: 'blur(18px)' }}
            >
              <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 mb-5">
                <div>
                  <h2 className="text-lg font-semibold" style={{ color: 'var(--editor-text-primary)' }}>
                    Creator workflow earnings
                  </h2>
                  <p className="text-sm mt-1" style={{ color: 'var(--editor-text-muted)' }}>
                    A simple view of what your published workflows have earned for you.
                  </p>
                </div>
                <div className="inline-flex items-center gap-2 text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                  <Sparkles className="h-3.5 w-3.5" />
                  Creator earnings only
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-lg px-3 py-3" style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}>
                  <div className="text-[11px] uppercase tracking-wide" style={{ color: 'var(--editor-text-muted)' }}>Published workflows</div>
                  <div className="mt-1 text-lg font-semibold" style={{ color: 'var(--editor-text-primary)' }}>{Array.isArray(data?.templates) ? data.templates.length : templateRows.length}</div>
                </div>
                <div className="rounded-lg px-3 py-3" style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}>
                  <div className="text-[11px] uppercase tracking-wide" style={{ color: 'var(--editor-text-muted)' }}>Qualifying runs</div>
                  <div className="mt-1 text-lg font-semibold" style={{ color: 'var(--editor-text-primary)' }}>{formatCredits(summary?.qualifying_runs)}</div>
                </div>
                <div className="rounded-lg px-3 py-3" style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}>
                  <div className="text-[11px] uppercase tracking-wide" style={{ color: 'var(--editor-text-muted)' }}>You earned</div>
                  <div className="mt-1 text-lg font-semibold" style={{ color: 'var(--editor-text-primary)' }}>{formatCredits(summary?.creator_earnings_credits)} cr</div>
                </div>
              </div>
            </section>

            <section className="rounded-2xl p-5 sm:p-6" style={{ background: 'color-mix(in srgb, var(--editor-bg-secondary) 88%, transparent)', border: '1px solid var(--editor-border)', backdropFilter: 'blur(18px)' }}>
              <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 mb-5">
                <div>
                  <h2 className="text-lg font-semibold" style={{ color: 'var(--editor-text-primary)' }}>
                    Workflow earnings
                  </h2>
                  <p className="text-sm mt-1" style={{ color: 'var(--editor-text-muted)' }}>
                    A creator RPM-style view of the net credits each workflow has earned for you.
                  </p>
                </div>
                <div className="inline-flex items-center gap-2 text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                  <Coins className="h-3.5 w-3.5" />
                  Net creator credits
                </div>
              </div>

              {templateRows.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-sm">
                    <thead>
                      <tr className="border-b" style={{ borderColor: 'var(--editor-border)' }}>
                        <th className="text-left py-3 pr-4 font-medium" style={{ color: 'var(--editor-text-muted)' }}>Workflow</th>
                        <th className="text-right py-3 px-2 font-medium" style={{ color: 'var(--editor-text-muted)' }}>Runs</th>
                        <th className="text-right py-3 pl-2 font-medium" style={{ color: 'var(--editor-text-muted)' }}>You earned</th>
                      </tr>
                    </thead>
                    <tbody>
                      {templateRows.map((row) => (
                        <tr key={row.marketplace_template_id} className="border-b last:border-b-0" style={{ borderColor: 'var(--editor-border)' }}>
                          <td className="py-3 pr-4">
                            <div className="font-medium" style={{ color: 'var(--editor-text-primary)' }}>{row.title || 'Untitled workflow'}</div>
                          </td>
                          <td className="py-3 px-2 text-right tabular-nums" style={{ color: 'var(--editor-text-secondary)' }}>{formatCredits(row.qualifying_runs)}</td>
                          <td className="py-3 pl-2 text-right tabular-nums font-medium" style={{ color: 'var(--editor-text-primary)' }}>{formatCredits(row.creator_earnings_credits)} cr</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="rounded-xl px-4 py-10 text-center" style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}>
                  <p className="text-sm font-medium" style={{ color: 'var(--editor-text-primary)' }}>
                    No creator earnings yet
                  </p>
                  <p className="text-sm mt-2" style={{ color: 'var(--editor-text-muted)' }}>
                    Publish a workflow and let other creators recreate with it to start earning credits.
                  </p>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  )
}
