import type { Metadata } from 'next'

import Header from '@/components/Header'
import ToolsSidebar from '@/components/tools/ToolsSidebar'
import BannerAdModal from '@/components/ads/BannerAdModal'
import SocialBar from '@/components/ads/SocialBar'

export const metadata: Metadata = {
  title: 'Free AI Tools Online',
  description: 'Explore MidFlow free AI tools for image editing, video generation, captions, transcription, text to speech, and more. Use them online without signup.',
  alternates: {
    canonical: '/tools',
  },
  keywords: [
    'free ai tools',
    'free image editing tools',
    'free video editing tools',
    'free transcription tools',
    'free text to speech tools',
  ],
  robots: {
    index: true,
    follow: true,
  },
}

export default function ToolsLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <main className="lg:h-screen lg:flex lg:flex-col lg:overflow-hidden" style={{ background: 'var(--editor-bg-primary)' }}>
      <Header />

      <div className="lg:flex-1 lg:min-h-0 lg:overflow-hidden px-4 sm:px-6 lg:px-4 2xl:px-4 pt-2 pb-0">
        <div className="mx-auto lg:h-full w-full max-w-[1760px] flex flex-col lg:flex-row gap-5 lg:gap-6 xl:gap-8 items-start">
          <ToolsSidebar />
          <section className="min-w-0 flex-1 w-full lg:h-full lg:overflow-y-auto">{children}</section>
        </div>
      </div>

      <BannerAdModal />
      <SocialBar />
    </main>
  )
}
