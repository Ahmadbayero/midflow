'use client'

import React from 'react'
import Image from 'next/image'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import Header from '@/components/Header'
import { useAuth } from '@/context/AuthProvider'
import { getMarketplaceTemplate, listMarketplaceTemplates, recreateMarketplaceTemplate } from '@/services/templateService'
import type { MarketplaceTemplateDetail, Template } from '@/types/workflow'
import { resetAppState } from '@/utils/stateReset'
import { Loader2, ArrowRight, LogIn, Sparkles, PlayCircle, ChevronLeft, ChevronRight } from 'lucide-react'

const normalizeWords = (value: string) => {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .map((item) => item.trim())
    .filter((item) => item.length >= 3)
}

const getKeywordSet = (template: Template | MarketplaceTemplateDetail | null | undefined) => {
  const words = new Set<string>()
  if (!template) return words
  for (const item of normalizeWords([template.title, template.description, template.category || '', ...(template.tags || [])].join(' '))) {
    words.add(item)
  }
  return words
}

const getPreviewIdentity = (preview: any, fallbackIndex: number) => {
  const bucket = String(preview?.storage_ref?.bucket || '').trim()
  const key = String(preview?.storage_ref?.key || '').trim()
  const raw = String(preview?.raw || preview?.src || '').trim()
  return bucket && key ? `${bucket}/${key}` : raw || `preview-${fallbackIndex}`
}

