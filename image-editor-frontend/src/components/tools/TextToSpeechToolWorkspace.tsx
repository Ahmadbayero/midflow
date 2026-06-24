'use client'

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { StepCard } from '@/components/workflow/StepCard'
import { ResultsPanel } from '@/components/workflow/ResultsPanel'
import WorkflowControls from '@/components/workflow/WorkflowControls'
import { useInpaint } from '@/hooks/useInpaint'
import { openSmartlink } from '@/components/ads/smartlink'
import { cleanupLocalStatic } from '@/services/workflowService'
import { useWorkflowStore } from '@/stores/workflowStore'
import { UploadedMediaFile } from '@/types/media'
import { Step } from '@/types/workflow'
import { getDefaultTtsModelId } from '@/lib/tts/provider'

function inferMimeTypeFromMedia(m: any): string {
  const rawPath = String(m?.serverFilePath || m?.uri || m?.url || '').toLowerCase()
  let path = rawPath
  try {
    const qIdx = path.indexOf('?')
    const hIdx = path.indexOf('#')
    const cutIdx = qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx >= 0 ? qIdx : hIdx
    if (cutIdx > 0) path = path.slice(0, cutIdx)
  } catch {}
  if (path.endsWith('.mp3')) return 'audio/mpeg'
  if (path.endsWith('.wav')) return 'audio/wav'
  if (path.endsWith('.m4a')) return 'audio/mp4'
  if (path.endsWith('.ogg')) return 'audio/ogg'
  const raw = (m && (m.type || m.mime_type)) as string | undefined
  if (raw && typeof raw === 'string' && raw.trim().length > 0) return raw
  return 'audio/mpeg'
}

export default function TextToSpeechToolWorkspace() {
  const slug = 'text-to-speech'
  const workflowId = useMemo(() => {
    const sessionId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    return `public-tool-session:${slug}:${sessionId}`
  }, [slug])
  const stepId = useMemo(() => `step_${slug.replace(/-/g, '_')}`, [slug])

  const defaultModel = getDefaultTtsModelId()

  const ttsStep = useMemo<Step>(
    () => ({
      id: stepId,
      title: 'Generate Voice',
      header_title: 'Generate Voice',
      description: 'Generate voice audio from text using AI text-to-speech.',
      component_type: 'button_action',
      required_parameters: [
        { key: 'voice_id', label: 'Voice ID', default_value: '' },
        { key: 'model_id', label: 'Model ID', default_value: defaultModel },
        { key: 'text', label: 'Script', default_value: '' },
        { key: 'prompt', label: 'Style instructions', default_value: '' },
      ],
      media_type: 'audio',
      origin: 'manual',
    }),
    [stepId, defaultModel],
  )

  const clearWorkflow = useWorkflowStore((s) => s.clearWorkflow)
  const setWorkflowId = useWorkflowStore((s) => s.setWorkflowId)
  const setWorkflowName = useWorkflowStore((s) => s.setWorkflowName)
  const setSteps = useWorkflowStore((s) => s.setSteps)
  const steps = useWorkflowStore((s) => s.steps)
  const stepInputValues = useWorkflowStore((s) => s.stepInputValues)
  const setStepInputValue = useWorkflowStore((s) => s.setStepInputValue)

  const [generatedMedia, setGeneratedMedia] = useState<UploadedMediaFile[]>([])
  const [activeMediaId, setActiveMediaId] = useState<string | null>(null)
  const [resultsCount, setResultsCount] = useState(1)
  const [excludedPromptLineIndexes, setExcludedPromptLineIndexes] = useState<Set<number>>(new Set())
  const [isActionLoading, setIsActionLoading] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [executionStatus, setExecutionStatus] = useState<'running' | 'success' | 'error' | null>(null)

  const generatedPathsRef = useRef<Set<string>>(new Set())
  const dropdownRef = useRef<HTMLDivElement>(null)

  const { runTts } = useInpaint('video')

  useEffect(() => {
    clearWorkflow()
    setWorkflowId(workflowId)
    setWorkflowName('Generate Voice')
    setSteps([ttsStep])
    return () => {
      clearWorkflow()
      try {
        const paths = Array.from(generatedPathsRef.current).filter((p): p is string => typeof p === 'string')
        if (paths.length > 0) {
          cleanupLocalStatic(paths).catch(() => {})
        }
      } catch {}
    }
  }, [clearWorkflow, setWorkflowId, setWorkflowName, setSteps, ttsStep, workflowId])

  const currentStep = steps[0] || ttsStep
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
    const text: string = inputs.text || ''
    if (!text.trim()) {
      setActionError('Please enter text to convert to speech')
      return
    }
    const voiceId: string = inputs.voice_id || ''
    if (!voiceId.trim()) {
      setActionError('Please enter a voice ID')
      return
    }
    const modelId = inputs.model_id || defaultModel
    const prompt = inputs.prompt || undefined

    setIsActionLoading(true)
    setActionError(null)
    setExecutionStatus('running')

    try {
      const genStamp = Date.now()
      const randSuffix = Math.random().toString(36).slice(2, 8)
      const generationGroup = `${genStamp}_${randSuffix}`

      const items = [{
        output_uri: `/static/processed/${workflowId}/${generationGroup}/0.mp3`,
        text,
      }]

      const result = await runTts({
        voice_id: voiceId,
        model_id: modelId,
        text,
        prompt,
        items,
        workflow_id: workflowId,
        step_id: stepId,
      })

      if (!result?.success) {
        throw new Error((result as any)?.error || 'TTS generation failed')
      }

      const outputPaths = Array.isArray(result?.output_paths) ? result.output_paths : []
      if (outputPaths.length === 0) {
        throw new Error('No audio was generated')
      }

      const timestamp = Date.now()
      const nextMedia: UploadedMediaFile[] = outputPaths.map((path, index) => {
        const name = `generated-${generationGroup}-${index + 1}.mp3`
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
            voice_id: voiceId,
            text,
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
      console.error('[TextToSpeech] Generation failed:', error)
      setActionError(error?.message || 'TTS generation failed')
      setExecutionStatus('error')
    } finally {
      setIsActionLoading(false)
    }
  }, [inputs, workflowId, stepId, runTts, defaultModel])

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
