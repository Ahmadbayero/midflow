import type { Step } from '@/types/workflow'
import { getActiveTtsProviderName, getDefaultTtsModelId } from '@/lib/tts/provider'

export type WorkflowDisplayStepKind =
  | 'upload'
  | 'analyze_video'
  | 'chat_agent'
  | 'generate'
  | 'style'
  | 'editor'
  | 'upscale'
  | 'video_generate'
  | 'video_style'
  | 'video_character_replace'
  | 'video_lipsync'
  | 'auto_caption'
  | 'tts'
  | 'download'

const STEP_TITLES: Record<WorkflowDisplayStepKind, string> = {
  upload: 'Upload Media',
  analyze_video: 'Analyze Reference Media',
  chat_agent: 'Story Chat Agent',
  generate: 'Generate Images',
  style: 'Apply Styles',
  editor: 'Make Selection',
  upscale: 'Upscale Images',
  video_generate: 'Generate Video',
  video_style: 'Style Video',
  video_character_replace: 'Character Replacement',
  video_lipsync: 'Lip Sync Video',
  auto_caption: 'Auto Caption Video',
  tts: 'Generate Voice',
  download: 'Download Results',
}

const STEP_DESCRIPTIONS: Record<WorkflowDisplayStepKind, string> = {
  upload: 'Upload one or more media files to use in this workflow.',
  analyze_video: 'Analyze reference media into structured prompts for downstream generation.',
  chat_agent: 'Chat to rewrite the story, script, and downstream prompts before applying changes.',
  generate: 'Generate images from text prompts.',
  style: 'Generate styled versions of uploaded or generated images.',
  editor: 'Open the editor and draw selections or masks.',
  upscale: 'Enhance and upscale images to higher resolution.',
  video_generate: 'Generate videos from text prompts.',
  video_style: 'Animate or stylize uploaded images into videos.',
  video_character_replace: 'Replace the character in a video using a reference image and motion control.',
  video_lipsync: 'Sync lip movements to the provided audio track using either an image or a video, depending on the selected model.',
  auto_caption: 'Automatically add captions or subtitles to your videos.',
  tts: 'Generate audio from text.',
  download: 'Download all generated results in one place.',
}

const TITLE_ALIASES: Record<WorkflowDisplayStepKind, string[]> = {
  upload: ['upload', 'upload images', 'upload reference media', 'upload media'],
  analyze_video: ['analyze reference media', 'analyze reference media (ai)', 'analyze reference video', 'analyze video (ai)'],
  chat_agent: ['story chat agent', 'chat agent', 'story rewrite agent', 'prompt rewrite agent'],
  generate: ['generate', 'generate (ai)', 'generate images', 'generate images (ai)'],
  style: ['style', 'style (ai)', 'stylize', 'stylize (ai)', 'apply styles', 'apply styles (ai)'],
  editor: ['editor', 'make selection', 'make selection (editor)'],
  upscale: ['upscale', 'upscale (ai)', 'upscale images', 'upscale images (ai)'],
  video_generate: ['generate video', 'generate video (ai)'],
  video_style: ['style video', 'style video (ai)'],
  video_character_replace: ['character replacement', 'character replacement (kling)'],
  video_lipsync: ['lip sync video', 'lip sync video (ai)', 'lipsync video', 'lipsync video (ai)'],
  auto_caption: ['auto caption video', 'auto caption video (ai)', 'auto caption videos', 'auto caption videos (ai)', 'autocaption'],
  tts: ['generate voice', 'generate voice (ai)'],
  download: ['download', 'download results'],
}

const DESCRIPTION_ALIASES: Record<WorkflowDisplayStepKind, string[]> = {
  upload: [
    'upload one or more images to use in this workflow.',
    'upload one or more images to process.',
    'upload reference images or videos to analyze and turn into reusable prompts.',
    'upload one or more media files to use in this workflow.',
  ],
  analyze_video: [
    'analyze upstream reference media and auto-fill downstream image and video prompts.',
    'analyze reference media into structured prompts for downstream generation.',
  ],
  chat_agent: ['chat to rewrite the story, script, and downstream prompts before applying changes.'],
  generate: ['generate images from text prompts.'],
  style: ['generate styled versions of uploaded or generated images.'],
  editor: ['open the editor and draw selections or masks.'],
  upscale: ['enhance and upscale images to higher resolution.'],
  video_generate: ['generate videos from text prompts.'],
  video_style: ['animate or stylize uploaded images into videos.'],
  video_character_replace: [
    'replace the character in a video using a reference image and kling motion control.',
    'replace the character in a video using a reference image and motion control.',
  ],
  video_lipsync: [
    'sync lip movements to the provided audio track using ai lip sync models that accept either an image or a video.',
    'sync lip movements to the provided audio track using either an image or a video, depending on the selected model.',
  ],
  auto_caption: [
    'automatically add captions/subtitles to your uploaded videos.',
    'automatically add captions/subtitles to your videos.',
    'automatically add captions or subtitles to your videos.',
  ],
  tts: ['generate audio from text using ai voices.', 'generate audio from text.'],
  download: ['download all generated images as a batch.', 'download all generated results in one place.'],
}

