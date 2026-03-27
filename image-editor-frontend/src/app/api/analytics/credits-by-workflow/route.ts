import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

async function ensureToken(request: NextRequest): Promise<string | null> {
  const token =
    request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
    request.cookies.get('sb-access-token')?.value ||
    null
  return token
}

export async function GET(request: NextRequest) {
  try {
    const token = await ensureToken(request)
    const headers: Record<string, string> = {}
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    const resp = await fetch(`${API_BASE}/v1/analytics/credits-by-workflow`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(20000),
    })

    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }

    return NextResponse.json(data, { status: resp.status })
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to fetch analytics' }, { status: 400 })
  }
}
