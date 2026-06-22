import Script from 'next/script'

import { buildPublicToolMetadata, buildPublicToolStructuredData } from '@/lib/tools/seo'
import SelectionToolWorkspace from '@/components/tools/SelectionToolWorkspace'

export const metadata = buildPublicToolMetadata('image-upscaler')

export default function ImageUpscalerPage() {
  return (
    <>
      <Script
        id="tool-structured-data-image-upscaler"
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildPublicToolStructuredData('image-upscaler')),
        }}
      />
      <SelectionToolWorkspace
      slug="image-upscaler"
      eyebrow="Image Enhancement Tool"
      title="Image Upscaler"
      description="Upload an image and run the built-in upscale workflow to enhance the full image by default. If you only want to enhance one area, draw a box around that region first."
      selectionHint="Run the tool immediately to upscale the full image, or use the Box tool to limit the enhancement to a specific region."
      editorPrompt="Upscale the image to improve sharpness and detail while preserving a natural look. If a box is selected, only upscale that region."
      defaultTask="upscale"
      defaultPrompt=""
      defaultProviderId="replicate"
      defaultModelId="philz1337x/clarity-upscaler"
      defaultActiveTool="select"
      allowedSelectionTasks={['upscale']}
      visibleEditorTools={['select', 'rectangle', 'crop']}
    />
    </>
  )
}
