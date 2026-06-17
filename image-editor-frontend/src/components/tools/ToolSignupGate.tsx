'use client'

import Link from 'next/link'
import { ArrowRight, Coins, LockKeyhole, Workflow } from 'lucide-react'
import { useAuth } from '@/context/AuthProvider'

interface ToolSignupGateProps {
  eyebrow: string
  title: string
  description: string
  slug: string
}

export default function ToolSignupGate({ eyebrow, title, description, slug }: ToolSignupGateProps) {
  const { user } = useAuth()
  const authHref = `/auth?next=${encodeURIComponent(`/tools/${slug}`)}`

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-0">
      <div className="overflow-hidden rounded-[8px] border" style={{ borderColor: 'var(--editor-border)'}}>
        <div className="grid gap-0 lg:grid-cols-[1.3fr_0.9fr]">
          <div className="p-6 sm:p-8 lg:p-10">
            <div className="inline-flex items-center gap-2 rounded-full px-3 py-1 text-[11px] uppercase tracking-[0.22em]" style={{ color: 'var(--editor-text-muted)', border: '1px solid var(--editor-border)', background: 'color-mix(in srgb, var(--editor-bg-elevated) 76%, transparent)' }}>
              <LockKeyhole className="h-3.5 w-3.5" />
              {eyebrow}
            </div>
            <h1 className="mt-4 text-3xl font-semibold sm:text-4xl" style={{ color: 'var(--editor-text-primary)' }}>{title}</h1>
            <p className="mt-4 max-w-2xl text-sm leading-6 sm:text-base" style={{ color: 'var(--editor-text-muted)' }}>{description}</p>
            <p className="mt-5 max-w-2xl text-sm leading-6" style={{ color: 'var(--editor-text-secondary)' }}>
              This tool is available inside the full MidFlow workflow builder. Sign up to unlock the complete toolset, reusable workflows, and free starter credits.
            </p>
            <div className="mt-7 flex flex-col gap-3 sm:flex-row">
              {!user && (
                <Link href={authHref} className="inline-flex items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-medium" style={{ background: 'var(--editor-text-primary)', color: 'var(--editor-bg-primary)' }}>
                  Sign up / Sign in
                  <ArrowRight className="h-4 w-4" />
                </Link>
              )}
              <Link href="/dashboard" className="inline-flex items-center justify-center gap-2 rounded-xl border px-5 py-3 text-sm font-medium" style={{ borderColor: 'var(--editor-border)', color: 'var(--editor-text-primary)', background: 'color-mix(in srgb, var(--editor-bg-elevated) 76%, transparent)' }}>
                Open full workflow builder
              </Link>
            </div>
          </div>
          <div className="border-t p-6 sm:p-8 lg:border-l lg:border-t-0" style={{ borderColor: 'var(--editor-border)', background: 'color-mix(in srgb, var(--editor-bg-elevated) 78%, transparent)' }}>
            <div className="space-y-4">
              <div className="rounded-2xl border p-4" style={{ borderColor: 'var(--editor-border)', background: 'color-mix(in srgb, var(--editor-bg-secondary) 82%, transparent)' }}>
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl" style={{ background: 'color-mix(in srgb, var(--editor-bg-primary) 85%, transparent)', color: 'var(--editor-text-primary)' }}>
                    <Workflow className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="text-sm font-medium" style={{ color: 'var(--editor-text-primary)' }}>Full workflow builder</div>
                    <div className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>Chain generation, editing, audio, and export in one place.</div>
                  </div>
                </div>
              </div>
              <div className="rounded-2xl border p-4" style={{ borderColor: 'var(--editor-border)', background: 'color-mix(in srgb, var(--editor-bg-secondary) 82%, transparent)' }}>
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl" style={{ background: 'color-mix(in srgb, var(--editor-bg-primary) 85%, transparent)', color: 'var(--editor-text-primary)' }}>
                    <Coins className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="text-sm font-medium" style={{ color: 'var(--editor-text-primary)' }}>Free starter credits</div>
                    <div className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>Create an account to get access to more tools and your starting balance.</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
