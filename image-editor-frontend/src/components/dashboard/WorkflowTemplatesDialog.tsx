'use client'

import React from 'react'
import { Sparkles, Video, Image, Wand2, Film, MonitorPlay } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { GlowingEffect } from '@/components/ui/glowing-effect'

interface WorkflowTemplate {
  id: string
  title: string
  description: string
  tags: string[]
  media: 'image' | 'video' | 'mixed'
  task: string
}

interface WorkflowTemplatesDialogProps {
  open: boolean
  creating: boolean
  onOpenChange: (open: boolean) => void
  onUseTemplate: (task: string) => void | Promise<void>
}

const CREATOR_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'ugc-product-ad',
    title: 'UGC Product Ad (Reels/TikTok/Shorts)',
    description:
      'Generate a 10–15 second vertical UGC-style product ad video from text only.',
    tags: ['UGC', 'Ads', 'Vertical'],
    media: 'video',
    task:
      'Create a MidFlow workflow with exactly two steps in this order: (1) a video_generate step titled "Generate UGC-Style Product Ad Video" with component_type "button_action" and media_type "video", with no upload step before it (pure text-to-video generation). Use the step title and description to specify that it should create a short 10–15 second vertical (9:16) handheld selfie-style UGC product ad with a big on-screen hook caption, optimized for TikTok, Instagram Reels, and YouTube Shorts. The required parameters must include provider_id with default_value "replicate", model_id with default_value "google/veo-3.1-fast", and a prompt parameter whose default_value is empty so the user can paste their own script or talking points; do not pre-fill the prompt default_value with aspect ratio, duration, or other technical settings. (2) A download step titled "Download results" that lets me download all generated videos. Do not add any upload, editor, style, or extra steps. The workflow should generate one short vertical UGC-style product ad video from text only, then offer it for download.',
  },
  {
    id: 'script-explainer-short',
    title: 'Script  Explainer Short',
    description:
      'Turn a script into a short vertical explainer video with on-screen captions.',
    tags: ['Explainer', 'Vertical', 'Script'],
    media: 'video',
    task:
      'Create a MidFlow workflow with exactly two steps in this order: (1) a video_generate step titled "Generate Explainer Video" with component_type "button_action" and media_type "video", with no upload step before it (pure text-to-video generation). Use the step title and description to specify that it should create a short vertical explainer video for TikTok, Instagram Reels, and YouTube Shorts with clear on-screen captions that follow the script the user provides. The required parameters must include provider_id with default_value "replicate", model_id with default_value "google/veo-3.1-fast", and a prompt parameter whose default_value is empty so the user can paste their own script; do not pre-fill the prompt default_value with aspect ratio, duration, or other technical settings. (2) A download step titled "Download results" that lets me download all generated videos. Do not add any upload, editor, style, or extra steps.',
  },
  {
    id: 'photo-story-reel',
    title: 'Photos → Story Reel',
    description:
      'Turn a batch of photos into a vertical story-style reel with motion and transitions.',
    tags: ['Story', 'UGC', 'Vertical'],
    media: 'video',
    task:
      'Create a workflow that takes a few uploaded photos and turns them into a vertical story-style reel with gentle camera motion, simple transitions between shots, and minimal on-screen text, suitable for Reels, TikTok, and YouTube Shorts.',
  },
  {
    id: 'avatar-clip',
    title: 'Portrait → Avatar Clip',
    description:
      'Turn a portrait into a short animated avatar clip for TikTok/Reels/Shorts.',
    tags: ['Avatar', 'Creator', 'Vertical'],
    media: 'video',
    task:
      'Create a workflow that takes my uploaded portrait photo and turns it into a short vertical avatar clip with subtle motion and a bold captioned hook on screen, optimized for TikTok, Instagram Reels, and YouTube Shorts.',
  },
  {
    id: 'script-intro-with-voiceover',
    title: 'Script → Intro + Voiceover',
    description:
      'Generate a vertical intro clip plus a matching voiceover track from your script.',
    tags: ['Intro', 'Voiceover', 'Vertical'],
    media: 'mixed',
    task:
      'Create a workflow that takes my text script and (1) generates a short vertical intro video from text only, and (2) generates a matching voiceover audio track using text-to-speech. I want to download both the intro clip and the voiceover file so I can sync them for Reels, TikTok, and YouTube Shorts.',
  },
]

