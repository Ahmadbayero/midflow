import type { Metadata } from 'next'

import SelectionToolWorkspace from '@/components/tools/SelectionToolWorkspace'

export const metadata: Metadata = {
  title: 'Remove Background from Image Online',
  description: 'Remove backgrounds from images online with MidFlow. Upload an image, select the subject, and export a clean cutout in seconds.',
  alternates: {
    canonical: '/tools/background-remover',
  },
  keywords: [
    'background remover',
    'remove background from image online',
    'transparent background maker',
    'ai background remover',
  ],
}

export default function BackgroundRemoverPage() {
  return (
    <SelectionToolWorkspace
      slug="background-remover"
      eyebrow="Image Cleanup Tool"
      title="Background Remover"
      description="Upload an image and remove the background with a dedicated Replicate model that works directly from the image, without requiring a manual mask first. You can still use the editor if you want to inspect or refine the result before downloading."
      selectionHint="This background remover does not require an object mask. Upload your image and run the action directly, or make a selection only if you want extra control."
      editorPrompt="Remove the background while preserving the main subject with clean, natural edges and transparent output."
      defaultTask="remove_background"
      defaultPrompt="Remove the background while preserving the main subject with clean, natural edges and transparent output."
      defaultProviderId="replicate"
      defaultModelId="851-labs/background-remover:a029dff38972b5fda4ec5d75d7d1cd25aeff621d2cf4946a41055d7db66b80bc"
      defaultActiveTool="select"
      selectionTaskPanelVisibility="hidden"
      allowedSelectionTasks={['remove_background']}
      visibleEditorTools={['select', 'object', 'crop']}
    />
  )
}
