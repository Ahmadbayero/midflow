import Script from 'next/script'

import { buildPublicToolMetadata, buildPublicToolStructuredData } from '@/lib/tools/seo'
import GenerateImagesToolWorkspace from '@/components/tools/GenerateImagesToolWorkspace'

export const metadata = buildPublicToolMetadata('generate-images')

export default function GenerateImagesPage() {
  return (
    <>
      <Script
        id="tool-structured-data-generate-images"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildPublicToolStructuredData('generate-images')),
        }}
      />
      <GenerateImagesToolWorkspace />
    </>
  )
}
