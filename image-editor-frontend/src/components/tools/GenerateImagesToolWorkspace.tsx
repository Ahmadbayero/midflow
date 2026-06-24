'use client'

import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react'
import { useWorkflowStore } from '@/stores/workflowStore'
import { StepCard } from '@/components/workflow/StepCard'
import WorkflowControls from '@/components/workflow/WorkflowControls'
import { ResultsPanel } from '@/components/workflow/ResultsPanel'
import { useInpaint } from '@/hooks/useInpaint'
import { openSmartlink } from '@/components/ads/smartlink'
import { getEffectivePromptLineEntries } from '@/lib/promptLines'
import { cleanupLocalStatic } from '@/services/workflowService'
import { Step } from '@/types/workflow'
import { UploadedMediaFile } from '@/types/media'

function inferMimeTypeFromMedia(m: any): string {
  const rawPath = String(m?.serverFilePath || m?.uri || m?.url || '').toLowerCase()
  let path = rawPath
  try {
    const qIdx = path.indexOf('?')
    const hIdx = path.indexOf('#')
    const cutIdx = qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx >= 0 ? qIdx : hIdx
    if (cutIdx > 0) path = path.slice(0, cutIdx)
  } catch {}
  if (path.endsWith('.mp4') || path.endsWith('.webm') || path.endsWith('.mov') || path.endsWith('.m4v')) return 'video/mp4'
  if (path.endsWith('.mp3')) return 'audio/mpeg'
  if (path.endsWith('.wav')) return 'audio/wav'
  if (path.endsWith('.ogg')) return 'audio/ogg'
  if (path.endsWith('.m4a')) return 'audio/mp4'
  if (path.endsWith('.webp')) return 'image/webp'
  if (path.endsWith('.jpg') || path.endsWith('.jpeg')) return 'image/jpeg'
  if (path.endsWith('.png')) return 'image/png'
  const raw = (m && (m.type || m.mime_type)) as string | undefined
  if (raw && typeof raw === 'string' && raw.trim().length > 0) return raw
  return 'image/png'
}

function getMediaSource(media: UploadedMediaFile | null | undefined): string {
  return String(media?.serverFilePath || media?.url || media?.before_url || '').trim()
}

