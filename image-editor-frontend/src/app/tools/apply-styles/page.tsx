import Script from 'next/script'

import { buildPublicToolMetadata, buildPublicToolStructuredData } from '@/lib/tools/seo'
import ApplyStylesToolWorkspace from '@/components/tools/ApplyStylesToolWorkspace'

export const metadata = buildPublicToolMetadata('apply-styles')

export default function ApplyStylesPage() {
  return (
    <>
      <Script
        id="tool-structured-data-apply-styles"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildPublicToolStructuredData('apply-styles')),
        }}
      />
      <ApplyStylesToolWorkspace />
    </>
  )
}
