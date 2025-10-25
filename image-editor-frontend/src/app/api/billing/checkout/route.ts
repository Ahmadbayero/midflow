import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'
const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || ''

async function getUserSubAndEmail(req: NextRequest): Promise<{ sub: string | null, email: string | null }> {
  try {
    const url = new URL('/api/auth/me', req.nextUrl.origin)
    const resp = await fetch(url.toString(), {
      headers: { cookie: req.headers.get('cookie') || '' },
      cache: 'no-store',
      // short timeout
      signal: AbortSignal.timeout(10000),
    })
    const data = await resp.json().catch(() => ({}))
    const sub = data?.claims?.sub || null
    const email = data?.user?.email || null
    return { sub, email }
  } catch {
    return { sub: null, email: null }
  }
}

export async function POST(request: NextRequest) {
  if (!STRIPE_SECRET_KEY) {
    return NextResponse.json({ error: 'Stripe not configured' }, { status: 500 })
  }
  try {
    const { sub, email } = await getUserSubAndEmail(request)
    if (!sub) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const origin = request.headers.get('origin') || `${request.nextUrl.protocol}//${request.nextUrl.host}`
    const successUrl = `${origin}/billing/success?session_id={CHECKOUT_SESSION_ID}`
    const cancelUrl = `${origin}/dashboard`

    // Create a one-time Checkout Session for 500 credits / $10
    const body = new URLSearchParams()
    body.set('mode', 'payment')
    body.set('success_url', successUrl)
    body.set('cancel_url', cancelUrl)
    body.set('client_reference_id', sub)
    if (email) body.set('customer_email', email)
    body.set('payment_intent_data[metadata][user_id]', sub)
    body.set('metadata[user_id]', sub)
    body.set('metadata[purpose]', 'credits_250')
    // Dynamic price data (no pre-created price id required)
    body.set('line_items[0][price_data][currency]', 'usd')
    body.set('line_items[0][price_data][unit_amount]', String(1000))
    body.set('line_items[0][price_data][product_data][name]', 'Pro plan – 250 credits')
    body.set('line_items[0][quantity]', '1')

    const resp = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${STRIPE_SECRET_KEY}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
      signal: AbortSignal.timeout(15000),
    })

    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }
    if (!resp.ok) {
      return NextResponse.json({ error: data?.error?.message || data?.message || 'Failed to create checkout' }, { status: resp.status })
    }
    return NextResponse.json({ url: data.url || null, id: data.id })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to create checkout' }, { status: 400 })
  }
}
