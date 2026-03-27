import type { Step } from '@/types/workflow'

export type WorkflowDisplayStepKind =
  | 'upload'
  | 'analyze_video'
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
  generate: 'Generate images from text prompts.',
  style: 'Generate styled versions of your uploaded images.',
  editor: 'Open the editor and draw selections or masks.',
  upscale: 'Enhance and upscale images to higher resolution.',
  video_generate: 'Generate videos from text prompts.',
  video_style: 'Animate or stylize uploaded images into videos.',
  video_character_replace: 'Replace the character in a video using a reference image and motion control.',
  video_lipsync: 'Sync lip movements in an existing video to the provided audio track.',
  auto_caption: 'Automatically add captions or subtitles to your videos.',
  tts: 'Generate audio from text.',
  download: 'Download all generated results in one place.',
}

const TITLE_ALIASES: Record<WorkflowDisplayStepKind, string[]> = {
  upload: ['upload', 'upload images', 'upload reference media', 'upload media'],
  analyze_video: ['analyze reference media', 'analyze reference media (ai)', 'analyze reference video', 'analyze video (ai)'],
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
  generate: ['generate images from text prompts.'],
  style: ['generate styled versions of your uploaded images.'],
  editor: ['open the editor and draw selections or masks.'],
  upscale: ['enhance and upscale images to higher resolution.'],
  video_generate: ['generate videos from text prompts.'],
  video_style: ['animate or stylize uploaded images into videos.'],
  video_character_replace: [
    'replace the character in a video using a reference image and kling motion control.',
    'replace the character in a video using a reference image and motion control.',
  ],
  video_lipsync: [
    'sync lip movements in an existing video to the provided audio track using ai lip sync models.',
    'sync lip movements in an existing video to the provided audio track.',
  ],
  auto_caption: [
    'automatically add captions/subtitles to your uploaded videos.',
    'automatically add captions/subtitles to your videos.',
    'automatically add captions or subtitles to your videos.',
  ],
  tts: ['generate audio from text using ai voices.', 'generate audio from text.'],
  download: ['download all generated images as a batch.', 'download all generated results in one place.'],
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
  if (paramKeySet.has('max_scenes') && (paramKeySet.has('brand_description') || paramKeySet.has('target_audience'))) return 'analyze_video'
  if (paramKeySet.has('voice_id') && paramKeySet.has('text')) return 'tts'
  if (title.includes('character replacement') || description.includes('character replacement') || id.includes('video_character_replace')) return 'video_character_replace'
  if (title.includes('lip sync') || title.includes('lipsync') || description.includes('lip sync') || description.includes('lipsync') || id.includes('video_lipsync')) return 'video_lipsync'
  if (title.includes('auto caption') || title.includes('auto-caption') || description.includes('auto caption') || description.includes('auto-caption') || title.includes('subtitle') || description.includes('subtitle')) return 'auto_caption'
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
