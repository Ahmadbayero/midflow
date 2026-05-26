'use client'

import React from 'react'
import { Coins, Loader2 } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/context/AuthProvider'
import { supabase } from '@/lib/supabaseClient'

const CREDITS_PER_PACK = 250
const PRICE_PER_PACK_NGN = 15000
const PRICE_PER_PACK_USD = 10
const MAX_PACK_QUANTITY = 20

type UserInfo = {
  email?: string | null
  plan?: string | null
}

type CreditsInfo = {
  remaining: number
  uploads: number
  limit: number | null
}

export default function DashboardBuyCreditsPage() {
  const router = useRouter()
  const { user: authUser, isAnonymous } = useAuth()
  const [user, setUser] = React.useState<UserInfo | null>(null)
  const [credits, setCredits] = React.useState<CreditsInfo | null>(null)
  const [userLoading, setUserLoading] = React.useState<boolean>(true)
  const [buyLoading, setBuyLoading] = React.useState<boolean>(false)
  const [buyQuantity, setBuyQuantity] = React.useState<number>(1)
  const [buyError, setBuyError] = React.useState<string | null>(null)

  const authFetch = React.useCallback(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const doFetch = async () => {
      const headers = new Headers(init.headers || {})
      try {
        const { data } = await supabase.auth.getSession()
        const token = data?.session?.access_token
        if (token) headers.set('Authorization', `Bearer ${token}`)
      } catch {}
      return fetch(input, { ...init, headers })
    }

    let res = await doFetch()
    if (res.status === 401 || res.status === 403) {
      try {
        await supabase.auth.refreshSession()
      } catch {}
      res = await doFetch()
    }
    return res
  }, [])

  const fetchUser = React.useCallback(async () => {
    try {
      setUserLoading(true)
      const res = await authFetch('/api/auth/me', { cache: 'no-store' })
      if (!res.ok) {
        setUser(null)
        setCredits(null)
        return
      }
      const data = await res.json()
      setUser(data?.user ? { email: data.user.email, plan: data.user.plan } : null)
      setCredits(data?.credits ?? null)
    } catch {
      setUser(null)
      setCredits(null)
    } finally {
      setUserLoading(false)
    }
  }, [authFetch])

  React.useEffect(() => {
    void fetchUser()
  }, [fetchUser])

  React.useEffect(() => {
    const handler = () => {
      void fetchUser()
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('credits-updated', handler)
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('credits-updated', handler)
      }
    }
  }, [fetchUser])

  const handleBuyCredits = React.useCallback(async () => {
    try {
      if (isAnonymous) {
        const next = encodeURIComponent('/dashboard/buy-credits')
        router.push(`/auth?next=${next}`)
        return
      }

      let quantity = Math.floor(Number(buyQuantity) || 1)
      if (quantity < 1) quantity = 1
      if (quantity > MAX_PACK_QUANTITY) quantity = MAX_PACK_QUANTITY

      setBuyLoading(true)
      setBuyError(null)

      const resp = await authFetch('/api/billing/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quantity }),
      })
      const text = await resp.text()
      let data: any
      try { data = JSON.parse(text) } catch { data = { message: text } }
      if (!resp.ok) {
        throw new Error(data?.error || data?.message || `Checkout failed (${resp.status})`)
      }
      const url = data?.url
      if (url) {
        window.location.assign(url)
      } else {
        throw new Error('No checkout URL returned')
      }
    } catch (e: any) {
      setBuyError(e?.message || 'Failed to start checkout')
    } finally {
      setBuyLoading(false)
    }
  }, [authFetch, buyQuantity, isAnonymous, router])

  const quantity = Math.min(MAX_PACK_QUANTITY, Math.max(1, Math.floor(Number(buyQuantity) || 1)))
  const totalCredits = quantity * CREDITS_PER_PACK
  const totalNgn = quantity * PRICE_PER_PACK_NGN
  const totalUsd = quantity * PRICE_PER_PACK_USD

  return (
    <div className="py-2 sm:py-4">
      <div className="w-full max-w-6xl">
        <div className="mb-8 sm:mb-10">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight mb-1.5" style={{ color: 'var(--editor-text-primary)' }}>
            Buy credits
          </h1>
          <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>
            Top up your credit balance so you can keep running and creating workflows.
          </p>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-[0.9fr_1.1fr] gap-5">
          <section className="rounded-2xl p-5 sm:p-6" style={{ background: 'color-mix(in srgb, var(--editor-bg-secondary) 88%, transparent)', border: '1px solid var(--editor-border)', backdropFilter: 'blur(18px)' }}>
            <div className="flex items-center justify-between mb-4">
              <span className="text-xs uppercase tracking-[0.18em]" style={{ color: 'var(--editor-text-muted)' }}>Current balance</span>
              <Coins className="h-4 w-4" style={{ color: 'var(--editor-accent)' }} />
            </div>
            <div className="text-3xl font-semibold tracking-tight" style={{ color: 'var(--editor-text-primary)' }}>
              {userLoading ? '—' : `${credits?.remaining ?? 0}`}
            </div>
            <p className="mt-2 text-sm" style={{ color: 'var(--editor-text-muted)' }}>
              Credits available to your account right now.
            </p>
            <div className="mt-5 pt-5 space-y-2 text-sm" style={{ borderTop: '1px solid var(--editor-border)' }}>
              <div className="flex items-center justify-between gap-3">
                <span style={{ color: 'var(--editor-text-muted)' }}>Plan</span>
                <span style={{ color: 'var(--editor-text-primary)' }}>{user?.plan || 'free'}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span style={{ color: 'var(--editor-text-muted)' }}>Signed in as</span>
                <span className="truncate text-right" style={{ color: 'var(--editor-text-primary)' }}>{user?.email || authUser?.email || 'Not signed in'}</span>
              </div>
            </div>
          </section>

          <section className="rounded-2xl p-5 sm:p-6" style={{ background: 'color-mix(in srgb, var(--editor-bg-secondary) 88%, transparent)', border: '1px solid var(--editor-border)', backdropFilter: 'blur(18px)' }}>
            <div className="mb-5">
              <div className="text-sm font-medium" style={{ color: 'var(--editor-text-primary)' }}>
                Credit packs
              </div>
              <p className="mt-1 text-sm" style={{ color: 'var(--editor-text-muted)' }}>
                Each pack gives you {CREDITS_PER_PACK.toLocaleString()} credits for ₦{PRICE_PER_PACK_NGN.toLocaleString()} (≈ ${PRICE_PER_PACK_USD.toLocaleString()}).
              </p>
            </div>

            <div className="rounded-xl p-4 mb-4" style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}>
              <label className="text-sm block mb-2" style={{ color: 'var(--editor-text-primary)' }}>Quantity (packs)</label>
              <input
                type="number"
                min={1}
                max={MAX_PACK_QUANTITY}
                value={buyQuantity}
                onChange={(e) => setBuyQuantity(Number(e.target.value) || 1)}
                className="w-28 rounded-lg border px-3 py-2 text-sm bg-transparent"
                style={{ borderColor: 'var(--editor-border)', color: 'var(--editor-text-primary)' }}
              />
              <p className="mt-3 text-sm" style={{ color: 'var(--editor-text-muted)' }}>
                You will purchase <span style={{ color: 'var(--editor-text-primary)' }}>{totalCredits.toLocaleString()} credits</span> for <span style={{ color: 'var(--editor-text-primary)' }}>₦{totalNgn.toLocaleString()}</span> ≈ <span style={{ color: 'var(--editor-text-primary)' }}>${totalUsd.toLocaleString()}</span>.
              </p>
            </div>

            {buyError && (
              <p className="mb-4 text-sm" style={{ color: 'var(--editor-error)' }}>
                {buyError}
              </p>
            )}

            <button
              type="button"
              onClick={() => void handleBuyCredits()}
              disabled={buyLoading}
              className="inline-flex items-center justify-center rounded-xl px-4 py-2.5 text-sm font-medium transition-colors"
              style={{
                background: 'color-mix(in srgb, var(--editor-accent) 16%, var(--editor-bg-tertiary))',
                border: '1px solid color-mix(in srgb, var(--editor-accent) 24%, var(--editor-border))',
                color: 'var(--editor-text-primary)',
              }}
            >
              {buyLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Continue to payment
            </button>
          </section>
        </div>
      </div>
    </div>
  )
}
