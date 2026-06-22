import type { Metadata } from 'next'

import { PUBLIC_TOOLS, type PublicToolSlug } from '@/lib/tools/catalog'

const SITE_URL = 'https://midflow.ai'
const OG_IMAGE = '/showcase/Prompt_chaining.png'
const TOOLS_INDEX_TITLE = 'Free AI Tools Online'
const TOOLS_INDEX_DESCRIPTION = 'Use free AI tools online for background removal, image upscaling, audio transcription, text to image, video generation, lip sync, captions, text to speech, and more. No signup required.'
const INDEX_ROBOTS: NonNullable<Metadata['robots']> = {
  index: true,
  follow: true,
  googleBot: {
    index: true,
    follow: true,
    'max-image-preview': 'large',
    'max-snippet': -1,
    'max-video-preview': -1,
  },
}

type PublicToolSeoEntry = {
  title: string
  description: string
  keywords: string[]
}

const PUBLIC_TOOL_SEO: Record<PublicToolSlug, PublicToolSeoEntry> = {
  'background-remover': {
    title: 'Free AI Background Remover Online',
    description: 'Remove backgrounds from images online for free with MidFlow. Upload a photo, isolate the subject, and export a clean transparent cutout in seconds.',
    keywords: ['free background remover', 'ai background remover', 'remove background online', 'transparent background maker', 'image cutout tool'],
  },
  'image-upscaler': {
    title: 'Free AI Image Upscaler Online',
    description: 'Upscale images online for free with MidFlow. Improve resolution, sharpen details, and enhance photos with an AI image upscaler in your browser.',
    keywords: ['free image upscaler', 'upscale image online', 'ai image upscaler', 'increase image resolution', 'photo enhancer'],
  },
  transcription: {
    title: 'Free Audio Transcription Tool Online',
    description: 'Transcribe audio to text online for free with MidFlow. Upload speech, interviews, meetings, or voice notes and get timestamped AI transcripts fast.',
    keywords: ['free transcription tool', 'transcribe audio online', 'speech to text', 'ai transcription', 'audio to text'],
  },
  'generate-images': {
    title: 'Free AI Image Generator Online',
    description: 'Generate images from text prompts online for free with MidFlow. Create AI art, product concepts, marketing visuals, and creative image variations instantly.',
    keywords: ['free ai image generator', 'text to image online', 'generate images from text', 'ai art generator', 'image creator'],
  },
  'apply-styles': {
    title: 'Free AI Style Transfer for Images',
    description: 'Apply AI styles to images online for free with MidFlow. Upload your photos, enter a style prompt, and generate stylized image variations instantly.',
    keywords: ['free style transfer', 'ai image styling', 'stylize image online', 'image to image ai', 'apply styles to images'],
  },
  'generate-video': {
    title: 'Free AI Video Generator Online',
    description: 'Generate videos from text prompts online for free with MidFlow. Turn ideas into AI video clips directly in your browser.',
    keywords: ['free ai video generator', 'text to video online', 'generate video from prompt', 'ai video creation', 'video generator'],
  },
  'style-video': {
    title: 'Free AI Image to Video Styling Tool',
    description: 'Turn images into stylized AI videos online for free with MidFlow. Upload visuals, apply motion and style, and generate short video outputs fast.',
    keywords: ['free image to video', 'ai video styling', 'animate image online', 'stylize video with ai', 'image to video tool'],
  },
  'character-replacement': {
    title: 'Free AI Character Replacement Tool',
    description: 'Replace a character in video with AI for free using MidFlow. Upload a source clip and reference image to generate controlled character swaps online.',
    keywords: ['free character replacement', 'replace person in video', 'ai character swap', 'video character replacement', 'reference image video edit'],
  },
  'lip-sync-video': {
    title: 'Free AI Lip Sync Video Tool',
    description: 'Sync lip movements to audio online for free with MidFlow. Upload a video or portrait image, add audio, and generate AI lip sync in your browser.',
    keywords: ['free lip sync tool', 'ai lip sync video', 'sync audio to video face', 'talking photo generator', 'lip sync online'],
  },
  'auto-caption': {
    title: 'Free Auto Caption Generator for Video',
    description: 'Add captions and subtitles to video online for free with MidFlow. Upload a clip and generate readable AI captions fast.',
    keywords: ['free auto caption generator', 'video captions online', 'add subtitles to video', 'ai caption tool', 'subtitle generator'],
  },
  'text-to-speech': {
    title: 'Free AI Text to Speech Generator',
    description: 'Convert text to speech online for free with MidFlow. Generate AI voice audio for scripts, videos, ads, and narration directly in your browser.',
    keywords: ['free text to speech', 'ai voice generator', 'text to speech online', 'voice synthesis tool', 'generate speech from text'],
  },
  'analyze-reference-media': {
    title: 'Free Reference Media Analyzer for Prompts',
    description: 'Analyze reference images and videos online for free with MidFlow. Upload media and generate prompt-ready insights for image and video creation workflows.',
    keywords: ['reference image analyzer', 'video prompt analyzer', 'ai media analysis', 'prompt generation from image', 'reference media tool'],
  },
}

