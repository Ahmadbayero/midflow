import type { Metadata } from 'next'

import TranscriptionToolLauncher from '@/components/tools/TranscriptionToolLauncher'

export const metadata: Metadata = {
  title: 'Transcribe Audio Online',
  description: 'Transcribe audio online with MidFlow using AI-powered speech recognition and timestamped segments.',
  alternates: {
    canonical: '/tools/transcription',
  },
  keywords: [
    'audio transcription',
    'transcribe audio online',
    'ai transcription',
    'speech to text',
  ],
}

export default function TranscriptionPage() {
  return <TranscriptionToolLauncher />
}
