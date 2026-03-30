'use client'

import React from 'react'
import Link from 'next/link'

type BannerAction = {
  label: string
  href?: string
  external?: boolean
  onClick?: () => void
}

interface PublicBetaBannerProps {
  title?: string
  description: string
  badgeLabel?: string
  className?: string
  primaryAction?: BannerAction
  secondaryAction?: BannerAction
  dismissLabel?: string
  onDismiss?: () => void
}

const actionBaseClassName = 'inline-flex items-center justify-center rounded-lg px-3 py-2 text-sm font-medium transition-all duration-200'

function ActionButton({ action, primary }: { action: BannerAction; primary: boolean }) {
  const style = primary
    ? {
        background: 'var(--editor-accent)',
        color: 'var(--editor-accent-text)',
        border: '1px solid color-mix(in srgb, var(--editor-accent) 70%, white 8%)',
      }
    : {
        background: 'color-mix(in srgb, var(--editor-bg-secondary) 82%, transparent)',
        color: 'var(--editor-text-primary)',
        border: '1px solid var(--editor-border)',
      }

  if (action.href) {
    return (
      <Link
        href={action.href}
        target={action.external ? '_blank' : undefined}
        rel={action.external ? 'noreferrer' : undefined}
        className={actionBaseClassName}
        style={style}
      >
        {action.label}
      </Link>
    )
  }

  return (
    <button
      type="button"
      onClick={action.onClick}
      className={actionBaseClassName}
      style={style}
    >
      {action.label}
    </button>
  )
}

export default function PublicBetaBanner({
  title = 'MidFlow is now in public beta',
  description,
  badgeLabel = 'Public Beta',
  className = '',
  primaryAction,
  secondaryAction,
  dismissLabel = 'Dismiss',
  onDismiss,
}: PublicBetaBannerProps) {
  return (
    <div
      className={`relative overflow-hidden rounded-2xl border px-4 py-4 sm:px-5 sm:py-4 ${className}`}
      style={{
        background: 'linear-gradient(135deg, color-mix(in srgb, var(--editor-bg-secondary) 92%, rgba(139,92,246,0.16)), color-mix(in srgb, var(--editor-bg-secondary) 84%, rgba(124,58,237,0.08)))',
        borderColor: 'color-mix(in srgb, var(--editor-accent) 25%, var(--editor-border))',
        boxShadow: '0 12px 36px rgba(124, 58, 237, 0.12)',
      }}
    >
      <div
        className="pointer-events-none absolute inset-y-0 right-0 w-40"
        style={{
          background: 'radial-gradient(circle at center, rgba(139,92,246,0.18), transparent 72%)',
        }}
      />
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="absolute right-3 top-3 z-20 inline-flex items-center justify-center rounded-full px-2.5 py-1 text-[11px] font-medium transition-all duration-200"
          style={{
            background: 'color-mix(in srgb, var(--editor-bg-secondary) 82%, transparent)',
            color: 'var(--editor-text-muted)',
            border: '1px solid var(--editor-border)',
          }}
          aria-label={dismissLabel}
        >
          {dismissLabel}
        </button>
      ) : null}
      <div className="relative z-10 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <div className="mb-2 inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.18em]"
            style={{
              background: 'color-mix(in srgb, var(--editor-accent) 18%, transparent)',
              color: 'var(--editor-accent)',
              border: '1px solid color-mix(in srgb, var(--editor-accent) 30%, transparent)',
            }}
          >
            {badgeLabel}
          </div>
          <div className="text-sm font-semibold sm:text-base" style={{ color: 'var(--editor-text-primary)' }}>
            {title}
          </div>
          <div className="mt-1 max-w-3xl text-sm leading-6" style={{ color: 'var(--editor-text-muted)' }}>
            {description}
          </div>
        </div>
        {(primaryAction || secondaryAction) && (
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap lg:justify-end">
            {secondaryAction ? <ActionButton action={secondaryAction} primary={false} /> : null}
            {primaryAction ? <ActionButton action={primaryAction} primary /> : null}
          </div>
        )}
      </div>
    </div>
  )
}
