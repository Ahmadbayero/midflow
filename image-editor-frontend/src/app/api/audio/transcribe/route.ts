import { NextRequest, NextResponse } from 'next/server'

export const maxDuration = 600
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

    let token =
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
      request.cookies.get('sb-access-token')?.value

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    const toWebPath = (p?: string): string => {
      if (!p || typeof p !== 'string') return ''
      if (p.startsWith('static://')) return '/static/' + p.slice('static://'.length).replace(/^\//, '')
      return p
    }

    const audioUri = toWebPath(body?.audio_uri)
    if (!audioUri) {
      return NextResponse.json({ success: false, message: 'Missing audio_uri', error: 'Missing audio_uri' }, { status: 400 })
    }

    const forwardBody = {
      provider_id: body?.provider_id,
      model_id: body?.model_id,
      audio_uri: audioUri,
      options: body?.options || undefined,
      workflow_id: body?.workflow_id || null,
      step_id: body?.step_id || null,
    }

    const queueResp = await fetch(`${API_BASE}/v1/audio/transcribe`, {
      method: 'POST',
      headers,
      body: JSON.stringify(forwardBody),
      signal: AbortSignal.timeout(30000),
    })
    const queueText = await queueResp.text()
    let queued: any
    try { queued = JSON.parse(queueText) } catch { queued = { message: queueText } }
    if (!queueResp.ok || !queued?.task_id) {
      const errMsg = queued?.detail || queued?.error || queued?.message || 'Failed to queue transcription task'
      return NextResponse.json({ success: false, message: errMsg, error: errMsg }, { status: queueResp.status || 500 })
    }

    const taskId = queued.task_id as string
    const start = Date.now()
    const timeoutMs = 9 * 60 * 1000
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
        lastPollError = getErrorMessage(error) || 'Timed out while checking transcription task status'
        await new Promise((r) => setTimeout(r, 1500))
        continue
      }
      if (statusPayload?.state === 'SUCCESS' && statusPayload?.result) break
      if (statusPayload?.state === 'FAILURE') break
      await new Promise((r) => setTimeout(r, 1500))
    }

    if (!statusPayload) {
      return NextResponse.json(
        {
          success: false,
          task_id: taskId,
          message: lastPollError || 'Transcription timed out',
          error: lastPollError || 'Transcription timed out',
        },
        { status: 504 },
      )
    }

    let resultPayload: any = statusPayload
    if (statusPayload?.state === 'SUCCESS' && statusPayload?.result) {
      resultPayload = statusPayload.result
    }

    if (resultPayload?.success) {
      return NextResponse.json({ success: true, ...resultPayload }, { status: 200 })
    }

    const errMsg = resultPayload?.error || resultPayload?.detail || resultPayload?.message || 'Failed to transcribe audio'
    return NextResponse.json({ success: false, message: errMsg, error: errMsg, ...(resultPayload || {}) }, { status: 500 })
  } catch (error: any) {
    console.error('[API Route] Error in audio/transcribe route:', error)
    const message = getErrorMessage(error) || 'Invalid request'
    return NextResponse.json({ success: false, error: message }, { status: isTimeoutAbortError(error) ? 504 : 400 })
  }
}
