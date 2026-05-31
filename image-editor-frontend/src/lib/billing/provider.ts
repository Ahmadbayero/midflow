import { dodoProvider } from '@/lib/billing/providers/dodo'
import { paystackProvider } from '@/lib/billing/providers/paystack'
import type { BillingProvider, BillingProviderName } from '@/lib/billing/types'

function normalizeProviderName(value: string | null | undefined): BillingProviderName | null {
  const normalized = String(value || '').trim().toLowerCase()
  if (normalized === 'paystack' || normalized === 'dodo') {
    return normalized
  }
  return null
}

export function getActiveBillingProviderName(): BillingProviderName {
  return normalizeProviderName(process.env.PAYMENTS_PROVIDER) || 'paystack'
}

export function inferBillingProvider(searchParams: URLSearchParams): BillingProviderName {
  return normalizeProviderName(searchParams.get('provider')) || (searchParams.get('payment_id') ? 'dodo' : 'paystack')
}

export function getBillingProvider(providerName?: BillingProviderName | null): BillingProvider {
  const resolved = providerName || getActiveBillingProviderName()
  if (resolved === 'dodo') {
    return dodoProvider
  }
  return paystackProvider
}
