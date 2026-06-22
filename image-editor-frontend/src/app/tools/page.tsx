import Script from 'next/script'

import ToolsLandingClient from '@/components/tools/ToolsLandingClient'
import { getToolsIndexStructuredData, toolsIndexMetadata } from '@/lib/tools/seo'

export const metadata = toolsIndexMetadata

export default function ToolsIndexPage() {
  const structuredData = getToolsIndexStructuredData()

  return (
    <>
      <Script
        id="tools-index-structured-data"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(structuredData),
        }}
      />
      <ToolsLandingClient />
    </>
  )
}
