import type { Metadata } from 'next'

import Header from '@/components/Header'
import DashboardSidebar from '@/components/dashboard/DashboardSidebar'

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
    googleBot: {
      index: false,
      follow: false,
      'max-image-preview': 'none',
      'max-snippet': 0,
      'max-video-preview': 0,
    },
  },
}

export default function DashboardLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <main className="min-h-screen relative overflow-hidden" style={{ background: 'var(--editor-bg-primary)' }}>
      <div
        className="fixed inset-0 z-0"
        style={{
          background:
            'radial-gradient(ellipse 72% 42% at 18% 8%, rgba(157,185,211,0.08), transparent 58%), radial-gradient(ellipse 56% 34% at 82% 0%, rgba(185,214,239,0.06), transparent 60%), var(--editor-bg-primary)',
        }}
      />

      <Header />

      <div className="relative z-10 px-4 sm:px-6 lg:px-4 2xl:px-4 pt-8 pb-8">
        <div className="mx-auto w-full max-w-[1760px] flex flex-col lg:flex-row gap-5 lg:gap-6 xl:gap-8">
          <DashboardSidebar />
          <section className="min-w-0 flex-1 w-full lg:self-start">{children}</section>
        </div>
      </div>
    </main>
  )
}
