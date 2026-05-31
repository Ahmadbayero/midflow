import { CREDITS_PER_PACK, MAX_PACK_QUANTITY } from '@/lib/billing/constants'
import type { BillingProvider, ConfirmCheckoutInput, ConfirmedPurchase, CreateCheckoutInput, CheckoutSessionResult } from '@/lib/billing/types'

const DODO_PAYMENTS_API_KEY = process.env.DODO_PAYMENTS_API_KEY || ''
const DODO_PAYMENTS_ENVIRONMENT = (process.env.DODO_PAYMENTS_ENVIRONMENT || 'live_mode').trim().toLowerCase()
const DODO_CREDITS_PRODUCT_ID = process.env.DODO_CREDITS_PRODUCT_ID || ''
const DODO_BILLING_CURRENCY = process.env.DODO_BILLING_CURRENCY || ''

function getDodoBaseUrl() {
  return DODO_PAYMENTS_ENVIRONMENT === 'test_mode'
    ? 'https://test.dodopayments.com'
    : 'https://live.dodopayments.com'
}

async function readJsonResponse(resp: Response) {
  const text = await resp.text()
  try {
    return JSON.parse(text)
  } catch {
    return { message: text }
  }
}

export const dodoProvider: BillingProvider = {
  name: 'dodo',
  async createCheckoutSession(input: CreateCheckoutInput): Promise<CheckoutSessionResult> {
    if (!DODO_PAYMENTS_API_KEY) {
      throw Object.assign(new Error('Dodo Payments not configured'), { status: 500 })
    }
    if (!DODO_CREDITS_PRODUCT_ID) {
      throw Object.assign(new Error('Dodo credits product not configured'), { status: 500 })
    }

    const quantity = Math.max(1, Math.min(MAX_PACK_QUANTITY, Math.floor(input.quantity)))
    const body: Record<string, any> = {
      product_cart: [
        {
          product_id: DODO_CREDITS_PRODUCT_ID,
          quantity,
        },
      ],
      customer: {
        email: input.user.email || 'no-email@example.com',
      },
      return_url: input.successUrl,
      cancel_url: input.cancelUrl,
      allowed_payment_method_types: ['credit', 'debit', 'apple_pay', 'google_pay'],
      feature_flags: {
        redirect_immediately: true,
      },
      metadata: {
        user_id: input.user.sub,
        purpose: 'credits_250',
        quantity: String(quantity),
        credits_per_pack: String(CREDITS_PER_PACK),
        total_credits: String(CREDITS_PER_PACK * quantity),
      },
    }

    if (DODO_BILLING_CURRENCY) {
      body.billing_currency = DODO_BILLING_CURRENCY
    }

    const resp = await fetch(`${getDodoBaseUrl()}/checkouts`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${DODO_PAYMENTS_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    })
    const data = await readJsonResponse(resp)
    if (!resp.ok || !data?.checkout_url || !data?.session_id) {
      throw Object.assign(new Error(data?.message || data?.error || 'Failed to create checkout'), { status: resp.status || 500 })
    }

    return {
      provider: 'dodo',
      url: data.checkout_url,
      externalId: data.session_id,
    }
  },
  async confirmCheckout(input: ConfirmCheckoutInput): Promise<ConfirmedPurchase> {
    if (!DODO_PAYMENTS_API_KEY) {
      throw Object.assign(new Error('Dodo Payments not configured'), { status: 500 })
    }

    const paymentId = input.searchParams.get('payment_id') || ''
    if (!paymentId) {
      throw Object.assign(new Error('Missing payment_id'), { status: 400 })
    }

    const resp = await fetch(`${getDodoBaseUrl()}/payments/${encodeURIComponent(paymentId)}`, {
      headers: {
        Authorization: `Bearer ${DODO_PAYMENTS_API_KEY}`,
      },
      signal: AbortSignal.timeout(12000),
    })
    const data = await readJsonResponse(resp)
    if (!resp.ok || !data?.payment_id) {
      throw Object.assign(new Error(data?.message || data?.error || 'Failed to verify checkout'), { status: resp.status || 500 })
    }

    const paymentStatus = String(data?.status || '').toLowerCase()
    if (paymentStatus !== 'succeeded') {
      throw Object.assign(new Error(`Payment not complete (status=${paymentStatus})`), { status: 400 })
    }

    const metadata = data?.metadata && typeof data.metadata === 'object' ? data.metadata : {}
    const userId = typeof metadata?.user_id === 'string' ? metadata.user_id : ''
    if (!userId) {
      throw Object.assign(new Error('Missing user id in payment metadata'), { status: 400 })
    }

    const qNum = Number(metadata?.quantity)
    const quantity = Number.isFinite(qNum) && qNum >= 1 ? Math.min(MAX_PACK_QUANTITY, Math.floor(qNum)) : 1

    return {
      provider: 'dodo',
      externalId: paymentId,
      userId,
      quantity,
      creditsToAdd: CREDITS_PER_PACK * quantity,
      rawStatus: paymentStatus,
    }
  },
}
