import { useState, useCallback } from 'react'

export type ProviderModel = {
  id: string
  name: string
  modes: string[]
  default_for?: string[]
}

export type ProviderInfo = {
  id: string
  name: string
  capabilities: string[]
  models: ProviderModel[]
}

export function useInpaint() {
  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const fetchProviders = useCallback(async () => {
    try {
      setError(null)
      const resp = await fetch('/api/image/providers', { method: 'GET' })
      const data = await resp.json()
      if (!resp.ok || !data?.success) throw new Error(data?.error || 'Failed to load providers')
      setProviders(Array.isArray(data.providers) ? data.providers : [])
      return data
    } catch (e: any) {
      setError(e?.message || 'Failed to load providers')
      return null
    }
  }, [])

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
      const resp = await fetch('/api/image/inpaint', {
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
      const resp = await fetch('/api/image/upscale', {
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

  return { providers, fetchProviders, runInpaint, runUpscale, loading, error }
}