export default function DiscoverWorkflowPage() {
  const params = useParams<{ templateId: string }>()
  const router = useRouter()
  const search = useSearchParams()
  const { user, loading: authLoading, isAnonymous } = useAuth()

  const templateId = String(params?.templateId || '')
  const shouldAutoRecreate = search?.get('recreate') === '1'
  const isSignedIn = !!user && !isAnonymous

  const [data, setData] = React.useState<MarketplaceTemplateDetail | null>(null)
  const [related, setRelated] = React.useState<Template[]>([])
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [recreating, setRecreating] = React.useState(false)
  const recreateTriggeredRef = React.useRef(false)

  React.useEffect(() => {
    let cancelled = false

    const load = async () => {
      if (!templateId) {
        setError('This creator workflow link is invalid.')
        setLoading(false)
        return
      }
      try {
        setLoading(true)
        setError(null)
        const [detail, allTemplates] = await Promise.all([
          getMarketplaceTemplate(templateId),
          listMarketplaceTemplates().catch(() => [] as Template[]),
        ])
        if (cancelled) return

        const detailKeywords = getKeywordSet(detail)
        const detailTags = new Set((detail.tags || []).map((tag) => String(tag || '').toLowerCase().trim()).filter(Boolean))
        const scored = (allTemplates || [])
          .filter((template) => String(template.marketplace_template_id || template.id) !== String(detail.marketplace_template_id || detail.id))
          .map((template) => {
            const templateTags = new Set((template.tags || []).map((tag) => String(tag || '').toLowerCase().trim()).filter(Boolean))
            const templateKeywords = getKeywordSet(template)
            let score = 0
            for (const tag of templateTags) {
              if (detailTags.has(tag)) score += 3
            }
            for (const keyword of templateKeywords) {
              if (detailKeywords.has(keyword)) score += 1
            }
            if (template.category && detail.category && String(template.category).toLowerCase() === String(detail.category).toLowerCase()) {
              score += 2
            }
            return { template, score }
          })
          .filter((item) => item.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 4)
          .map((item) => item.template)

        setData(detail)
        setRelated(scored)
      } catch (e: any) {
        if (!cancelled) {
          setError(e?.message || 'Failed to load creator workflow')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [templateId])

  const isOwner = !!user && !!data?.creator_owner_id && String(data.creator_owner_id) === String(user.id)
  const requestText = React.useMemo(() => {
    const req = data?.workflow?.request as any
    if (typeof req === 'string') return req
    if (req && typeof req === 'object') return String(req.user_request || '')
    return data?.description || ''
  }, [data])
  const previews = React.useMemo(() => {
    const source = [
      ...(Array.isArray(data?.previews) ? data.previews : []),
      ...(Array.isArray(data?.workflow?.previews) ? data.workflow.previews : []),
    ]
    if (data?.preview) source.unshift(data.preview)
    else if (data?.workflow?.preview) source.unshift(data.workflow.preview)

    const seen = new Set<string>()
    const output: Array<NonNullable<MarketplaceTemplateDetail['preview']>> = []
    source.forEach((item, index) => {
      if (!item?.src && !item?.raw && !item?.storage_ref) return
      const identity = getPreviewIdentity(item, index)
      if (seen.has(identity)) return
      seen.add(identity)
      output.push(item)
    })
    return output
  }, [data])
  const [activePreviewId, setActivePreviewId] = React.useState<string | null>(null)
  React.useEffect(() => {
    setActivePreviewId((current) => {
      if (current && previews.some((item, index) => getPreviewIdentity(item, index) === current)) return current
      return previews.length > 0 ? getPreviewIdentity(previews[0], 0) : null
    })
  }, [previews])
  const activePreviewIndex = React.useMemo(
    () => previews.findIndex((item, index) => getPreviewIdentity(item, index) === activePreviewId),
    [activePreviewId, previews],
  )
  const preview = React.useMemo(
    () => previews.find((item, index) => getPreviewIdentity(item, index) === activePreviewId) || previews[0] || null,
    [activePreviewId, previews],
  )
  const previewVideoRef = React.useRef<HTMLVideoElement | null>(null)
  const [showPreviewControls, setShowPreviewControls] = React.useState(false)
  const handleSelectPreviewIndex = React.useCallback((nextIndex: number) => {
    if (previews.length === 0) return
    const normalizedIndex = (nextIndex + previews.length) % previews.length
    setActivePreviewId(getPreviewIdentity(previews[normalizedIndex], normalizedIndex))
  }, [previews])
  const handlePreviousPreview = React.useCallback(() => {
    handleSelectPreviewIndex((activePreviewIndex >= 0 ? activePreviewIndex : 0) - 1)
  }, [activePreviewIndex, handleSelectPreviewIndex])
  const handleNextPreview = React.useCallback(() => {
    handleSelectPreviewIndex((activePreviewIndex >= 0 ? activePreviewIndex : -1) + 1)
  }, [activePreviewIndex, handleSelectPreviewIndex])

  const handleRecreate = React.useCallback(async () => {
    if (!templateId || recreating || isOwner) return

    if (!isSignedIn) {
      const nextPath = `/discover/${encodeURIComponent(templateId)}?recreate=1`
      router.push(`/auth?next=${encodeURIComponent(nextPath)}`)
      return
    }

    setRecreating(true)
    setError(null)
    try {
      try { resetAppState() } catch {}
      const saved = await recreateMarketplaceTemplate(templateId)
      router.replace(`/workflows/${saved.id}`)
    } catch (e: any) {
      setError(e?.message || 'Failed to recreate creator workflow')
      recreateTriggeredRef.current = false
      setRecreating(false)
    }
  }, [isOwner, isSignedIn, recreating, router, templateId])

  React.useEffect(() => {
    if (!shouldAutoRecreate || authLoading || !isSignedIn || !data || isOwner || recreateTriggeredRef.current) return
    recreateTriggeredRef.current = true
    void handleRecreate()
  }, [authLoading, data, handleRecreate, isOwner, isSignedIn, shouldAutoRecreate])

  React.useEffect(() => {
    const video = previewVideoRef.current
    if (!video || preview?.kind !== 'video' || !preview?.src) return
    video.muted = false
    const playPromise = video.play()
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {})
    }
  }, [preview?.kind, preview?.src])

  React.useEffect(() => {
    if (previews.length <= 1) return

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const tagName = String(target?.tagName || '').toLowerCase()
      const isEditable = !!target?.isContentEditable || tagName === 'input' || tagName === 'textarea' || tagName === 'select'
      if (isEditable || event.altKey || event.ctrlKey || event.metaKey) return

      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        handlePreviousPreview()
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        handleNextPreview()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleNextPreview, handlePreviousPreview, previews.length])

  const handleOpenRelated = React.useCallback((template: Template) => {
    const nextId = template.marketplace_template_id || template.id
    router.push(`/discover/${encodeURIComponent(nextId)}`)
  }, [router])

  return (
    <main className="min-h-screen" style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)' }}>
      <Header onReset={() => {}} />

      <div className="mx-auto w-full max-w-[1680px] px-4 py-8 sm:px-6 lg:px-8 xl:px-10">
        {/* <div className="mb-6">
          <div className="inline-flex items-center rounded-full px-3 py-1 text-xs font-medium" style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-secondary)', border: '1px solid var(--editor-border)' }}>
            Discover workflow
          </div>
        </div> */}

        {loading ? (
          <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px] 2xl:grid-cols-[minmax(0,1fr)_400px]">
            <section className="min-w-0">
              {/* Preview skeleton */}
              <div className="relative overflow-hidden rounded-2xl" style={{ border: '1px solid var(--editor-border)', background: 'transparent' }}>
                <div className="aspect-video w-full animate-pulse rounded-2xl" style={{ background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)' }} />
              </div>

              <div className="mt-5 space-y-4">
                {/* Title and meta skeleton */}
                <div>
                  <div className="h-7 w-2/3 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)' }} />
                  <div className="mt-2 flex gap-3">
                    <div className="h-4 w-24 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)' }} />
                    <div className="h-4 w-16 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)' }} />
                    <div className="h-4 w-20 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)' }} />
                  </div>
                </div>

                {/* Actions skeleton */}
                <div className="rounded-2xl p-4 sm:p-5" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }}>
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="h-10 w-44 rounded-xl animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--editor-accent) 24%, var(--editor-border))' }} />
                    <div className="h-10 w-52 rounded-xl animate-pulse" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }} />
                  </div>
                  <div className="mt-3 h-4 w-72 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)' }} />
                </div>

                {/* What this workflow does skeleton */}
                <div className="rounded-2xl p-4 sm:p-5" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }}>
                  <div className="mb-2 h-3 w-40 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-text-muted) 40%, transparent)' }} />
                  <div className="space-y-2">
                    <div className="h-4 w-full rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 8%, transparent)' }} />
                    <div className="h-4 w-5/6 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 8%, transparent)' }} />
                    <div className="h-4 w-3/4 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 8%, transparent)' }} />
                  </div>
                </div>

                {/* Workflow overview skeleton */}
                <div className="rounded-2xl p-4 sm:p-5" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }}>
                  <div className="mb-4 flex items-center justify-between">
                    <div className="h-5 w-40 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)' }} />
                    <div className="h-3 w-16 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-text-muted) 40%, transparent)' }} />
                  </div>
                  <div className="space-y-3">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <div key={i} className="rounded-xl p-4" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }}>
                        <div className="mb-2 flex items-center justify-between gap-3">
                          <div className="h-4 w-48 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 8%, transparent)' }} />
                          <div className="h-4 w-20 rounded-full animate-pulse" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }} />
                        </div>
                        <div className="h-3 w-5/6 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-text-muted) 40%, transparent)' }} />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            {/* Sidebar skeleton */}
            <aside className="min-w-0">
              <div className="xl:sticky xl:top-24 rounded-2xl p-4" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }}>
                <div className="mb-4 flex items-center justify-between gap-3">
                  <div className="h-5 w-40 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)' }} />
                  <div className="h-3 w-16 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-text-muted) 40%, transparent)' }} />
                </div>
                <div className="space-y-3">
                  {Array.from({ length: 3 }).map((_, i) => (
                    <div key={i} className="w-full text-left rounded-2xl p-2" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }}>
                      <div className="flex gap-3">
                        <div className="w-[42%] shrink-0 overflow-hidden rounded-xl" style={{ border: '1px solid var(--editor-border)', background: 'transparent' }}>
                          <div className="aspect-video w-full animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)' }} />
                        </div>
                        <div className="min-w-0 flex-1 py-1">
                          <div className="mb-1 h-4 w-3/4 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 8%, transparent)' }} />
                          <div className="h-3 w-1/2 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-text-muted) 40%, transparent)' }} />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </aside>
          </div>
        ) : error && !data ? (
          <div className="rounded-xl p-6" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }}>
            <h1 className="text-xl font-semibold mb-2">This creator workflow is unavailable</h1>
            <p style={{ color: 'var(--editor-text-muted)' }}>{error}</p>
          </div>
        ) : data ? (
          <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px] 2xl:grid-cols-[minmax(0,1fr)_400px]">
            <section className="min-w-0">
              <div className="relative overflow-hidden rounded-2xl" style={{ border: '1px solid var(--editor-border)', background: 'transparent' }}>
                {preview?.src ? (
                  preview.kind === 'video' ? (
                    <div
                      className="relative flex aspect-video items-center justify-center"
                      style={{ background: '#000' }}
                      onMouseEnter={() => setShowPreviewControls(true)}
                      onMouseLeave={() => setShowPreviewControls(false)}
                      onFocus={() => setShowPreviewControls(true)}
                      onBlur={() => setShowPreviewControls(false)}
                    >
                      <video
                        ref={previewVideoRef}
                        src={preview.src}
                        className="h-full w-full object-contain"
                        controls={showPreviewControls}
                        autoPlay
                        playsInline
                        preload="metadata"
                      />
                    </div>
                  ) : (
                    <div className="relative flex aspect-video items-center justify-center" style={{ background: '#000' }}>
                      <Image src={preview.src} alt={data.title || 'Creator workflow preview'} width={1600} height={900} unoptimized className="h-full w-full object-contain" />
                    </div>
                  )
                ) : (
                  <div className="flex aspect-video items-center justify-center" style={{ background: 'linear-gradient(135deg, #07070a 0%, #0b1020 45%, #0a0a12 100%)', color: 'var(--editor-text-muted)' }}>
                    Preview unavailable
                  </div>
                )}
                {previews.length > 1 ? (
                  <>
                    <button
                      type="button"
                      onClick={handlePreviousPreview}
                      aria-label="Show previous preview"
                      className="absolute left-4 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full transition-transform duration-200 hover:scale-105"
                      style={{
                        background: 'rgba(7,10,18,0.54)',
                        border: '1px solid rgba(255,255,255,0.12)',
                        color: 'rgba(255,255,255,0.92)',
                        backdropFilter: 'blur(14px)',
                      }}
                    >
                      <ChevronLeft className="h-5 w-5" />
                    </button>
                    <button
                      type="button"
                      onClick={handleNextPreview}
                      aria-label="Show next preview"
                      className="absolute right-4 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full transition-transform duration-200 hover:scale-105"
                      style={{
                        background: 'rgba(7,10,18,0.54)',
                        border: '1px solid rgba(255,255,255,0.12)',
                        color: 'rgba(255,255,255,0.92)',
                        backdropFilter: 'blur(14px)',
                      }}
                    >
                      <ChevronRight className="h-5 w-5" />
                    </button>
                    <div className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-full px-3 py-1.5 text-[11px] uppercase tracking-[0.18em]"
                      style={{
                        background: 'rgba(7,10,18,0.54)',
                        border: '1px solid rgba(255,255,255,0.12)',
                        color: 'rgba(255,255,255,0.84)',
                        backdropFilter: 'blur(14px)',
                      }}
                    >
                      <span>{Math.max(activePreviewIndex, 0) + 1} / {previews.length}</span>
                      <span className="h-1 w-1 rounded-full bg-white/40" />
                      <span>{preview?.kind === 'video' ? 'Video' : 'Image'}</span>
                    </div>
                  </>
                ) : null}
              </div>

              <div className="mt-5 space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full px-3 py-1 text-[11px] uppercase tracking-[0.18em]" style={{ background: 'transparent', border: '1px solid var(--editor-border)', color: 'var(--editor-text-secondary)' }}>
                    Creator workflow
                  </span>
                  {data.category ? (
                    <span className="rounded-full px-3 py-1 text-[11px] uppercase tracking-[0.18em]" style={{ background: 'transparent', border: '1px solid var(--editor-border)', color: 'var(--editor-text-primary)' }}>
                      {data.category}
                    </span>
                  ) : null}
                  {preview?.kind === 'video' ? (
                    <span className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] uppercase tracking-[0.18em]" style={{ background: 'transparent', border: '1px solid var(--editor-border)', color: 'var(--editor-text-secondary)' }}>
                      <PlayCircle className="h-3.5 w-3.5" /> Video preview
                    </span>
                  ) : null}
                </div>

                <div>
                  <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl xl:text-[2rem]">{data.title || 'Untitled workflow'}</h1>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" style={{ color: 'var(--editor-text-muted)' }}>
                    <span>By {data.creator_display_name || 'Creator'}</span>
                    {data.published_at ? <span>{new Date(data.published_at).toLocaleDateString()}</span> : null}
                    <span>{Array.isArray(data.workflow?.steps) ? data.workflow.steps.length : 0} steps</span>
                  </div>
                </div>

                <div className="rounded-2xl p-4 sm:p-5" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }}>
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => { void handleRecreate() }}
                      disabled={recreating || isOwner || authLoading}
                      className="inline-flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-medium disabled:opacity-60"
                      style={{ background: 'transparent', border: '1px solid color-mix(in srgb, var(--editor-accent) 8%, var(--editor-border))', color: 'var(--editor-text-primary)' }}
                    >
                      {recreating ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : isOwner ? null : isSignedIn ? (
                        <ArrowRight className="h-4 w-4" />
                      ) : (
                        <LogIn className="h-4 w-4" />
                      )}
                      {recreating
                        ? 'Recreating…'
                        : isOwner
                          ? 'This is your published workflow'
                          : isSignedIn
                            ? 'Recreate workflow'
                            : 'Sign up / Sign in to recreate'}
                    </button>
                    {isOwner && data.source_workflow_id ? (
                      <button
                        type="button"
                        onClick={() => router.push(`/workflows/${encodeURIComponent(String(data.source_workflow_id || ''))}`)}
                        className="inline-flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-medium"
                        style={{ background: 'transparent', border: '1px solid var(--editor-border)', color: 'var(--editor-text-primary)' }}
                      >
                        Open original workflow
                      </button>
                    ) : null}
                  </div>

                  <p className="mt-3 text-sm leading-relaxed" style={{ color: 'var(--editor-text-muted)' }}>
                    {isOwner
                      ? 'You already own this published workflow.'
                      : isSignedIn
                        ? 'This creates a copy in your own workspace.'
                        : 'You need an account before you can recreate this workflow.'}
                  </p>

                  {error ? (
                    <div className="mt-4 rounded-lg px-4 py-3 text-sm" style={{ background: 'color-mix(in srgb, var(--editor-error) 10%, transparent)', color: 'var(--editor-error)' }}>
                      {error}
                    </div>
                  ) : null}
                </div>

                {requestText ? (
                  <div className="rounded-2xl p-4 sm:p-5" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }}>
                    <div className="mb-2 text-[11px] font-medium uppercase tracking-[0.18em]" style={{ color: 'var(--editor-text-muted)' }}>
                      What this workflow does
                    </div>
                    <p className="text-sm whitespace-pre-wrap" style={{ color: 'var(--editor-text-secondary)' }}>
                      {requestText}
                    </p>
                  </div>
                ) : null}

                {Array.isArray(data.tags) && data.tags.length > 0 ? (
                  <div className="rounded-2xl p-4 sm:p-5" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }}>
                    <div className="flex flex-wrap gap-2">
                      {data.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-full px-3 py-1 text-xs"
                          style={{ background: 'transparent', border: '1px solid var(--editor-border)', color: 'var(--editor-text-muted)' }}
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div className="rounded-2xl p-4 sm:p-5" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }}>
                  <div className="mb-4 flex items-center justify-between">
                    <h2 className="text-base font-semibold">Workflow overview</h2>
                    <span className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                      {Array.isArray(data.workflow?.steps) ? data.workflow?.steps.length : 0} steps
                    </span>
                  </div>

                  <div className="space-y-3">
                    {(Array.isArray(data.workflow?.steps) ? data.workflow.steps : []).slice(0, 8).map((step: any, index: number) => (
                      <div
                        key={String(step?.id || index)}
                        className="rounded-xl p-4"
                        style={{ background: 'transparent', border: '1px solid var(--editor-border)' }}
                      >
                        <div className="mb-2 flex items-center justify-between gap-3">
                          <div className="text-sm font-medium">{step?.title || `Step ${index + 1}`}</div>
                          <span className="rounded-full px-2 py-0.5 text-[11px] uppercase tracking-wide" style={{ background: 'transparent', color: 'var(--editor-text-muted)', border: '1px solid var(--editor-border)' }}>
                            {String(step?.component_type || 'step').replace(/_/g, ' ')}
                          </span>
                        </div>
                        {step?.description ? (
                          <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>{step.description}</p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            <aside className="min-w-0">
              <div className="xl:sticky xl:top-24 rounded-2xl p-4" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }}>
                <div className="mb-4 flex items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold">Suggested workflows</h2>
                    <p className="mt-1 text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                      Similar creator workflows you may want to explore next.
                    </p>
                  </div>
                  <div className="inline-flex items-center gap-1.5 text-[11px] uppercase tracking-[0.18em]" style={{ color: 'var(--editor-text-muted)' }}>
                    <Sparkles className="h-3.5 w-3.5" />
                    Up next
                  </div>
                </div>

                {related.length > 0 ? (
                  <div className="space-y-3">
                    {related.map((template) => {
                      const relatedPreview = template.preview?.src || template.preview?.raw || template.image_url
                      const relatedId = template.marketplace_template_id || template.id
                      return (
                        <button
                          key={relatedId}
                          type="button"
                          onClick={() => handleOpenRelated(template)}
                          className="w-full text-left rounded-2xl p-2 transition-colors"
                          style={{ background: 'transparent', border: '1px solid transparent' }}
                        >
                          <div className="flex gap-3">
                            <div className="relative w-[42%] aspect-video shrink-0 overflow-hidden" style={{ border: '1px solid var(--editor-border)', background: 'transparent' }}>
                              {relatedPreview ? (
                                template.preview?.kind === 'video' ? (
                                  <video src={String(relatedPreview)} className="h-full w-full object-cover" muted playsInline preload="metadata" />
                                ) : (
                                  <img src={String(relatedPreview)} alt={template.title} className="h-full w-full object-cover" loading="lazy" />
                                )
                              ) : (
                                <div className="flex h-full w-full items-center justify-center text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>
                                  No preview
                                </div>
                              )}
                            </div>
                            <div className="min-w-0 flex-1 py-1">
                              <div className="text-sm font-medium leading-snug line-clamp-2" style={{ color: 'var(--editor-text-primary)' }}>
                                {template.title}
                              </div>
                              <div className="mt-1 text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                                {template.creator_display_name ? `By ${template.creator_display_name}` : 'Creator workflow'}
                              </div>
                              {/* Hide description per request */}
                            </div>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <div className="rounded-2xl px-4 py-10 text-center" style={{ background: 'transparent', border: '1px solid var(--editor-border)' }}>
                    <p className="text-sm font-medium" style={{ color: 'var(--editor-text-primary)' }}>
                      More related workflows are coming soon
                    </p>
                    <p className="mt-2 text-sm" style={{ color: 'var(--editor-text-muted)' }}>
                      Publish more creator workflows with strong titles, descriptions, and tags to improve discovery links.
                    </p>
                  </div>
                )}
              </div>
            </aside>
          </div>
        ) : null}
      </div>
    </main>
  )
}
