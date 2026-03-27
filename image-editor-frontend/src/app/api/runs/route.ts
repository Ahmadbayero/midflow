import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

export async function GET(request: NextRequest) {
  try {
    // Acquire token from Authorization header first, then Supabase cookie.
    // This avoids stale cookies overriding a fresher client token.
    const token =
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
      request.cookies.get('sb-access-token')?.value ||
      null

    const headers: Record<string, string> = {}
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    const resp = await fetch(`${API_BASE}/v1/runs`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(20000),
    })

    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }

    return NextResponse.json(data, { status: resp.status })
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to fetch runs' }, { status: 400 })
  }
}
