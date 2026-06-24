'use client'

import React, { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { Loader2, UploadCloud } from 'lucide-react'

import { StepCard } from '@/components/workflow/StepCard'
import AnalysisResultView from '@/components/tools/AnalysisResultView'
import WorkflowControls from '@/components/workflow/WorkflowControls'
import { openSmartlink } from '@/components/ads/smartlink'
import { queuePublicToolCleanupPath, validatePublicToolUploadLimits } from '@/lib/tools/publicToolUploads'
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
  return 'application/octet-stream'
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

export default function AnalyzeReferenceMediaToolWorkspace() {
  const slug = 'analyze-reference-media'
  const workflowId = useMemo(() => {
    const sessionId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    return `public-tool-session:${slug}:${sessionId}`
  }, [slug])
  const stepId = useMemo(() => `step_${slug.replace(/-/g, '_')}`, [slug])

  const analyzeStep = useMemo<Step>(
    () => ({
      id: stepId,
      title: 'Analyze Reference Media',
      header_title: 'Analyze Reference Media',
      description: 'Analyze uploaded media and generate prompts for downstream image and video steps.',
      component_type: 'button_action',
      required_parameters: [
        { key: 'brand_description', label: 'Brand Description', default_value: '' },
        { key: 'target_audience', label: 'Target Audience', default_value: '' },
        { key: 'max_scenes', label: 'Max Scenes', default_value: '10' },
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
  const [analysisResult, setAnalysisResult] = useState<any>(null)

  const generatedPathsRef = useRef<Set<string>>(new Set())
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    clearWorkflow()
    setWorkflowId(workflowId)
    setWorkflowName('Analyze Reference Media')
    setSteps([analyzeStep])
    return () => {
      clearWorkflow()
      try {
        const paths = Array.from(generatedPathsRef.current).filter((p): p is string => typeof p === 'string')
        if (paths.length > 0) {
          cleanupLocalStatic(paths).catch(() => {})
        }
      } catch {}
    }
  }, [clearWorkflow, setWorkflowId, setWorkflowName, setSteps, analyzeStep, workflowId])

  const currentStep = steps[0] || analyzeStep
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

  const handleFileUpload = useCallback(async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files || files.length === 0) return

    const nextFiles = Array.from(files)
    if (nextFiles.some((file) => !file.type.startsWith('video/') && !file.type.startsWith('image/'))) {
      setUploadError('Please upload video or image files')
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }

    const limitError = validatePublicToolUploadLimits(inputMedia, nextFiles)
    if (limitError) {
      setUploadError(limitError)
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }

    setIsUploading(true)
    setUploadError(null)
    try {
      for (const file of nextFiles) {
        const result = await uploadFile(file, workflowId, stepId, { temporary: true })
        if (!result?.success || !result.file_path) {
          throw new Error(result?.message || result?.error || `Failed to upload ${file.name}`)
        }
        const media: UploadedMediaFile = {
          id: result.file_id || makeId('media'),
          file,
          url: result.file_path,
          name: file.name,
          type: file.type,
          serverFilePath: result.file_path,
          serverFileId: result.file_id,
          storage_ref: result.storage_ref || result.metadata?.storage_ref,
          metadata: result.metadata || {},
        }
        queuePublicToolCleanupPath(generatedPathsRef.current, media.serverFilePath)
        queuePublicToolCleanupPath(generatedPathsRef.current, media.url)
        setInputMedia((prev) => [...prev, media])
        setInputMediaOrder((prev) => [...prev, media.id])
      }
    } catch (err: any) {
      setUploadError(err?.message || 'Failed to upload file')
    } finally {
      setIsUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }, [inputMedia, stepId, workflowId])

  const handleRemoveMedia = useCallback((mediaId: string) => {
    setInputMedia((prev) => prev.filter((m) => m.id !== mediaId))
    setInputMediaOrder((prev) => prev.filter((id) => id !== mediaId))
    setExcludedInputMediaIds((prev) => {
      const next = new Set(prev)
      next.delete(mediaId)
      return next
    })
  }, [])

  const handleActionClick = useCallback(async () => {
    if (selectedInputMedia.length === 0) {
      setActionError('Please upload at least one video or image')
      setExecutionStatus('error')
      return
    }

    const brandDescription: string = inputs.brand_description || ''
    const targetAudience: string = inputs.target_audience || ''
    const maxScenesRaw: string = inputs.max_scenes || '10'
    const maxScenes = parseInt(maxScenesRaw, 10) || 10

    const videoMedia = selectedInputMedia.filter((m) => m.type?.startsWith('video/'))
    const imageMedia = selectedInputMedia.filter((m) => m.type?.startsWith('image/'))

    const videoUri = videoMedia.length > 0 ? getMediaSource(videoMedia[0]) : undefined
    const imageUris = imageMedia.map(getMediaSource)

    if (!videoUri && imageUris.length === 0) {
      setActionError('Please upload at least one video or image')
      setExecutionStatus('error')
      return
    }

    setIsActionLoading(true)
    setActionError(null)
    setExecutionStatus('running')

    try {
      const resp = await fetch('/api/video-clone/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(videoUri ? { video_uri: videoUri } : {}),
          ...(imageUris.length > 0 ? { image_uris: imageUris } : {}),
          brand_description: brandDescription,
          target_audience: targetAudience,
          max_scenes: maxScenes,
          workflow_id: workflowId,
          step_id: stepId,
        }),
      })

      const data = await resp.json()
      if (!resp.ok || !data.success) {
        let errMsg = data.message || data.error || data.detail || 'Analysis failed'
        if (typeof errMsg === 'object') {
          try { errMsg = JSON.stringify(errMsg) } catch {}
        }
        throw new Error(String(errMsg))
      }

      setAnalysisResult(data.analysis || data)
      setExecutionStatus('success')

      const timestamp = Date.now()
      const analysisMedia: UploadedMediaFile = {
        id: `analysis-${timestamp}`,
        file: new File([], `analysis-${timestamp}.json`, { type: 'application/json' }),
        url: '',
        name: `analysis-${timestamp}.json`,
        type: 'application/json',
        serverFilePath: '',
        metadata: {
          source: 'generated',
          step_id: stepId,
          analysis: data.analysis,
        },
      }
      setGeneratedMedia((prev) => [analysisMedia, ...prev])
      setActiveMediaId(analysisMedia.id)
    } catch (error: any) {
      console.error('[AnalyzeReferenceMedia] Analysis failed:', error)
      setActionError(error?.message || 'Analysis failed')
      setExecutionStatus('error')
    } finally {
      setIsActionLoading(false)
    }
  }, [inputs, selectedInputMedia, stepId, workflowId])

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
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,image/*"
        multiple
        className="hidden"
        onChange={handleFileUpload}
      />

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

      {orderedInputMedia.length === 0 ? (
        <div className="mt-5 flex flex-1 min-h-0 flex-col items-center justify-center px-6 py-12 text-center" style={{ background: 'var(--editor-bg-primary)' }}>
          <h2 className="mt-5 text-xl font-semibold" style={{ color: 'var(--editor-text-primary)' }}>
            Upload reference media to begin
          </h2>
          <button
            type="button"
            onClick={() => { fileInputRef.current?.click(); openSmartlink() }}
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
                {isUploading ? 'Uploading reference media...' : 'Choose videos or images'}
              </div>
              <div className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                Upload reference videos or images for analysis
              </div>
            </div>
          </button>
        </div>
      ) : (
        <>
          <div className="mt-3 flex items-center justify-between gap-3 px-1">
            <div className="text-sm" style={{ color: 'var(--editor-text-secondary)' }}>
              {selectedInputMedia.length} of {orderedInputMedia.length} reference files selected
            </div>
            <button
              type="button"
              onClick={() => { fileInputRef.current?.click(); openSmartlink() }}
              disabled={isUploading}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium transition-all disabled:opacity-60 editor-glass-accent"
            >
              {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
              Upload more
            </button>
          </div>

          {analysisResult ? (
            <div className="flex-1 min-h-0 overflow-y-auto mt-3">
              <AnalysisResultView result={analysisResult} />
            </div>
          ) : (
            <div className="flex-1 min-h-0" />
          )}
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
