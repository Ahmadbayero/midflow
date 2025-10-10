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
    <div className="min-h-screen flex flex-col bg-white dark:bg-gray-900">
      <Header onReset={handleReset} />
      
      <main className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8 text-center">
          <XCircle className="w-16 h-16 mx-auto text-gray-400 mb-4" />
          
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
            Payment Cancelled
          </h1>
          
          <p className="text-gray-600 dark:text-gray-400 mb-6">
            Your payment was cancelled. No charges were made.
          </p>

          <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-700 rounded-md p-4 mb-6">
            <p className="text-blue-800 dark:text-blue-300 text-sm">
              You can purchase credits anytime from your dashboard to continue using premium features.
            </p>
          </div>

          <button
            onClick={() => router.push('/dashboard')}
            className="w-full px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-md transition-colors font-medium"
          >
            Return to Dashboard
          </button>

          <p className="text-sm text-gray-500 dark:text-gray-400 mt-4">
            Redirecting automatically in 5 seconds...
          </p>
        </div>
      </main>
    </div>
  )
}
