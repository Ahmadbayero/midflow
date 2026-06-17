import type { Metadata } from 'next'

import ToolSignupGate from '@/components/tools/ToolSignupGate'

export const metadata: Metadata = {
  title: 'Auto Caption',
  description: 'Sign up to access auto caption generation inside the full MidFlow workflow builder.',
  alternates: {
    canonical: '/tools/auto-caption',
  },
}

export default function AutoCaptionPage() {
  return (
    <ToolSignupGate
      slug="auto-caption"
      eyebrow="Full App Tool"
      title="Auto Caption is available in the full workflow builder"
      description="Generate captions and subtitles as part of your broader MidFlow workflows once you sign in and unlock the full toolset."
    />
  )
}
