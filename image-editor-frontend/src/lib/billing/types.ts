export type BillingProviderName = 'paystack' | 'dodo'

export type BillingUser = {
  sub: string
  email: string | null
}

export type AuthenticatedUser = {
  sub: string | null
  email: string | null
  isAnonymous: boolean
  token: string | null
  status?: number
  error?: string
}

export type CreateCheckoutInput = {
  user: BillingUser
  quantity: number
  successUrl: string
  cancelUrl: string
}

export type CheckoutSessionResult = {
  provider: BillingProviderName
  url: string
  externalId: string
}

export type ConfirmCheckoutInput = {
  searchParams: URLSearchParams
}

export type ConfirmedPurchase = {
  provider: BillingProviderName
  externalId: string
  userId: string
  quantity: number
  creditsToAdd: number
  rawStatus: string
}

export type FinalizedBillingResult = {
  ok: true
  provider: BillingProviderName
  external_id: string
  credits_added: number
  new_total: number | null
  already_processed: boolean
  warning?: string
}

export interface BillingProvider {
  name: BillingProviderName
  createCheckoutSession(input: CreateCheckoutInput): Promise<CheckoutSessionResult>
  confirmCheckout(input: ConfirmCheckoutInput): Promise<ConfirmedPurchase>
}
