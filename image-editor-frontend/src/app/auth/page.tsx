'use client'

import React, { useCallback, useMemo, useRef, useState, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { useAuth } from '@/context/AuthProvider'
import { createWorkflowFromManualTool, type ManualToolKind, createWorkflowFromTask } from '@/services/workflowActions'

const PENDING_MANUAL_TOOL_KIND_KEY = 'pending_manual_tool_kind'
const PENDING_TASK_REQUEST_KEY = 'pending_task_request'

function AuthContent() {
  const router = useRouter()
  const search = useSearchParams()
  const next = useMemo(() => search?.get('next') || '/', [search])

  const { loading, user, isAnonymous, signInWithPassword, signUpWithPassword, signInWithGoogle, convertAnonymousWithEmail, resetPassword } = useAuth()

  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [toasts, setToasts] = useState<{ id: number; type: 'success' | 'error' | 'info'; message: string }[]>([])
  const postAuthHandledRef = useRef(false)

  const addToast = useCallback((type: 'success' | 'error' | 'info', message: string) => {
    const id = Date.now() + Math.random()
    setToasts(t => [...t, { id, type, message }])
    setTimeout(() => {
      setToasts(t => t.filter(x => x.id !== id))
    }, 4000)
  }, [])

  const switchMode = useCallback(() => {
    setMode(m => (m === 'signin' ? 'signup' : 'signin'))
    setError(null)
  }, [])

  React.useEffect(() => {
    // We only want to handle post-auth logic if the user is completely signed in
    if (loading || postAuthHandledRef.current) return
    if (!user || isAnonymous) return

    // Special check: If we just got here from a sign-out, don't trigger the auto-redirect back to next
    if (typeof document !== 'undefined') {
      const justSignedOut = document.cookie.includes('just-signed-out=1')
      if (justSignedOut) {
        // Clear the flag so it doesn't persist, but still abort the auto-login flow
        document.cookie = 'just-signed-out=; Max-Age=0; path=/'
        return
      }
    }

    // Wait a brief moment to ensure we don't catch a stale session state right after signout
    let cancelled = false
    const timer = setTimeout(() => {
      postAuthHandledRef.current = true

      ;(async () => {
        let pendingToolKind: ManualToolKind | null = null
        let pendingTaskRequest: string | null = null
        try {
          const rawTool = window.localStorage.getItem(PENDING_MANUAL_TOOL_KIND_KEY)
          if (rawTool) {
            pendingToolKind = rawTool as ManualToolKind
            window.localStorage.removeItem(PENDING_MANUAL_TOOL_KIND_KEY)
          }
          
          const rawTask = window.localStorage.getItem(PENDING_TASK_REQUEST_KEY)
          if (rawTask) {
            pendingTaskRequest = rawTask
            window.localStorage.removeItem(PENDING_TASK_REQUEST_KEY)
          }
        } catch {}

        if (pendingTaskRequest) {
          try {
            const saved = await createWorkflowFromTask(pendingTaskRequest)
            if (!cancelled) {
              router.replace(`/workflows/${saved.id}`)
            }
            return
          } catch (e: any) {
            if (!cancelled) {
              const errorMsg = e?.message || 'Failed to generate the workflow from your request after sign-in'
              setError(errorMsg)
              addToast('error', errorMsg)
            }
            postAuthHandledRef.current = false
            if (!cancelled) {
              router.replace(next)
            }
            return
          }
        }

        if (pendingToolKind) {
          try {
            const saved = await createWorkflowFromManualTool(pendingToolKind)
            if (!cancelled) {
              router.replace(`/workflows/${saved.id}`)
            }
            return
          } catch (e: any) {
            if (!cancelled) {
              setError(e?.message || 'Failed to open the selected tool after sign-in')
            }
            postAuthHandledRef.current = false
            return
          }
        }

        if (!cancelled && next && next !== '/auth') {
          router.replace(next)
        } else if (!cancelled) {
          router.replace('/')
        }
      })()
    }, 100)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [user, loading, isAnonymous, next, router])

  async function handleEmailSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setError(null)

    if (mode === 'signup') {
      if (!email || !password || !confirm) { setError('All fields are required'); return }
      if (password.length < 8) { setError('Password must be at least 8 characters'); return }
      if (password !== confirm) { setError('Passwords do not match'); return }
      try {
        setBusy(true)
        // If currently anonymous, convert this session to a permanent user linked to the provided email & password.
        // This initiates Supabase's verification flow. User cannot sign in until email is verified.
        const origin = typeof window !== 'undefined' ? window.location.origin : ''
        const verifyUrl = `${origin}/auth/verify?email=${encodeURIComponent(email)}&next=${encodeURIComponent(next)}`
        const { error, needsVerification } = isAnonymous
          ? await convertAnonymousWithEmail(email, password, verifyUrl)
          : await signUpWithPassword(email, password, verifyUrl)
        if (error) { setError(error); addToast('error', error); return }
        if (needsVerification) {
          addToast('success', `Verification email sent to ${email}. Please verify to continue.`)
          router.replace(`/auth/verify?email=${encodeURIComponent(email)}&next=${encodeURIComponent(next)}`)
        } else {
          router.replace(next)
        }
      } finally {
        setBusy(false)
      }
    } else {
      try {
        setBusy(true)
        const { error } = await signInWithPassword(email, password)
        if (error) { setError(error); return }
        router.replace(next)
      } finally {
        setBusy(false)
      }
    }
  }

  async function handleGoogle() {
    try {
      setBusy(true)
      await signInWithGoogle(next)
    } catch (e: any) {
      setError(e?.message || 'Failed to start Google sign-in')
    } finally {
      setBusy(false)
    }
  }

  async function handleForgotPassword(e?: React.MouseEvent) {
    e?.preventDefault?.()
    if (busy) return
    if (!email) { setError('Enter your email to reset your password'); addToast('error', 'Enter your email to reset your password'); return }
    try {
      setBusy(true)
      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      const redirectTo = `${origin}/auth/set-password?next=${encodeURIComponent(next)}`
      const { error } = await resetPassword(email, redirectTo)
      if (error) { setError(error); addToast('error', error); return }
      addToast('success', `Password reset email sent to ${email}. Check your inbox.`)
    } finally {
      setBusy(false)
    }
  }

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
        <h1 className="text-2xl font-semibold mb-1" style={{ color: 'var(--editor-text-primary)' }}>
          {mode === 'signin' ? 'Sign in' : (isAnonymous ? 'Upgrade your guest account' : 'Create your account')}
        </h1>
        <p className="text-sm mb-6" style={{ color: 'var(--editor-text-muted)' }}>
          {isAnonymous && mode === 'signup' ? (
            <>Enter your email and password. We'll send a verification link. You cannot sign in until you verify your email.</>
          ) : (
            <>Access saved workflows and dashboards.</>
          )}
        </p>

        {error && (
          <div className="mb-4 p-3 rounded text-sm" style={{ background: 'color-mix(in srgb, var(--editor-error) 10%, transparent)', color: 'var(--editor-error)' }}>
            {error}
          </div>
        )}

        <form onSubmit={handleEmailSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1" style={{ color: 'var(--editor-text-secondary)' }}>Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2 rounded focus:outline-none focus:ring-2"
              style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)', color: 'var(--editor-text-primary)' }}
              placeholder="you@example.com"
              required
            />
          </div>
          <>
            <div>
              <label className="block text-sm font-medium mb-1" style={{ color: 'var(--editor-text-secondary)' }}>Password</label>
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
            {mode === 'signin' && (
              <div className="text-right -mt-1">
                <button type="button" onClick={handleForgotPassword} className="text-xs hover:underline" style={{ color: 'var(--editor-accent)' }}>Forgot password?</button>
              </div>
            )}
            {mode === 'signup' && (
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
            )}
          </>
          <button
            type="submit"
            disabled={busy}
            className="w-full py-2 rounded text-white font-medium editor-btn-primary"
            // style={{ background: 'var(--editor-accent)' }}
          >
            {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : (isAnonymous ? 'Upgrade account' : 'Create account')}
          </button>
        </form>

        <div className="my-4 flex items-center">
          <div className="flex-1 h-px" style={{ background: 'var(--editor-border)' }} />
          <span className="px-3 text-xs" style={{ color: 'var(--editor-text-muted)' }}>OR</span>
          <div className="flex-1 h-px" style={{ background: 'var(--editor-border)' }} />
        </div>

        <button
          onClick={handleGoogle}
          disabled={busy}
          className="w-full py-2 rounded"
          style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)', color: 'var(--editor-text-primary)' }}
        >
          Continue with Google
        </button>

        <p className="mt-4 text-sm text-center" style={{ color: 'var(--editor-text-muted)' }}>
          {mode === 'signin' ? (
            <>
              Don't have an account?{' '}
              <button onClick={switchMode} className="hover:underline" style={{ color: 'var(--editor-accent)' }}>Create one</button>
            </>
          ) : (
            <>
              Already have an account?{' '}
              <button onClick={switchMode} className="hover:underline" style={{ color: 'var(--editor-accent)' }}>Sign in</button>
            </>
          )}
        </p>

        <p className="mt-2 text-xs text-center" style={{ color: 'var(--editor-text-muted)' }}>
          By continuing you agree to our{' '}
          <Link href="/terms" className="underline">Terms</Link> and{' '}
          <Link href="/privacy" className="underline">Privacy Policy</Link>.
        </p>
      </div>
    </div>
  )
}

export default function AuthPage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center px-4" style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}>Loading...</div>}>
      <AuthContent />
    </Suspense>
  )
}
