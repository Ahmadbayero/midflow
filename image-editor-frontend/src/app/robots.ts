import type { MetadataRoute } from 'next'

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/api/', '/analytics', '/auth', '/dashboard', '/workflows/'],
    },
    sitemap: 'https://midflow.ai/sitemap.xml',
    host: 'https://midflow.ai',
  }
}
