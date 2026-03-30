import Link from 'next/link'
import type { ReactNode } from 'react'
import { ArrowLeft, Scale, Shield } from 'lucide-react'

import SiteFooter from '@/components/SiteFooter'

type LegalPageShellProps = {
  title: string
  summary: string
  lastUpdated: string
  kind: 'terms' | 'privacy'
  children: ReactNode
}

export default function LegalPageShell({ title, summary, lastUpdated, kind, children }: LegalPageShellProps) {
  const Icon = kind === 'terms' ? Scale : Shield

  return (
    <main className="min-h-screen" style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}>
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
        <div className="mb-8 flex items-center justify-between gap-4">
          <Link
            href="/"
            className="inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm transition-opacity hover:opacity-100"
            style={{
              background: 'var(--editor-bg-secondary)',
              color: 'var(--editor-text-secondary)',
              border: '1px solid var(--editor-border)',
            }}
          >
            <ArrowLeft className="h-4 w-4" />
            Back to MidFlow
          </Link>
          <span
            className="inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium uppercase tracking-[0.18em]"
            style={{
              background: 'color-mix(in srgb, var(--editor-accent) 14%, transparent)',
              color: 'var(--editor-accent)',
              border: '1px solid color-mix(in srgb, var(--editor-accent) 24%, transparent)',
            }}
          >
            <Icon className="h-3.5 w-3.5" />
            MidFlow Public Beta
          </span>
        </div>

        <section
          className="overflow-hidden rounded-[28px] border px-6 py-8 shadow-2xl sm:px-8 sm:py-10"
          style={{
            background: 'linear-gradient(180deg, color-mix(in srgb, var(--editor-bg-secondary) 94%, transparent), color-mix(in srgb, var(--editor-bg-primary) 92%, transparent))',
            borderColor: 'var(--editor-border)',
            boxShadow: '0 24px 80px rgba(0, 0, 0, 0.18)',
          }}
        >
          <div className="max-w-3xl space-y-5">
            <div className="inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-medium uppercase tracking-[0.18em]"
              style={{
                background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)',
                color: 'var(--editor-accent)',
              }}
            >
              <Icon className="h-3.5 w-3.5" />
              {kind === 'terms' ? 'Terms of Service' : 'Privacy Policy'}
            </div>
            <h1 className="text-3xl font-semibold tracking-tight sm:text-5xl">{title}</h1>
            <p className="max-w-2xl text-base leading-7 sm:text-lg" style={{ color: 'var(--editor-text-secondary)' }}>
              {summary}
            </p>
            <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>
              Last updated: {lastUpdated}
            </p>
          </div>
        </section>

        <section className="mt-8 rounded-[28px] border px-6 py-8 sm:px-8 sm:py-10" style={{ background: 'var(--editor-bg-secondary)', borderColor: 'var(--editor-border)' }}>
          <div className="prose prose-invert max-w-none">
            <div className="space-y-8 [&_a]:underline [&_a]:underline-offset-4 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h2]:text-[var(--editor-text-primary)] [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:text-[var(--editor-text-primary)] [&_li]:text-[var(--editor-text-secondary)] [&_li]:leading-7 [&_p]:text-[var(--editor-text-secondary)] [&_p]:leading-7 [&_strong]:text-[var(--editor-text-primary)]">
              {children}
            </div>
          </div>
        </section>
      </div>
      <SiteFooter compact />
    </main>
  )
}
