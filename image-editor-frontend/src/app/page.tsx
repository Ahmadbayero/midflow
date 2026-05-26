import type { Metadata } from 'next'

import NewHomePageClient from '@/components/home/NewHomePageClient'

const siteUrl = 'https://midflow.ai'
const siteTitle = 'MidFlow | AI Workflow Builder for Image and Video Creation'
const siteDescription = 'Build AI image and video workflows with MidFlow. Generate, edit, stylize, lip-sync, caption, and export content in structured pipelines.'

export const metadata: Metadata = {
  title: siteTitle,
  description: siteDescription,
  alternates: {
    canonical: siteUrl,
  },
  keywords: [
    'AI workflow builder',
    'AI image workflows',
    'AI video workflows',
    'AI content pipeline',
    'AI lip sync workflows',
    'AI media creation',
  ],
  openGraph: {
    title: siteTitle,
    description: siteDescription,
    url: siteUrl,
    siteName: 'MidFlow',
    type: 'website',
    images: [
      {
        url: `${siteUrl}/showcase/Prompt_chaining.png`,
        alt: 'MidFlow AI workflow builder homepage',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: siteTitle,
    description: siteDescription,
    images: [`${siteUrl}/showcase/Prompt_chaining.png`],
  },
}

export default function HomePage() {
  return <NewHomePageClient />
}
