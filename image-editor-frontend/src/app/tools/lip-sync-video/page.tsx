import Script from 'next/script'

import { buildPublicToolMetadata, buildPublicToolStructuredData } from '@/lib/tools/seo'
import LipSyncVideoToolWorkspace from '@/components/tools/LipSyncVideoToolWorkspace'

export const metadata = buildPublicToolMetadata('lip-sync-video')

export default function LipSyncVideoPage() {
  return (
    <>
      <Script
        id="tool-structured-data-lip-sync-video"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildPublicToolStructuredData('lip-sync-video')),
        }}
      />
      <LipSyncVideoToolWorkspace />
    </>
  )
}
