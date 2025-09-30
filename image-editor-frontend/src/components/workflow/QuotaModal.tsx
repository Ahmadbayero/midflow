'use client'

import React from 'react'

type Props = {
  visible: boolean
  title: string
  message: string
  showSignIn?: boolean
  showBuy?: boolean
  onClose: () => void
  onSignIn?: () => void
  onBuy?: () => void
}

export function QuotaModal({ visible, title, message, showSignIn, showBuy, onClose, onSignIn, onBuy }: Props) {
  if (!visible) return null
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-lg bg-white dark:bg-gray-800 shadow-lg p-6">
        <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">{title}</h3>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">{message}</p>
        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            className="px-3 py-2 rounded border border-gray-300 dark:border-gray-700 text-gray-800 dark:text-gray-200"
            onClick={onClose}
          >Close</button>
          {showSignIn && (
            <button
              className="px-3 py-2 rounded bg-indigo-600 hover:bg-indigo-700 text-white"
              onClick={onSignIn}
            >Sign in</button>
          )}
          {showBuy && (
            <button
              className="px-3 py-2 rounded bg-green-600 hover:bg-green-700 text-white"
              onClick={onBuy}
            >Buy credits</button>
          )}
        </div>
      </div>
    </div>
  )
}
