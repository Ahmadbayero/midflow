import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

async function ensureToken(request: NextRequest): Promise<string | null> {
  // Prefer explicit Authorization header, then Supabase access token cookie.
  // This avoids stale cookies overriding a fresher in-memory token from the client.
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

    // Use a lightweight listing mode on the backend so dashboard loads stay fast
    // and avoid rehydrating all Supabase media URLs for every workflow.
    const url = new URL(request.url)
    const wantsSteps = url.searchParams.get('include_steps') === 'true' || url.searchParams.get('include_media') === 'true'
    const lightweightParam = url.searchParams.get('lightweight')
    const useLightweight = lightweightParam === 'true' || (lightweightParam === null && !wantsSteps)
    const qs = useLightweight ? '?lightweight=true' : ''
    const resp = await fetch(`${API_BASE}/v1/workflows${qs}`, { headers, signal: AbortSignal.timeout(120000) })
    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }

    return NextResponse.json(data, { status: resp.status })
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to fetch workflows' }, { status: 400 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const token = await ensureToken(request)
    const body = await request.json().catch(() => ({}))
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    const resp = await fetch(`${API_BASE}/v1/workflows`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120000),
    })

    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }

    return NextResponse.json(data, { status: resp.status })
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to save workflow' }, { status: 400 })
  }
}

