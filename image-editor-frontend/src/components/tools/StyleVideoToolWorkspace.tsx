'use client'

import React, { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { Loader2, UploadCloud } from 'lucide-react'

import { StepCard } from '@/components/workflow/StepCard'
import { ResultsPanel } from '@/components/workflow/ResultsPanel'
import WorkflowControls from '@/components/workflow/WorkflowControls'
import { useInpaint } from '@/hooks/useInpaint'
import { openSmartlink } from '@/components/ads/smartlink'
import { getEffectivePromptLineEntries } from '@/lib/promptLines'
import { validatePublicToolUploadLimits } from '@/lib/tools/publicToolUploads'
import { cleanupLocalStatic, uploadFile } from '@/services/workflowService'
import { useWorkflowStore } from '@/stores/workflowStore'
import { UploadedMediaFile } from '@/types/media'
import { Step } from '@/types/workflow'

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
  if (path.endsWith('.webp')) return 'image/webp'
  if (path.endsWith('.jpg') || path.endsWith('.jpeg')) return 'image/jpeg'
  if (path.endsWith('.png')) return 'image/png'
  const raw = (m && (m.type || m.mime_type)) as string | undefined
  if (raw && typeof raw === 'string' && raw.trim().length > 0) return raw
  return 'video/mp4'
}

function makeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function getMediaSource(media: UploadedMediaFile): string {
  return String(media.serverFilePath || media.url || '').trim()
}