export function WorkflowTemplatesDialog({
  open,
  creating,
  onOpenChange,
  onUseTemplate,
}: WorkflowTemplatesDialogProps) {
  if (!open) return null

  const handleBackdropClick = () => {
    if (creating) return
    onOpenChange(false)
  }

  const handleUseTemplate = (template: WorkflowTemplate) => {
    if (creating) return
    void onUseTemplate(template.task)
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={handleBackdropClick}
      />

      {/* Modal */}
      <div className="relative w-full max-w-5xl mx-4 bg-[#0f0f15] border border-white/10 rounded-2xl shadow-2xl overflow-hidden">
        <GlowingEffect
          spread={36}
          proximity={96}
          inactiveZone={0.2}
          borderWidth={2}
          movementDuration={0.22}
        />
        {/* Glow border */}
        <div className="absolute -inset-0.5 bg-gradient-to-r from-white/10 via-[rgba(168,192,215,0.12)] to-transparent rounded-2xl blur opacity-15" />
        <div className="relative z-10 bg-[#0f0f15] rounded-2xl overflow-hidden">
          {/* Header */}
          <div className="px-6 pt-5 pb-3 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-xl editor-glass-accent-soft">
                <Sparkles className="h-5 w-5" style={{ color: 'var(--editor-accent-muted)' }} />
              </div>
              <div>
                <h2 className="text-lg font-semibold text-white">Workflow templates for creators</h2>
                <p className="text-xs sm:text-sm text-gray-400 mt-0.5">
                  Start from hand‑crafted pipelines for product promos, social clips, and creator content.
                </p>
              </div>
            </div>
            <button
              type="button"
              className="text-xs text-gray-500 hover:text-white hover:bg-white/10 rounded-lg px-3 py-1.5"
              onClick={() => onOpenChange(false)}
              disabled={creating}
            >
              Close
            </button>
          </div>

          {/* Template grid */}
          <div className="px-6 pb-5 pt-1">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {CREATOR_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => handleUseTemplate(tpl)}
                  disabled={creating}
                  className="relative overflow-hidden group text-left bg-white/[0.03] border border-white/[0.06] rounded-xl p-4 hover:bg-white/[0.06] hover:border-white/20 transition-all flex flex-col gap-3"
                >
                  <GlowingEffect
                    spread={30}
                    proximity={74}
                    inactiveZone={0.16}
                    borderWidth={2}
                    movementDuration={0.2}
                  />
                  <div className="relative z-10 flex flex-col gap-3">
                    <div className="flex items-start gap-3">
                      <div className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-lg editor-glass-accent-soft" style={{ color: 'var(--editor-accent-muted)' }}>
                        {tpl.media === 'video' ? (
                          <Video className="h-4 w-4" />
                        ) : tpl.media === 'image' ? (
                          <Image className="h-4 w-4" />
                        ) : (
                          <Film className="h-4 w-4" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-0.5">
                          <h3 className="text-sm font-semibold text-white truncate">{tpl.title}</h3>
                          <span className="text-[10px] uppercase tracking-wide rounded-full px-2 py-0.5 editor-glass-accent-soft" style={{ color: 'var(--editor-accent-muted)' }}>
                            Template
                          </span>
                        </div>
                        <p className="text-xs text-gray-400 leading-snug line-clamp-3">{tpl.description}</p>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex flex-wrap gap-1.5">
                        {tpl.tags.map((tag) => (
                          <span
                            key={tag}
                            className="text-[10px] px-2 py-0.5 rounded-full bg-white/[0.04] text-gray-300 border border-white/[0.06]"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                      <div className="flex items-center gap-1 text-[11px] font-medium group-hover:text-white" style={{ color: 'var(--editor-accent-muted)' }}>
                        <MonitorPlay className="h-3 w-3" />
                        <span>{creating ? 'Working…' : 'Use template'}</span>
                      </div>
                    </div>
                  </div>
                </button>
              ))}
            </div>

            <p className="mt-4 text-[11px] text-gray-500">
              These templates send a detailed instruction to the workflow planner. You can always refine the steps after the
              workflow is created.
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
