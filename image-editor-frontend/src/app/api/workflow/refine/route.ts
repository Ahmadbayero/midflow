import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'
export const maxDuration = 5

export async function POST(_request: NextRequest) {
  console.warn('[API Route] /api/workflow/refine called but refine is disabled; returning 410.')
  return NextResponse.json(
    {
      success: false,
      message: 'Refine workflow has been removed. Please create a new workflow instead.',
      error: 'REFINE_DISABLED',
    },
    { status: 410 },
  )
}