export const toolsIndexMetadata: Metadata = {
  title: TOOLS_INDEX_TITLE,
  description: TOOLS_INDEX_DESCRIPTION,
  alternates: {
    canonical: '/tools',
  },
  keywords: [
    'free ai tools',
    'free ai image tools',
    'free ai video tools',
    'free ai audio tools',
    'background remover online',
    'image upscaler online',
    'text to image online',
    'text to video online',
    'lip sync video online',
    'transcription tool online',
  ],
  robots: INDEX_ROBOTS,
  openGraph: {
    type: 'website',
    url: `${SITE_URL}/tools`,
    title: `${TOOLS_INDEX_TITLE} | MidFlow`,
    description: TOOLS_INDEX_DESCRIPTION,
    images: [
      {
        url: OG_IMAGE,
        alt: 'MidFlow free AI tools',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: `${TOOLS_INDEX_TITLE} | MidFlow`,
    description: TOOLS_INDEX_DESCRIPTION,
    images: [OG_IMAGE],
  },
}

export function buildPublicToolMetadata(slug: PublicToolSlug): Metadata {
  const seo = PUBLIC_TOOL_SEO[slug]

  return {
    title: seo.title,
    description: seo.description,
    alternates: {
      canonical: `/tools/${slug}`,
    },
    keywords: seo.keywords,
    robots: INDEX_ROBOTS,
    openGraph: {
      type: 'website',
      url: `${SITE_URL}/tools/${slug}`,
      title: `${seo.title} | MidFlow`,
      description: seo.description,
      images: [
        {
          url: OG_IMAGE,
          alt: seo.title,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: `${seo.title} | MidFlow`,
      description: seo.description,
      images: [OG_IMAGE],
    },
  }
}

export function buildPublicToolStructuredData(slug: PublicToolSlug) {
  const seo = PUBLIC_TOOL_SEO[slug]
  const tool = PUBLIC_TOOLS.find((t) => t.slug === slug)

  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: `${seo.title} | MidFlow`,
    applicationCategory: 'MultimediaApplication',
    operatingSystem: 'Web',
    url: `${SITE_URL}/tools/${slug}`,
    description: seo.description,
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'USD',
    },
    isAccessibleForFree: true,
    publisher: {
      '@type': 'Organization',
      name: 'MidFlow',
      url: SITE_URL,
    },
    ...(tool
      ? {
          subjectOf: {
            '@type': 'WebPage',
            url: `${SITE_URL}/tools`,
            name: 'MidFlow Free AI Tools',
          },
        }
      : {}),
  }
}

export function getToolsIndexStructuredData() {
  const liveTools = PUBLIC_TOOLS.filter((tool) => tool.status === 'live')

  return [
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: 'MidFlow Free AI Tools',
      url: `${SITE_URL}/tools`,
      description: TOOLS_INDEX_DESCRIPTION,
      isPartOf: {
        '@type': 'WebSite',
        name: 'MidFlow',
        url: SITE_URL,
      },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: 'Free AI tools by MidFlow',
      itemListOrder: 'https://schema.org/ItemListOrderAscending',
      numberOfItems: liveTools.length,
      itemListElement: liveTools.map((tool, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        url: `${SITE_URL}/tools/${tool.slug}`,
        name: tool.label,
        description: tool.description,
      })),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: [
        {
          '@type': 'Question',
          name: 'Are MidFlow free tools really free to use?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Yes. MidFlow free tools can be used without signup. Ads on the public tool pages help cover compute costs.',
          },
        },
        {
          '@type': 'Question',
          name: 'Which free AI tools can I use on MidFlow?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'You can use free tools for background removal, image upscaling, transcription, text to image, video generation, lip sync, auto captions, text to speech, and more.',
          },
        },
        {
          '@type': 'Question',
          name: 'What do I get if I sign up for MidFlow Studio?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Signing up unlocks the full MidFlow Studio with ad-free usage, multi-step workflows, project saving, publishing, and advanced creative tools.',
          },
        },
      ],
    },
  ]
}
