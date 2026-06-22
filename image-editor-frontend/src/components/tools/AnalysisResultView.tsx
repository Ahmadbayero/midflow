'use client'

import { useState } from 'react'
import {
  Copy,
  Check,
  ChevronDown,
  ChevronUp,
  ImageIcon,
  Sparkles,
} from 'lucide-react'

interface Scene {
  scene_number: number
  label: string
  image_prompt: string
}

interface AnalysisResult {
  scenes?: Scene[]
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {}
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition-all duration-200"
      style={{
        background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)',
        color: 'var(--editor-accent)',
        border: '1px solid color-mix(in srgb, var(--editor-accent) 20%, transparent)',
      }}
      title="Copy to clipboard"
    >
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

function SceneCard({ scene, index }: { scene: Scene; index: number }) {
  const [expanded, setExpanded] = useState(true)

  return (
    <div
      className="rounded-2xl overflow-hidden"
      style={{
        background: 'var(--editor-bg-elevated)',
        border: '1px solid var(--editor-border)',
      }}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-3 p-4 text-left transition-colors hover:opacity-80"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sm font-bold"
            style={{
              background: 'color-mix(in srgb, var(--editor-accent) 12%, transparent)',
              color: 'var(--editor-accent)',
            }}
          >
            {scene.scene_number}
          </div>
          <div className="min-w-0">
            <h4 className="text-sm font-semibold truncate" style={{ color: 'var(--editor-text-primary)' }}>
              {scene.label}
            </h4>
            <p className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>
              Scene {scene.scene_number} of {index + 1}
            </p>
          </div>
        </div>
        {expanded ? (
          <ChevronUp className="h-4 w-4 shrink-0" style={{ color: 'var(--editor-text-muted)' }} />
        ) : (
          <ChevronDown className="h-4 w-4 shrink-0" style={{ color: 'var(--editor-text-muted)' }} />
        )}
      </button>

      {expanded && (
        <div className="px-4 pb-4">
          <div
            className="rounded-xl p-4"
            style={{
              background: 'var(--editor-bg-primary)',
              border: '1px solid var(--editor-border)',
            }}
          >
            <div className="flex items-center justify-between mb-2.5">
              <div className="flex items-center gap-2">
                <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--editor-accent)' }} />
                <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--editor-text-muted)' }}>
                  Image Prompt
                </span>
              </div>
              <CopyButton text={scene.image_prompt} />
            </div>
            <p className="text-[13px] leading-relaxed" style={{ color: 'var(--editor-text-primary)' }}>
              {scene.image_prompt}
            </p>
          </div>
        </div>
      )}
    </div>
  )
}

export default function AnalysisResultView({ result }: { result: AnalysisResult | null }) {
  if (!result) return null

  const scenes = Array.isArray(result.scenes) ? result.scenes : []

  return (
    <div className="mx-4 mt-3 space-y-4 pb-4">
      {/* Header */}
      <div className="flex items-center gap-2.5">
        <div
          className="flex h-8 w-8 items-center justify-center rounded-lg"
          style={{
            background: 'color-mix(in srgb, var(--editor-accent) 12%, transparent)',
            color: 'var(--editor-accent)',
          }}
        >
          <ImageIcon className="h-4 w-4" />
        </div>
        <div>
          <h3 className="text-sm font-semibold" style={{ color: 'var(--editor-text-primary)' }}>
            Analysis Result
          </h3>
          <p className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>
            {scenes.length} scene{scenes.length !== 1 ? 's' : ''} analyzed
          </p>
        </div>
      </div>

      {/* Scenes */}
      {scenes.length > 0 && (
        <div className="space-y-3">
          {scenes.map((scene, i) => (
            <SceneCard key={scene.scene_number} scene={scene} index={i} />
          ))}
        </div>
      )}

    </div>
  )
}
