'use client'

import React, { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { Loader2, UploadCloud } from 'lucide-react'

import { StepCard } from '@/components/workflow/StepCard'
import { ResultsPanel } from '@/components/workflow/ResultsPanel'
import WorkflowControls from '@/components/workflow/WorkflowControls'
import { useInpaint } from '@/hooks/useInpaint'
import { openSmartlink } from '@/components/ads/smartlink'
import { queuePublicToolCleanupPath } from '@/lib/tools/publicToolUploads'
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
  if (path.endsWith('.mp3')) return 'audio/mpeg'
  if (path.endsWith('.wav')) return 'audio/wav'
  if (path.endsWith('.m4a')) return 'audio/mp4'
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

export default function LipSyncVideoToolWorkspace() {
  const slug = 'lip-sync-video'
  const workflowId = useMemo(() => {
    const sessionId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    return `public-tool-session:${slug}:${sessionId}`
  }, [slug])
  const stepId = useMemo(() => `step_${slug.replace(/-/g, '_')}`, [slug])

  const lipsyncStep = useMemo<Step>(
    () => ({
      id: stepId,
      title: 'Lip Sync Video',
      header_title: 'Lip Sync Video',
      description: 'Sync lip movements in a video or image to a provided audio track using AI lip sync models.',
      component_type: 'button_action',
      required_parameters: [
        { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
        { key: 'model_id', label: 'Model', default_value: 'sync/lipsync-2-pro' },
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
  const mediaInputRef = useRef<HTMLInputElement | null>(null)
  const audioInputRef = useRef<HTMLInputElement | null>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)

  const { runLipsync } = useInpaint('video')

  useEffect(() => {
    clearWorkflow()
    setWorkflowId(workflowId)
    setWorkflowName('Lip Sync Video')
    setSteps([lipsyncStep])
    return () => {
      clearWorkflow()
      try {
        const paths = Array.from(generatedPathsRef.current).filter((p): p is string => typeof p === 'string')
        if (paths.length > 0) {
          cleanupLocalStatic(paths).catch(() => {})
        }
      } catch {}
    }
  }, [clearWorkflow, setWorkflowId, setWorkflowName, setSteps, lipsyncStep, workflowId])

  const currentStep = steps[0] || lipsyncStep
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

  const handleMediaUpload = useCallback(async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files || files.length === 0) return
    const file = files[0]
    if (!file.type.startsWith('video/') && !file.type.startsWith('image/')) {
      setUploadError('Please upload a video or image file')
      return
    }
    setIsUploading(true)
    setUploadError(null)
    try {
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
      setInputMedia((prev) => {
        const filtered = prev.filter((item) => !(item.type?.startsWith('video/') || item.type?.startsWith('image/')))
        return [...filtered, media]
      })
      setInputMediaOrder((prev) => {
        const next = prev.filter((id) => {
          const existing = inputMedia.find((item) => item.id === id)
          return existing ? !(existing.type?.startsWith('video/') || existing.type?.startsWith('image/')) : true
        })
        return [...next, media.id]
      })
      const modelId = (stepInputValues[stepId]?.model_id as string) || 'sync/lipsync-2-pro'
      if (file.type.startsWith('image/') && !modelId.includes('fabric')) {
        setStepInputValue(stepId, 'model_id', 'veed/fabric-1.0')
      } else if (file.type.startsWith('video/') && !modelId.includes('lipsync')) {
        setStepInputValue(stepId, 'model_id', 'sync/lipsync-2-pro')
      }
    } catch (err: any) {
      setUploadError(err?.message || 'Failed to upload media')
    } finally {
      setIsUploading(false)
      if (mediaInputRef.current) mediaInputRef.current.value = ''
    }
  }, [workflowId, stepId, stepInputValues, setStepInputValue])

  const handleAudioUpload = useCallback(async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files || files.length === 0) return
    const file = files[0]
    if (!file.type.startsWith('audio/')) {
      setUploadError('Please upload an audio file')
      return
    }
    setIsUploading(true)
    setUploadError(null)
    try {
      const result = await uploadFile(file, workflowId, stepId, { temporary: true })
      if (!result?.success || !result.file_path) {
        throw new Error(result?.message || result?.error || `Failed to upload ${file.name}`)
      }
      const media: UploadedMediaFile = {
        id: result.file_id || makeId('audio'),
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
      setInputMedia((prev) => [...prev.filter((item) => !item.type?.startsWith('audio/')), media])
      setInputMediaOrder((prev) => {
        const next = prev.filter((id) => {
          const existing = inputMedia.find((item) => item.id === id)
          return existing ? !existing.type?.startsWith('audio/') : true
        })
        return [...next, media.id]
      })
    } catch (err: any) {
      setUploadError(err?.message || 'Failed to upload audio')
    } finally {
      setIsUploading(false)
      if (audioInputRef.current) audioInputRef.current.value = ''
    }
  }, [inputMedia, stepId, workflowId])

  const handleActionClick = useCallback(async () => {
    const primaryMedia = selectedInputMedia.find((media) => media.type?.startsWith('video/') || media.type?.startsWith('image/'))
    const audioFile = selectedInputMedia.find((media) => media.type?.startsWith('audio/'))

    if (!primaryMedia) {
      setActionError('Please upload a video or image file')
      setExecutionStatus('error')
      return
    }
    if (!audioFile) {
      setActionError('Please upload an audio file')
      setExecutionStatus('error')
      return
    }

    const providerId = inputs.provider_id || 'replicate'
    const modelId = inputs.model_id || 'sync/lipsync-2-pro'
    const isImage = primaryMedia.type?.startsWith('image/')

    setIsActionLoading(true)
    setActionError(null)
    setExecutionStatus('running')

    try {
      const genStamp = Date.now()
      const randSuffix = Math.random().toString(36).slice(2, 8)
      const generationGroup = `${genStamp}_${randSuffix}`

      const items = [{
        output_uri: `/static/processed/${workflowId}/${generationGroup}/0.mp4`,
        audio_uri: getMediaSource(audioFile),
        ...(isImage ? { image_uri: getMediaSource(primaryMedia) } : { video_uri: getMediaSource(primaryMedia) }),
      }]

      const result = await runLipsync({
        provider_id: providerId,
        model_id: modelId,
        items,
        workflow_id: workflowId,
        step_id: stepId,
      })

      if (!result?.success) {
        throw new Error((result as any)?.error || 'Lip sync generation failed')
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
      console.error('[LipSyncVideo] Generation failed:', error)
      setActionError(error?.message || 'Lip sync generation failed')
      setExecutionStatus('error')
    } finally {
      setIsActionLoading(false)
    }
  }, [inputs, runLipsync, selectedInputMedia, stepId, workflowId])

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
  const hasPrimaryMedia = orderedInputMedia.some((media) => media.type?.startsWith('video/') || media.type?.startsWith('image/'))
  const hasAudio = orderedInputMedia.some((media) => media.type?.startsWith('audio/'))

  return (
    <div className="flex flex-col h-full">
      <input
        ref={mediaInputRef}
        type="file"
        accept="video/*,image/*"
        className="hidden"
        onChange={handleMediaUpload}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*"
        className="hidden"
        onChange={handleAudioUpload}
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
            Upload a video or image and an audio track to begin
          </h2>
          <div className="mt-6 flex w-full max-w-2xl gap-4">
            <button
              type="button"
              onClick={() => { mediaInputRef.current?.click(); openSmartlink() }}
              disabled={isUploading}
              className="flex flex-1 items-center gap-4 rounded-[8px] border px-5 py-5 text-left transition disabled:opacity-60"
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
                  Video or image
                </div>
                <div className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                  Upload the media to lip sync
                </div>
              </div>
            </button>
            <button
              type="button"
              onClick={() => { audioInputRef.current?.click(); openSmartlink() }}
              disabled={isUploading}
              className="flex flex-1 items-center gap-4 rounded-[8px] border px-5 py-5 text-left transition disabled:opacity-60"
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
                  Audio track
                </div>
                <div className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                  Upload the audio to sync lips to
                </div>
              </div>
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="mt-3 flex items-center justify-between gap-3 px-1">
            <div className="text-sm" style={{ color: 'var(--editor-text-secondary)' }}>
              {selectedInputMedia.length} of {orderedInputMedia.length} inputs selected
              {!hasPrimaryMedia && <span className="ml-2 text-amber-500">— video/image needed</span>}
              {!hasAudio && <span className="ml-2 text-amber-500">— audio needed</span>}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => { mediaInputRef.current?.click(); openSmartlink() }}
                disabled={isUploading}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium transition-all disabled:opacity-60 editor-glass-accent"
              >
                {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
                Add media
              </button>
              <button
                type="button"
                onClick={() => { audioInputRef.current?.click(); openSmartlink() }}
                disabled={isUploading}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium transition-all disabled:opacity-60 editor-glass-accent"
              >
                {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <UploadCloud className="h-4 w-4" />}
                Add audio
              </button>
            </div>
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
