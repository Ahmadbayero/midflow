import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

export async function GET(_request: NextRequest, { params }: { params: Promise<{ shareToken: string }> }) {
  try {
    const { shareToken } = await params
    const resp = await fetch(`${API_BASE}/v1/workflows/shared/${encodeURIComponent(shareToken)}`, {
      method: 'GET',
      signal: AbortSignal.timeout(120000),
      cache: 'no-store',
    })

    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }

    return NextResponse.json(data, { status: resp.status })
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to load shared workflow' }, { status: 400 })
  }
}
