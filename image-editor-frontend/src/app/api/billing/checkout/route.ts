import { NextRequest, NextResponse } from 'next/server'
import { getBillingProvider } from '@/lib/billing/provider'
import { getAuthenticatedUser, getRequestOrigin, parseQuantity } from '@/lib/billing/server'

export const dynamic = 'force-dynamic'

const MAX_QUANTITY = 20

export async function POST(request: NextRequest) {
  const provider = getBillingProvider()
  try {
    // Parse requested quantity of packs (defaults to 1, clamped to [1, MAX_QUANTITY])
    let quantity = 1
    try {
      const body = await request.json().catch(() => null)
      if (body && typeof (body as any).quantity !== 'undefined') {
        quantity = Math.max(1, Math.min(MAX_QUANTITY, parseQuantity((body as any).quantity)))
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
    const origin = getRequestOrigin(request)
    const successUrl = `${origin}/billing/success?provider=${provider.name}`
    const cancelUrl = `${origin}/billing/cancel?provider=${provider.name}`

    // Initialize a Paystack transaction for 250 credits per pack / ~$10 equivalent (NGN 15,000 per pack)
    const session = await provider.createCheckoutSession({
      user: { sub, email },
      quantity,
      successUrl,
      cancelUrl,
    })

    return NextResponse.json({ url: session.url, reference: session.externalId, provider: session.provider })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to create checkout' }, { status: err?.status || 400 })
  }
}