const DEFAULT_REQUIRED_PARAMETERS: Partial<Record<WorkflowDisplayStepKind, Array<{ key: string; label: string; default_value?: string }>>> = {
  analyze_video: [
    { key: 'brand_description', label: 'Brand & Offer Description', default_value: '' },
    { key: 'target_audience', label: 'Target Audience', default_value: '' },
    { key: 'max_scenes', label: 'Max Scenes', default_value: '20' },
  ],
  generate: [
    { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
    { key: 'model_id', label: 'Model', default_value: 'bytedance/seedream-4' },
    { key: 'prompt', label: 'Prompt', default_value: '' },
  ],
  style: [
    { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
    { key: 'model_id', label: 'Model', default_value: 'bytedance/seedream-4' },
    { key: 'prompt', label: 'Prompt', default_value: '' },
  ],
  upscale: [
    { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
    { key: 'model_id', label: 'Model', default_value: 'philz1337x/clarity-upscaler' },
  ],
  video_generate: [
    { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
    { key: 'model_id', label: 'Model', default_value: 'google/veo-3.1-fast' },
    { key: 'prompt', label: 'Prompt', default_value: '' },
  ],
  video_style: [
    { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
    { key: 'model_id', label: 'Model', default_value: 'wan-video/wan-2.6-i2v' },
    { key: 'prompt', label: 'Prompt', default_value: '' },
  ],
  video_character_replace: [
    { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
    { key: 'model_id', label: 'Model', default_value: 'kwaivgi/kling-v2.6-motion-control' },
    { key: 'prompt', label: 'Prompt', default_value: '' },
  ],
  video_lipsync: [
    { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
    { key: 'model_id', label: 'Model', default_value: 'veed/fabric-1.0' },
  ],
  auto_caption: [
    { key: 'provider_id', label: 'Provider ID', default_value: 'replicate' },
    {
      key: 'model_id',
      label: 'Model ID',
      default_value: 'shreejalmaharjan-27/tiktok-short-captions:46bf1c12c77ad1782d6f87828d4d8ba4d48646b8e1271b490cb9e95ccdbc4504',
    },
  ],
  tts: [
    { key: 'voice_id', label: 'Voice ID', default_value: '' },
    { key: 'model_id', label: 'Model ID', default_value: getDefaultTtsModelId() },
    { key: 'text', label: 'Script', default_value: '' },
    { key: 'prompt', label: 'Style instructions', default_value: '' },
  ],
}

function normalizeText(value: string | null | undefined): string {
  return String(value || '')
    .replace(/\s*\(ai\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function stripAiSuffix(value: string | null | undefined): string {
  return String(value || '')
    .replace(/\s*\(ai\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeRequiredParameters(step?: Partial<Step> | null): Step['required_parameters'] {
  const rawParams = Array.isArray(step?.required_parameters) ? step?.required_parameters : []
  const normalized = rawParams
    .map((param) => {
      if (typeof param === 'string') {
        const key = String(param || '').trim()
        return key ? { key, label: key, default_value: '' } : null
      }
      if (!param || typeof param !== 'object') return null
      const key = String((param as any).key || '').trim()
      if (!key) return null
      return {
        ...param,
        key,
        label: String((param as any).label || key).trim(),
      }
    })
    .filter(Boolean) as Step['required_parameters']

  const kind = inferWorkflowDisplayStepKind({ ...step, required_parameters: normalized })
  const defaults = kind ? DEFAULT_REQUIRED_PARAMETERS[kind] || [] : []
  if (!defaults.length) return normalized

  const merged = normalized.map((param) => ({ ...param }))
  defaults.forEach((fallback) => {
    const index = merged.findIndex((param) => String(param?.key || '').trim().toLowerCase() === fallback.key)
    if (index === -1) {
      merged.push({ ...fallback })
      return
    }
    const current = merged[index]
    const currentLabel = String(current?.label || '').trim()
    const currentDefault = current?.default_value
    merged[index] = {
      ...current,
      key: String(current?.key || fallback.key).trim(),
      label: currentLabel || fallback.label,
      default_value:
        currentDefault !== undefined && String(currentDefault).trim() !== ''
          ? currentDefault
          : fallback.default_value,
    }
  })

  if (kind === 'tts' && getActiveTtsProviderName() === 'replicate') {
    const modelIndex = merged.findIndex((param) => String(param?.key || '').trim().toLowerCase() === 'model_id')
    if (modelIndex !== -1) {
      const currentValue = String(merged[modelIndex]?.default_value || '').trim().toLowerCase()
      if (currentValue.startsWith('eleven_') && !currentValue.includes('/')) {
        merged[modelIndex] = {
          ...merged[modelIndex],
          default_value: getDefaultTtsModelId(),
        }
      }
    }
  }

  return merged
}

export function inferWorkflowDisplayStepKind(step?: Partial<Step> | null): WorkflowDisplayStepKind | null {
  if (!step) return null

  const title = normalizeText(step.title)
  const description = normalizeText(step.description)
  const id = normalizeText(step.id)
  const componentType = step.component_type
  const mediaType = step.media_type
  const paramKeys = Array.isArray(step.required_parameters)
    ? step.required_parameters.map((item) => String(item?.key || '').trim().toLowerCase())
    : []
  const paramKeySet = new Set(paramKeys)

  if (componentType === 'upload' || title.startsWith('upload')) return 'upload'
  if (componentType === 'download' || title.includes('download')) return 'download'
  if (componentType === 'chat_agent') return 'chat_agent'
  if (paramKeySet.has('max_scenes') && (paramKeySet.has('brand_description') || paramKeySet.has('target_audience'))) return 'analyze_video'
  if (paramKeySet.has('voice_id') && paramKeySet.has('text')) return 'tts'
  if (title.includes('character replacement') || description.includes('character replacement') || id.includes('video_character_replace')) return 'video_character_replace'
  if (title.includes('lip sync') || title.includes('lipsync') || description.includes('lip sync') || description.includes('lipsync') || id.includes('video_lipsync')) return 'video_lipsync'
  if (title.includes('auto caption') || title.includes('auto-caption') || description.includes('auto caption') || description.includes('auto-caption') || title.includes('subtitle') || description.includes('subtitle')) return 'auto_caption'
  if (componentType === 'editor_input') return 'editor'
  if (componentType === 'button_action' && (step.requires_editor_input || step.editor_mode || title.includes('make selection') || title === 'editor')) return 'editor'
  if (componentType === 'button_action' && mediaType === 'video') {
    if (title.includes('style video') || description.includes('stylize') || id.includes('video_style')) return 'video_style'
    if (title.includes('generate video') || id.includes('video_generate')) return 'video_generate'
  }
  if (componentType === 'button_action' && (title.includes('analyze reference media') || title.includes('analyze video') || id.includes('analyze_video'))) return 'analyze_video'
  if (componentType === 'button_action' && (title.includes('upscale') || id.includes('upscale'))) return 'upscale'
  if (componentType === 'button_action' && ((title.includes('apply styles') || title === 'style' || title === 'stylize' || id.includes('style')) && !id.includes('video'))) return 'style'
  if (componentType === 'button_action' && (title.includes('generate images') || title === 'generate' || id.includes('generate'))) return 'generate'

  return null
}

export function getCanonicalStepTitle(kind: WorkflowDisplayStepKind): string {
  return STEP_TITLES[kind]
}

export function getCanonicalStepDescription(kind: WorkflowDisplayStepKind): string {
  return STEP_DESCRIPTIONS[kind]
}

export function normalizeStepTitle(step?: Partial<Step> | null): string {
  const rawTitle = stripAiSuffix(step?.title)
  const kind = inferWorkflowDisplayStepKind(step)
  if (!kind) return rawTitle
  if (!rawTitle || TITLE_ALIASES[kind].includes(normalizeText(rawTitle))) {
    return STEP_TITLES[kind]
  }
  return rawTitle
}

export function normalizeStepDescription(step?: Partial<Step> | null): string {
  const rawDescription = String(step?.description || '').replace(/\s+/g, ' ').trim()
  const kind = inferWorkflowDisplayStepKind(step)
  if (!kind) return rawDescription
  if (!rawDescription || DESCRIPTION_ALIASES[kind].includes(normalizeText(rawDescription))) {
    return STEP_DESCRIPTIONS[kind]
  }
  return rawDescription
}

export function getEditorCtaLabel(step?: Partial<Step> | null): string {
  const kind = inferWorkflowDisplayStepKind(step)
  const editorMode = normalizeText(step?.editor_mode)

  if (editorMode === 'crop_definition') return 'Crop | Timeline'
  if (editorMode === 'detection_verification') return 'Review Selections'
  if (
    editorMode === 'foreground_selection' ||
    editorMode === 'multi_area_selection' ||
    editorMode === 'generic_selection' ||
    kind === 'editor'
  ) {
    return 'Selections | Timeline'
  }

  return 'Open Editor'
}

export function normalizeWorkflowStep(step?: Step | null): Step {
  const next = { ...(step as Step) }
  next.required_parameters = normalizeRequiredParameters(step)

  const kind = inferWorkflowDisplayStepKind(next)
  if (kind && ['video_generate', 'video_style', 'video_character_replace', 'video_lipsync', 'auto_caption'].includes(kind) && !next.media_type) {
    next.media_type = 'video'
  }
  if (kind === 'tts' && !next.media_type) {
    next.media_type = 'audio'
  }

  if (kind === 'editor' || next.component_type === 'editor_input') {
    if (!next.requires_editor_input) {
      next.requires_editor_input = true
    }
    if (!next.editor_mode) {
      next.editor_mode = 'foreground_selection'
    }
  }

  return next
}

export function normalizeWorkflowSteps(steps?: Step[] | null): Step[] {
  if (!Array.isArray(steps)) return []
  return steps.map((step) => normalizeWorkflowStep(step))
}
