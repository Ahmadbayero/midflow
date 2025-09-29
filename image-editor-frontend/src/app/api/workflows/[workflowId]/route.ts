import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

async function ensureToken(request: NextRequest): Promise<string | null> {
  // Prefer Supabase access token if present, then Authorization header
  const token =
    request.cookies.get('sb-access-token')?.value ||
    request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
    null
  return token
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ workflowId: string }> }) {
  try {
    const token = await ensureToken(request)
    const headers: Record<string, string> = {}
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    const { workflowId } = await params
    const resp = await fetch(`${API_BASE}/v1/workflows/${encodeURIComponent(workflowId)}`, { headers, signal: AbortSignal.timeout(20000) })
    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }

    return NextResponse.json(data, { status: resp.status })
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to fetch workflow' }, { status: 400 })
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ workflowId: string }> }) {
  try {
    const token = await ensureToken(request)
    const body = await request.json().catch(() => ({}))
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    const { workflowId } = await params
    const resp = await fetch(`${API_BASE}/v1/workflows/${encodeURIComponent(workflowId)}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    })

    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }

    return NextResponse.json(data, { status: resp.status })
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to update workflow' }, { status: 400 })
  }
}

