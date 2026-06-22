import Script from 'next/script'

import { buildPublicToolMetadata, buildPublicToolStructuredData } from '@/lib/tools/seo'
import AutoCaptionToolWorkspace from '@/components/tools/AutoCaptionToolWorkspace'

export const metadata = buildPublicToolMetadata('auto-caption')

export default function AutoCaptionPage() {
  return (
    <>
      <Script
        id="tool-structured-data-auto-caption"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildPublicToolStructuredData('auto-caption')),
        }}
      />
      <AutoCaptionToolWorkspace />
    </>
  )
}
