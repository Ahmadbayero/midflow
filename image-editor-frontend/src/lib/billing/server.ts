import { NextRequest, NextResponse } from 'next/server'
import { CREDITS_PER_PACK } from '@/lib/billing/constants'
import type { AuthenticatedUser, BillingProviderName, ConfirmedPurchase, FinalizedBillingResult } from '@/lib/billing/types'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || ''
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ''
const ADMIN_API_SECRET = process.env.ADMIN_API_SECRET || ''

export function getAccessToken(req: NextRequest): string | null {
  return (
    req.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
    req.cookies.get('sb-access-token')?.value ||
    null
  )
}

export function getRequestOrigin(req: NextRequest): string {
  return req.headers.get('origin') || `${req.nextUrl.protocol}//${req.nextUrl.host}`
}

export async function getAuthenticatedUser(req: NextRequest): Promise<AuthenticatedUser> {
  try {
    const token = getAccessToken(req)
    if (!token) {
      return { sub: null, email: null, isAnonymous: false, token: null, status: 401, error: 'Missing user session; please sign in again.' }
    }
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      return { sub: null, email: null, isAnonymous: false, token, status: 500, error: 'Supabase not configured' }
    }
    const resp = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/auth/v1/user`, {
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: SUPABASE_ANON_KEY,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    })
    const data = await resp.json().catch(() => ({}))
    if (!resp.ok) {
      return {
        sub: null,
        email: null,
        isAnonymous: false,
        token,
        status: resp.status || 401,
        error: data?.msg || data?.message || data?.error_description || data?.error || 'Failed to verify user session',
      }
    }
    const sub = data?.id || data?.user?.id || null
    const email = data?.email || data?.user?.email || null
    const isAnonymous = Boolean(data?.is_anonymous || data?.user?.is_anonymous)
    return { sub, email, isAnonymous, token }
  } catch (error: any) {
    return {
      sub: null,
      email: null,
      isAnonymous: false,
      token: getAccessToken(req),
      status: 502,
      error: error?.message || 'Failed to verify user session',
    }
  }
}

export function parseQuantity(value: unknown, fallback = 1): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(1, Math.min(20, Math.floor(num)))
}

export function creditsForQuantity(quantity: number): number {
  return CREDITS_PER_PACK * quantity
}

export function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status })
}

async function updateAuthenticatedUserPlan(userToken: string) {
  const updateRes = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/auth/v1/user`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${userToken}`,
      apikey: SUPABASE_ANON_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ data: { plan: 'pro', is_paying_customer: true } }),
    signal: AbortSignal.timeout(10000),
  })
  const updateText = await updateRes.text()
  if (!updateRes.ok) {
    throw new Error(`Failed to update plan: ${updateText}`)
  }
}

async function grantCreditsIdempotently(purchase: ConfirmedPurchase) {
  if (!ADMIN_API_SECRET) {
    return { warning: 'ADMIN_API_SECRET not set; credits not granted.', newTotal: null, alreadyProcessed: false, creditsAdded: 0 }
  }

  const grant = await fetch(`${API_BASE}/v1/admin/add-credits-idempotent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-admin-secret': ADMIN_API_SECRET,
    },
    body: JSON.stringify({
      sub: purchase.userId,
      credits: purchase.creditsToAdd,
      source_key: `${purchase.provider}:${purchase.externalId}`,
    }),
    signal: AbortSignal.timeout(10000),
  })
  const grantText = await grant.text()
  if (!grant.ok) {
    throw new Error(`Failed to add credits: ${grantText}`)
  }
  let grantData: any = {}
  try {
    grantData = JSON.parse(grantText)
  } catch {}
  return {
    warning: undefined,
    newTotal: typeof grantData?.credits === 'number' ? grantData.credits : null,
    alreadyProcessed: grantData?.already_processed === true,
    creditsAdded: typeof grantData?.added === 'number' ? grantData.added : purchase.creditsToAdd,
  }
}

export async function finalizeConfirmedPurchase(req: NextRequest, purchase: ConfirmedPurchase): Promise<FinalizedBillingResult> {
  const authenticatedUser = await getAuthenticatedUser(req)
  if (!authenticatedUser.sub || !authenticatedUser.token) {
    throw Object.assign(new Error(authenticatedUser.error || 'Missing user session; please sign in again.'), { status: authenticatedUser.status || 401 })
  }
  if (authenticatedUser.isAnonymous) {
    throw Object.assign(new Error('Please sign up or sign in to purchase credits.'), { status: 403 })
  }
  if (authenticatedUser.sub !== purchase.userId) {
    throw Object.assign(new Error('Payment session does not belong to the current user.'), { status: 403 })
  }
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    throw Object.assign(new Error('Supabase not configured'), { status: 500 })
  }

  await updateAuthenticatedUserPlan(authenticatedUser.token)
  const grantResult = await grantCreditsIdempotently(purchase)

  return {
    ok: true,
    provider: purchase.provider,
    external_id: purchase.externalId,
    credits_added: grantResult.creditsAdded,
    new_total: grantResult.newTotal,
    already_processed: grantResult.alreadyProcessed,
    warning: grantResult.warning,
  }
}

export function getProviderQueryValue(value: string | null | undefined): BillingProviderName | null {
  const normalized = String(value || '').trim().toLowerCase()
  if (normalized === 'paystack' || normalized === 'dodo') {
    return normalized
  }
  return null
}
