export type TtsProviderName = 'elevenlabs' | 'replicate'

function normalizeTtsProviderName(value: string | null | undefined): TtsProviderName | null {
  const normalized = String(value || '').trim().toLowerCase()
  if (normalized === 'replicate' || normalized === 'elevenlabs') {
    return normalized
  }
  return null
}

export function getActiveTtsProviderName(): TtsProviderName {
  return normalizeTtsProviderName(process.env.NEXT_PUBLIC_TTS_PROVIDER) || 'replicate'
}

export function getDefaultTtsModelId(): string {
  const provider = getActiveTtsProviderName()
  if (provider === 'replicate') {
    return String(
      process.env.NEXT_PUBLIC_REPLICATE_TTS_MODEL_ID ||
      process.env.NEXT_PUBLIC_TTS_MODEL_ID ||
      'google/gemini-3.1-flash-tts',
    ).trim()
  }
  return String(
    process.env.NEXT_PUBLIC_ELEVENLABS_TTS_MODEL_ID ||
    process.env.NEXT_PUBLIC_TTS_MODEL_ID ||
    'eleven_v3',
  ).trim()
}

export function getTtsProviderCapabilities(): { supportsVoiceChange: boolean; supportsVoiceClone: boolean } {
  const provider = getActiveTtsProviderName()
  return {
    supportsVoiceChange: provider !== 'replicate',
    supportsVoiceClone: provider !== 'replicate',
  }
}

export function getTtsVoiceCatalogKind(modelId?: string | null): 'eleven_v3' | 'qwen' | 'gemini' {
  const provider = getActiveTtsProviderName()
  if (provider !== 'replicate') {
    return 'eleven_v3'
  }
  const resolvedModelId = String(modelId || getDefaultTtsModelId()).toLowerCase()
  if (resolvedModelId.includes('qwen/qwen3-tts')) {
    return 'qwen'
  }
  if (resolvedModelId.includes('google/gemini-3.1-flash-tts') || resolvedModelId.includes('flash-tts')) {
    return 'gemini'
  }
  return 'eleven_v3'
}
