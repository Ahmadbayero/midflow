import type { UploadedMediaFile } from '@/types/media'

export type WorkflowPreviewRef = { bucket: string; key: string }
export type WorkflowPublishPreview = {
  kind: 'image' | 'video'
  raw?: string | null
  src?: string | null
  storage_ref?: WorkflowPreviewRef | null
  updated_at?: string | null
}

export const MAX_MARKETPLACE_PREVIEWS = 5

export type WorkflowPreviewCandidate = {
  id: string
  kind: 'image' | 'video'
  raw: string
  src: string
  storage_ref?: WorkflowPreviewRef
  stepId?: string
  stepTitle?: string
  label: string
}

const DEFAULT_API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'
const DEFAULT_SUPABASE_BASE = process.env.NEXT_PUBLIC_SUPABASE_URL || ''

export function normalizePreviewRaw(raw: string): string {
  try {
    let value = String(raw || '').trim()
    if (!value) return ''
    if (value.startsWith('static://')) {
      const rel = value.slice('static://'.length).replace(/^\/*/, '')
      return rel ? `/static/${rel}` : ''
    }
    if (value.startsWith('http://') || value.startsWith('https://')) {
      const idx = value.indexOf('/storage/v1/')
      if (idx >= 0) value = value.slice(idx)
    }
    const q = value.indexOf('?')
    if (q >= 0) value = value.slice(0, q)
    const h = value.indexOf('#')
    if (h >= 0) value = value.slice(0, h)
    return value
  } catch {
    return ''
  }
}

export function normalizeStorageRef(ref: any): WorkflowPreviewRef | undefined {
  try {
    const bucket = String(ref?.bucket || '').trim()
    const key = String(ref?.key || '').trim().replace(/^\/*/, '')
    if (!bucket || !key) return undefined
    return { bucket, key }
  } catch {
    return undefined
  }
}

export function buildSupabasePublicUrlFromRef(ref: any, supabaseBase = DEFAULT_SUPABASE_BASE): string {
  try {
    if (!supabaseBase) return ''
    const normalized = normalizeStorageRef(ref)
    if (!normalized) return ''
    const base = supabaseBase.replace(/\/$/, '')
    const encodedBucket = encodeURIComponent(normalized.bucket)
    const encodedKey = normalized.key
      .split('/')
      .filter(Boolean)
      .map((part) => encodeURIComponent(part))
      .join('/')
    if (!encodedKey) return ''
    return `${base}/storage/v1/object/public/${encodedBucket}/${encodedKey}`
  } catch {
    return ''
  }
}

export function resolveMediaUrl(path?: string | null, apiBase = DEFAULT_API_BASE, supabaseBase = DEFAULT_SUPABASE_BASE): string {
  if (!path) return ''
  try {
    const value = String(path || '').trim()
    if (!value) return ''
    if (value.startsWith('http://') || value.startsWith('https://')) {
      if (value.includes('/storage/v1/object/sign/') && !/([?&])token=/.test(value)) {
        return value.replace('/storage/v1/object/sign/', '/storage/v1/object/public/')
      }
      return value
    }
    if (value.startsWith('static://')) return `/static/${value.slice('static://'.length).replace(/^\/*/, '')}`
    if (value.startsWith('/static/')) return value
    if (value.startsWith('static/')) return `/static/${value.slice('static/'.length).replace(/^\/*/, '')}`
    if (value.startsWith('/storage/v1/') || value.startsWith('storage/v1/')) {
      if (!supabaseBase) return ''
      let rel = value.startsWith('/') ? value : `/${value}`
      if (rel.startsWith('/storage/v1/object/sign/')) {
        rel = rel.replace('/storage/v1/object/sign/', '/storage/v1/object/public/')
      }
      return `${supabaseBase.replace(/\/$/, '')}${rel}`
    }
    if (value.startsWith('/')) return `${apiBase.replace(/\/$/, '')}${value}`
    return `${apiBase.replace(/\/$/, '')}/${value.replace(/^\/*/, '')}`
  } catch {
    return ''
  }
}

export function inferPreviewKind(src: string, media?: any): 'image' | 'video' {
  try {
    const mime = String(media?.mime_type || media?.type || media?.file_type || '').toLowerCase()
    if (mime.startsWith('video/')) return 'video'
    const base = String(src || '').toLowerCase().split('?', 1)[0].split('#', 1)[0]
    if (base.endsWith('.mp4') || base.endsWith('.webm') || base.endsWith('.mov') || base.endsWith('.m4v')) {
      return 'video'
    }
  } catch {
    return 'image'
  }
  return 'image'
}

function buildCandidateId(raw: string, storageRef?: WorkflowPreviewRef): string {
  if (storageRef) return `${storageRef.bucket}/${storageRef.key}`
  return normalizePreviewRaw(raw) || raw
}

function pushCandidate(
  output: WorkflowPreviewCandidate[],
  seen: Set<string>,
  params: {
    raw?: string | null
    storage_ref?: any
    media?: any
    label: string
    stepId?: string
    stepTitle?: string
  },
) {
  const storageRef = normalizeStorageRef(params.storage_ref)
  const storageUrl = storageRef ? buildSupabasePublicUrlFromRef(storageRef) : ''
  const rawValue = String(params.raw || storageUrl || '').trim()
  const src = resolveMediaUrl(rawValue || storageUrl)
  if (!src) return
  const kind = inferPreviewKind(rawValue || src, params.media)
  const id = buildCandidateId(rawValue || src, storageRef)
  if (!id || seen.has(id)) return
  seen.add(id)
  output.push({
    id,
    kind,
    raw: normalizePreviewRaw(rawValue || src) || rawValue || src,
    src,
    storage_ref: storageRef,
    stepId: params.stepId,
    stepTitle: params.stepTitle,
    label: params.label,
  })
}

export function collectWorkflowPreviewCandidates(steps: any[] | undefined, stepUploadedMediaFiles?: Record<string, Record<string, UploadedMediaFile>>) {
  const output: WorkflowPreviewCandidate[] = []
  const seen = new Set<string>()
  const safeSteps = Array.isArray(steps) ? steps : []

  for (const step of safeSteps) {
    const mediaList = Array.isArray(step?.media) ? step.media : []
    const stepTitle = String(step?.title || '').trim() || 'Workflow output'
    const stepId = String(step?.id || '').trim() || undefined
    for (const media of mediaList) {
      const raws = [media?.url, media?.serverFilePath, media?.uri, media?.before_url]
      const primaryRaw = raws.find((value) => typeof value === 'string' && value && !String(value).startsWith('blob:') && !String(value).startsWith('data:')) || ''
      pushCandidate(output, seen, {
        raw: primaryRaw,
        storage_ref: media?.storage_ref || media?.metadata?.storage_ref,
        media,
        label: stepTitle,
        stepId,
        stepTitle,
      })
    }
  }

  const uploadedByStep = stepUploadedMediaFiles && typeof stepUploadedMediaFiles === 'object' ? stepUploadedMediaFiles : {}
  for (const [stepId, filesById] of Object.entries(uploadedByStep)) {
    const files = filesById && typeof filesById === 'object' ? Object.values(filesById) : []
    for (const file of files as UploadedMediaFile[]) {
      const raw = String(file?.serverFilePath || file?.url || '').trim()
      if (!raw || raw.startsWith('blob:') || raw.startsWith('data:')) continue
      pushCandidate(output, seen, {
        raw,
        storage_ref: file?.storage_ref,
        media: file,
        label: file?.name ? `Upload · ${file.name}` : 'Uploaded media',
        stepId,
        stepTitle: 'Uploaded media',
      })
    }
  }

  return output
}

export function pickDefaultWorkflowPreviewCandidate(candidates: WorkflowPreviewCandidate[]) {
  return candidates.find((candidate) => candidate.kind === 'image') || candidates.find((candidate) => candidate.kind === 'video') || null
}

export function toWorkflowPublishPreview(candidate: WorkflowPreviewCandidate): WorkflowPublishPreview {
  return {
    kind: candidate.kind,
    raw: candidate.raw,
    src: candidate.src,
    storage_ref: candidate.storage_ref || undefined,
  }
}
