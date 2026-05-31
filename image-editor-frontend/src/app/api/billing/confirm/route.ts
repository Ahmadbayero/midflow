import { NextRequest, NextResponse } from 'next/server'
import { getBillingProvider, inferBillingProvider } from '@/lib/billing/provider'
import { finalizeConfirmedPurchase } from '@/lib/billing/server'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const providerName = inferBillingProvider(request.nextUrl.searchParams)
    const provider = getBillingProvider(providerName)
    const purchase = await provider.confirmCheckout({ searchParams: request.nextUrl.searchParams })
    const result = await finalizeConfirmedPurchase(request, purchase)
    return NextResponse.json(result)
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Billing confirmation failed' }, { status: err?.status || 400 })
  }
}
