import { NextRequest, NextResponse } from 'next/server'

export const maxDuration = 600 // 10 minutes
export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

const getErrorMessage = (error: unknown): string => {
  if (!error) return ''
  if (typeof error === 'string') return error
  if (typeof error === 'object' && 'message' in error) {
    return String((error as any).message || '')
  }
  return ''
}

const isTimeoutAbortError = (error: unknown): boolean => {
  const name = typeof error === 'object' && error && 'name' in error ? String((error as any).name || '') : ''
  const message = getErrorMessage(error)
  const normalized = `${name} ${message}`.toLowerCase()
  return normalized.includes('aborted due to timeout') || normalized.includes('timeout')
}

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

    // Normalize helper for static:// -> /static/
    const toWebPath = (p?: string): string => {
      if (!p || typeof p !== 'string') return ''
      if (p.startsWith('static://')) return '/static/' + p.slice('static://'.length).replace(/^\//, '')
      return p
    }

    const rawItems = Array.isArray(body?.items) ? body.items : []
    const stamp = Date.now()

    const upscaleItems: Array<{ image_path: string; output_path: string; options?: Record<string, any> }> = rawItems.map((it: any, i: number) => ({
      image_path: toWebPath(it?.image_uri),
      output_path: toWebPath(it?.output_uri) || `/static/processed/${body?.workflow_id || 'run'}/${i}/upscaled_${stamp}.png`,
      options: it?.options || undefined,
    }))

    const forwardBody = {
      provider_id: body?.provider_id,
      model_id: body?.model_id,
      options: body?.options || undefined,
      items: upscaleItems,
      workflow_id: body?.workflow_id || null,
      step_id: body?.step_id || null,
    }

    // 1) Queue Celery upscale task
    const queueResp = await fetch(`${API_BASE}/v1/image/upscale`, {
      method: 'POST',
      headers,
      body: JSON.stringify(forwardBody),
      signal: AbortSignal.timeout(30000),
    })
    const queueText = await queueResp.text()
    let queued: any
    try { queued = JSON.parse(queueText) } catch { queued = { message: queueText } }
    if (!queueResp.ok || !queued?.task_id) {
      const errMsg = queued?.detail || queued?.error || 'Failed to queue upscaling task'
      return NextResponse.json({ success: false, message: errMsg, error: errMsg }, { status: queueResp.status || 500 })
    }

    // 2) Poll task status until completion
    const taskId = queued.task_id as string
    const start = Date.now()
    const timeoutMs = 9 * 60 * 1000 // 9 minutes
    let statusPayload: any = null
    let lastPollError = ''
    while (Date.now() - start < timeoutMs) {
      try {
        const s = await fetch(`${API_BASE}/v1/tasks/${taskId}`, {
          signal: AbortSignal.timeout(30000),
          headers,
          cache: 'no-store',
        })
        const statusText = await s.text()
        try {
          statusPayload = JSON.parse(statusText)
        } catch {
          statusPayload = { message: statusText }
        }
        if (!s.ok && !statusPayload?.state) {
          lastPollError = statusPayload?.error || statusPayload?.detail || statusPayload?.message || `Task status request failed (${s.status})`
        }
      } catch (error: any) {
        if (!isTimeoutAbortError(error)) throw error
        lastPollError = getErrorMessage(error) || 'Timed out while checking upscale task status'
        await new Promise(r => setTimeout(r, 1500))
        continue
      }
      if (statusPayload.state === 'SUCCESS' && statusPayload.result) break
      if (statusPayload.state === 'FAILURE') break
      await new Promise(r => setTimeout(r, 1500))
    }

    if (!statusPayload) {
      return NextResponse.json(
        {
          success: false,
          task_id: taskId,
          message: lastPollError || 'Upscaling timed out',
          error: lastPollError || 'Upscaling timed out',
        },
        { status: 504 },
      )
    }

    // 3) Normalize and return result
    let resultPayload: any = statusPayload
    if (statusPayload?.state === 'SUCCESS' && statusPayload?.result) {
      resultPayload = statusPayload.result
    }

    if (resultPayload?.success) {
      const input_paths = Array.isArray(upscaleItems) ? upscaleItems.map(it => it.image_path) : []
      return NextResponse.json({ success: true, input_paths, ...resultPayload }, { status: 200 })
    }

    const errMsg = resultPayload?.error || resultPayload?.detail || 'Failed to upscale image(s)'
    return NextResponse.json({ success: false, message: errMsg, error: errMsg, ...(resultPayload || {}) }, { status: 500 })
  } catch (error: any) {
    console.error('[API Route] Error in image/upscale route:', error)
    const message = getErrorMessage(error) || 'Invalid request'
    return NextResponse.json({ success: false, error: message }, { status: isTimeoutAbortError(error) ? 504 : 400 })
  }
}
