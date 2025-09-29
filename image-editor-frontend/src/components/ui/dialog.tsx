"use client"

import * as React from "react"

export interface DialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  children: React.ReactNode
}

export function Dialog({ open, onOpenChange, children }: DialogProps) {
  React.useEffect(() => {
    if (!open) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onOpenChange(false)
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [open, onOpenChange])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      aria-modal="true"
      role="dialog"
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).dataset?.overlay === "true") {
          onOpenChange(false)
        }
      }}
    >
      <div data-overlay="true" className="absolute inset-0 bg-black/40" />
      <div className="relative z-10 w-full max-w-lg rounded-2xl bg-white dark:bg-gray-900 shadow-xl border border-gray-200 dark:border-gray-800 p-6">
        {children}
      </div>
    </div>
  )
}

export function DialogHeader({ children }: { children?: React.ReactNode }) {
  return <div className="mb-4">{children}</div>
}

export function DialogTitle({ children }: { children?: React.ReactNode }) {
  return <h3 className="text-lg font-semibold text-gray-900 dark:text-white">{children}</h3>
}

export function DialogDescription({ children }: { children?: React.ReactNode }) {
  return <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">{children}</p>
}

export function DialogContent({ children }: { children?: React.ReactNode }) {
  return <div className="mt-4 space-y-3">{children}</div>
}

export function DialogFooter({ children }: { children?: React.ReactNode }) {
  return <div className="mt-6 flex items-center justify-end gap-2">{children}</div>
}
