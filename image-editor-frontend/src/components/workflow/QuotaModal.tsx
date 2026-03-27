'use client'

import React from 'react'
import { GlowingEffect } from '@/components/ui/glowing-effect'

type Props = {
  visible: boolean
  title: string
  message: string
  showSignIn?: boolean
  showBuy?: boolean
  onClose: () => void
  onSignIn?: () => void
  onBuy?: () => void
}

export function QuotaModal({ visible, title, message, showSignIn, showBuy, onClose, onSignIn, onBuy }: Props) {
  if (!visible) return null
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        className="relative overflow-hidden w-full max-w-md rounded-lg shadow-lg p-6"
        style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}
      >
        <GlowingEffect
          spread={30}
          proximity={88}
          inactiveZone={0.14}
          borderWidth={2}
          movementDuration={0.22}
        />
        <div className="relative z-10">
          <h3
            className="text-lg font-semibold"
            style={{ color: 'var(--editor-text-primary)' }}
          >
            {title}
          </h3>
          <p
            className="mt-2 text-sm"
            style={{ color: 'var(--editor-text-muted)' }}
          >
            {message}
          </p>
          <div className="mt-4 flex items-center justify-end gap-2">
            <button
              className="px-3 py-2 rounded border text-sm"
              style={{
                borderColor: 'var(--editor-border)',
                color: 'var(--editor-text-primary)',
                background: 'var(--editor-bg-tertiary)',
              }}
              onClick={onClose}
            >Close</button>
            {showSignIn && (
              <button
                className="px-3 py-2 rounded text-sm text-white flex items-center justify-center"
                style={{ background: 'var(--editor-accent)' }}
                onClick={onSignIn}
              >Sign in</button>
            )}
            {showBuy && (
              <button
                className="px-3 py-2 rounded text-sm text-white flex items-center justify-center"
                style={{ background: 'var(--editor-accent)' }}
                onClick={onBuy}
              >Buy credits</button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
