'use client'

import React, { createContext, useContext, useEffect, useMemo, useState } from 'react'
import type { Session, User, AuthChangeEvent } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabaseClient'

export type AuthContextType = {
  user: User | null
  session: Session | null
  loading: boolean
  isAnonymous: boolean
  signInWithPassword: (email: string, password: string) => Promise<{ error?: string }>
  signUpWithPassword: (email: string, password: string, redirectTo?: string) => Promise<{ error?: string; needsVerification?: boolean }>
  signInWithGoogle: (nextPath?: string) => Promise<void>
  signOut: () => Promise<void>
  convertAnonymousWithEmail: (email: string, password?: string, redirectTo?: string) => Promise<{ error?: string; needsVerification?: boolean }>
  resetPassword: (email: string, redirectTo?: string) => Promise<{ error?: string }>
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

function setAccessTokenCookie(token: string | null, maxAgeSeconds?: number) {
  if (typeof document === 'undefined') return
  if (!token) {
    document.cookie = `sb-access-token=; Path=/; Max-Age=0; SameSite=Lax`
    return
  }
  const maxAge = maxAgeSeconds ?? 60 * 60 * 24 * 7
  document.cookie = `sb-access-token=${token}; Path=/; Max-Age=${maxAge}; SameSite=Lax`
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [offlineNotice, setOfflineNotice] = useState<string | null>(null)

  useEffect(() => {
    let mounted = true
    ;(async () => {
      try {
        const { data } = await supabase.auth.getSession()
        if (!mounted) return
        setSession(data.session)
        setUser(data.session?.user ?? null)
        setAccessTokenCookie(data.session?.access_token ?? null, data.session?.expires_in ?? undefined)
      } finally {
        if (mounted) setLoading(false)
      }
    })()

    const { data: sub } = supabase.auth.onAuthStateChange((_: AuthChangeEvent, session: Session | null) => {
      setSession(session)
      setUser(session?.user ?? null)
      setAccessTokenCookie(session?.access_token ?? null, session?.expires_in ?? undefined)
    })

    return () => {
      mounted = false
      sub.subscription.unsubscribe()
    }
  }, [])

  const isAnon = useMemo(() => {
    const u: any = user as any
    if (!u) return false
    if (u?.is_anonymous === true) return true
    const provider = (u?.app_metadata?.provider ?? '').toString().toLowerCase()
    if (provider.includes('anon')) return true
    const identities = Array.isArray(u?.identities) ? u.identities : []
    if (identities.length > 0) {
      const hasNonAnon = identities.some((i: any) => typeof i?.provider === 'string' && !i.provider.toLowerCase().includes('anon'))
      return !hasNonAnon
    }
    if (!u?.email) return true
    return false
  }, [user])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const handler = (event: PromiseRejectionEvent) => {
      try {
        const reason: any = event.reason
        if (!reason) return
        const msg = String(reason?.message || reason || '')
        const name = String((reason as any)?.name || '')
        const lower = msg.toLowerCase()
        const isNetworkMessage = lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('network error')
        const stack = String((reason as any)?.stack || '')
        const isSupabase = stack.includes('@supabase/auth-js') || stack.includes('GoTrueClient') || stack.includes('supabase-js') || name === 'AuthRetryableFetchError'
        const isRetryable = name === 'AuthRetryableFetchError' || msg.includes('AuthRetryableFetchError')
        if (!isSupabase) return
        if (!isNetworkMessage && !isRetryable) return
        event.preventDefault()
        try {
          const offline = typeof window !== 'undefined' && !!(window.navigator && window.navigator.onLine === false)
          if (offline) {
            setOfflineNotice('Offline. Some features may not work until your connection is restored.')
            setTimeout(() => {
              setOfflineNotice(null)
            }, 4000)
          }
          // eslint-disable-next-line no-console
          console.warn('Ignoring Supabase auth network error from background refresh')
        } catch {}
      } catch {}
    }
    window.addEventListener('unhandledrejection', handler)
    return () => {
      window.removeEventListener('unhandledrejection', handler)
    }
  }, [])

  const value = useMemo<AuthContextType>(() => ({
    user,
    session,
    loading,
    isAnonymous: isAnon,
    async signInWithPassword(email: string, password: string) {
      const { error } = await supabase.auth.signInWithPassword({ email, password })
      return { error: error?.message }
    },
    async signUpWithPassword(email: string, password: string, redirectTo?: string) {
      const options = redirectTo ? { emailRedirectTo: redirectTo } : undefined
      const { data, error } = await supabase.auth.signUp({ email, password, options } as any)
      // If email confirmations are enabled, user must verify
      return { error: error?.message, needsVerification: !!data?.user && !data.session }
    },
    async signInWithGoogle(nextPath?: string) {
      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      // sanitize next path to avoid external redirects
      const cleanNext = nextPath && nextPath.startsWith('/') ? nextPath : undefined
      const redirectTo = cleanNext ? `${origin}/auth?next=${encodeURIComponent(cleanNext)}` : `${origin}/auth`
      // If currently anonymous, link Google to this user to preserve the user id
      if (isAnon) {
        const anyAuth: any = (supabase as any).auth
        if (typeof anyAuth?.linkIdentity === 'function') {
          const { data, error } = await anyAuth.linkIdentity({ provider: 'google', options: { redirectTo } })
          if (error) {
            throw new Error(error.message || 'Failed to link Google account to guest session')
          }
          const url = (data && (data.url || (data as any).provider?.url)) || null
          if (url && typeof window !== 'undefined') {
            window.location.assign(url)
            return
          }
          // If no URL is returned, treat as an error to avoid creating a separate account
          throw new Error('Failed to start Google linking for guest session')
        } else {
          // Fallback to normal OAuth if linkIdentity is not available
          const res = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo } })
          const url = (res && (res.data?.url || (res.data as any))) || null
          if (url && typeof window !== 'undefined') window.location.assign(url as any)
        }
      } else {
        const res = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo } })
        const url = (res && (res.data?.url || (res.data as any))) || null
        if (url && typeof window !== 'undefined') window.location.assign(url as any)
      }
    },
    async signOut() {
      // Set a short-lived cookie so the auth page knows we just signed out and shouldn't auto-redirect us back in
      if (typeof document !== 'undefined') {
        document.cookie = 'just-signed-out=1; path=/; max-age=5'
      }
      await supabase.auth.signOut()
      setAccessTokenCookie(null)
      // Instead of forcing a hard window.location.assign which bypasses Next.js router
      // and potentially causes weird race conditions, we just let the state update handle it.
      // Callers should use Next.js router.push('/auth') themselves.
    },
    async convertAnonymousWithEmail(email: string, password?: string, redirectTo?: string) {
      // Converts the current anonymous session into a permanent user by linking an email identity.
      // Per Supabase docs, this initiates an email verification flow. After verification,
      // you may call supabase.auth.updateUser({ password }) to set a password.
      if (!isAnon) return { error: undefined, needsVerification: false }
      const opts: any = redirectTo ? { emailRedirectTo: redirectTo } : undefined
      const attrs: any = password ? { email, password } : { email }
      const { data, error } = await (supabase as any).auth.updateUser(attrs, opts)
      if (error) return { error: error.message }
      return { error: undefined, needsVerification: !!data?.user }
    },
    async resetPassword(email: string, redirectTo?: string) {
      const { error } = await supabase.auth.resetPasswordForEmail(email, redirectTo ? { redirectTo } : undefined as any)
      return { error: error?.message }
    },
  }), [user, session, loading, isAnon])

  // Note: we intentionally do NOT auto sign-in anonymously on mount.
  // Anonymous sign-in is performed lazily when the user takes an action (e.g., creating a workflow).

  return (
    <AuthContext.Provider value={value}>
      {children}
      {offlineNotice && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50">
          <div
            className="px-4 py-2 rounded shadow text-sm"
            style={{
              background: 'var(--editor-bg-tertiary)',
              border: '1px solid var(--editor-border)',
              color: 'var(--editor-text-primary)',
            }}
          >
            {offlineNotice}
          </div>
        </div>
      )}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
