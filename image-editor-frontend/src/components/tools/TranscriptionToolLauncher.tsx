'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { AudioLines, Download, Languages, Loader2, UploadCloud } from 'lucide-react'

import { cleanupLocalStatic, uploadFile } from '@/services/workflowService'
import { openSmartlink } from '@/components/ads/smartlink'

type SegmentItem = {
  start?: number
  end?: number
  text?: string
  speaker?: string
  [key: string]: unknown
}

function resolveBrowserUrl(value?: string | null): string {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (raw.startsWith('http://') || raw.startsWith('https://')) return raw
  if (typeof window === 'undefined') return raw
  return raw.startsWith('/') ? `${window.location.origin}${raw}` : `${window.location.origin}/${raw}`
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

function formatTime(value: unknown): string {
  const total = Number(value)
  if (!Number.isFinite(total) || total < 0) return '00:00'
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = Math.floor(total % 60)
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function normalizeSegments(value: unknown): SegmentItem[] {
  if (Array.isArray(value)) {
    return value.filter((item) => item && typeof item === 'object') as SegmentItem[]
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if (Array.isArray(obj.segments)) {
      return obj.segments.filter((item) => item && typeof item === 'object') as SegmentItem[]
    }
    return Object.values(obj).filter((item) => item && typeof item === 'object') as SegmentItem[]
  }
  return []
}

function buildTranscriptText(segments: SegmentItem[]): string {
  const fromSegments = segments
    .map((segment) => String(segment?.text || '').trim())
    .filter(Boolean)
    .join('\n')
  return fromSegments
}

export default function TranscriptionToolLauncher() {
  const workflowId = useMemo(() => {
    const sessionId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    return `public-tool-session:transcription:${sessionId}`
  }, [])
  const stepId = 'tool_transcription_input'
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const cleanupPathsRef = useRef<Set<string>>(new Set())

  const [audioName, setAudioName] = useState('')
  const [audioPath, setAudioPath] = useState('')
  const [isUploading, setIsUploading] = useState(false)
  const [isRunning, setIsRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [detectedLanguage, setDetectedLanguage] = useState('')
  const [segments, setSegments] = useState<SegmentItem[]>([])
  const [rawResult, setRawResult] = useState<unknown>(null)
  const [task, setTask] = useState<'transcribe' | 'translate'>('transcribe')
  const [language, setLanguage] = useState('')
  const [alignOutput, setAlignOutput] = useState(false)
  const [diarization, setDiarization] = useState(false)
  const [huggingFaceToken, setHuggingFaceToken] = useState('')
  const [initialPrompt, setInitialPrompt] = useState('')

  const audioUrl = useMemo(() => resolveBrowserUrl(audioPath), [audioPath])
  const transcriptText = useMemo(() => buildTranscriptText(segments), [segments])

  const queueCleanupPath = useCallback((value?: string | null) => {
    const normalized = normalizeLocalStaticPath(value)
    if (normalized) cleanupPathsRef.current.add(normalized)
  }, [])

  useEffect(() => {
    return () => {
      const paths = Array.from(cleanupPathsRef.current)
      if (paths.length > 0) {
        void cleanupLocalStatic(paths)
      }
    }
  }, [])

  const handleFileSelect = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return

    const isAudioType = file.type.startsWith('audio/')
    const isVideoType = file.type.startsWith('video/')
    const isMp4Like = /\.mp4$/i.test(file.name) || /\.mov$/i.test(file.name) || /\.avi$/i.test(file.name) || /\.mkv$/i.test(file.name)
    if (isVideoType || isMp4Like || (!isAudioType && !isMp4Like)) {
      setError('Please upload an audio file. Video files like MP4 are not supported.')
      if (event.target) event.target.value = ''
      return
    }

    setError(null)
    setDetectedLanguage('')
    setSegments([])
    setRawResult(null)
    setIsUploading(true)

    try {
      const previousPath = audioPath
      const result = await uploadFile(file, workflowId, stepId, { temporary: true })
      if (!result?.success || !result.file_path) {
        throw new Error(result?.message || result?.error || 'Upload failed')
      }
      if (previousPath) queueCleanupPath(previousPath)
      setAudioName(file.name)
      setAudioPath(result.file_path)
      queueCleanupPath(result.file_path)
    } catch (uploadError: any) {
      setError(uploadError?.message || 'Failed to upload audio')
    } finally {
      setIsUploading(false)
      if (event.target) event.target.value = ''
    }
  }, [audioPath, queueCleanupPath, workflowId])

  const handleRun = useCallback(async () => {
    if (!audioPath || isUploading || isRunning) return

    setIsRunning(true)
    setError(null)

    try {
      const options: Record<string, unknown> = {
        task,
        align_output: alignOutput,
        diarization,
      }
      if (language.trim()) options.language = language.trim()
      if (initialPrompt.trim()) options.initial_prompt = initialPrompt.trim()
      if (diarization && huggingFaceToken.trim()) options.huggingface_access_token = huggingFaceToken.trim()

      const resp = await fetch('/api/audio/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider_id: 'replicate',
          model_id: 'victor-upmeet/whisperx:655845d6190ef70573c669245f245892cd039df4b880a1e3a65852c09252f5cc',
          audio_uri: audioPath,
          options,
          workflow_id: workflowId,
          step_id: stepId,
        }),
      })

      const data = await resp.json().catch(() => ({} as any))
      if (!resp.ok || !data?.success) {
        throw new Error(data?.error || data?.detail || data?.message || 'Failed to transcribe audio')
      }

      const nextSegments = normalizeSegments(data?.segments ?? data?.result?.segments)
      setSegments(nextSegments)
      setDetectedLanguage(String(data?.detected_language || data?.result?.detected_language || ''))
      setRawResult(data?.result || data)
    } catch (runError: any) {
      setError(runError?.message || 'Failed to transcribe audio')
    } finally {
      setIsRunning(false)
    }
  }, [alignOutput, audioPath, diarization, huggingFaceToken, initialPrompt, isRunning, isUploading, language, stepId, task, workflowId])

  const handleDownloadText = useCallback(() => {
    if (!transcriptText) return
    const blob = new Blob([transcriptText], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'transcription.txt'
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }, [transcriptText])

  const handleDownloadJson = useCallback(() => {
    if (!rawResult) return
    const blob = new Blob([JSON.stringify(rawResult, null, 2)], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'transcription.json'
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }, [rawResult])

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-0">
      <div className="grid gap-6 xl:grid-cols-[0.95fr_1.05fr]">
        <div className="p-5 sm:p-6">
          <div className="inline-flex items-center gap-2 px-3 py-1 text-[11px] uppercase tracking-[0.22em]" style={{ color: 'var(--editor-text-muted)', background: 'var(--editor-bg-elevated)' }}>
            <AudioLines className="h-3.5 w-3.5" />
            Audio Tool
          </div>
          <h1 className="mt-4 text-3xl font-semibold" style={{ color: 'var(--editor-text-primary)' }}>Transcription</h1>
          <p className="mt-3 text-sm leading-6 sm:text-base" style={{ color: 'var(--editor-text-muted)' }}>
            Upload an audio file to generate a transcript. You can transcribe in the original language or translate the result to English.
          </p>

          <button
            type="button"
            onClick={() => {
              fileInputRef.current?.click()
              openSmartlink()
            }}
            className="mt-6 flex w-full items-center justify-center gap-3 rounded-2xl border px-5 py-6 text-left transition"
            style={{ borderColor: 'var(--editor-border)', background: 'color-mix(in srgb, var(--editor-bg-elevated) 72%, transparent)', color: 'var(--editor-text-primary)' }}
            disabled={isUploading || isRunning}
          >
            {isUploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <UploadCloud className="h-5 w-5" />}
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{audioName || 'Upload audio file'}</div>
              <div className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                MP3, WAV, M4A, AAC, OGG, or FLAC
              </div>
            </div>
          </button>
          <input ref={fileInputRef} type="file" accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac" className="hidden" onChange={handleFileSelect} />

          {audioUrl ? (
            <div className="mt-4 p-4" style={{ background: 'var(--editor-bg-primary)' }}>
              <audio controls className="w-full" src={audioUrl} />
            </div>
          ) : null}

          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <label className="space-y-2">
              <span className="text-xs font-medium uppercase tracking-[0.18em]" style={{ color: 'var(--editor-text-muted)' }}>Mode</span>
              <select value={task} onChange={(e) => setTask(e.target.value === 'translate' ? 'translate' : 'transcribe')} className="w-full h-10 block appearance-none px-3 py-2.5 text-sm outline-none" style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-primary)' }}>
                <option value="transcribe">Transcribe</option>
                <option value="translate">Translate to English</option>
              </select>
            </label>
            <label className="space-y-2">
              <span className="text-xs font-medium uppercase tracking-[0.18em]" style={{ color: 'var(--editor-text-muted)' }}>Language</span>
              <input value={language} onChange={(e) => setLanguage(e.target.value)} placeholder="Optional ISO code, e.g. en" className="w-full h-10 block px-3 py-2.5 text-sm outline-none" style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-primary)' }} />
            </label>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="flex items-center gap-3 px-4 py-3 text-sm" style={{ background: 'var(--editor-bg-elevated)', color: 'var(--editor-text-primary)' }}>
              <input type="checkbox" checked={alignOutput} onChange={(e) => setAlignOutput(e.target.checked)} />
              Align output timestamps
            </label>
            <label className="flex items-center gap-3 px-4 py-3 text-sm" style={{ background: 'var(--editor-bg-elevated)', color: 'var(--editor-text-primary)' }}>
              <input type="checkbox" checked={diarization} onChange={(e) => setDiarization(e.target.checked)} />
              Speaker diarization
            </label>
          </div>

          <div className="mt-4 space-y-4">
            <label className="space-y-2 block">
              <span className="text-xs font-medium uppercase tracking-[0.18em]" style={{ color: 'var(--editor-text-muted)' }}>Initial prompt</span>
              <textarea value={initialPrompt} onChange={(e) => setInitialPrompt(e.target.value)} rows={3} className="w-full px-3 py-2.5 text-sm outline-none" style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-primary)' }} placeholder="Optional context for the first transcription window" />
            </label>
            {diarization ? (
              <label className="space-y-2 block">
                <span className="text-xs font-medium uppercase tracking-[0.18em]" style={{ color: 'var(--editor-text-muted)' }}>Hugging Face token</span>
                <input value={huggingFaceToken} onChange={(e) => setHuggingFaceToken(e.target.value)} placeholder="Required only for diarization" className="w-full px-3 py-2.5 text-sm outline-none" style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-primary)' }} />
              </label>
            ) : null}
          </div>

          {error ? (
            <div className="mt-5 rounded-xl px-4 py-3 text-sm" style={{ color: 'var(--editor-error)', background: 'color-mix(in srgb, var(--editor-error) 10%, transparent)' }}>
              {error}
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => {
              openSmartlink()
              void handleRun()
            }}
            disabled={!audioPath || isUploading || isRunning}
            className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60"
            style={{ background: 'var(--editor-text-primary)', color: 'var(--editor-bg-primary)' }}
          >
            {isRunning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Languages className="h-4 w-4" />}
            {isRunning ? 'Transcribing…' : 'Run transcription'}
          </button>
        </div>

        <div className="p-5 sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <div className="text-sm font-medium" style={{ color: 'var(--editor-text-primary)' }}>Transcript</div>
              <div className="mt-1 text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                {detectedLanguage ? `Detected language: ${detectedLanguage}` : 'Upload an audio file and run the tool to see the transcript.'}
              </div>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => { openSmartlink(); handleDownloadText() }} disabled={!transcriptText} className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium disabled:opacity-50" style={{ color: 'var(--editor-text-primary)', background: 'var(--editor-bg-elevated)' }}>
                <Download className="h-3.5 w-3.5" />
                TXT
              </button>
              <button type="button" onClick={() => { openSmartlink(); handleDownloadJson() }} disabled={!rawResult} className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium disabled:opacity-50" style={{ color: 'var(--editor-text-primary)', background: 'var(--editor-bg-elevated)' }}>
                <Download className="h-3.5 w-3.5" />
                JSON
              </button>
            </div>
          </div>

          <div className="mt-5" style={{ background: 'var(--editor-bg-primary)' }}>
            {segments.length === 0 ? (
              <div className="flex min-h-[360px] items-center justify-center px-6 py-10 text-center text-sm" style={{ color: 'var(--editor-text-muted)' }}>
                Your transcript will appear here with segment timestamps once processing finishes.
              </div>
            ) : (
              <div className="max-h-[720px] overflow-y-auto p-3 sm:p-4">
                <div className="space-y-3">
                  {segments.map((segment, index) => (
                    <div key={`${index}-${segment.start}-${segment.end}`} className="p-4" style={{ background: 'var(--editor-bg-elevated)' }}>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] uppercase tracking-[0.18em]" style={{ color: 'var(--editor-text-muted)' }}>
                        <span>{formatTime(segment.start)}</span>
                        <span>→</span>
                        <span>{formatTime(segment.end)}</span>
                        {segment.speaker ? <span>{String(segment.speaker)}</span> : null}
                      </div>
                      <div className="mt-2 whitespace-pre-wrap text-sm leading-6" style={{ color: 'var(--editor-text-primary)' }}>
                        {String(segment.text || '').trim() || 'No text returned for this segment.'}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
