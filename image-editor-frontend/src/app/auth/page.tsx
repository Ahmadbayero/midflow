'use client'

import React, { useCallback, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { useAuth } from '@/context/AuthProvider'

export default function AuthPage() {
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
    // Do not redirect anonymous users away from the auth page
    if (user && !loading && !isAnonymous) {
      router.replace(next)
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
    <div className="min-h-screen flex items-center justify-center px-4">
      {/* Toasts */}
      <div className="fixed top-4 right-4 space-y-2 z-50">
        {toasts.map(t => (
          <div key={t.id} className={`px-4 py-3 rounded shadow text-sm ${t.type === 'success' ? 'bg-green-600 text-white' : t.type === 'error' ? 'bg-red-600 text-white' : 'bg-gray-800 text-white'}`}>
            {t.message}
          </div>
        ))}
      </div>

      <div className="w-full max-w-md bg-white dark:bg-gray-800 rounded-lg shadow p-6">
        <h1 className="text-2xl font-semibold mb-1">
          {mode === 'signin' ? 'Sign in' : (isAnonymous ? 'Upgrade your guest account' : 'Create your account')}
        </h1>
        <p className="text-sm text-gray-600 dark:text-gray-300 mb-6">
          {isAnonymous && mode === 'signup' ? (
            <>Enter your email and password. We'll send a verification link. You cannot sign in until you verify your email.</>
          ) : (
            <>Access saved workflows and dashboards.</>
          )}
        </p>

        {error && (
          <div className="mb-4 p-3 rounded bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300 text-sm">
            {error}
          </div>
        )}

        <form onSubmit={handleEmailSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2 rounded border bg-white dark:bg-gray-900 border-gray-300 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              placeholder="you@example.com"
              required
            />
          </div>
          <>
            <div>
              <label className="block text-sm font-medium mb-1">Password</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2 rounded border bg-white dark:bg-gray-900 border-gray-300 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                placeholder="••••••••"
                required
                minLength={8}
              />
            </div>
            {mode === 'signin' && (
              <div className="text-right -mt-1">
                <button type="button" onClick={handleForgotPassword} className="text-xs text-indigo-600 hover:underline">Forgot password?</button>
              </div>
            )}
            {mode === 'signup' && (
              <div>
                <label className="block text-sm font-medium mb-1">Confirm password</label>
                <input
                  type="password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  className="w-full px-3 py-2 rounded border bg-white dark:bg-gray-900 border-gray-300 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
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
            className="w-full py-2 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-medium"
          >
            {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : (isAnonymous ? 'Upgrade account' : 'Create account')}
          </button>
        </form>

        <div className="my-4 flex items-center">
          <div className="flex-1 h-px bg-gray-200 dark:bg-gray-700" />
          <span className="px-3 text-xs text-gray-500">OR</span>
          <div className="flex-1 h-px bg-gray-200 dark:bg-gray-700" />
        </div>

        <button
          onClick={handleGoogle}
          disabled={busy}
          className="w-full py-2 rounded bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 text-gray-800 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800"
        >
          Continue with Google
        </button>

        <p className="mt-4 text-sm text-center text-gray-600 dark:text-gray-300">
          {mode === 'signin' ? (
            <>
              Don’t have an account?{' '}
              <button onClick={switchMode} className="text-indigo-600 hover:underline">Create one</button>
            </>
          ) : (
            <>
              Already have an account?{' '}
              <button onClick={switchMode} className="text-indigo-600 hover:underline">Sign in</button>
            </>
          )}
        </p>

        <p className="mt-2 text-xs text-center text-gray-500">
          By continuing you agree to our{' '}
          <Link href="/terms" className="underline">Terms</Link> and{' '}
          <Link href="/privacy" className="underline">Privacy Policy</Link>.
        </p>
      </div>
    </div>
  )
}
