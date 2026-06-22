export type PublicToolStatus = 'live' | 'signup_required'

export type PublicToolSlug =
  | 'background-remover'
  | 'image-upscaler'
  | 'transcription'
  | 'generate-images'
  | 'apply-styles'
  | 'generate-video'
  | 'style-video'
  | 'character-replacement'
  | 'lip-sync-video'
  | 'auto-caption'
  | 'text-to-speech'
  | 'analyze-reference-media'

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
    description: 'Remove photo backgrounds online for free with clean AI subject cutouts.',
    status: 'live',
  },
  {
    slug: 'image-upscaler',
    label: 'Image Upscaler',
    shortLabel: 'Image Upscaler',
    description: 'Upscale low-resolution images online and recover sharper detail with AI.',
    status: 'live',
  },
  {
    slug: 'transcription',
    label: 'Transcription',
    shortLabel: 'Transcription',
    description: 'Transcribe audio into timestamped text online for free with AI speech recognition.',
    status: 'live',
  },
  {
    slug: 'generate-images',
    label: 'Generate Images',
    shortLabel: 'Generate Images',
    description: 'Generate AI images from text prompts online for free in your browser.',
    status: 'live',
  },
  {
    slug: 'apply-styles',
    label: 'Apply Styles',
    shortLabel: 'Apply Styles',
    description: 'Apply AI styles to uploaded images online and create fast styled variations.',
    status: 'live',
  },
  {
    slug: 'generate-video',
    label: 'Generate Video',
    shortLabel: 'Generate Video',
    description: 'Generate AI video clips from text prompts online for free.',
    status: 'live',
  },
  // {
  //   slug: 'style-video',
  //   label: 'Style Video',
  //   shortLabel: 'Style Video',
  //   description: 'Turn still images into stylized AI video outputs online.',
  //   status: 'signup_required',
  // },
  {
    slug: 'character-replacement',
    label: 'Character Replacement',
    shortLabel: 'Character Replace',
    description: 'Replace a character in video with a reference image using AI motion control.',
    status: 'live',
  },
  {
    slug: 'lip-sync-video',
    label: 'Lip Sync Video',
    shortLabel: 'Lip Sync Video',
    description: 'Sync lip movements in video or portraits to an uploaded audio track with AI.',
    status: 'live',
  },
  {
    slug: 'auto-caption',
    label: 'Auto Caption',
    shortLabel: 'Auto Caption',
    description: 'Generate captions and subtitles for videos online for free.',
    status: 'live',
  },
  {
    slug: 'text-to-speech',
    label: 'Generate Voice',
    shortLabel: 'Generate Voice',
    description: 'Convert text into AI voice audio online for free.',
    status: 'live',
  },
  {
    slug: 'analyze-reference-media',
    label: 'Analyze Reference Media',
    shortLabel: 'Analyze Media',
    description: 'Analyze images and videos to generate prompt-ready creative direction with AI.',
    status: 'live',
  }
]

export function getPublicTool(slug: string): PublicToolDefinition | undefined {
  return PUBLIC_TOOLS.find((tool) => tool.slug === slug)
}
