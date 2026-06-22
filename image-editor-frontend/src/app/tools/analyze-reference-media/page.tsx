import Script from 'next/script'

import { buildPublicToolMetadata, buildPublicToolStructuredData } from '@/lib/tools/seo'
import AnalyzeReferenceMediaToolWorkspace from '@/components/tools/AnalyzeReferenceMediaToolWorkspace'

export const metadata = buildPublicToolMetadata('analyze-reference-media')

export default function AnalyzeReferenceMediaPage() {
  return (
    <>
      <Script
        id="tool-structured-data-analyze-reference-media"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildPublicToolStructuredData('analyze-reference-media')),
        }}
      />
      <AnalyzeReferenceMediaToolWorkspace />
    </>
  )
}
