'use client'

import React, { useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Loader2, CheckCircle, XCircle } from 'lucide-react'
import Header from '@/components/Header'

export default function BillingSuccessPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>('loading')
  const [message, setMessage] = useState<string>('Processing your payment...')
  const [creditsInfo, setCreditsInfo] = useState<{ added: number; total: number | null }>({ added: 250, total: null })

  const handleReset = () => {
    router.push('/')
  }

  useEffect(() => {
    const sessionId = searchParams.get('session_id')
    
    if (!sessionId) {
      setStatus('error')
      setMessage('Invalid payment session. Please try again.')
      return
    }

    // Call the confirm API to verify payment and grant credits
    const confirmPayment = async () => {
      try {
        const response = await fetch(`/api/billing/confirm?session_id=${sessionId}`, {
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
              added: data.credits_added || 250,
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
    <div className="min-h-screen flex flex-col bg-white dark:bg-gray-900">
      <Header onReset={handleReset} />
      
      <main className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8 text-center">
          {status === 'loading' && (
            <>
              <Loader2 className="w-16 h-16 mx-auto text-blue-500 animate-spin mb-4" />
              <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
                Processing Payment
              </h1>
              <p className="text-gray-600 dark:text-gray-400">
                {message}
              </p>
            </>
          )}

          {status === 'success' && (
            <>
              <CheckCircle className="w-16 h-16 mx-auto text-green-500 mb-4" />
              <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
                Payment Successful!
              </h1>
              <p className="text-gray-600 dark:text-gray-400 mb-4">
                {message}
              </p>
              <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-700 rounded-md p-4 mb-4">
                <p className="text-green-800 dark:text-green-300 text-sm font-medium">
                  ✓ {creditsInfo.added} credits added to your account
                </p>
                {creditsInfo.total !== null && (
                  <p className="text-green-700 dark:text-green-400 text-sm mt-1">
                    ✓ New total: {creditsInfo.total} credits
                  </p>
                )}
                <p className="text-green-700 dark:text-green-400 text-sm mt-1">
                  ✓ Upload limits removed permanently
                </p>
              </div>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Redirecting to dashboard...
              </p>
            </>
          )}

          {status === 'error' && (
            <>
              <XCircle className="w-16 h-16 mx-auto text-red-500 mb-4" />
              <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
                Processing Issue
              </h1>
              <p className="text-gray-600 dark:text-gray-400 mb-4">
                {message}
              </p>
              <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-700 rounded-md p-4 mb-4">
                <p className="text-yellow-800 dark:text-yellow-300 text-sm">
                  If you were charged but credits were not added, please contact support with your session ID.
                </p>
              </div>
              <button
                onClick={() => router.push('/dashboard')}
                className="mt-4 px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-md transition-colors"
              >
                Go to Dashboard
              </button>
            </>
          )}
        </div>
      </main>
    </div>
  )
}
