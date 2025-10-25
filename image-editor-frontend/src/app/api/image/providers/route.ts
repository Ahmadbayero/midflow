import { NextRequest, NextResponse } from 'next/server'

export const maxDuration = 600
export const dynamic = 'force-dynamic'

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

export async function GET(request: NextRequest) {
  try {
    let token =
      request.cookies.get('sb-access-token')?.value ||
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') || ''

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    const resp = await fetch(`${API_BASE}/v1/image/providers`, { method: 'GET', headers, signal: AbortSignal.timeout(15000) })
    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }
    if (!resp.ok) {
      const err = data?.detail || data?.error || 'Failed to fetch providers'
      return NextResponse.json({ success: false, error: err }, { status: resp.status || 500 })
    }
    return NextResponse.json({ success: true, ...data }, { status: 200 })
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error?.message || 'Invalid request' }, { status: 400 })
  }
}
