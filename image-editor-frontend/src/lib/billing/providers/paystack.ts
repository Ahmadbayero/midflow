import { CREDITS_PER_PACK, MAX_PACK_QUANTITY, PRICE_PER_PACK_KOBO } from '@/lib/billing/constants'
import type { BillingProvider, ConfirmCheckoutInput, ConfirmedPurchase, CreateCheckoutInput, CheckoutSessionResult } from '@/lib/billing/types'

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || ''

async function readJsonResponse(resp: Response) {
  const text = await resp.text()
  try {
    return JSON.parse(text)
  } catch {
    return { message: text }
  }
}

export const paystackProvider: BillingProvider = {
  name: 'paystack',
  async createCheckoutSession(input: CreateCheckoutInput): Promise<CheckoutSessionResult> {
    if (!PAYSTACK_SECRET_KEY) {
      throw Object.assign(new Error('Paystack not configured'), { status: 500 })
    }

    const totalAmount = PRICE_PER_PACK_KOBO * input.quantity
    const totalCredits = CREDITS_PER_PACK * input.quantity
    const initBody = {
      email: input.user.email || 'no-email@example.com',
      amount: totalAmount,
      currency: 'NGN',
      callback_url: input.successUrl,
      metadata: {
        user_id: input.user.sub,
        purpose: 'credits_250',
        quantity: Math.max(1, Math.min(MAX_PACK_QUANTITY, Math.floor(input.quantity))),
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

    const data = await readJsonResponse(resp)
    if (!resp.ok || data?.status !== true || !data?.data?.authorization_url) {
      throw Object.assign(new Error(data?.message || 'Failed to create checkout'), { status: resp.status || 500 })
    }

    return {
      provider: 'paystack',
      url: data.data.authorization_url,
      externalId: data.data.reference,
    }
  },
  async confirmCheckout(input: ConfirmCheckoutInput): Promise<ConfirmedPurchase> {
    if (!PAYSTACK_SECRET_KEY) {
      throw Object.assign(new Error('Paystack not configured'), { status: 500 })
    }

    const reference = input.searchParams.get('reference') || input.searchParams.get('trxref') || ''
    if (!reference) {
      throw Object.assign(new Error('Missing reference'), { status: 400 })
    }

    const resp = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${PAYSTACK_SECRET_KEY}` },
      signal: AbortSignal.timeout(12000),
    })
    const data = await readJsonResponse(resp)
    if (!resp.ok || data?.status !== true) {
      throw Object.assign(new Error(data?.message || 'Failed to verify checkout'), { status: resp.status || 500 })
    }

    const tx = data?.data || {}
    const paymentStatus = String(tx?.status || '').toLowerCase()
    if (paymentStatus !== 'success') {
      throw Object.assign(new Error(`Payment not complete (status=${paymentStatus})`), { status: 400 })
    }

    const userId = tx?.metadata?.user_id || null
    if (!userId) {
      throw Object.assign(new Error('Missing user id in transaction metadata'), { status: 400 })
    }

    const rawQuantity = tx?.metadata?.quantity
    const qNum = Number(rawQuantity)
    const quantity = Number.isFinite(qNum) && qNum >= 1 ? Math.min(MAX_PACK_QUANTITY, Math.floor(qNum)) : 1

    return {
      provider: 'paystack',
      externalId: reference,
      userId,
      quantity,
      creditsToAdd: CREDITS_PER_PACK * quantity,
      rawStatus: paymentStatus,
    }
  },
}
