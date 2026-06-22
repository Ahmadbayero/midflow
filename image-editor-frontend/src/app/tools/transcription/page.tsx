import Script from 'next/script'

import { buildPublicToolMetadata, buildPublicToolStructuredData } from '@/lib/tools/seo'
import TranscriptionToolLauncher from '@/components/tools/TranscriptionToolLauncher'

export const metadata = buildPublicToolMetadata('transcription')

export default function TranscriptionPage() {
  return (
    <>
      <Script
        id="tool-structured-data-transcription"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildPublicToolStructuredData('transcription')),
        }}
      />
      <TranscriptionToolLauncher />
    </>
  )
}