export default function StyleVideoToolWorkspace() {
  const slug = 'style-video'
  const workflowId = useMemo(() => {
    const sessionId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    return `public-tool-session:${slug}:${sessionId}`
  }, [slug])
  const stepId = useMemo(() => `step_${slug.replace(/-/g, '_')}`, [slug])

  const styleStep = useMemo<Step>(
    () => ({
      id: stepId,
      title: 'Style Video',
      header_title: 'Style Video',
      description: 'Stylize or animate uploaded images into videos.',
      component_type: 'button_action',
      required_parameters: [
        { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
        { key: 'model_id', label: 'Model', default_value: 'wan-video/wan-2.6-i2v' },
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

  const [inputMedia, setInputMedia] = useState<UploadedMediaFile[]>([])
  const [inputMediaOrder, setInputMediaOrder] = useState<string[]>([])
  const [excludedInputMediaIds, setExcludedInputMediaIds] = useState<Set<string>>(new Set())
  const [generatedMedia, setGeneratedMedia] = useState<UploadedMediaFile[]>([])
  const [activeMediaId, setActiveMediaId] = useState<string | null>(null)
  const [resultsCount, setResultsCount] = useState(1)
  const [excludedPromptLineIndexes, setExcludedPromptLineIndexes] = useState<Set<number>>(new Set())
  const [isActionLoading, setIsActionLoading] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [executionStatus, setExecutionStatus] = useState<'running' | 'success' | 'error' | null>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)

  const generatedPathsRef = useRef<Set<string>>(new Set())
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)

  const { runImageToVideo } = useInpaint('video')

  useEffect(() => {
    clearWorkflow()
    setWorkflowId(workflowId)
    setWorkflowName('Style Video')
    setSteps([styleStep])
    return () => {
      clearWorkflow()
      try {
        const paths = Array.from(generatedPathsRef.current).filter((p): p is string => typeof p === 'string')
        if (paths.length > 0) {
          cleanupLocalStatic(paths).catch(() => {})
        }
      } catch {}
    }
  }, [clearWorkflow, setSteps, setWorkflowId, setWorkflowName, styleStep, workflowId])

  const currentStep = steps[0] || styleStep
  const inputs = stepInputValues[stepId] || {}

  const orderedInputMedia = useMemo(() => {
    if (inputMediaOrder.length === 0) return inputMedia
    const byId = new Map(inputMedia.map((media) => [media.id, media]))
    const ordered = inputMediaOrder.map((id) => byId.get(id)).filter((media): media is UploadedMediaFile => !!media)
    const seenIds = new Set(ordered.map((media) => media.id))
    const missing = inputMedia.filter((media) => !seenIds.has(media.id))
    return [...ordered, ...missing]
  }, [inputMedia, inputMediaOrder])

  const selectedInputMedia = useMemo(
    () => orderedInputMedia.filter((media) => !excludedInputMediaIds.has(media.id)),
    [excludedInputMediaIds, orderedInputMedia],
  )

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

  const handleChooseFiles = useCallback(() => {
    fileInputRef.current?.click()
    openSmartlink()
  }, [])

  const handleUploadSelectedFiles = useCallback(async (files: File[]) => {
    if (files.length === 0) return

    const limitError = validatePublicToolUploadLimits(inputMedia, files)
    if (limitError) {
      setUploadError(limitError)
      return
    }

    setIsUploading(true)
    setUploadError(null)
    try {
      const uploadedBatch: UploadedMediaFile[] = []
      for (const file of files) {
        const result = await uploadFile(file, workflowId, stepId, { temporary: true })
        if (!result?.success || !result.file_path) {
          throw new Error(result?.message || result?.error || `Failed to upload ${file.name}`)
        }
        const uploaded: UploadedMediaFile = {
          id: result.file_id || makeId('upload'),
          file,
          url: result.file_path,
          name: file.name,
          type: file.type || 'image/png',
          serverFilePath: result.file_path,
          serverFileId: result.file_id,
          storage_ref: result.storage_ref || result.metadata?.storage_ref,
          metadata: result.metadata || {},
        }
        uploadedBatch.push(uploaded)
        if (uploaded.serverFilePath) generatedPathsRef.current.add(uploaded.serverFilePath)
        if (uploaded.url) generatedPathsRef.current.add(uploaded.url)
      }
      setInputMedia((prev) => [...prev, ...uploadedBatch])
      setInputMediaOrder((prev) => [...prev, ...uploadedBatch.map((media) => media.id)])
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : 'Failed to upload image')
    } finally {
      setIsUploading(false)
    }
  }, [inputMedia, stepId, workflowId])

  const handleFileInputChange = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const nextFiles = Array.from(event.target.files || [])
    event.target.value = ''
    if (nextFiles.length === 0) return
    await handleUploadSelectedFiles(nextFiles)
  }, [handleUploadSelectedFiles])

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

  const handleToggleInputMediaExclusion = useCallback((mediaId: string) => {
    setExcludedInputMediaIds((prev) => {
      const next = new Set(prev)
      if (next.has(mediaId)) {
        next.delete(mediaId)
      } else {
        next.add(mediaId)
      }
      return next
    })
  }, [])

  const handleReorderInputMedia = useCallback((newOrderIds: string[]) => {
    setInputMediaOrder(Array.isArray(newOrderIds) ? [...newOrderIds] : [])
  }, [])

  const handleActionClick = useCallback(async () => {
    const rawPrompt: string = inputs.prompt || ''
    if (!rawPrompt.trim()) {
      setActionError('Please enter a prompt')
      return
    }
    if (selectedInputMedia.length === 0) {
      setActionError('Upload and select at least one input image')
      setExecutionStatus('error')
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
    const modelId = inputs.model_id || 'wan-video/wan-2.6-i2v'
    const chainEnabled = String(inputs.chain_prompts || '').toLowerCase() === 'true'

    setIsActionLoading(true)
    setActionError(null)
    setExecutionStatus('running')

    try {
      const {
        provider_id: _providerId,
        model_id: _modelId,
        prompt: _prompt,
        chain_prompts: _chain,
        ...restInputs
      } = inputs
      const options = { ...restInputs }
      const genStamp = Date.now()
      const randSuffix = Math.random().toString(36).slice(2, 8)
      const generationGroup = `${genStamp}_${randSuffix}`
      let outputCounter = 0
      const nextOutputUri = () => `/static/processed/${workflowId}/${generationGroup}/${outputCounter++}.mp4`
      const collectedOutputPaths: string[] = []
      const beforeUrls: string[] = []

      if (chainEnabled) {
        for (const media of selectedInputMedia) {
          const initImageUri = getMediaSource(media)
          const items = effectivePromptEntries.map(({ text }, idx: number) => (
            idx === 0
              ? { output_uri: nextOutputUri(), prompt: text, init_image_uri: initImageUri }
              : { output_uri: nextOutputUri(), prompt: text, init_from_prev: true }
          ))
          const result = await runImageToVideo({
            provider_id: providerId,
            model_id: modelId,
            prompt: effectivePrompt,
            items,
            workflow_id: workflowId,
            step_id: stepId,
            options,
            sequential: true,
          })
          if (!result?.success) {
            throw new Error((result as any)?.error || 'Video style generation failed')
          }
          const outputPaths = Array.isArray(result.output_paths) ? result.output_paths : []
          collectedOutputPaths.push(...outputPaths)
          beforeUrls.push(...outputPaths.map((_path: string, idx: number) => (idx === 0 ? initImageUri : '')))
        }
      } else {
        const items = selectedInputMedia.flatMap((media) => (
          effectivePromptEntries.map(({ text }) => ({
            output_uri: nextOutputUri(),
            prompt: text,
            init_image_uri: getMediaSource(media),
          }))
        ))
        const result = await runImageToVideo({
          provider_id: providerId,
          model_id: modelId,
          prompt: effectivePrompt,
          items,
          workflow_id: workflowId,
          step_id: stepId,
          options,
        })
        if (!result?.success) {
          throw new Error((result as any)?.error || 'Video style generation failed')
        }
        const outputPaths = Array.isArray(result.output_paths) ? result.output_paths : []
        collectedOutputPaths.push(...outputPaths)
        beforeUrls.push(...selectedInputMedia.flatMap((media) => effectivePromptEntries.map(() => getMediaSource(media))))
      }

      if (collectedOutputPaths.length === 0) {
        throw new Error('No videos were generated')
      }

      const timestamp = Date.now()
      const nextMedia: UploadedMediaFile[] = collectedOutputPaths.map((path, index) => {
        const name = `styled-${generationGroup}-${index + 1}.mp4`
        const type = inferMimeTypeFromMedia({ url: path })
        return {
          id: `styled-${timestamp}-${index}`,
          file: new File([], name, { type }),
          url: path,
          name,
          type,
          serverFilePath: path,
          before_url: beforeUrls[index] || undefined,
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
      nextMedia.forEach((media) => {
        if (media.serverFilePath) generatedPathsRef.current.add(media.serverFilePath)
        if (media.url) generatedPathsRef.current.add(media.url)
      })
      setExecutionStatus('success')
      if (nextMedia[0]?.id) {
        setActiveMediaId(nextMedia[0].id)
      }
    } catch (error: any) {
      console.error('[StyleVideoTool] Generation failed:', error)
      setActionError(error?.message || 'Video style generation failed')
      setExecutionStatus('error')
    } finally {
      setIsActionLoading(false)
    }
  }, [excludedPromptLineIndexes, inputs, runImageToVideo, selectedInputMedia, stepId, workflowId])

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

  const handleRegenerateMedia = useCallback((_mediaId: string) => {
    openSmartlink()
    void handleActionClick()
  }, [handleActionClick])

  if (!currentStep) {
    return null
  }

  const activeMediaFile = generatedMedia.find((media) => media.id === activeMediaId) || null

  return (
    <div className="flex flex-col h-full">
      <input ref={fileInputRef} type="file" accept="image/*" className="hidden" multiple onChange={handleFileInputChange} />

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

      {uploadError && (
        <div className="mt-3 px-4 py-3 text-sm" style={{ background: 'rgba(127,29,29,0.16)', color: 'rgba(254,226,226,0.96)' }}>
          {uploadError}
        </div>
      )}

      {inputMedia.length === 0 ? (
        <div className="mt-5 flex flex-1 min-h-0 flex-col items-center justify-center px-6 py-12 text-center" style={{ background: 'var(--editor-bg-primary)' }}>
          <h2 className="mt-5 text-xl font-semibold" style={{ color: 'var(--editor-text-primary)' }}>
            Upload image inputs to begin
          </h2>
          <button
            type="button"
            onClick={handleChooseFiles}
            disabled={isUploading}
            className="mt-6 flex w-full max-w-md items-center gap-4 rounded-[8px] border px-5 py-5 text-left transition disabled:opacity-60"
            style={{
              borderColor: 'var(--editor-border)',
              background: 'color-mix(in srgb, var(--editor-bg-elevated) 72%, transparent)',
              color: 'var(--editor-text-primary)',
            }}
          >
            <div className="flex h-10 w-10 items-center justify-center" style={{ background: 'var(--editor-bg-primary)' }}>
              {isUploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <UploadCloud className="h-5 w-5" />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium" style={{ color: 'var(--editor-text-primary)' }}>
                {isUploading ? 'Uploading images...' : 'Choose images'}
              </div>
              <div className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                Upload one or more input images to animate into video
              </div>
            </div>
          </button>
        </div>
      ) : (
        <>
          <div className="mt-3 flex items-center justify-between gap-3 px-1">
            <div className="text-sm" style={{ color: 'var(--editor-text-secondary)' }}>
              {selectedInputMedia.length} of {orderedInputMedia.length} input images selected
            </div>
            <button
              type="button"
              onClick={handleChooseFiles}
              disabled={isUploading}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium transition-all disabled:opacity-60 editor-glass-accent"
            >
              {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
              Upload more
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto mt-3">
            <ResultsPanel
              step={currentStep}
              mediaFilesForStep={generatedMedia}
              onMediaToggleSelection={handleMediaToggleSelection}
              onFileDelete={handleFileDelete}
              onRegenerateMedia={handleRegenerateMedia}
              onResultsCountChange={setResultsCount}
            />
          </div>
        </>
      )}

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
          inputMediaForStep={orderedInputMedia}
          excludedInputMediaIds={excludedInputMediaIds}
          onToggleInputMediaExclusion={handleToggleInputMediaExclusion}
          onReorderInputMedia={handleReorderInputMedia}
          excludedPromptLineIndexes={excludedPromptLineIndexes}
          onTogglePromptLineExclusion={handleTogglePromptLineExclusion}
          allSteps={[currentStep]}
        />
      </div>
    </div>
  )
}
