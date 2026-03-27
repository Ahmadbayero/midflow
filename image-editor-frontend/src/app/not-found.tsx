'use client'

import React from 'react'
import Link from 'next/link'
import { Home, ArrowLeft } from 'lucide-react'

export default function NotFoundPage() {
  return (
    <div 
      className="min-h-screen flex items-center justify-center px-4"
      style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}
    >
      <div className="text-center max-w-md">
        {/* 404 Number */}
        <div 
          className="text-7xl font-bold mb-4"
          style={{ color: 'var(--editor-text-muted)' }}
        >
          404
        </div>
        
        <h1 
          className="text-xl font-medium mb-2"
          style={{ color: 'var(--editor-text-primary)' }}
        >
          Page not found
        </h1>
        
        <p 
          className="mb-8"
          style={{ color: 'var(--editor-text-muted)' }}
        >
          The page you're looking for doesn't exist or has been moved.
        </p>
        
        <div className="flex items-center justify-center gap-3">
          <Link
            href="/"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors"
            style={{ background: 'var(--editor-text-primary)', color: 'var(--editor-bg-primary)' }}
          >
            <Home className="w-4 h-4" />
            Go home
          </Link>
          
          <button
            onClick={() => window.history.back()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors"
            style={{ 
              background: 'var(--editor-bg-tertiary)', 
              border: '1px solid var(--editor-border)',
              color: 'var(--editor-text-secondary)'
            }}
          >
            <ArrowLeft className="w-4 h-4" />
            Go back
          </button>
        </div>
      </div>
    </div>
  )
}
