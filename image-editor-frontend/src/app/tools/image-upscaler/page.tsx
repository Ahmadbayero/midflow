import type { Metadata } from 'next'

import SelectionToolWorkspace from '@/components/tools/SelectionToolWorkspace'

export const metadata: Metadata = {
  title: 'Upscale Images Online',
  description: 'Upscale images online with MidFlow. Upload an image, draw a box around the region you want to enhance, and export a sharper high-resolution result.',
  alternates: {
    canonical: '/tools/image-upscaler',
  },
  keywords: [
    'image upscaler',
    'upscale image online',
    'ai image upscaler',
    'increase image resolution',
  ],
}

export default function ImageUpscalerPage() {
  return (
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
  )
}
