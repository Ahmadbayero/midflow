import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'
const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || ''
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || ''
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ''
const ADMIN_API_SECRET = process.env.ADMIN_API_SECRET || ''

export async function GET(request: NextRequest) {
  if (!STRIPE_SECRET_KEY) {
    return NextResponse.json({ error: 'Stripe not configured' }, { status: 500 })
  }
  const sessionId = request.nextUrl.searchParams.get('session_id') || ''
  if (!sessionId) {
    return NextResponse.json({ error: 'Missing session_id' }, { status: 400 })
  }
  try {
    // Retrieve session from Stripe
    const resp = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
      headers: { 'Authorization': `Bearer ${STRIPE_SECRET_KEY}` },
      signal: AbortSignal.timeout(12000),
    })
    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }
    if (!resp.ok) {
      return NextResponse.json({ error: data?.error?.message || data?.message || 'Failed to verify checkout' }, { status: resp.status })
    }
    const status = (data?.payment_status || data?.status || '').toString().toLowerCase()
    if (!(status === 'paid' || status === 'complete')) {
      return NextResponse.json({ error: `Payment not complete (status=${status})` }, { status: 400 })
    }
    const sub = data?.client_reference_id || null
    if (!sub) {
      return NextResponse.json({ error: 'Missing client reference id' }, { status: 400 })
    }

    // Update the current user's plan in Supabase user_metadata to 'pro'
    // Use the user's session token from cookie to update their own user object
    const userToken = request.cookies.get('sb-access-token')?.value || ''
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
      body: JSON.stringify({ sub, credits: 250 }),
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
      credits_added: 250,
      new_total: grantData.credits || null 
    })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Billing confirmation failed' }, { status: 400 })
  }
}
