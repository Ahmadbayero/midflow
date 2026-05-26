'use client'

import React from 'react'
import Image from 'next/image'
import { Loader2, CheckCircle2, ImageIcon, VideoIcon } from 'lucide-react'
import { GlowingEffect } from '@/components/ui/glowing-effect'
import { MAX_MARKETPLACE_PREVIEWS, type WorkflowPreviewCandidate } from '@/lib/workflowPreview'

type PublishWorkflowDialogProps = {
  open: boolean
  candidates: WorkflowPreviewCandidate[]
  selectedIds: string[]
  isPublishing: boolean
  onToggleSelect: (id: string) => void
  onClose: () => void
  onConfirm: () => void
}

export default function PublishWorkflowDialog({
  open,
  candidates,
  selectedIds,
  isPublishing,
  onToggleSelect,
  onClose,
  onConfirm,
}: PublishWorkflowDialogProps) {
  const selectedItems = React.useMemo(
    () => selectedIds.map((id) => candidates.find((candidate) => candidate.id === id) || null).filter(Boolean) as WorkflowPreviewCandidate[],
    [candidates, selectedIds],
  )
  const selected = selectedItems[0] || null
  const selectedOrder = React.useMemo(() => {
    const out = new Map<string, number>()
    selectedIds.forEach((id, index) => {
      out.set(id, index + 1)
    })
    return out
  }, [selectedIds])

  React.useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isPublishing) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isPublishing, onClose, open])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/70 px-4 py-6 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isPublishing) onClose()
      }}
    >
      <div
        className="relative w-full max-w-5xl overflow-hidden rounded-3xl"
        style={{
          background: 'color-mix(in srgb, var(--editor-bg-secondary) 90%, transparent)',
          border: '1px solid var(--editor-border)',
          boxShadow: '0 30px 100px rgba(0,0,0,0.35)',
          backdropFilter: 'blur(24px)',
        }}
      >
        <GlowingEffect
          spread={36}
          proximity={90}
          inactiveZone={0.16}
          borderWidth={2}
          movementDuration={0.22}
        />
        <div className="relative z-10 grid gap-6 p-5 sm:p-6 lg:grid-cols-[1.1fr_0.9fr]">
          <div>
            <div className="mb-4">
              <div className="inline-flex items-center rounded-full px-3 py-1 text-[11px] uppercase tracking-[0.18em]"
                style={{
                  background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)',
                  border: '1px solid color-mix(in srgb, var(--editor-accent) 24%, var(--editor-border))',
                  color: 'var(--editor-text-muted)',
                }}
              >
                Choose discover preview
              </div>
              <h2 className="mt-3 text-xl font-semibold sm:text-2xl" style={{ color: 'var(--editor-text-primary)' }}>
                Pick up to {MAX_MARKETPLACE_PREVIEWS} previews for Discover
              </h2>
              <p className="mt-2 text-sm leading-relaxed" style={{ color: 'var(--editor-text-muted)' }}>
                Select up to {MAX_MARKETPLACE_PREVIEWS} images or videos. The first selected item becomes the main Discover cover and the rest appear in order as extra previews.
              </p>
            </div>

            {selected ? (
              <div
                className="overflow-hidden rounded-2xl"
                style={{ border: '1px solid var(--editor-border)', background: 'var(--editor-bg-tertiary)' }}
              >
                {selected.kind === 'video' ? (
                  <video
                    src={selected.src}
                    className="aspect-video w-full object-cover"
                    autoPlay
                    muted
                    loop
                    playsInline
                    controls
                  />
                ) : (
                  <Image
                    src={selected.src}
                    alt={selected.label}
                    width={1600}
                    height={900}
                    unoptimized
                    className="aspect-video w-full object-cover"
                  />
                )}
                <div className="flex items-center justify-between gap-3 px-4 py-3">
                  <div>
                    <div className="text-sm font-medium" style={{ color: 'var(--editor-text-primary)' }}>
                      {selected.label}
                    </div>
                    <div className="mt-1 text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                      {selected.kind === 'video' ? 'Primary video cover' : 'Primary image cover'}
                    </div>
                  </div>
                  <div className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] uppercase tracking-[0.16em]"
                    style={{
                      background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)',
                      border: '1px solid color-mix(in srgb, var(--editor-accent) 24%, var(--editor-border))',
                      color: 'var(--editor-text-primary)',
                    }}
                  >
                    {selected.kind === 'video' ? <VideoIcon className="h-3.5 w-3.5" /> : <ImageIcon className="h-3.5 w-3.5" />}
                    {selected.kind}
                  </div>
                </div>
                {selectedItems.length > 1 ? (
                  <div className="grid grid-cols-4 gap-2 border-t px-4 py-3" style={{ borderColor: 'var(--editor-border)' }}>
                    {selectedItems.slice(1).map((item, index) => (
                      <div
                        key={item.id}
                        className="overflow-hidden rounded-xl"
                        style={{ border: '1px solid var(--editor-border)', background: 'var(--editor-bg-secondary)' }}
                      >
                        {item.kind === 'video' ? (
                          <video src={item.src} className="aspect-video w-full object-cover" autoPlay muted loop playsInline />
                        ) : (
                          <Image src={item.src} alt={item.label} width={320} height={180} unoptimized className="aspect-video w-full object-cover" />
                        )}
                        <div className="px-2 py-1.5 text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>
                          Preview {index + 2}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              <div
                className="rounded-2xl px-4 py-10 text-center text-sm"
                style={{ border: '1px solid var(--editor-border)', background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-muted)' }}
              >
                No preview candidates found yet.
              </div>
            )}
          </div>

          <div className="flex min-h-0 flex-col">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div className="text-sm font-medium" style={{ color: 'var(--editor-text-primary)' }}>
                Available outputs
              </div>
              <div className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                {selectedItems.length}/{MAX_MARKETPLACE_PREVIEWS} selected
              </div>
            </div>
            <div className="grid max-h-[56vh] gap-3 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-1">
              {candidates.map((candidate) => {
                const selectionIndex = selectedOrder.get(candidate.id) || 0
                const isSelected = selectionIndex > 0
                const canSelect = isSelected || selectedItems.length < MAX_MARKETPLACE_PREVIEWS
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    onClick={() => onToggleSelect(candidate.id)}
                    disabled={!canSelect || isPublishing}
                    className="overflow-hidden rounded-2xl text-left transition-transform duration-200 hover:scale-[1.01]"
                    style={{
                      background: isSelected
                        ? 'color-mix(in srgb, var(--editor-accent) 8%, var(--editor-bg-tertiary))'
                        : 'var(--editor-bg-tertiary)',
                      border: `1px solid ${isSelected ? 'color-mix(in srgb, var(--editor-accent) 30%, var(--editor-border))' : 'var(--editor-border)'}`,
                      opacity: !canSelect ? 0.55 : 1,
                    }}
                  >
                    <div className="relative">
                      {candidate.kind === 'video' ? (
                        <video src={candidate.src} className="aspect-video w-full object-cover" autoPlay muted loop playsInline />
                      ) : (
                        <Image src={candidate.src} alt={candidate.label} width={640} height={360} unoptimized className="aspect-video w-full object-cover" />
                      )}
                      {isSelected && (
                        <div className="absolute right-3 top-3 flex h-7 min-w-7 items-center justify-center rounded-full bg-black/60 px-2 text-xs font-semibold text-white backdrop-blur-sm">
                          {selectionIndex === 1 ? <CheckCircle2 className="h-4 w-4" /> : selectionIndex}
                        </div>
                      )}
                    </div>
                    <div className="px-3 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium" style={{ color: 'var(--editor-text-primary)' }}>
                            {candidate.label}
                          </div>
                          <div className="mt-1 text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                            {isSelected
                              ? selectionIndex === 1
                                ? 'Primary Discover cover'
                                : `Extra preview ${selectionIndex}`
                              : candidate.stepTitle || (candidate.kind === 'video' ? 'Video output' : 'Image output')}
                          </div>
                        </div>
                        <div className="shrink-0 rounded-full px-2 py-1 text-[10px] uppercase tracking-[0.16em]"
                          style={{
                            background: 'rgba(255,255,255,0.08)',
                            border: '1px solid rgba(255,255,255,0.12)',
                            color: 'rgba(255,255,255,0.8)',
                          }}
                        >
                          {candidate.kind}
                        </div>
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>

            <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={onClose}
                disabled={isPublishing}
                className="rounded-xl px-4 py-2.5 text-sm font-medium transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
                style={{
                  background: 'var(--editor-bg-tertiary)',
                  border: '1px solid var(--editor-border)',
                  color: 'var(--editor-text-primary)',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={onConfirm}
                disabled={!selectedItems.length || isPublishing}
                className="inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
                style={{
                  background: 'color-mix(in srgb, var(--editor-accent) 18%, var(--editor-bg-secondary))',
                  border: '1px solid color-mix(in srgb, var(--editor-accent) 35%, var(--editor-border))',
                  color: 'var(--editor-text-primary)',
                }}
              >
                {isPublishing ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {isPublishing ? 'Publishing…' : `Publish with ${selectedItems.length || 0} preview${selectedItems.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