export default function GenerateImagesToolWorkspace() {
  const slug = 'generate-images'
  const workflowId = useMemo(() => {
    const sessionId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    return `public-tool-session:${slug}:${sessionId}`
  }, [slug])
  const stepId = useMemo(() => `step_${slug.replace(/-/g, '_')}`, [slug])

  const generateStep = useMemo<Step>(
    () => ({
      id: stepId,
      title: 'Generate Images',
      header_title: 'Generate Images',
      description: 'Generate images from a text prompt.',
      component_type: 'button_action',
      required_parameters: [
        { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
        { key: 'model_id', label: 'Model', default_value: 'bytedance/seedream-4' },
        { key: 'prompt', label: 'Prompt', default_value: '' },
      ],
      media_type: 'image',
      origin: 'manual',
    }),
    [stepId],
  )

  const clearWorkflow = useWorkflowStore((s) => s.clearWorkflow)
  const setWorkflowId = useWorkflowStore((s) => s.setWorkflowId)
  const setWorkflowName = useWorkflowStore((s) => s.setWorkflowName)
  const setSteps = useWorkflowStore((s) => s.setSteps)
  const steps = useWorkflowStore((s) => s.steps)
  const stepInputValues = useWorkflowStore((s) => s.stepInputValues)
  const setStepInputValue = useWorkflowStore((s) => s.setStepInputValue)
  const generatedPathsRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    clearWorkflow()
    setWorkflowId(workflowId)
    setWorkflowName('Generate Images')
    setSteps([generateStep])
    return () => {
      clearWorkflow()
      try {
        const paths = Array.from(generatedPathsRef.current).filter((p): p is string => typeof p === 'string')
        if (paths.length > 0) {
          cleanupLocalStatic(paths).catch(() => {})
        }
      } catch {}
    }
  }, [clearWorkflow, setWorkflowId, setWorkflowName, setSteps, generateStep, workflowId])

  const [isActionLoading, setIsActionLoading] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [executionStatus, setExecutionStatus] = useState<'running' | 'success' | 'error' | null>(null)
  const [generatedMedia, setGeneratedMedia] = useState<UploadedMediaFile[]>([])
  const [activeMediaId, setActiveMediaId] = useState<string | null>(null)
  const [resultsCount, setResultsCount] = useState(1)
  const [excludedPromptLineIndexes, setExcludedPromptLineIndexes] = useState<Set<number>>(new Set())

  const { runTextToImage } = useInpaint('image')

  const currentStep = steps[0] || generateStep
  const inputs = stepInputValues[stepId] || {}

  const modelPickerUsedRef = useRef(false)
  const handleInputChange = useCallback(
    (key: string, value: string) => {
      if ((key === 'provider_id' || key === 'model_id') && !modelPickerUsedRef.current) {
        modelPickerUsedRef.current = true
        openSmartlink()
      }
      setStepInputValue(stepId, key, value)
    },
    [setStepInputValue, stepId],
  )

  const handleActionClick = useCallback(async (executionOptions?: { regenTargetMediaId?: string }) => {
    const rawPrompt: string = inputs.prompt || ''
    if (!rawPrompt.trim()) {
      setActionError('Please enter a prompt')
      return
    }
    const effectivePromptEntries = getEffectivePromptLineEntries(rawPrompt, excludedPromptLineIndexes)
    if (effectivePromptEntries.length === 0) {
      setActionError('All prompt lines are excluded. Include at least one prompt.')
      setExecutionStatus('error')
      return
    }
    const effectivePrompt = effectivePromptEntries[0]?.text || rawPrompt.trim()
    const regenTargetMedia = executionOptions?.regenTargetMediaId
      ? generatedMedia.find((media) => String(media.id) === String(executionOptions.regenTargetMediaId)) || null
      : null
    const regenSourceUri = getMediaSource(regenTargetMedia)
    const promptForExecution = effectivePrompt
    const providerId = inputs.provider_id || 'replicate'
    const modelId = inputs.model_id || 'bytedance/seedream-4'
    const chainEnabled = String(inputs.chain_prompts || '').toLowerCase() === 'true'

    setIsActionLoading(true)
    setActionError(null)
    setExecutionStatus('running')

    try {
      const { provider_id: _providerId, model_id: _modelId, prompt: _prompt, chain_prompts: _chain, ...restInputs } = inputs
      const options = { ...restInputs }

      const genStamp = Date.now()
      const randSuffix = Math.random().toString(36).slice(2, 8)
      const generationGroup = `${genStamp}_${randSuffix}`

      const buildExecution = (includeInitImage: boolean) => {
        if (regenTargetMedia) {
          return {
            prompt: promptForExecution,
            sequential: false,
            items: [{
              output_uri: `/static/processed/${workflowId}/${genStamp}_${randSuffix}/0.png`,
              prompt: promptForExecution,
              ...(includeInitImage && regenSourceUri ? { init_image_uri: regenSourceUri } : {}),
            }],
          }
        }

        if (chainEnabled) {
          return {
            prompt: effectivePrompt,
            sequential: true,
            items: effectivePromptEntries.map(({ text }, idx: number) => ({
              output_uri: `/static/processed/${workflowId}/${genStamp}_${randSuffix}/${idx}.png`,
              prompt: text,
              init_from_prev: idx > 0,
            })),
          }
        }

        if (effectivePromptEntries.length > 1) {
          return {
            prompt: effectivePrompt,
            sequential: false,
            items: effectivePromptEntries.map(({ text }, idx: number) => ({
              output_uri: `/static/processed/${workflowId}/${genStamp}_${randSuffix}/${idx}.png`,
              prompt: text,
            })),
          }
        }

        const numberOfImages = Math.max(1, Math.min(Number(options.number_of_images) || 1, 10))
        return {
          prompt: effectivePrompt,
          sequential: false,
          items: Array.from({ length: numberOfImages }, (_v: undefined, i: number) => ({
            output_uri: `/static/processed/${workflowId}/${genStamp}_${randSuffix}/${i}.png`,
            prompt: effectivePrompt,
          })),
        }
      }

      let execution = buildExecution(Boolean(regenTargetMedia && regenSourceUri))
      let result = await runTextToImage({
        provider_id: providerId,
        model_id: modelId,
        prompt: execution.prompt,
        items: execution.items,
        workflow_id: workflowId,
        step_id: stepId,
        options,
        sequential: execution.sequential,
      })

      if (!result?.success) {
        const errorMessage = String((result as any)?.error || 'Image generation failed')
        if (regenTargetMedia) {
          const lower = errorMessage.toLowerCase()
          if (lower.includes('init image') || lower.includes('image input') || lower.includes('does not support') || lower.includes('image is required')) {
            throw new Error('This model does not support image-based regenerate. Choose a model that accepts an input image.')
          }
        }
        throw new Error(errorMessage)
      }

      const outputPaths = Array.isArray(result?.output_paths) ? result.output_paths : []
      const itemsContext = Array.isArray((result as any)?.items_context) ? (result as any).items_context : []
      const contextByOutputRef = new Map<string, any>()
      itemsContext.forEach((ctx: any) => {
        const outputUri = typeof ctx?.output_uri === 'string' ? ctx.output_uri : ''
        const outputPath = typeof ctx?.output_path === 'string' ? ctx.output_path : ''
        if (outputUri) contextByOutputRef.set(outputUri, ctx)
        if (outputPath) contextByOutputRef.set(outputPath, ctx)
      })
      if (outputPaths.length === 0) {
        throw new Error('No images were generated')
      }

      const timestamp = Date.now()
      const nextMedia: UploadedMediaFile[] = outputPaths.map((path, index) => {
        const name = `generated-${generationGroup}-${index + 1}.png`
        const type = inferMimeTypeFromMedia({ url: path })
        const itemCtx = contextByOutputRef.get(path)
        const fallbackItem = execution.items[Math.min(index, Math.max(execution.items.length - 1, 0))]
        const promptAtGeneration = typeof itemCtx?.prompt_at_generation === 'string' && itemCtx.prompt_at_generation.trim()
          ? itemCtx.prompt_at_generation.trim()
          : String(fallbackItem?.prompt || execution.prompt || '').trim()
        const initImageUri = typeof itemCtx?.init_image_path === 'string' && itemCtx.init_image_path.trim()
          ? itemCtx.init_image_path.trim()
          : typeof (fallbackItem as any)?.init_image_uri === 'string' && (fallbackItem as any).init_image_uri.trim()
            ? (fallbackItem as any).init_image_uri.trim()
            : undefined
        return {
          id: `generated-${timestamp}-${index}`,
          file: new File([], name, { type }),
          url: path,
          name,
          type,
          serverFilePath: path,
          before_url: initImageUri,
          gen_group: generationGroup,
          metadata: {
            source: 'generated',
            model_id: modelId,
            provider_id: providerId,
            prompt: rawPrompt,
            t2i_item_index: itemCtx?.item_index,
            t2i_prompt_index: itemCtx?.prompt_index,
            t2i_prompt_at_generation: promptAtGeneration,
            t2i_init_image_uri: initImageUri,
            source_media_id: regenTargetMedia?.id,
            step_id: stepId,
          },
        }
      })

      setGeneratedMedia((prev) => [...nextMedia, ...prev])
      nextMedia.forEach((m) => {
        if (m.serverFilePath) generatedPathsRef.current.add(m.serverFilePath)
        if (m.url) generatedPathsRef.current.add(m.url)
      })
      setExecutionStatus('success')
      if (nextMedia[0]?.id) {
        setActiveMediaId(nextMedia[0].id)
      }
    } catch (error: any) {
      console.error('[GenerateImagesTool] Generation failed:', error)
      setActionError(error?.message || 'Image generation failed')
      setExecutionStatus('error')
    } finally {
      setIsActionLoading(false)
    }
  }, [inputs, workflowId, stepId, runTextToImage, excludedPromptLineIndexes, generatedMedia])

  const handleTogglePromptLineExclusion = useCallback((index: number) => {
    setExcludedPromptLineIndexes((prev) => {
      const next = new Set(prev)
      if (next.has(index)) {
        next.delete(index)
      } else {
        next.add(index)
      }
      return next
    })
  }, [])

  const handleCancelExecution = useCallback(() => {
    setIsActionLoading(false)
    setExecutionStatus(null)
  }, [])

  const handleSetActiveMedia = useCallback((mediaId: string) => {
    setActiveMediaId((prev) => (prev === mediaId ? null : mediaId))
  }, [])

  const handleMediaToggleSelection = useCallback((mediaId: string) => {
    openSmartlink()
    setActiveMediaId((prev) => (prev === mediaId ? null : mediaId))
  }, [])

  const handleFileDelete = useCallback((mediaId: string) => {
    setGeneratedMedia((prev) => prev.filter((m) => m.id !== mediaId))
    setActiveMediaId((prev) => (prev === mediaId ? null : prev))
  }, [])

  const handleRegenerateMedia = useCallback(
    (mediaId: string) => {
      openSmartlink()
      void handleActionClick({ regenTargetMediaId: mediaId })
    },
    [handleActionClick],
  )

  const dropdownRef = useRef<HTMLDivElement>(null)

  if (!currentStep) {
    return null
  }

  const activeMediaFile = generatedMedia.find((m) => m.id === activeMediaId) || null

  return (
    <div className="flex flex-col h-full">
      <WorkflowControls
        currentRequest=""
        initialRequest=""
        workflowAction="create"
        isDropdownOpen={false}
        isLoading={false}
        isSaving={false}
        stepsCount={1}
        dropdownRef={dropdownRef}
        currentStepTitle={currentStep.title}
        onChangeRequest={() => {}}
        onPrimaryAction={() => {}}
        onToggleDropdown={() => {}}
        onSelectAction={() => {}}
        onSave={() => {}}
        onClearData={() => {}}
      />

      <div className="flex-1 min-h-0 overflow-y-auto">
        <ResultsPanel
          step={currentStep}
          mediaFilesForStep={generatedMedia}
          onMediaToggleSelection={handleMediaToggleSelection}
          onFileDelete={handleFileDelete}
          onRegenerateMedia={handleRegenerateMedia}
          onResultsCountChange={setResultsCount}
        />
      </div>

      <div className="shrink-0">
        <StepCard
          step={currentStep}
          stepNumber={1}
          isEditing={false}
          onEdit={() => {}}
          onSave={() => {}}
          onDelete={() => {}}
          inputValues={inputs}
          onInputChange={handleInputChange}
          onFilesChange={() => {}}
          onFileDelete={handleFileDelete}
          onMediaToggleSelection={handleMediaToggleSelection}
          onSetActiveMediaForStep={handleSetActiveMedia}
          onActionClick={() => {
            openSmartlink()
            void handleActionClick()
          }}
          onCancelExecution={handleCancelExecution}
          isActionLoading={isActionLoading}
          actionError={actionError}
          executionStatus={executionStatus}
          dockMode={true}
          hidePreview={true}
          resultsPanelColumnCount={resultsCount}
          mediaFilesForStep={generatedMedia}
          activeMediaFileForStep={activeMediaFile}
          inputMediaForStep={[]}
          excludedInputMediaIds={new Set()}
          onToggleInputMediaExclusion={() => {}}
          onReorderInputMedia={() => {}}
          excludedPromptLineIndexes={excludedPromptLineIndexes}
          onTogglePromptLineExclusion={handleTogglePromptLineExclusion}
          allSteps={[currentStep]}
        />
      </div>
    </div>
  )
}
