import type { MetadataRoute } from 'next'

import { PUBLIC_TOOLS } from '@/lib/tools/catalog'

const BASE_URL = 'https://midflow.ai'

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date()
  const liveToolEntries = PUBLIC_TOOLS.filter((tool) => tool.status === 'live').map((tool) => ({
    url: `${BASE_URL}/tools/${tool.slug}`,
    lastModified: now,
    changeFrequency: 'weekly' as const,
    priority: 0.85,
  }))

  return [
    {
      url: `${BASE_URL}/`,
      lastModified: now,
      changeFrequency: 'weekly',
      priority: 1,
    },
    {
      url: `${BASE_URL}/tools`,
      lastModified: now,
      changeFrequency: 'daily',
      priority: 0.95,
    },
    ...liveToolEntries,
    {
      url: `${BASE_URL}/discover`,
      lastModified: now,
      changeFrequency: 'daily',
      priority: 0.9,
    },
    {
      url: `${BASE_URL}/privacy`,
      lastModified: now,
      changeFrequency: 'yearly',
      priority: 0.2,
    },
    {
      url: `${BASE_URL}/terms`,
      lastModified: now,
      changeFrequency: 'yearly',
      priority: 0.2,
    },
  ]
}
