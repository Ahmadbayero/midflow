'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { Loader2, UploadCloud, Wand2 } from 'lucide-react'

import ModernEditor from '@/components/ModernEditor'
import { openSmartlink } from '@/components/ads/smartlink'
import { cleanupLocalStatic, uploadFile } from '@/services/workflowService'
import { useMediaStore } from '@/stores/mediaStore'
import { useSelectionStore } from '@/stores/selectionStore'
import { useWorkflowStore } from '@/stores/workflowStore'
import type { MediaFile, UploadedMediaFile } from '@/types/media'
import type { Step } from '@/types/workflow'

type SelectionTask = 'remove_background' | 'custom' | 'upscale'
type DefaultEditorTool = 'select' | 'object' | 'rectangle'
type SelectionTaskPanelVisibility = 'auto' | 'hidden'
type VisibleEditorTool = 'select' | 'rectangle' | 'crop' | 'object'

interface SelectionToolWorkspaceProps {
  slug: string
  eyebrow: string
  title: string
  description: string
  selectionHint: string
  editorPrompt: string
  defaultTask: SelectionTask
  defaultPrompt: string
  defaultActiveTool?: DefaultEditorTool
  defaultProviderId?: string
  defaultModelId?: string
  selectionTaskPanelVisibility?: SelectionTaskPanelVisibility
  allowedSelectionTasks?: SelectionTask[]
  visibleEditorTools?: VisibleEditorTool[]
}

function resolveBrowserUrl(value?: string | null): string {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (raw.startsWith('http://') || raw.startsWith('https://')) return raw
  if (typeof window === 'undefined') return raw
  return raw.startsWith('/') ? `${window.location.origin}${raw}` : `${window.location.origin}/${raw}`
}

function guessDownloadName(url: string, fallback: string): string {
  const raw = String(url || '').trim()
  if (!raw) return fallback
  const clean = raw.split('?', 1)[0].split('#', 1)[0]
  const tail = clean.split('/').pop()
  return tail && tail.trim().length > 0 ? tail : fallback
}

function normalizeLocalStaticPath(value?: string | null): string | null {
  const raw = String(value || '').trim()
  if (!raw) return null
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    try {
      const parsed = new URL(raw)
      if (!parsed.pathname.startsWith('/static/')) return null
      return parsed.pathname
    } catch {
      return null
    }
  }
  if (raw.startsWith('static://')) return `/static/${raw.slice('static://'.length).replace(/^\//, '')}`
  if (raw.startsWith('static/')) return `/${raw}`
  if (raw.startsWith('/static/')) return raw
  return null
}

function collectLocalStaticPaths(value: unknown): string[] {
  const paths = new Set<string>()

  const visit = (next: unknown) => {
    if (!next) return
    if (typeof next === 'string') {
      const normalized = normalizeLocalStaticPath(next)
      if (normalized) paths.add(normalized)
      return
    }
    if (Array.isArray(next)) {
      next.forEach(visit)
      return
    }
    if (typeof next === 'object') {
      Object.values(next as Record<string, unknown>).forEach(visit)
    }
  }

  visit(value)
  return Array.from(paths)
}

