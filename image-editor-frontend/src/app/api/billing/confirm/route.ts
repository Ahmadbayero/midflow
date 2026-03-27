import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'
const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || ''
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || ''
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ''
const ADMIN_API_SECRET = process.env.ADMIN_API_SECRET || ''

const CREDITS_PER_PACK = 250
const MAX_QUANTITY = 20

export async function GET(request: NextRequest) {
  if (!PAYSTACK_SECRET_KEY) {
    return NextResponse.json({ error: 'Paystack not configured' }, { status: 500 })
  }
  const reference = request.nextUrl.searchParams.get('reference') || request.nextUrl.searchParams.get('trxref') || ''
  if (!reference) {
    return NextResponse.json({ error: 'Missing reference' }, { status: 400 })
  }
  try {
    // Verify transaction with Paystack
    const resp = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${PAYSTACK_SECRET_KEY}` },
      signal: AbortSignal.timeout(12000),
    })
    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }
    if (!resp.ok || data?.status !== true) {
      return NextResponse.json({ error: data?.message || 'Failed to verify checkout' }, { status: resp.status || 500 })
    }
    const tx = data?.data || {}
    const paymentStatus = (tx?.status || '').toString().toLowerCase()
    if (paymentStatus !== 'success') {
      return NextResponse.json({ error: `Payment not complete (status=${paymentStatus})` }, { status: 400 })
    }
    const sub = tx?.metadata?.user_id || null
    if (!sub) {
      return NextResponse.json({ error: 'Missing user id in transaction metadata' }, { status: 400 })
    }

    // Determine quantity from metadata and compute credits to grant
    let quantity = 1
    const rawQuantity = (tx as any)?.metadata?.quantity
    const qNum = Number(rawQuantity)
    if (Number.isFinite(qNum) && qNum >= 1) {
      quantity = Math.min(MAX_QUANTITY, Math.floor(qNum))
    }
    const creditsToAdd = CREDITS_PER_PACK * quantity

    // Update the current user's plan in Supabase user_metadata to 'pro'.
    // Prefer explicit Authorization header, then Supabase cookie, so a stale
    // cookie does not override a fresher client token.
    const userToken =
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
      request.cookies.get('sb-access-token')?.value || ''
    if (!userToken) {
      return NextResponse.json({ error: 'Missing user session; please sign in again.' }, { status: 401 })
    }
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      return NextResponse.json({ error: 'Supabase not configured' }, { status: 500 })
    }

    // Update user's plan to 'pro' in Supabase (removes upload limits permanently)
    const updateRes = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/auth/v1/user`, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${userToken}`,
        'apikey': SUPABASE_ANON_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ data: { plan: 'pro', is_paying_customer: true } }),
      signal: AbortSignal.timeout(10000),
    })
    const updateText = await updateRes.text()
    if (!updateRes.ok) {
      return NextResponse.json({ error: `Failed to update plan: ${updateText}` }, { status: 500 })
    }

    // Add credits (incremental) via backend admin API - does NOT reset existing credits
    if (!ADMIN_API_SECRET) {
      // Continue without credits if not configured (dev env)
      return NextResponse.json({ ok: true, warning: 'ADMIN_API_SECRET not set; credits not granted.' })
    }

    const grant = await fetch(`${API_BASE}/v1/admin/add-credits`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-secret': ADMIN_API_SECRET,
      },
      body: JSON.stringify({ sub, credits: creditsToAdd }),
      signal: AbortSignal.timeout(10000),
    })
    const grantText = await grant.text()
    if (!grant.ok) {
      return NextResponse.json({ error: `Failed to add credits: ${grantText}` }, { status: 500 })
    }

    // Parse response to get new credit total
    let grantData: any = {}
    try {
      grantData = JSON.parse(grantText)
    } catch {}

    return NextResponse.json({ 
      ok: true, 
      credits_added: creditsToAdd,
      new_total: grantData.credits || null 
    })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Billing confirmation failed' }, { status: 400 })
  }
}
