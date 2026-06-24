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
  return 'video/mp4'
}

export default function GenerateVideoToolWorkspace() {
  const slug = 'generate-video'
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
      title: 'Generate Video',
      header_title: 'Generate Video',
      description: 'Generate videos from a text prompt.',
      component_type: 'button_action',
      required_parameters: [
        { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
        { key: 'model_id', label: 'Model', default_value: 'google/veo-3.1-fast' },
        { key: 'prompt', label: 'Prompt', default_value: '' },
      ],
      media_type: 'video',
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
    setWorkflowName('Generate Video')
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

  const { runTextToVideo } = useInpaint('video')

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

  const handleActionClick = useCallback(async () => {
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
    const providerId = inputs.provider_id || 'replicate'
    const modelId = inputs.model_id || 'google/veo-3.1-fast'

    setIsActionLoading(true)
    setActionError(null)
    setExecutionStatus('running')

    try {
      const { provider_id: _providerId, model_id: _modelId, prompt: _prompt, chain_prompts: _chain, ...restInputs } = inputs
      const options = { ...restInputs }

      const genStamp = Date.now()
      const randSuffix = Math.random().toString(36).slice(2, 8)
      const generationGroup = `${genStamp}_${randSuffix}`

      const items = effectivePromptEntries.map(({ text }, index: number) => ({
        output_uri: `/static/processed/${workflowId}/${generationGroup}/${index}.mp4`,
        prompt: text,
      }))

      const result = await runTextToVideo({
        provider_id: providerId,
        model_id: modelId,
        prompt: effectivePrompt,
        items,
        workflow_id: workflowId,
        step_id: stepId,
        options,
      })

      if (!result?.success) {
        throw new Error((result as any)?.error || 'Video generation failed')
      }

      const outputPaths = Array.isArray(result?.output_paths) ? result.output_paths : []
      if (outputPaths.length === 0) {
        throw new Error('No videos were generated')
      }

      const timestamp = Date.now()
      const nextMedia: UploadedMediaFile[] = outputPaths.map((path, index) => {
        const name = `generated-${generationGroup}-${index + 1}.mp4`
        const type = inferMimeTypeFromMedia({ url: path })
        return {
          id: `generated-${timestamp}-${index}`,
          file: new File([], name, { type }),
          url: path,
          name,
          type,
          serverFilePath: path,
          gen_group: generationGroup,
          metadata: {
            source: 'generated',
            model_id: modelId,
            provider_id: providerId,
            prompt: rawPrompt,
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
      console.error('[GenerateVideoTool] Generation failed:', error)
      setActionError(error?.message || 'Video generation failed')
      setExecutionStatus('error')
    } finally {
      setIsActionLoading(false)
    }
  }, [inputs, workflowId, stepId, runTextToVideo, excludedPromptLineIndexes])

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
    (_mediaId: string) => {
      openSmartlink()
      void handleActionClick()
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
