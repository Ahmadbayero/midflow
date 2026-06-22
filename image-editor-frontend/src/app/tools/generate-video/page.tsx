import Script from 'next/script'

import { buildPublicToolMetadata, buildPublicToolStructuredData } from '@/lib/tools/seo'
import GenerateVideoToolWorkspace from '@/components/tools/GenerateVideoToolWorkspace'

export const metadata = buildPublicToolMetadata('generate-video')

export default function GenerateVideoToolPage() {
  return (
    <>
      <Script
        id="tool-structured-data-generate-video"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildPublicToolStructuredData('generate-video')),
        }}
      />
      <GenerateVideoToolWorkspace />
    </>
  )
}
