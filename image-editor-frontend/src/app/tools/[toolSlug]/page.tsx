import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import ToolSignupGate from '@/components/tools/ToolSignupGate'
import { getPublicTool, type PublicToolSlug } from '@/lib/tools/catalog'

interface ToolRouteProps {
  params: Promise<{
    toolSlug: string
  }>
}

export async function generateMetadata({ params }: ToolRouteProps): Promise<Metadata> {
  const { toolSlug } = await params
  const tool = getPublicTool(toolSlug)
  if (!tool || tool.status !== 'signup_required') {
    return {
      title: 'Tools',
    }
  }

  return {
    title: tool.label,
    description: `Sign up to access ${tool.label.toLowerCase()} inside the full MidFlow workflow builder.`,
    alternates: {
      canonical: `/tools/${tool.slug}`,
    },
  }
}

export default async function ToolGatePage({ params }: ToolRouteProps) {
  const { toolSlug } = await params
  const tool = getPublicTool(toolSlug)

  if (!tool || tool.status !== 'signup_required') {
    notFound()
  }

  return (
    <ToolSignupGate
      slug={tool.slug}
      eyebrow="Full App Tool"
      title={`${tool.label} is available in the full workflow builder`}
      description={tool.description}
    />
  )
}

export function generateStaticParams() {
  return []
}
