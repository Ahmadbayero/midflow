import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

export async function GET(request: NextRequest, { params }: { params: Promise<{ task_id: string }> }) {
  const { task_id } = await params
  try {
    // Forward Supabase access token to backend as Authorization header
    const incomingAuth = request.headers.get('authorization') || undefined
    const cookieToken =
      request.cookies.get('sb-access-token')?.value ||
      request.cookies.get('sb:token')?.value
    const headers: Record<string, string> = {}
    if (incomingAuth) {
      headers['Authorization'] = incomingAuth
    } else if (cookieToken) {
      headers['Authorization'] = `Bearer ${cookieToken}`
    }
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    const resp = await fetch(`${API_BASE}/v1/tasks/${encodeURIComponent(task_id)}`, {
      // Forward with a conservative timeout
      signal: AbortSignal.timeout(15000),
      headers,
    }) 
    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }
    return NextResponse.json(data, { status: resp.status })
  } catch (error: any) {
    console.error('[API Route] Error proxying task status:', error)
    return NextResponse.json({ task_id, state: 'FAILURE', error: error?.message || 'Upstream error' }, { status: 502 })
  }
}

