export type PublicToolStatus = 'live' | 'signup_required'

export type PublicToolSlug =
  | 'background-remover'
  | 'image-upscaler'
  | 'transcription'
  | 'generate-images'
  | 'analyze-reference-media'
  | 'apply-styles'
  | 'generate-video'
  | 'style-video'
  | 'character-replacement'
  | 'lip-sync-video'
  | 'auto-caption'
  | 'text-to-speech'

export interface PublicToolDefinition {
  slug: PublicToolSlug
  label: string
  shortLabel: string
  description: string
  status: PublicToolStatus
}

export const PUBLIC_TOOLS: PublicToolDefinition[] = [
  {
    slug: 'background-remover',
    label: 'Background Remover',
    shortLabel: 'Background Remover',
    description: 'Select the main subject and remove the background cleanly.',
    status: 'live',
  },
  {
    slug: 'image-upscaler',
    label: 'Image Upscaler',
    shortLabel: 'Image Upscaler',
    description: 'Increase image resolution and sharpen fine details.',
    status: 'live',
  },
  {
    slug: 'transcription',
    label: 'Transcription',
    shortLabel: 'Transcription',
    description: 'Transcribe audio into timestamped text with AI.',
    status: 'live',
  },
  {
    slug: 'generate-images',
    label: 'Generate Images',
    shortLabel: 'Generate Images',
    description: 'Generate images from text prompts in the full workflow builder.',
    status: 'signup_required',
  },
  {
    slug: 'analyze-reference-media',
    label: 'Analyze Reference Media',
    shortLabel: 'Analyze Media',
    description: 'Analyze uploaded media and generate prompts for downstream image and video steps.',
    status: 'signup_required',
  },
  {
    slug: 'apply-styles',
    label: 'Apply Styles',
    shortLabel: 'Apply Styles',
    description: 'Apply styles to uploaded or generated images inside the workflow builder.',
    status: 'signup_required',
  },
  {
    slug: 'generate-video',
    label: 'Generate Video',
    shortLabel: 'Generate Video',
    description: 'Generate videos from text prompts in the full workflow builder.',
    status: 'signup_required',
  },
  {
    slug: 'style-video',
    label: 'Style Video',
    shortLabel: 'Style Video',
    description: 'Stylize or animate video content inside the workflow builder.',
    status: 'signup_required',
  },
  {
    slug: 'character-replacement',
    label: 'Character Replacement',
    shortLabel: 'Character Replace',
    description: 'Replace the main character in a video with the full workflow builder.',
    status: 'signup_required',
  },
  {
    slug: 'lip-sync-video',
    label: 'Lip Sync Video',
    shortLabel: 'Lip Sync Video',
    description: 'Sync lip movements for uploaded video content inside the workflow builder.',
    status: 'signup_required',
  },
  {
    slug: 'auto-caption',
    label: 'Auto Caption',
    shortLabel: 'Auto Caption',
    description: 'Generate captions and subtitles inside the full workflow builder.',
    status: 'signup_required',
  },
  {
    slug: 'text-to-speech',
    label: 'Generate Voice',
    shortLabel: 'Generate Voice',
    description: 'Generate voice audio from text inside the full workflow builder.',
    status: 'signup_required',
  },
]

export function getPublicTool(slug: string): PublicToolDefinition | undefined {
  return PUBLIC_TOOLS.find((tool) => tool.slug === slug)
}
