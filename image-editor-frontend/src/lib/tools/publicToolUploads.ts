export const PUBLIC_TOOL_SESSION_PREFIX = 'public-tool-session:'

export const PUBLIC_TOOL_UPLOAD_LIMITS = {
  image: 5,
  video: 1,
  audio: 1,
} as const

type UploadLike = {
  type?: string | null
  name?: string | null
}

type UploadCategory = 'image' | 'video' | 'audio' | null

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tiff', '.tif', '.heic', '.heif', '.svg'])
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.avi'])
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.aiff', '.wma'])

function getExtension(name?: string | null): string {
  const value = String(name || '').trim().toLowerCase()
  const dotIndex = value.lastIndexOf('.')
  return dotIndex >= 0 ? value.slice(dotIndex) : ''
}

export function isPublicToolWorkflowId(workflowId?: string | null): boolean {
  return String(workflowId || '').startsWith(PUBLIC_TOOL_SESSION_PREFIX)
}

export function getPublicToolUploadCategory(file: UploadLike): UploadCategory {
  const mimeType = String(file.type || '').trim().toLowerCase()
  if (mimeType.startsWith('image/')) return 'image'
  if (mimeType.startsWith('video/')) return 'video'
  if (mimeType.startsWith('audio/')) return 'audio'

  const extension = getExtension(file.name)
  if (IMAGE_EXTENSIONS.has(extension)) return 'image'
  if (VIDEO_EXTENSIONS.has(extension)) return 'video'
  if (AUDIO_EXTENSIONS.has(extension)) return 'audio'
  return null
}

export function validatePublicToolUploadLimits(existingFiles: UploadLike[], incomingFiles: UploadLike[]): string | null {
  const counts = {
    image: 0,
    video: 0,
    audio: 0,
  }

  for (const file of [...existingFiles, ...incomingFiles]) {
    const category = getPublicToolUploadCategory(file)
    if (!category) continue
    counts[category] += 1
  }

  if (counts.image > PUBLIC_TOOL_UPLOAD_LIMITS.image) {
    return `Public tools allow up to ${PUBLIC_TOOL_UPLOAD_LIMITS.image} images per tool.`
  }
  if (counts.video > PUBLIC_TOOL_UPLOAD_LIMITS.video) {
    return `Public tools allow up to ${PUBLIC_TOOL_UPLOAD_LIMITS.video} video per tool.`
  }
  if (counts.audio > PUBLIC_TOOL_UPLOAD_LIMITS.audio) {
    return `Public tools allow up to ${PUBLIC_TOOL_UPLOAD_LIMITS.audio} audio file per tool.`
  }

  return null
}

export function normalizePublicToolCleanupPath(value?: string | null): string | null {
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

export function queuePublicToolCleanupPath(target: Set<string>, value?: string | null): void {
  const normalized = normalizePublicToolCleanupPath(value)
  if (normalized) {
    target.add(normalized)
  }
}
