import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'
const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || ''
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || ''
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ''

const CREDITS_PER_PACK = 250
const PRICE_PER_PACK_KOBO = 1500000 // NGN 15,000 in kobo
const MAX_QUANTITY = 20

function getAccessToken(req: NextRequest): string | null {
  return (
    req.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
    req.cookies.get('sb-access-token')?.value ||
    null
  )
}

async function getAuthenticatedUser(req: NextRequest): Promise<{ sub: string | null, email: string | null, isAnonymous: boolean, status?: number, error?: string }> {
  try {
    const token = getAccessToken(req)
    if (!token) {
      return { sub: null, email: null, isAnonymous: false, status: 401, error: 'Missing user session; please sign in again.' }
    }
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      return { sub: null, email: null, isAnonymous: false, status: 500, error: 'Supabase not configured' }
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
        status: resp.status || 401,
        error: data?.msg || data?.message || data?.error_description || data?.error || 'Failed to verify user session',
      }
    }
    const sub = data?.id || data?.user?.id || null
    const email = data?.email || data?.user?.email || null
    const isAnonymous = Boolean(data?.is_anonymous || data?.user?.is_anonymous)
    return { sub, email, isAnonymous }
  } catch (error: any) {
    return {
      sub: null,
      email: null,
      isAnonymous: false,
      status: 502,
      error: error?.message || 'Failed to verify user session',
    }
  }
}

export async function POST(request: NextRequest) {
  if (!PAYSTACK_SECRET_KEY) {
    return NextResponse.json({ error: 'Paystack not configured' }, { status: 500 })
  }
  try {
    // Parse requested quantity of packs (defaults to 1, clamped to [1, MAX_QUANTITY])
    let quantity = 1
    try {
      const body = await request.json().catch(() => null)
      if (body && typeof (body as any).quantity !== 'undefined') {
        const q = Number((body as any).quantity)
        if (Number.isFinite(q)) {
          quantity = Math.max(1, Math.min(MAX_QUANTITY, Math.floor(q)))
        }
      }
    } catch {
      quantity = 1
    }

    const { sub, email, isAnonymous, status, error } = await getAuthenticatedUser(request)
    if (!sub) {
      return NextResponse.json({ error: error || 'Unauthorized' }, { status: status || 401 })
    }
    if (isAnonymous) {
      // Anonymous/guest users must create an account before purchasing credits
      return NextResponse.json({ error: 'Please sign up or sign in to purchase credits.' }, { status: 403 })
    }
    const origin = request.headers.get('origin') || `${request.nextUrl.protocol}//${request.nextUrl.host}`
    const successUrl = `${origin}/billing/success`

    // Initialize a Paystack transaction for 250 credits per pack / ~$10 equivalent (NGN 15,000 per pack)
    const totalAmount = PRICE_PER_PACK_KOBO * quantity
    const totalCredits = CREDITS_PER_PACK * quantity
    const initBody = {
      email: email || 'no-email@example.com',
      amount: totalAmount,
      currency: 'NGN',
      callback_url: successUrl,
      metadata: {
        user_id: sub,
        purpose: 'credits_250',
        quantity,
        credits_per_pack: CREDITS_PER_PACK,
        total_credits: totalCredits,
      },
    }

    const resp = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(initBody),
      signal: AbortSignal.timeout(15000),
    })

    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }
    if (!resp.ok || data?.status !== true || !data?.data?.authorization_url) {
      return NextResponse.json({ error: data?.message || 'Failed to create checkout' }, { status: resp.status || 500 })
    }
    return NextResponse.json({ url: data.data.authorization_url || null, reference: data.data.reference })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to create checkout' }, { status: 400 })
  }
}
