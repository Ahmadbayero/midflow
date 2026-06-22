import { useState, useCallback } from 'react'
import { authFetch } from '@/services/workflowService'

export type ProviderAdvancedParam = {
  key: string
  type?: string
  description?: string
  enum?: any[]
  default?: any
  minimum?: number
  maximum?: number
}

export type ProviderModel = {
  id: string
  name: string
  modes: string[]
  default_for?: string[]
  image_input?: 'required' | 'optional' | 'none'
  credits_per_generation?: number
  advanced_params?: ProviderAdvancedParam[]
}

export type ProviderInfo = {
  id: string
  name: string
  capabilities: string[]
  models: ProviderModel[]
}

const _cachedProviders: { image?: ProviderInfo[]; video?: ProviderInfo[] } = {}
const _providersPromise: { image?: Promise<any> | null; video?: Promise<any> | null } = {}

export function useInpaint(domain: 'image' | 'video' = 'image') {
  const [providers, setProviders] = useState<ProviderInfo[]>(() => (_cachedProviders[domain] ? (_cachedProviders[domain] as ProviderInfo[]) : []))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const fetchProviders = useCallback(async () => {
    try {
      setError(null)
      if (_cachedProviders[domain] && Array.isArray(_cachedProviders[domain]) && (_cachedProviders[domain] as ProviderInfo[]).length > 0) {
        const existing = _cachedProviders[domain] as ProviderInfo[]
        setProviders(existing)
        return { success: true, providers: existing }
      }
      if (_providersPromise[domain]) {
        const existingPromise = _providersPromise[domain] as Promise<any>
        const data = await existingPromise
        const provs = Array.isArray(data?.providers) ? (data.providers as ProviderInfo[]) : []
        if (provs.length > 0) {
          _cachedProviders[domain] = provs
          setProviders(provs)
        }
        return data
      }
      const url = domain === 'video' ? '/api/video/providers' : '/api/image/providers'
      const p = (async () => {
        const resp = await authFetch(url, { method: 'GET' })
        const data = await resp.json()
        if (!resp.ok || !data?.success) throw new Error(data?.error || 'Failed to load providers')
        return data
      })()
      _providersPromise[domain] = p
      const data = await p
      const provs = Array.isArray(data.providers) ? (data.providers as ProviderInfo[]) : []
      _cachedProviders[domain] = provs
      setProviders(provs)
      _providersPromise[domain] = null
      return data
    } catch (e: any) {
      // On error, clear the in-flight promise so that future calls can retry
      // fetching providers instead of reusing a rejected Promise forever.
      _providersPromise[domain] = null
      setError(e?.message || 'Failed to load providers')
      return null
    }
  }, [domain])

  type InpaintItem = { image_uri: string; mask_uris?: string[]; output_uri: string; options?: Record<string, any>; prompt?: string }

  const runInpaint = useCallback(async (args: {
    provider_id: string
    model_id: string
    prompt?: string
    prompt_per_image?: string
    items: InpaintItem[]
    workflow_id?: string
    step_id?: string
    options?: Record<string, any>
  }) => {
    setLoading(true)
    setError(null)
    try {
      const resp = await authFetch('/api/image/inpaint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      })
      const data = await resp.json()
      if (!resp.ok || !data?.success) throw new Error(data?.error || 'Image generation failed')
      return data as { success: boolean; output_paths: string[] }
    } catch (e: any) {
      setError(e?.message || 'Image generation failed')
      return { success: false, output_paths: [] }
    } finally {
      setLoading(false)
    }
  }, [])

  type UpscaleItem = { image_uri: string; output_uri: string; options?: Record<string, any> }

  const runUpscale = useCallback(async (args: {
    provider_id: string
    model_id: string
    items: UpscaleItem[]
    workflow_id?: string
    step_id?: string
    options?: Record<string, any>
  }) => {
    setLoading(true)
    setError(null)
    try {
      const resp = await authFetch('/api/image/upscale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      })
      const data = await resp.json()
      if (!resp.ok || !data?.success) throw new Error(data?.error || 'Upscale failed')
      return data as { success: boolean; output_paths: string[] }
    } catch (e: any) {
      setError(e?.message || 'Upscale failed')
      return { success: false, output_paths: [] }
    } finally {
      setLoading(false)
    }
  }, [])

  type TextToImageItem = { output_uri: string; prompt?: string; options?: Record<string, any>; init_image_uri?: string; image_uris?: string[]; init_from_prev?: boolean; init_from_index?: number }

  const runTextToImage = useCallback(async (args: {
    provider_id: string
    model_id: string
    prompt?: string
    items: TextToImageItem[]
    workflow_id?: string
    step_id?: string
    options?: Record<string, any>
    sequential?: boolean
  }) => {
    setLoading(true)
    setError(null)
    try {
      const resp = await authFetch('/api/image/text-to-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      })
      const data = await resp.json()
      if (!resp.ok) {
        const msg = data?.error || data?.message || 'Text-to-image generation failed'
        setError(msg)
        return { success: false, output_paths: [], error: msg }
      }
      // resp.ok but logical failure (e.g., model lacks init image support)
      if (!data?.success) {
        const msg = data?.error || data?.message || 'Text-to-image generation failed'
        setError(msg)
        return { success: false, output_paths: [], error: msg }
      }
      return data as { success: boolean; output_paths: string[] }
    } catch (e: any) {
      setError(e?.message || 'Text-to-image generation failed')
      return { success: false, output_paths: [] }
    } finally {
      setLoading(false)
    }
  }, [])

  type TextToVideoItem = { output_uri: string; prompt?: string; options?: Record<string, any> }

  const runTextToVideo = useCallback(async (args: {
    provider_id: string
    model_id: string
    prompt?: string
    items: TextToVideoItem[]
    workflow_id?: string
    step_id?: string
    options?: Record<string, any>
  }) => {
    setLoading(true)
    setError(null)
    try {
      const resp = await authFetch('/api/video/text-to-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      })
      const data = await resp.json()
      if (!resp.ok) {
        const msg = data?.error || data?.message || 'Text-to-video generation failed'
        setError(msg)
        return { success: false, output_paths: [], error: msg }
      }
      if (!data?.success) {
        const msg = data?.error || data?.message || 'Text-to-video generation failed'
        setError(msg)
        return { success: false, output_paths: [], error: msg }
      }
      return data as { success: boolean; output_paths: string[] }
    } catch (e: any) {
      setError(e?.message || 'Text-to-video generation failed')
      return { success: false, output_paths: [] }
    } finally {
      setLoading(false)
    }
  }, [])

  type ImageToVideoItem = { output_uri: string; prompt?: string; options?: Record<string, any>; init_image_uri?: string; end_image_uri?: string; ref_image_uris?: string[]; reference_video_uri?: string; init_from_prev?: boolean; init_from_index?: number }

  const runImageToVideo = useCallback(async (args: {
    provider_id: string
    model_id: string
    prompt?: string
    items: ImageToVideoItem[]
    workflow_id?: string
    step_id?: string
    options?: Record<string, any>
    sequential?: boolean
  }) => {
    setLoading(true)
    setError(null)
    try {
      const resp = await authFetch('/api/video/image-to-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      })
      const data = await resp.json()
      if (!resp.ok) {
        const msg = data?.error || data?.message || 'Image-to-video generation failed'
        setError(msg)
        return { success: false, output_paths: [], error: msg }
      }
      if (!data?.success) {
        const msg = data?.error || data?.message || 'Image-to-video generation failed'
        setError(msg)
        return { success: false, output_paths: [], error: msg }
      }
      return data as { success: boolean; output_paths: string[] }
    } catch (e: any) {
      setError(e?.message || 'Image-to-video generation failed')
      return { success: false, output_paths: [] }
    } finally {
      setLoading(false)
    }
  }, [])

  const runVideoToVideo = useCallback(async (args: {
    provider_id: string
    model_id: string
    prompt?: string
    items: Array<{ output_uri: string; image_uri?: string; video_uri?: string; prompt?: string; options?: Record<string, any> }>
    workflow_id?: string
    step_id?: string
    options?: Record<string, any>
  }) => {
    setLoading(true)
    setError(null)
    try {
      const resp = await authFetch('/api/video/video-to-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      })
      const data = await resp.json()
      if (!resp.ok || !data?.success) {
        const msg = data?.error || data?.message || 'Video-to-video generation failed'
        setError(msg)
        return { success: false, output_paths: [], error: msg }
      }
      return data as { success: boolean; output_paths: string[] }
    } catch (e: any) {
      setError(e?.message || 'Video-to-video generation failed')
      return { success: false, output_paths: [] }
    } finally {
      setLoading(false)
    }
  }, [])

  const runLipsync = useCallback(async (args: {
    provider_id: string
    model_id: string
    prompt?: string
    items: Array<{ output_uri: string; image_uri?: string; video_uri?: string; audio_uri?: string; prompt?: string; options?: Record<string, any> }>
    workflow_id?: string
    step_id?: string
    options?: Record<string, any>
  }) => {
    setLoading(true)
    setError(null)
    try {
      const resp = await authFetch('/api/video/lipsync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      })
      const data = await resp.json()
      if (!resp.ok || !data?.success) {
        const msg = data?.error || data?.message || 'Lip sync generation failed'
        setError(msg)
        return { success: false, output_paths: [], error: msg }
      }
      return data as { success: boolean; output_paths: string[] }
    } catch (e: any) {
      setError(e?.message || 'Lip sync generation failed')
      return { success: false, output_paths: [] }
    } finally {
      setLoading(false)
    }
  }, [])

  const runAutoCaption = useCallback(async (args: {
    provider_id: string
    model_id: string
    items: Array<{ output_uri: string; video_uri?: string; options?: Record<string, any> }>
    workflow_id?: string
    step_id?: string
    options?: Record<string, any>
  }) => {
    setLoading(true)
    setError(null)
    try {
      const resp = await authFetch('/api/video/auto-caption', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      })
      const data = await resp.json()
      if (!resp.ok || !data?.success) {
        const msg = data?.error || data?.message || 'Auto-caption generation failed'
        setError(msg)
        return { success: false, output_paths: [], error: msg }
      }
      return data as { success: boolean; output_paths: string[] }
    } catch (e: any) {
      setError(e?.message || 'Auto-caption generation failed')
      return { success: false, output_paths: [] }
    } finally {
      setLoading(false)
    }
  }, [])

  const runTts = useCallback(async (args: {
    voice_id: string
    model_id: string
    text?: string
    prompt?: string
    items: Array<{ output_uri: string; text?: string }>
    workflow_id?: string
    step_id?: string
  }) => {
    setLoading(true)
    setError(null)
    try {
      const resp = await authFetch('/api/audio/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      })
      const data = await resp.json()
      if (!resp.ok || !data?.success) {
        const msg = data?.error || data?.message || 'TTS generation failed'
        setError(msg)
        return { success: false, output_paths: [], error: msg }
      }
      return data as { success: boolean; output_paths: string[] }
    } catch (e: any) {
      setError(e?.message || 'TTS generation failed')
      return { success: false, output_paths: [] }
    } finally {
      setLoading(false)
    }
  }, [])

  return { providers, fetchProviders, runInpaint, runUpscale, runTextToImage, runTextToVideo, runImageToVideo, runVideoToVideo, runLipsync, runAutoCaption, runTts, loading, error }
}
