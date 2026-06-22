import Script from 'next/script'

import { buildPublicToolMetadata, buildPublicToolStructuredData } from '@/lib/tools/seo'
import StyleVideoToolWorkspace from '@/components/tools/StyleVideoToolWorkspace'

export const metadata = buildPublicToolMetadata('style-video')

export default function StyleVideoToolPage() {
  return (
    <>
      <Script
        id="tool-structured-data-style-video"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildPublicToolStructuredData('style-video')),
        }}
      />
      <StyleVideoToolWorkspace />
    </>
  )
}
