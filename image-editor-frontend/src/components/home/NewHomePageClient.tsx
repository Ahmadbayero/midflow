'use client'

import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Search, Play, Sparkles } from 'lucide-react'
import Header from '@/components/Header'
import { resetAppState } from '@/utils/stateReset'
import { listMarketplaceTemplates } from '@/services/templateService'
import type { Template } from '@/types/workflow'

const HERO_TAGLINE_VARIANTS = [
  'Find the right one for any task.',
  'Browse, remix, and run in seconds.',
  'Publish yours and earn every time it runs.',
]

const resolvePreviewUrl = (value?: string | null): string => {
  if (!value) return ''
  try {
    const url = String(value).trim()
    if (!url) return ''
    if (url.startsWith('http://') || url.startsWith('https://')) return url
    const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'
    if (url.startsWith('/')) return `${apiBase}${url}`
    return `${apiBase}/${url}`
  } catch {
    return ''
  }
}

const resolveTemplatePreview = (template: Template) => {
  const src = resolvePreviewUrl(template.preview?.src || template.preview?.raw || template.image_url)
  const kind = template.preview?.kind === 'video' ? 'video' : 'image'
  return { src, kind }
}

function DiscoverFeedCard({ template, priority = false }: { template: Template; priority?: boolean }) {
  const router = useRouter()
  const preview = resolveTemplatePreview(template)
  const [isHovered, setIsHovered] = useState(false)
  const [mediaAspect, setMediaAspect] = useState<number | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const creator = template.creator_display_name || 'MidFlow creator'
  const meta = template.category || template.badge || 'Creator workflow'
  const title = String(template.title || 'Untitled workflow').trim() || 'Untitled workflow'
  const description = String(template.description || '').trim()
  const handleOpen = () => {
    const templateId = template.marketplace_template_id || template.id
    router.push(`/discover/${encodeURIComponent(templateId)}`)
  }

  useEffect(() => {
    const video = videoRef.current
    if (!video || preview.kind !== 'video' || !preview.src) return

    if (isHovered) {
      video.muted = false
      const playPromise = video.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {})
      }
      return
    }

    video.pause()
    video.muted = true
    try {
      video.currentTime = 0
    } catch {}
  }, [isHovered, preview.kind, preview.src])

  const handleMediaLoad = (e: React.SyntheticEvent<HTMLImageElement | HTMLVideoElement>) => {
    const target = e.currentTarget
    const w = (target as HTMLImageElement).naturalWidth || (target as HTMLVideoElement).videoWidth || 0
    const h = (target as HTMLImageElement).naturalHeight || (target as HTMLVideoElement).videoHeight || 0
    if (w > 0 && h > 0) setMediaAspect(w / h)
  }

  const aspectStyle = mediaAspect
    ? { aspectRatio: String(mediaAspect) }
    : { aspectRatio: '16 / 9' }

  return (
    <button
      type="button"
      onClick={handleOpen}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onFocus={() => setIsHovered(true)}
      onBlur={() => setIsHovered(false)}
      className="group flex w-full flex-col overflow-hidden rounded-[6px] text-left transition-all duration-300 hover:-translate-y-1 break-inside-avoid mb-3"
      style={{
        background: 'transparent',
        border: '1px solid var(--editor-border)',
        backdropFilter: 'blur(18px)',
      }}
    >
      <div className="relative w-full overflow-hidden" style={{ background: 'var(--editor-bg-secondary)', ...aspectStyle }}>
        {preview.src ? (
          preview.kind === 'video' ? (
            <video
              ref={videoRef}
              src={preview.src}
              className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
              muted
              loop
              playsInline
              preload={priority ? 'auto' : 'metadata'}
              onLoadedMetadata={handleMediaLoad}
            />
          ) : (
            <img
              src={preview.src}
              alt={title}
              className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
              loading={priority ? 'eager' : 'lazy'}
              onLoad={handleMediaLoad}
            />
          )
        ) : (
          <div
            className="h-full w-full"
            style={{
              background: 'radial-gradient(circle at 12% 20%, rgba(163,191,250,0.22) 0%, transparent 32%), radial-gradient(circle at 82% 78%, rgba(255,255,255,0.08) 0%, transparent 36%), linear-gradient(145deg, rgba(17,24,39,0.92) 0%, rgba(9,12,20,0.96) 100%)',
            }}
          />
        )}
        <div className="absolute inset-0" style={{ background: 'linear-gradient(180deg, rgba(0,0,0,0.04) 0%, rgba(0,0,0,0.12) 42%, rgba(0,0,0,0.58) 100%)' }} />
        <div className="absolute left-3 top-3 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.16em]"
          style={{
            background: 'rgba(7,10,18,0.46)',
            border: '1px solid rgba(255,255,255,0.12)',
            color: 'rgba(255,255,255,0.84)',
            backdropFilter: 'blur(12px)',
          }}
        >
          <Sparkles className="h-3 w-3" />
          Creator
        </div>
        {preview.kind === 'video' && preview.src && (
          <div className="absolute bottom-3 right-3 rounded-full p-2"
            style={{
              background: 'rgba(7,10,18,0.46)',
              border: '1px solid rgba(255,255,255,0.12)',
              color: 'white',
              backdropFilter: 'blur(12px)',
            }}
          >
            <Play className="h-3.5 w-3.5 fill-current" />
          </div>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-2 px-4 py-4 sm:px-5">
        <div className="line-clamp-2 text-[15px] font-semibold leading-6 sm:text-base" style={{ color: 'var(--editor-text-primary)' }}>
          {title}
        </div>
        <div className="text-xs leading-5" style={{ color: 'var(--editor-text-muted)' }}>
          {creator}
        </div>
        {/* <div className="line-clamp-2 text-xs leading-5" style={{ color: 'var(--editor-text-muted)' }}>
          {description || meta}
        </div> */}
      </div>
    </button>
  )
}

function NewHomePage() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const discoverRef = useRef<HTMLElement | null>(null)
  const [oauthError, setOauthError] = useState<{ code: string; description: string } | null>(null)
  const [templates, setTemplates] = useState<Template[]>([])
  const [isLoadingTemplates, setIsLoadingTemplates] = useState(true)
  const [headerSearch, setHeaderSearch] = useState('')
  const [discoverVisible, setDiscoverVisible] = useState(false)
  const [heroTaglineIndex, setHeroTaglineIndex] = useState(0)
  const [heroTaglineVisible, setHeroTaglineVisible] = useState(true)

  useEffect(() => {
    try {
      resetAppState()
    } catch {}
  }, [])

  useEffect(() => {
    const errorCode = searchParams?.get('error_code')
    const errorDescription = searchParams?.get('error_description')
    if (errorCode === 'bad_oauth_state' || errorCode === 'invalid_request') {
      setOauthError({
        code: errorCode,
        description: errorDescription?.replace(/\+/g, ' ') || 'Your sign-in session expired. Please try again.',
      })
      if (typeof window !== 'undefined') {
        window.history.replaceState({}, '', '/')
      }
    }
  }, [searchParams])

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const marketplace = await listMarketplaceTemplates().catch(() => [] as Template[])
        if (!cancelled) {
          setTemplates(Array.isArray(marketplace) ? marketplace : [])
        }
      } catch {
        if (!cancelled) {
          setTemplates([])
        }
      } finally {
        if (!cancelled) {
          setIsLoadingTemplates(false)
        }
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const node = discoverRef.current
    if (!node) return
    const observer = new IntersectionObserver(
      ([entry]) => setDiscoverVisible(entry.isIntersecting),
      { threshold: 0.15 },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const hideTimer = window.setTimeout(() => {
      setHeroTaglineVisible(false)
    }, 1900)

    const swapTimer = window.setTimeout(() => {
      setHeroTaglineIndex((prev) => (prev + 1) % HERO_TAGLINE_VARIANTS.length)
      setHeroTaglineVisible(true)
    }, 2200)

    return () => {
      window.clearTimeout(hideTimer)
      window.clearTimeout(swapTimer)
    }
  }, [heroTaglineIndex])

  const filteredTemplates = useMemo(() => {
    const q = headerSearch.trim().toLowerCase()
    if (!q) return templates
    return templates.filter((template) => {
      const haystack = [
        template.title,
        template.description,
        template.creator_display_name,
        template.badge,
        template.category,
        ...(Array.isArray(template.tags) ? template.tags : []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [templates, headerSearch])

  const headerSearchNode = (
    <div className={`hidden w-full max-w-xl transition-all duration-300 lg:block ${discoverVisible ? 'opacity-100 translate-y-0' : 'pointer-events-none opacity-0 -translate-y-2'}`}>
      <div
        className="flex h-11 items-center gap-3 rounded-full px-4"
        style={{
          background: 'color-mix(in srgb, var(--editor-bg-elevated) 86%, transparent)',
          border: '1px solid color-mix(in srgb, white 6%, var(--editor-border))',
          backdropFilter: 'blur(18px)',
        }}
      >
        <Search className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
        <input
          value={headerSearch}
          onChange={(event) => setHeaderSearch(event.target.value)}
          placeholder="Search creator workflows"
          className="h-full w-full bg-transparent text-sm outline-none"
          style={{ color: 'var(--editor-text-primary)' }}
        />
      </div>
    </div>
  )

  return (
    <main className="min-h-screen" style={{ background: 'var(--editor-bg-primary)' }}>
      {oauthError && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div
            className="mx-4 w-full max-w-md rounded-2xl p-6"
            style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}
          >
            <h2 className="text-lg font-semibold" style={{ color: 'var(--editor-text-primary)' }}>
              Sign-in session expired
            </h2>
            <p className="mt-3 text-sm leading-relaxed" style={{ color: 'var(--editor-text-muted)' }}>
              {oauthError.description}
            </p>
            <div className="mt-6 flex gap-3">
              <button
                onClick={() => setOauthError(null)}
                className="flex-1 rounded-xl px-4 py-2.5 text-sm font-medium"
                style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-secondary)', border: '1px solid var(--editor-border)' }}
              >
                Dismiss
              </button>
              <button
                onClick={() => {
                  setOauthError(null)
                  router.push('/auth')
                }}
                className="flex-1 rounded-xl px-4 py-2.5 text-sm font-medium"
                style={{ background: 'var(--editor-accent)', color: 'var(--editor-accent-text)' }}
              >
                Try again
              </button>
            </div>
          </div>
        </div>
      )}

      <Header centerContent={headerSearchNode} />

      {/* Hero section — half viewport so the discover section is visible without scrolling */}
      <section
        className="relative flex items-center justify-center overflow-hidden px-4 sm:px-6"
        style={{ minHeight: 'calc(50vh - 12px)' }}
      >
        <div className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(circle at 50% 0%, rgba(163,191,250,0.08) 0%, transparent 55%)' }} />
        <div className="mx-auto mt-8 max-w-4xl text-center sm:mt-12">
          {/* <div
            className="mx-auto mb-5 inline-flex items-center rounded-full px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.24em] sm:text-[11px]"
            style={{
              background: 'color-mix(in srgb, var(--editor-bg-elevated) 72%, transparent)',
              border: '1px solid color-mix(in srgb, white 8%, var(--editor-border))',
              color: 'var(--editor-text-muted)',
              backdropFilter: 'blur(18px)',
            }}
          >
            Creator workflows, publishing, and earnings
          </div> */}
          <h1
            className="text-4xl font-semibold leading-[0.95] tracking-[-0.045em] sm:text-5xl md:text-6xl lg:text-[4.4rem]"
            style={{ color: 'var(--editor-text-primary)', textWrap: 'balance' }}
          >
            AI image and video workflows, built by creators.
            <span className="mt-3 block sm:mt-4">
              <span
                className="inline-flex min-h-[1.2em] items-center justify-center rounded-full px-4 py-2 text-[0.72em] font-medium tracking-[-0.03em] transition-all duration-300"
                style={{
                  color: 'color-mix(in srgb, var(--editor-text-primary) 96%, white 4%)',
                  background: 'transparent',
                  // border: '1px solid color-mix(in srgb, white 7%, var(--editor-border))',
                  backdropFilter: 'blur(16px)',
                  opacity: heroTaglineVisible ? 1 : 0.28,
                  transform: heroTaglineVisible ? 'translateY(0px) scale(1)' : 'translateY(8px) scale(0.985)',
                }}
              >
                {HERO_TAGLINE_VARIANTS[heroTaglineIndex]}
              </span>
            </span>
          </h1>
          {/* <p
            className="mx-auto mt-5 max-w-3xl text-sm leading-7 sm:text-base sm:leading-8"
            style={{ color: 'color-mix(in srgb, var(--editor-text-muted) 92%, white 8%)', textWrap: 'balance' }}
          >
            MidFlow helps creators turn repeatable creative systems into polished workflows they can run, share, publish to discovery, and grow into a revenue stream from one workspace.
          </p> */}
        </div>
        {/* Fade the hero bottom into the discover section */}
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-40"
          style={{ background: 'linear-gradient(to bottom, transparent, var(--editor-bg-primary))' }}
        />
      </section>

      {/* Discover feed — the real scrollable feed, no sticky tricks */}
      <section ref={discoverRef} className="min-h-screen px-3 pb-16 sm:px-5" style={{ background: 'var(--editor-bg-primary)' }}>
        <div className="mx-auto max-w-7xl">
          <div className="mb-6 flex flex-col gap-3 px-1 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="text-xs font-semibold uppercase tracking-[0.24em]" style={{ color: 'var(--editor-text-muted)' }}>
                Discover
              </div>
            </div>
          </div>

          {/* Mobile search — shown below title when header search isn't visible */}
          <div className={`mb-6 px-1 transition-all duration-300 lg:hidden ${discoverVisible ? 'opacity-100 translate-y-0' : 'pointer-events-none opacity-0 -translate-y-2'}`}>
            <div
              className="flex h-11 items-center gap-3 rounded-full px-4"
              style={{
                background: 'color-mix(in srgb, var(--editor-bg-elevated) 86%, transparent)',
                border: '1px solid color-mix(in srgb, white 6%, var(--editor-border))',
                backdropFilter: 'blur(18px)',
              }}
            >
              <Search className="h-4 w-4" style={{ color: 'var(--editor-text-muted)' }} />
              <input
                value={headerSearch}
                onChange={(event) => setHeaderSearch(event.target.value)}
                placeholder="Search creator workflows"
                className="h-full w-full bg-transparent text-sm outline-none"
                style={{ color: 'var(--editor-text-primary)' }}
              />
            </div>
          </div>

          <div
            className="columns-1 sm:columns-2 lg:columns-3 xl:columns-4"
            style={{ columnGap: '12px' }}
          >
            {isLoadingTemplates
              ? Array.from({ length: 8 }).map((_, i) => (
                  <div
                    key={`discover-skeleton-${i}`}
                    className="flex w-full flex-col overflow-hidden rounded-[6px] break-inside-avoid mb-3"
                    style={{ background: 'transparent', border: '1px solid var(--editor-border)', backdropFilter: 'blur(18px)' }}
                  >
                    <div className="w-full animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)', aspectRatio: i % 3 === 0 ? '9 / 16' : '16 / 9' }} />
                    <div className="flex flex-1 flex-col gap-2 px-4 py-4 sm:px-5">
                      <div className="h-4 w-3/4 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-accent) 8%, transparent)' }} />
                      <div className="h-3 w-1/3 rounded-md animate-pulse" style={{ background: 'color-mix(in srgb, var(--editor-text-muted) 40%, transparent)' }} />
                    </div>
                  </div>
                ))
              : filteredTemplates.map((template, index) => (
                  <DiscoverFeedCard
                    key={`${template.marketplace_template_id || template.id}-feed-${index}`}
                    template={template}
                    priority={index < 4}
                  />
                ))}
          </div>
          {!isLoadingTemplates && filteredTemplates.length === 0 && (
            <div className="px-1 py-10 text-sm" style={{ color: 'var(--editor-text-muted)' }}>
              No creator workflows found.
            </div>
          )}
        </div>
      </section>
    </main>
  )
}

export default function NewHomePageClient() {
  return (
    <Suspense fallback={<div className="min-h-screen" style={{ background: 'var(--editor-bg-primary)' }} />}>
      <NewHomePage />
    </Suspense>
  )
}
