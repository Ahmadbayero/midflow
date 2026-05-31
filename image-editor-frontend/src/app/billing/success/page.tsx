'use client'

import React, { useEffect, useState, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Loader2, CheckCircle, XCircle } from 'lucide-react'
import Header from '@/components/Header'
import { CREDITS_PER_PACK } from '@/lib/billing/constants'

function BillingSuccessContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>('loading')
  const [message, setMessage] = useState<string>('Processing your payment...')
  const [creditsInfo, setCreditsInfo] = useState<{ added: number; total: number | null }>({ added: CREDITS_PER_PACK, total: null })

  useEffect(() => {
    const provider = searchParams.get('provider') || (searchParams.get('payment_id') ? 'dodo' : 'paystack')
    const reference = searchParams.get('reference') || searchParams.get('trxref')
    const paymentId = searchParams.get('payment_id')
    const confirmTarget = paymentId
      ? `provider=${encodeURIComponent(provider)}&payment_id=${encodeURIComponent(paymentId)}`
      : reference
        ? `provider=${encodeURIComponent(provider)}&reference=${encodeURIComponent(reference)}`
        : ''
    
    if (!confirmTarget) {
      setStatus('error')
      setMessage('Invalid payment reference. Please try again.')
      return
    }

    // Call the confirm API to verify payment and grant credits
    const confirmPayment = async () => {
      try {
        const response = await fetch(`/api/billing/confirm?${confirmTarget}`, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
          },
        })

        const data = await response.json()

        if (response.ok && data.ok) {
          setStatus('success')
          setMessage('Payment successful! Your credits have been added.')
          
          // Update credits info from response
          if (data.credits_added || data.new_total) {
            setCreditsInfo({
              added: data.credits_added || CREDITS_PER_PACK,
              total: data.new_total || null
            })
          }
          
          // Redirect to dashboard after 2 seconds
          setTimeout(() => {
            router.push('/dashboard')
          }, 2000)
        } else {
          setStatus('error')
          setMessage(data.error || data.warning || 'Failed to process payment confirmation.')
          
          // Still redirect to dashboard after 4 seconds even on error
          setTimeout(() => {
            router.push('/dashboard')
          }, 4000)
        }
      } catch (error: any) {
        console.error('Payment confirmation error:', error)
        setStatus('error')
        setMessage('An unexpected error occurred. Please contact support if credits were not added.')
        
        // Redirect to dashboard after 4 seconds
        setTimeout(() => {
          router.push('/dashboard')
        }, 4000)
      }
    }

    confirmPayment()
  }, [searchParams, router])

  return (
    <div className="max-w-md w-full rounded-lg shadow-lg p-8 text-center" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
      {status === 'loading' && (
        <>
          <Loader2 className="w-16 h-16 mx-auto animate-spin mb-4" style={{ color: 'var(--editor-accent)' }} />
          <h1 className="text-2xl font-bold mb-2" style={{ color: 'var(--editor-text-primary)' }}>
            Processing Payment
          </h1>
          <p style={{ color: 'var(--editor-text-muted)' }}>
            {message}
          </p>
        </>
      )}

      {status === 'success' && (
        <>
          <CheckCircle className="w-16 h-16 mx-auto mb-4" style={{ color: 'var(--editor-success)' }} />
          <h1 className="text-2xl font-bold mb-2" style={{ color: 'var(--editor-text-primary)' }}>
            Payment Successful!
          </h1>
          <p className="mb-4" style={{ color: 'var(--editor-text-muted)' }}>
            {message}
          </p>
          <div className="rounded-md p-4 mb-4" style={{ background: 'color-mix(in srgb, var(--editor-success) 10%, transparent)', border: '1px solid var(--editor-success)' }}>
            <p className="text-sm font-medium" style={{ color: 'var(--editor-success)' }}>
              ✓ {creditsInfo.added} credits added to your account
            </p>
            {creditsInfo.total !== null && (
              <p className="text-sm mt-1" style={{ color: 'var(--editor-success)' }}>
                ✓ New total: {creditsInfo.total} credits
              </p>
            )}
            <p className="text-sm mt-1" style={{ color: 'var(--editor-success)' }}>
              ✓ Upload limits removed permanently
            </p>
          </div>
          <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>
            Redirecting to dashboard...
          </p>
        </>
      )}

      {status === 'error' && (
        <>
          <XCircle className="w-16 h-16 mx-auto mb-4" style={{ color: 'var(--editor-error)' }} />
          <h1 className="text-2xl font-bold mb-2" style={{ color: 'var(--editor-text-primary)' }}>
            Processing Issue
          </h1>
          <p className="mb-4" style={{ color: 'var(--editor-text-muted)' }}>
            {message}
          </p>
          <div className="rounded-md p-4 mb-4" style={{ background: 'color-mix(in srgb, var(--editor-warning) 10%, transparent)', border: '1px solid var(--editor-warning)' }}>
            <p className="text-sm" style={{ color: 'var(--editor-warning)' }}>
              If you were charged but credits were not added, please contact support with your session ID.
            </p>
          </div>
          <button
            onClick={() => router.push('/dashboard')}
            className="mt-4 px-6 py-2 text-white rounded-md transition-colors"
            style={{ background: 'var(--editor-accent)' }}
          >
            Go to Dashboard
          </button>
        </>
      )}
    </div>
  )
}

export default function BillingSuccessPage() {
  const router = useRouter()
  const handleReset = () => {
    router.push('/')
  }

  return (
    <div className="min-h-screen flex flex-col" style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}>
      <Header onReset={handleReset} />
      
      <main className="flex-1 flex items-center justify-center p-6">
        <Suspense fallback={<Loader2 className="w-16 h-16 mx-auto animate-spin mb-4" style={{ color: 'var(--editor-accent)' }} />}>
          <BillingSuccessContent />
        </Suspense>
      </main>
    </div>
  )
}
