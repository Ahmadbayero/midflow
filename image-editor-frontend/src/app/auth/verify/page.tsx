'use client'

import React, { useMemo } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'

export default function VerifyPage() {
  const search = useSearchParams()
  const router = useRouter()
  const email = useMemo(() => search?.get('email') || '', [search])
  const next = useMemo(() => search?.get('next') || '/', [search])

  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div className="w-full max-w-md bg-white dark:bg-gray-800 rounded-lg shadow p-6 text-center">
        <h1 className="text-2xl font-semibold mb-2">Verify your email</h1>
        <p className="text-sm text-gray-600 dark:text-gray-300 mb-4">
          We've sent a verification link to {email || 'your email address'}. After verifying, you'll be signed in and can continue.
        </p>
        <button
          onClick={() => router.replace(next)}
          className="w-full py-2 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-medium"
        >
          Continue
        </button>
      </div>
    </div>
  )
}
