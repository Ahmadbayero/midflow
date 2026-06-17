import type { Metadata } from 'next'

import ToolSignupGate from '@/components/tools/ToolSignupGate'

export const metadata: Metadata = {
  title: 'Image to Video',
  description: 'Sign up to access image-to-video generation inside the full MidFlow workflow builder.',
  alternates: {
    canonical: '/tools/image-to-video',
  },
}

export default function ImageToVideoPage() {
  return (
    <ToolSignupGate
      slug="image-to-video"
      eyebrow="Full App Tool"
      title="Image to Video lives inside the full workflow builder"
      description="Turn still images into motion clips, combine them with other steps, and reuse them in larger workflows once you create an account."
    />
  )
}
