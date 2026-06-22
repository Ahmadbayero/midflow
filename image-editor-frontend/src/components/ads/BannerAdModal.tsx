'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'

export default function BannerAdModal() {
  const pathname = usePathname()
  const [show, setShow] = useState(false)
  const [canClose, setCanClose] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const shouldShow = Boolean(pathname && pathname.startsWith('/tools/') && pathname !== '/tools')
    setShow(shouldShow)
    setCanClose(false)

    if (!shouldShow) return

    const timer = setTimeout(() => setCanClose(true), 3000)
    return () => clearTimeout(timer)
  }, [pathname])

  useEffect(() => {
    if (!show || !containerRef.current) return

    const container = containerRef.current
    container.innerHTML = ''

    const optsScript = document.createElement('script')
    optsScript.text = `
      atOptions = {
        'key' : 'c38bafd2db6cda6df14b5ed56ca97f01',
        'format' : 'iframe',
        'height' : 250,
        'width' : 300,
        'params' : {}
      };
    `
    container.appendChild(optsScript)

    const invokeScript = document.createElement('script')
    invokeScript.src = 'https://www.highperformanceformat.com/c38bafd2db6cda6df14b5ed56ca97f01/invoke.js'
    invokeScript.async = true
    container.appendChild(invokeScript)
  }, [show])

  if (!show) return null

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.7)' }}
      onClick={() => {
        if (canClose) setShow(false)
      }}
    >
      <div
        className="relative flex flex-col items-center gap-3 rounded-lg p-6"
        style={{ background: 'var(--editor-bg-elevated, #1a1a2e)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          ref={containerRef}
          className="flex items-center justify-center"
          style={{ minWidth: 300, minHeight: 250 }}
        />
        <button
          type="button"
          disabled={!canClose}
          onClick={() => setShow(false)}
          className="text-sm font-medium transition-opacity disabled:opacity-40 disabled:cursor-not-allowed"
          style={{
            color: 'var(--editor-text-primary, #e0e0e0)',
            background: 'var(--editor-bg-primary, #0f0f1e)',
            padding: '6px 16px',
            borderRadius: 6,
          }}
        >
          {canClose ? 'Close Ad' : 'Please wait...'}
        </button>
      </div>
    </div>
  )
}
