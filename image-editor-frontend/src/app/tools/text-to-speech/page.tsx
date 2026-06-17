import type { Metadata } from 'next'

import ToolSignupGate from '@/components/tools/ToolSignupGate'

export const metadata: Metadata = {
  title: 'Text to Speech',
  description: 'Sign up to access text-to-speech generation inside the full MidFlow workflow builder.',
  alternates: {
    canonical: '/tools/text-to-speech',
  },
}

export default function TextToSpeechPage() {
  return (
    <ToolSignupGate
      slug="text-to-speech"
      eyebrow="Full App Tool"
      title="Text to Speech is available in the full workflow builder"
      description="Generate voiceovers, combine them with video steps, and manage your audio workflows after signing up for the full MidFlow experience."
    />
  )
}
