import { useState, useCallback } from 'react'
import type { ProviderInfo } from './useInpaint'

export function useVideoProviders() {
  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const fetchProviders = useCallback(async () => {
    try {
      setError(null)
      const resp = await fetch('/api/video/providers', { method: 'GET' })
      const data = await resp.json()
      if (!resp.ok || !data?.success) throw new Error(data?.error || 'Failed to load video providers')
      setProviders(Array.isArray(data.providers) ? data.providers : [])
      return data
    } catch (e: any) {
      setError(e?.message || 'Failed to load video providers')
      return null
    }
  }, [])

  return { providers, fetchProviders, loading, error }
}
