'use client'

import React, { useCallback, useMemo, useState, Suspense } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import { supabase } from '@/lib/supabaseClient'
import { useAuth } from '@/context/AuthProvider'

function SetPasswordContent() {
  const router = useRouter()
  const search = useSearchParams()
  const next = useMemo(() => search?.get('next') || '/', [search])
  const { user, isAnonymous, loading } = useAuth()

  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toasts, setToasts] = useState<{ id: number; type: 'success' | 'error' | 'info'; message: string }[]>([])

  const addToast = useCallback((type: 'success' | 'error' | 'info', message: string) => {
    const id = Date.now() + Math.random()
    setToasts(t => [...t, { id, type, message }])
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 4000)
  }, [])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setError(null)

    if (!password || !confirm) { setError('All fields are required'); return }
    if (password.length < 8) { setError('Password must be at least 8 characters'); return }
    if (password !== confirm) { setError('Passwords do not match'); return }

    try {
      setBusy(true)
      const { error } = await supabase.auth.updateUser({ password })
      if (error) { setError(error.message); addToast('error', error.message); return }
      addToast('success', 'Password set successfully')
      router.replace(next)
    } finally {
      setBusy(false)
    }
  }

  const showGuard = !loading && (!user || isAnonymous)

  return (
    <div className="min-h-screen flex items-center justify-center px-4" style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}>
      {/* Toasts */}
      <div className="fixed top-4 right-4 space-y-2 z-50">
        {toasts.map(t => (
          <div 
            key={t.id} 
            className="px-4 py-3 rounded shadow text-sm text-white"
            style={{ background: t.type === 'success' ? 'var(--editor-success)' : t.type === 'error' ? 'var(--editor-error)' : 'var(--editor-bg-tertiary)' }}
          >
            {t.message}
          </div>
        ))}
      </div>

      <div className="w-full max-w-md rounded-lg shadow p-6" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
        <h1 className="text-2xl font-semibold mb-1" style={{ color: 'var(--editor-text-primary)' }}>Set your password</h1>
        <p className="text-sm mb-6" style={{ color: 'var(--editor-text-muted)' }}>
          {showGuard ? (
            <>You need to verify your email and be signed in to set a password. Please <Link href="/auth" className="underline">sign in</Link> or follow your verification link again.</>
          ) : (
            <>Secure your account with a password to enable email/password logins.</>
          )}
        </p>

        {showGuard ? null : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-sm font-medium mb-1" style={{ color: 'var(--editor-text-secondary)' }}>New password</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2 rounded focus:outline-none focus:ring-2"
                style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)', color: 'var(--editor-text-primary)' }}
                placeholder="••••••••"
                required
                minLength={8}
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1" style={{ color: 'var(--editor-text-secondary)' }}>Confirm password</label>
              <input
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                className="w-full px-3 py-2 rounded focus:outline-none focus:ring-2"
                style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)', color: 'var(--editor-text-primary)' }}
                placeholder="••••••••"
                required
                minLength={8}
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full py-2 rounded text-white font-medium"
              style={{ background: 'var(--editor-accent)' }}
            >
              {busy ? 'Please wait…' : 'Set password'}
            </button>
          </form>
        )}
      </div>
    </div>
  )
}

export default function SetPasswordPage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}>Loading...</div>}>
      <SetPasswordContent />
    </Suspense>
  )
}
