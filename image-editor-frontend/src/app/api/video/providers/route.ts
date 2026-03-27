import { NextRequest, NextResponse } from 'next/server'

export const maxDuration = 600
export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

export async function GET(request: NextRequest) {
  try {
    // Prefer explicit Authorization header, then Supabase cookie.
    // This avoids stale cookies overriding fresher client tokens.
    let token =
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
      request.cookies.get('sb-access-token')?.value || ''

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    const resp = await fetch(`${API_BASE}/v1/video/providers`, { method: 'GET', headers, signal: AbortSignal.timeout(15000) })
    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }
    if (!resp.ok) {
      const err = data?.detail || data?.error || 'Failed to fetch video providers'
      // Return 200 with success: false to avoid browser console error spam
      return NextResponse.json({ success: false, error: err, providers: [] }, { status: 200 })
    }
    return NextResponse.json({ success: true, ...data }, { status: 200 })
  } catch (error: any) {
    // Return 200 with success: false to avoid browser console error spam for network issues
    return NextResponse.json({ success: false, error: error?.message || 'Failed to load video providers', providers: [] }, { status: 200 })
  }
}
