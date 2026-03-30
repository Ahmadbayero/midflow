'use client'

import Link from 'next/link'
import { ArrowUpRight, Mail, ShieldCheck, Zap } from 'lucide-react'

type SiteFooterProps = {
  compact?: boolean
}

const year = new Date().getFullYear()

export default function SiteFooter({ compact = false }: SiteFooterProps) {
  return (
    <footer
      className={compact ? 'py-8 sm:py-10' : 'py-10 sm:py-12'}
      style={{ borderTop: '1px solid var(--editor-border)' }}
    >
      <div className="container mx-auto px-4 sm:px-6 max-w-6xl">
        <div className="flex flex-col gap-8 lg:flex-row lg:items-start lg:justify-between">
          <div className="max-w-md space-y-4">
            <div className="flex items-center gap-3">
              <div
                className="flex h-10 w-17 items-center justify-center rounded-lg"
                style={{
                  background: 'linear-gradient(135deg, var(--editor-gradient-start), var(--editor-gradient-end))',
                  color: 'var(--editor-accent-text)',
                  boxShadow: '0 12px 30px rgba(139,92,246,0.18)',
                }}
              >
                <Zap className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-base font-semibold" style={{ color: 'var(--editor-text-primary)' }}>
                    MidFlow
                  </span>
                  <span
                    className="inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-medium uppercase tracking-[0.18em]"
                    style={{
                      background: 'color-mix(in srgb, var(--editor-accent) 16%, transparent)',
                      color: 'var(--editor-accent)',
                      border: '1px solid color-mix(in srgb, var(--editor-accent) 28%, transparent)',
                    }}
                  >
                    Public Beta
                  </span>
                </div>
                <p className="mt-1 text-sm" style={{ color: 'var(--editor-text-muted)' }}>
                  Build AI media workflows faster with reusable steps, previews, and automation.
                </p>
              </div>
            </div>
            {!compact && (
              <p className="text-sm leading-6" style={{ color: 'var(--editor-text-secondary)' }}>
                MidFlow is currently in active public beta. Features, pricing, and availability may evolve as the product matures.
              </p>
            )}
          </div>

          <div className="grid gap-8 sm:grid-cols-3 sm:gap-10">
            <div className="space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-[0.22em]" style={{ color: 'var(--editor-text-muted)' }}>
                Product
              </h2>
              <div className="space-y-2 text-sm">
                <Link href="/" className="block transition-opacity hover:opacity-100" style={{ color: 'var(--editor-text-secondary)' }}>
                  Home
                </Link>
                <Link href="/auth" className="block transition-opacity hover:opacity-100" style={{ color: 'var(--editor-text-secondary)' }}>
                  Sign in
                </Link>
                <Link href="/dashboard" className="block transition-opacity hover:opacity-100" style={{ color: 'var(--editor-text-secondary)' }}>
                  Dashboard
                </Link>
              </div>
            </div>

            <div className="space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-[0.22em]" style={{ color: 'var(--editor-text-muted)' }}>
                Legal
              </h2>
              <div className="space-y-2 text-sm">
                <Link href="/terms" className="inline-flex items-center gap-1 transition-opacity hover:opacity-100" style={{ color: 'var(--editor-text-secondary)' }}>
                  Terms
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
                <Link href="/privacy" className="flex items-center gap-1 transition-opacity hover:opacity-100" style={{ color: 'var(--editor-text-secondary)' }}>
                  Privacy Policy
                  <ShieldCheck className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>

            <div className="space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-[0.22em]" style={{ color: 'var(--editor-text-muted)' }}>
                Contact
              </h2>
              <a
                href="mailto:founder@midflow.ai"
                className="inline-flex items-center gap-2 text-sm transition-opacity hover:opacity-100"
                style={{ color: 'var(--editor-text-secondary)' }}
              >
                <Mail className="h-4 w-4" />
                founder@midflow.ai
              </a>
              <p className="text-sm leading-6" style={{ color: 'var(--editor-text-muted)' }}>
                Questions about privacy, terms, billing, or beta access? Reach out directly.
              </p>
            </div>
          </div>
        </div>

        <div
          className="mt-8 flex flex-col gap-3 border-t pt-5 text-sm sm:flex-row sm:items-center sm:justify-between"
          style={{ borderColor: 'var(--editor-border)', color: 'var(--editor-text-muted)' }}
        >
          <span>© {year} MidFlow. All rights reserved.</span>
          <span>midflow.ai</span>
        </div>
      </div>
    </footer>
  )
}
