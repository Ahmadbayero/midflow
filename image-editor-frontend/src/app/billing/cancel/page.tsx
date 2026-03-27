'use client'

import React, { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { XCircle } from 'lucide-react'
import Header from '@/components/Header'

export default function BillingCancelPage() {
  const router = useRouter()

  const handleReset = () => {
    router.push('/')
  }

  useEffect(() => {
    // Auto-redirect to dashboard after 5 seconds
    const timer = setTimeout(() => {
      router.push('/dashboard')
    }, 5000)

    return () => clearTimeout(timer)
  }, [router])

  return (
    <div className="min-h-screen flex flex-col" style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}>
      <Header onReset={handleReset} />
      
      <main className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-lg shadow-lg p-8 text-center" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
          <XCircle className="w-16 h-16 mx-auto mb-4" style={{ color: 'var(--editor-text-muted)' }} />
          
          <h1 className="text-2xl font-bold mb-2" style={{ color: 'var(--editor-text-primary)' }}>
            Payment Cancelled
          </h1>
          
          <p className="mb-6" style={{ color: 'var(--editor-text-muted)' }}>
            Your payment was cancelled. No charges were made.
          </p>

          <div className="rounded-md p-4 mb-6" style={{ background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)', border: '1px solid var(--editor-accent)' }}>
            <p className="text-sm" style={{ color: 'var(--editor-accent)' }}>
              You can purchase credits anytime from your dashboard to continue using premium features.
            </p>
          </div>

          <button
            onClick={() => router.push('/dashboard')}
            className="w-full px-6 py-3 text-white rounded-md transition-colors font-medium"
            style={{ background: 'var(--editor-accent)' }}
          >
            Return to Dashboard
          </button>

          <p className="text-sm mt-4" style={{ color: 'var(--editor-text-muted)' }}>
            Redirecting automatically in 5 seconds...
          </p>
        </div>
      </main>
    </div>
  )
}
