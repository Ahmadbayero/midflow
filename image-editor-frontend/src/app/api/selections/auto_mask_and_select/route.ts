import { NextRequest, NextResponse } from 'next/server'

// Extend the timeout for this long-running endpoint
export const maxDuration = 600 // 10 minutes timeout
export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

export async function POST(request: NextRequest) {
  return NextResponse.json({ success: false, error: 'Disabled in MVP' }, { status: 410 })
}

