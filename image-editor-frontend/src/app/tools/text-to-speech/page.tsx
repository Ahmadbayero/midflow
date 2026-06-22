import Script from 'next/script'

import { buildPublicToolMetadata, buildPublicToolStructuredData } from '@/lib/tools/seo'
import TextToSpeechToolWorkspace from '@/components/tools/TextToSpeechToolWorkspace'

export const metadata = buildPublicToolMetadata('text-to-speech')

export default function TextToSpeechPage() {
  return (
    <>
      <Script
        id="tool-structured-data-text-to-speech"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildPublicToolStructuredData('text-to-speech')),
        }}
      />
      <TextToSpeechToolWorkspace />
    </>
  )
}
