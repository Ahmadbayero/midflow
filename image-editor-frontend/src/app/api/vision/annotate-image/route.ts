import { NextRequest, NextResponse } from 'next/server'

export const maxDuration = 600 // 10 minutes
export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()

    // Prefer explicit Authorization header, then Supabase cookie.
    // This avoids stale cookies overriding fresher client tokens.
    let token =
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
      request.cookies.get('sb-access-token')?.value

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    const forwardBody = {
      image_uri: body?.image_uri,
      mask_uris: body?.mask_uris || [],
      mask_items: body?.mask_items || null,
      draw_mask_overlay: body?.draw_mask_overlay ?? null,
      output_uri: body?.output_uri ?? null,
      workflow_id: body?.workflow_id ?? null,
      step_id: body?.step_id ?? null,
    }

    const resp = await fetch(`${API_BASE}/v1/vision/annotate-image`, {
      method: 'POST',
      headers,
      body: JSON.stringify(forwardBody),
      signal: AbortSignal.timeout(120000),
    })

    const text = await resp.text()
    let data: any
    try {
      data = JSON.parse(text)
    } catch {
      data = { message: text }
    }

    if (!resp.ok || !data?.success) {
      const errMsg = data?.detail || data?.error || data?.message || 'Failed to annotate image'
      return NextResponse.json({ success: false, message: errMsg, error: errMsg }, { status: resp.status || 500 })
    }

    return NextResponse.json({ success: true, ...data }, { status: 200 })
  } catch (error: any) {
    console.error('[API Route] Error in vision/annotate-image route:', error)
    return NextResponse.json({ success: false, error: error?.message || 'Invalid request' }, { status: 400 })
  }
}
