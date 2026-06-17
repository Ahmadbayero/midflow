import type { Metadata } from 'next'

import Header from '@/components/Header'
import ToolsSidebar from '@/components/tools/ToolsSidebar'

export const metadata: Metadata = {
  title: 'Editing Tools',
  description: 'Use MidFlow tools online for background removal, image upscaling, and audio transcription, or sign up to unlock the full workflow builder.',
}

export default function ToolsLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <main className="lg:h-screen lg:flex lg:flex-col lg:overflow-hidden" style={{ background: 'var(--editor-bg-primary)' }}>
      <Header />

      <div className="lg:flex-1 lg:min-h-0 lg:overflow-hidden px-4 sm:px-6 lg:px-4 2xl:px-4 pt-2 pb-8">
        <div className="mx-auto lg:h-full w-full max-w-[1760px] flex flex-col lg:flex-row gap-5 lg:gap-6 xl:gap-8 items-start">
          <ToolsSidebar />
          <section className="min-w-0 flex-1 w-full lg:h-full lg:overflow-y-auto">{children}</section>
        </div>
      </div>
    </main>
  )
}
