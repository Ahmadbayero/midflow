import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const backendUrl = `${API_BASE}/v1/ai/video-clone/analyze`

    // Prefer explicit Authorization header, then Supabase cookie.
    // This avoids stale cookies overriding fresher client tokens.
    let token =
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
      request.cookies.get('sb-access-token')?.value

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers['Authorization'] = `Bearer ${token}`

    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    // Queue Celery task on backend. We intentionally do NOT attach a short
    // per-request timeout here because the backend may perform credit checks
    // and other bookkeeping before enqueueing the Celery task. The overall
    // route is still bounded by Next's maxDuration and the polling timeout
    // below.
    const resp = await fetch(backendUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })

    const text = await resp.text()
    let queued: any
    try { queued = JSON.parse(text) } catch { queued = { message: text } }

    if (!resp.ok || !queued?.task_id) {
      const msg = queued?.detail || queued?.error || queued?.message || 'Failed to queue reference media analysis'
      return NextResponse.json(
        { success: false, message: msg, error: msg },
        { status: resp.status || 500 },
      )
    }

    // Poll task status until completion (SUCCESS or FAILURE)
    const taskId = queued.task_id as string
    const start = Date.now()
    const timeoutMs = 240000 // 4 minutes, same as workflow generate
    let resultPayload: any = null

    while (Date.now() - start < timeoutMs) {
      const pollHeaders: Record<string, string> = {}
      if (token) pollHeaders['Authorization'] = `Bearer ${token}`
      if (guestRef) pollHeaders['Cookie'] = `guest_ref=${guestRef}`

      let statusJson: any = null
      try {
        const statusResp = await fetch(`${API_BASE}/v1/tasks/${taskId}`, {
          method: 'GET',
          headers: pollHeaders,
        })

        statusJson = await statusResp.json().catch(() => ({ state: 'FAILURE', result: null }))
      } catch (err: any) {
        console.error('[API Route] /api/video-clone/analyze poll error:', err)
        // Treat polling errors as transient; the outer timeoutMs still bounds
        // total wait time for this route.
        await new Promise(r => setTimeout(r, 1500))
        continue
      }

      if (statusJson && statusJson.state === 'SUCCESS' && statusJson.result) {
        resultPayload = statusJson.result
        break
      }
      if (statusJson && statusJson.state === 'FAILURE') {
        resultPayload = statusJson
        break
      }

      await new Promise(r => setTimeout(r, 1500))
    }

    if (!resultPayload) {
      return NextResponse.json(
        { success: false, message: 'Reference media analysis timed out', error: 'timeout' },
        { status: 504 },
      )
    }

    // Success path: the Celery task already returns { success, analysis } (or similar)
    if (resultPayload.success) {
      return NextResponse.json(resultPayload, { status: 200 })
    }

    // Error path: normalize error message shape for frontend
    const errMsg =
      resultPayload.error ||
      resultPayload.detail ||
      resultPayload.message ||
      'Reference media analysis failed'

    return NextResponse.json(
      { success: false, message: errMsg, error: errMsg },
      { status: 500 },
    )
  } catch (error: any) {
    console.error('[API Route] /api/video-clone/analyze error:', error)

    // Preserve the actual error message so the frontend can distinguish
    // between validation issues, backend failures, and timeouts/aborts.
    const name = (error && (error as any).name) || ''
    const isTimeout = name === 'TimeoutError' || name === 'AbortError'

    const baseMessage =
      (error && typeof (error as any).message === 'string' && (error as any).message) ||
      (isTimeout
        ? 'Reference media analysis timed out while waiting for the backend'
        : 'Reference media analysis request failed')

    return NextResponse.json(
      { success: false, message: baseMessage, error: baseMessage },
      { status: isTimeout ? 504 : 400 },
    )
  }
}
