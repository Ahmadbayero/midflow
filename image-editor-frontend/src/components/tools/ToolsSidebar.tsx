'use client'

import { useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { AudioLines, Captions, ImageUp, Menu, Scissors, Sparkles, Video, X } from 'lucide-react'

import { PUBLIC_TOOLS } from '@/lib/tools/catalog'

const TOOL_ICONS = {
  'background-remover': Scissors,
  'image-upscaler': ImageUp,
  'transcription': Captions,
  'generate-images': Sparkles,
  'apply-styles': Sparkles,
  'generate-video': Video,
  'style-video': Video,
  'character-replacement': Video,
  'lip-sync-video': Video,
  'auto-caption': Captions,
  'text-to-speech': AudioLines,
  'analyze-reference-media': Video,
} as const

export default function ToolsSidebar() {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)

  if (pathname === '/tools') return null

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="lg:hidden mb-2 inline-flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium"
        style={{ background: 'var(--editor-bg-elevated)', color: 'var(--editor-text-primary)' }}
        aria-label="Toggle tools sidebar"
      >
        {open ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
        Editing Tools
      </button>

      <aside className={`w-full lg:w-[280px] xl:w-[296px] lg:shrink-0 lg:self-start lg:h-full ${open ? 'block' : 'hidden'} lg:block`}>
        <div
          className="h-fit p-3 sm:p-4 lg:h-full lg:overflow-y-auto pb-4 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
          style={{
            // background: 'var(--editor-bg-secondary)',
          }}
        >
        <div className="px-2 py-2 mb-2">
          <div className="inline-flex items-center gap-2 text-[11px] uppercase tracking-[0.22em]" style={{ color: 'var(--editor-text-muted)' }}>
            <Sparkles className="h-3.5 w-3.5" />
            Midflow Free Tools
          </div>
        </div>

        <nav>
          {PUBLIC_TOOLS.map((tool) => {
            const Icon = TOOL_ICONS[tool.slug]
            const href = `/tools/${tool.slug}`
            const active = pathname === href
            const clickable = tool.status === 'live' || tool.status === 'signup_required'
            const cardStyle = {
              background: active ? 'var(--editor-bg-elevated)' : 'transparent',
              opacity: clickable ? 1 : 0.72,
            }
            const iconStyle = {
              background: active ? 'var(--editor-bg-primary)' : 'transparent',
              color: active ? 'var(--editor-text-primary)' : 'var(--editor-text-secondary)',
            }

            const content = (
              <>
                <div className="flex items-center justify-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center" style={iconStyle}>
                    <Icon className="h-4.5 w-4.5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div
                      className="text-sm font-medium flex items-center h-10"
                      style={{ color: active ? 'var(--editor-text-primary)' : 'var(--editor-text-secondary)' }}
                    >
                      {tool.shortLabel}
                    </div>
                  </div>
                </div>
              </>
            )

            if (!clickable) {
              return (
                <div key={tool.slug} className="px-3 py-3" style={cardStyle}>
                  {content}
                </div>
              )
            }

            return (
              <Link key={tool.slug} href={href} onClick={() => setOpen(false)} className="group block px-3 py-3" style={cardStyle}>
                {content}
              </Link>
            )
          })}
        </nav>
      </div>
    </aside>
    </>
  )
}