export default function SelectionToolWorkspace({
  slug,
  eyebrow,
  title,
  description,
  selectionHint,
  editorPrompt,
  defaultTask,
  defaultPrompt,
  defaultActiveTool = 'select',
  defaultProviderId,
  defaultModelId,
  selectionTaskPanelVisibility = 'auto',
  allowedSelectionTasks,
  visibleEditorTools,
}: SelectionToolWorkspaceProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [uploadedMedia, setUploadedMedia] = useState<UploadedMediaFile | null>(null)
  const [baseMediaFile, setBaseMediaFile] = useState<MediaFile | null>(null)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [isDownloading, setIsDownloading] = useState(false)

  const clearWorkflow = useWorkflowStore((state) => state.clearWorkflow)
  const setWorkflowId = useWorkflowStore((state) => state.setWorkflowId)
  const setWorkflowName = useWorkflowStore((state) => state.setWorkflowName)
  const setSteps = useWorkflowStore((state) => state.setSteps)
  const setStepInputValue = useWorkflowStore((state) => state.setStepInputValue)
  const addUploadedMediaFiles = useWorkflowStore((state) => state.addUploadedMediaFiles)
  const setActiveMedia = useWorkflowStore((state) => state.setActiveMedia)

  const clearAllSelections = useSelectionStore((state) => state.clearAllSelections)

  const currentMedia = useMediaStore((state) => state.currentMedia)
  const clearMedia = useMediaStore((state) => state.clearMedia)
  const setCurrentMedia = useMediaStore((state) => state.setCurrentMedia)
  const getActiveMediaVersion = useMediaStore((state) => state.getActiveMediaVersion)

  const workflowId = useMemo(() => {
    const sessionId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    return `public-tool-session:${slug}:${sessionId}`
  }, [slug])
  const stepId = useMemo(() => `tool_${slug.replace(/-/g, '_')}_editor`, [slug])

  const toolStep = useMemo<Step>(() => ({
    id: stepId,
    title,
    header_title: title,
    description,
    component_type: 'button_action',
    required_parameters: [],
    requires_editor_input: true,
    editor_mode: 'foreground_selection',
    editor_prompt: editorPrompt,
    origin: 'manual',
    media_type: 'image',
    advanced_defaults: {
      selection_task: defaultTask,
      selection_prompt: defaultPrompt,
      ...(defaultProviderId ? { selection_provider_id: defaultProviderId } : {}),
      ...(defaultModelId ? { selection_model_id: defaultModelId } : {}),
    },
  }), [defaultModelId, defaultPrompt, defaultProviderId, defaultTask, description, editorPrompt, stepId, title])

  const applySelectionDefaults = useCallback(() => {
    setStepInputValue(stepId, 'selection_task', defaultTask)
    setStepInputValue(stepId, 'selection_prompt', defaultPrompt)
    if (defaultProviderId) {
      setStepInputValue(stepId, 'selection_provider_id', defaultProviderId)
    }
    if (defaultModelId) {
      setStepInputValue(stepId, 'selection_model_id', defaultModelId)
    }
  }, [defaultModelId, defaultPrompt, defaultProviderId, defaultTask, setStepInputValue, stepId])

  const collectSessionCleanupPaths = useCallback((preserveBaseMedia: boolean): string[] => {
    const localPaths = new Set<string>()
    const addPaths = (value: unknown) => {
      for (const path of collectLocalStaticPaths(value)) {
        localPaths.add(path)
      }
    }

    const mediaState = useMediaStore.getState() as any
    const selectionState = useSelectionStore.getState() as any
    const baseMediaId = String(baseMediaFile?.id || uploadedMedia?.id || '')

    if (!preserveBaseMedia) {
      addPaths(uploadedMedia)
      addPaths(baseMediaFile)
    }

    if (!(preserveBaseMedia && baseMediaId && String(mediaState?.currentMedia?.id || '') === baseMediaId)) {
      addPaths(mediaState?.currentMedia)
    }

    const stacks = mediaState?.mediaVersionStacksById || {}
    for (const [mediaId, stack] of Object.entries(stacks)) {
      const versions = Array.isArray((stack as any)?.versions) ? (stack as any).versions : []
      versions.forEach((version: unknown, index: number) => {
        if (preserveBaseMedia && baseMediaId && mediaId === baseMediaId && index === 0) return
        addPaths(version)
      })
    }

    addPaths(selectionState?.selectionsByMediaId)

    return Array.from(localPaths)
  }, [baseMediaFile, uploadedMedia])

  const cleanupSessionArtifacts = useCallback((preserveBaseMedia: boolean) => {
    const paths = collectSessionCleanupPaths(preserveBaseMedia)
    if (paths.length === 0) return
    void cleanupLocalStatic(paths)
  }, [collectSessionCleanupPaths])

  const cleanupSessionArtifactsRef = useRef(cleanupSessionArtifacts)

  useEffect(() => {
    cleanupSessionArtifactsRef.current = cleanupSessionArtifacts
  }, [cleanupSessionArtifacts])

  useEffect(() => {
    clearWorkflow()
    clearAllSelections()
    clearMedia()
    setWorkflowId(workflowId)
    setWorkflowName(title)
    setSteps([toolStep])
    applySelectionDefaults()

    return () => {
      cleanupSessionArtifactsRef.current(false)
      clearAllSelections()
      clearMedia()
      clearWorkflow()
    }
  }, [applySelectionDefaults, clearAllSelections, clearMedia, clearWorkflow, setSteps, setWorkflowId, setWorkflowName, title, toolStep, workflowId])

  const editorMediaFile = currentMedia || baseMediaFile

  const resetWorkspace = useCallback(() => {
    if (!baseMediaFile) return
    cleanupSessionArtifacts(true)
    clearAllSelections()
    setCurrentMedia(baseMediaFile)
    setSteps([toolStep])
    applySelectionDefaults()
    setDownloadError(null)
  }, [applySelectionDefaults, baseMediaFile, cleanupSessionArtifacts, clearAllSelections, setCurrentMedia, setSteps, toolStep])

  const handleUploadSelectedFile = useCallback(async (file: File) => {
    setIsUploading(true)
    setUploadError(null)
    setDownloadError(null)
    const previousSessionPaths = collectSessionCleanupPaths(false)

    try {
      const result = await uploadFile(file, workflowId, stepId, { temporary: true })
      if (!result?.success || !result.file_path) {
        throw new Error(result?.message || result?.error || 'Upload failed')
      }

      const uploaded: UploadedMediaFile = {
        id: result.file_id || (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `upload_${Date.now()}`),
        file,
        url: resolveBrowserUrl(result.file_path),
        name: file.name,
        type: file.type || 'image/png',
        serverFilePath: result.file_path,
        serverFileId: result.file_id,
        storage_ref: result.storage_ref || result.metadata?.storage_ref,
        metadata: result.metadata || {},
      }

      const mediaFile: MediaFile = {
        id: uploaded.id,
        filename: uploaded.serverFileId || uploaded.id,
        original_filename: uploaded.name,
        file_type: 'image',
        mime_type: uploaded.type || 'image/png',
        file_path: uploaded.serverFilePath || uploaded.url,
        url: uploaded.url,
        serverFilePath: uploaded.serverFilePath || uploaded.url,
        metadata: {
          width: Number(uploaded.metadata?.width || 0),
          height: Number(uploaded.metadata?.height || 0),
          ...(uploaded.metadata || {}),
        },
      }

      clearAllSelections()
      setUploadedMedia(uploaded)
      setBaseMediaFile(mediaFile)
      setSteps([toolStep])
      applySelectionDefaults()
      addUploadedMediaFiles(stepId, [uploaded])
      setActiveMedia(stepId, uploaded.id)
      setCurrentMedia(mediaFile)
      if (previousSessionPaths.length > 0) {
        void cleanupLocalStatic(previousSessionPaths)
      }
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : 'Failed to upload image')
    } finally {
      setIsUploading(false)
    }
  }, [addUploadedMediaFiles, applySelectionDefaults, clearAllSelections, collectSessionCleanupPaths, setActiveMedia, setCurrentMedia, setSteps, stepId, toolStep, workflowId])

  const handleInputChange = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const nextFile = event.target.files?.[0]
    event.target.value = ''
    if (!nextFile) return
    await handleUploadSelectedFile(nextFile)
  }, [handleUploadSelectedFile])

  const handleChooseFile = useCallback(() => {
    openSmartlink()
    fileInputRef.current?.click()
  }, [])

  const handleDownloadCurrent = useCallback(async () => {
    if (!editorMediaFile?.id) return

    setIsDownloading(true)
    setDownloadError(null)

    try {
      const activeVersion = getActiveMediaVersion(editorMediaFile.id)
      const activeUrl = resolveBrowserUrl(activeVersion?.url || editorMediaFile.url || editorMediaFile.file_path)
      if (!activeUrl) {
        throw new Error('There is no image to download yet.')
      }

      const response = await fetch(activeUrl)
      if (!response.ok) {
        throw new Error('Failed to prepare the edited image for download.')
      }

      const blob = await response.blob()
      const objectUrl = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = objectUrl
      link.download = guessDownloadName(activeUrl, `${slug}.png`)
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(objectUrl)
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : 'Failed to download image')
    } finally {
      setIsDownloading(false)
    }
  }, [editorMediaFile, getActiveMediaVersion, slug])

  return (
    <section
      style={{
        background: 'var(--editor-bg-secondary)',
      }}
    >
      <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleInputChange} />

      {uploadError && (
        <div className="mt-4 px-4 py-3 text-sm" style={{ background: 'rgba(127,29,29,0.16)', color: 'rgba(254,226,226,0.96)' }}>
          {uploadError}
        </div>
      )}

      {downloadError && (
        <div className="mt-4 px-4 py-3 text-sm" style={{ background: 'rgba(127,29,29,0.16)', color: 'rgba(254,226,226,0.96)' }}>
          {downloadError}
        </div>
      )}

      {!editorMediaFile ? (
        <div
          className="mt-5 flex min-h-[560px] flex-col items-center justify-center px-6 py-12 text-center"
          style={{
            background: 'var(--editor-bg-primary)',
          }}
        >
          {/* <div className="flex h-16 w-16 items-center justify-center" style={{ background: 'var(--editor-bg-elevated)' }}>
            <Wand2 className="h-7 w-7" style={{ color: 'var(--editor-text-primary)' }} />
          </div> */}
          <h2 className="mt-5 text-xl font-semibold" style={{ color: 'var(--editor-text-primary)' }}>
            Upload an image to begin
          </h2>
          <button
            type="button"
            onClick={handleChooseFile}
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
                {isUploading ? 'Uploading image...' : 'Choose image'}
              </div>
              <div className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                PNG, JPG, WEBP, and other image files
              </div>
            </div>
          </button>
        </div>
      ) : (
        <>
              <div className="h-[720px] overflow-hidden" style={{ background: 'var(--editor-bg-primary)' }}>
            <ModernEditor
              mediaFile={editorMediaFile}
              currentStepId={stepId}
              activeTool={defaultActiveTool}
              initialSelections={[]}
              editorMode="foreground_selection"
              editorPrompt={editorPrompt}
              selectionTaskPanelVisibility={selectionTaskPanelVisibility}
              allowedSelectionTasks={allowedSelectionTasks}
              visibleEditorTools={visibleEditorTools}
              confirmLabel="Run tool"
              cancelLabel="Start over"
              confirmAction="runSelection"
              onConfirm={() => {
                openSmartlink()
                void handleDownloadCurrent()
              }}
              onCancel={resetWorkspace}
            />
          </div>
          <div className="mt-4 flex justify-end">
            <button
              type="button"
              onClick={() => {
                openSmartlink()
                void handleDownloadCurrent()
              }}
              disabled={isDownloading}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white transition-all disabled:opacity-60 editor-glass-accent"
            >
              {isDownloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
              Download result
            </button>
          </div>
        </>
      )}

      
    </section>
  )
}
