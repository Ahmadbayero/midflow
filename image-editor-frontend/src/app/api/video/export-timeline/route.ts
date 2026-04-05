import { NextRequest, NextResponse } from 'next/server'

export const maxDuration = 600
export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

const toPublicOutputUrl = (value: unknown, request: NextRequest): string => {
  const raw = String(value || '').trim()
  if (!raw) return ''
  try {
    if (raw.startsWith('http://') || raw.startsWith('https://')) {
      const parsed = new URL(raw)
      if (parsed.pathname.startsWith('/static/')) {
        return new URL(parsed.pathname + parsed.search + parsed.hash, request.nextUrl.origin).toString()
      }
      return parsed.toString()
    }
    if (raw.startsWith('static://')) {
      return new URL(`/static/${raw.slice('static://'.length).replace(/^\/*/, '')}`, request.nextUrl.origin).toString()
    }
    if (raw.startsWith('/static/')) {
      return new URL(raw, request.nextUrl.origin).toString()
    }
    if (raw.startsWith('static/')) {
      return new URL(`/static/${raw.slice('static/'.length).replace(/^\/*/, '')}`, request.nextUrl.origin).toString()
    }
    return new URL(raw, request.nextUrl.origin).toString()
  } catch {
    return raw
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()

    // Prefer explicit Authorization header, then Supabase cookie.
    // This avoids stale cookies overriding fresher client tokens.
    let token =
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
      request.cookies.get('sb-access-token')?.value || ''

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    // Validate tracks
    const tracks = body?.tracks
    if (!Array.isArray(tracks) || tracks.length === 0) {
      return NextResponse.json(
        { success: false, error: 'No tracks provided for export' },
        { status: 400 },
      )
    }

    const forwardBody = {
      tracks: tracks,
      width: body?.width || null,
      height: body?.height || null,
      fps: body?.fps || null,
      format: body?.format || 'mp4',
      workflow_id: body?.workflow_id || null,
      owner_id: body?.owner_id || null,
    }

    // 1) Queue Celery export task
    const queueResp = await fetch(`${API_BASE}/v1/video/export`, {
      method: 'POST',
      headers,
      body: JSON.stringify(forwardBody),
      signal: AbortSignal.timeout(20000),
    })
    const queueText = await queueResp.text()
    let queued: any
    try {
      queued = JSON.parse(queueText)
    } catch {
      queued = { message: queueText }
    }
    if (!queueResp.ok || !queued?.task_id) {
      const errMsg = queued?.detail || queued?.error || 'Failed to queue export task'
      return NextResponse.json(
        { success: false, message: errMsg, error: errMsg },
        { status: queueResp.status || 500 },
      )
    }

    // 2) Poll task status until completion
    const taskId = queued.task_id as string
    const start = Date.now()
    const timeoutMs = 9 * 60 * 1000 // 9 minutes
    let statusPayload: any = null
    while (Date.now() - start < timeoutMs) {
      const s = await fetch(`${API_BASE}/v1/tasks/${taskId}`, {
        signal: AbortSignal.timeout(15000),
        headers,
      })
      statusPayload = await s.json()
      if (statusPayload.state === 'SUCCESS' && statusPayload.result) break
      if (statusPayload.state === 'FAILURE') break
      await new Promise(r => setTimeout(r, 1500))
    }

    if (!statusPayload) {
      return NextResponse.json(
        { success: false, message: 'Export timed out' },
        { status: 504 },
      )
    }

    // 3) Normalize and return result
    let resultPayload: any = statusPayload
    if (statusPayload?.state === 'SUCCESS' && statusPayload?.result) {
      resultPayload = statusPayload.result
    }

    if (resultPayload?.success) {
      const outputUrl = toPublicOutputUrl(resultPayload.output_url, request)
      return NextResponse.json({
        success: true,
        ...resultPayload,
        output_url: outputUrl,
        output_url_public: outputUrl,
      }, { status: 200 })
    }

    const errMsg = resultPayload?.error || resultPayload?.detail || 'Failed to export video'
    return NextResponse.json(
      { success: false, message: errMsg, error: errMsg, ...(resultPayload || {}) },
      { status: 500 },
    )
  } catch (error: any) {
    console.error('[API Route] Error in video/export-timeline route:', error)
    return NextResponse.json(
      { success: false, error: error?.message || 'Invalid request' },
      { status: 400 },
    )
  }
}
