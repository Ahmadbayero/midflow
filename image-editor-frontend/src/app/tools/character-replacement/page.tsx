import Script from 'next/script'

import { buildPublicToolMetadata, buildPublicToolStructuredData } from '@/lib/tools/seo'
import CharacterReplacementToolWorkspace from '@/components/tools/CharacterReplacementToolWorkspace'

export const metadata = buildPublicToolMetadata('character-replacement')

export default function CharacterReplacementPage() {
  return (
    <>
      <Script
        id="tool-structured-data-character-replacement"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildPublicToolStructuredData('character-replacement')),
        }}
      />
      <CharacterReplacementToolWorkspace />
    </>
  )
}
