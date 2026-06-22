import { NextRequest, NextResponse } from 'next/server'

export const maxDuration = 600
export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()

    let token =
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
      request.cookies.get('sb-access-token')?.value || ''

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    const toWebPath = (p?: string): string => {
      if (!p || typeof p !== 'string') return ''
      if (p.startsWith('static://')) return '/static/' + p.slice('static://'.length).replace(/^\//, '')
      return p
    }

    const rawItems = Array.isArray(body?.items) ? body.items : []
    const videoItems = rawItems.map((it: any, i: number) => ({
      image_path: toWebPath(it?.image_uri || it?.image_path) || undefined,
      video_path: toWebPath(it?.video_uri || it?.video_path) || undefined,
      audio_path: toWebPath(it?.audio_uri || it?.audio_path) || undefined,
      output_path:
        toWebPath(it?.output_uri) || `/static/processed/${body?.workflow_id || 'run'}/${i}/output.mp4`,
      prompt: typeof it?.prompt === 'string' ? it.prompt : undefined,
      options: it?.options || undefined,
    }))

    const forwardBody = {
      mode: 'video_lipsync',
      provider_id: body?.provider_id,
      model_id: body?.model_id,
      prompt: body?.prompt || null,
      options: body?.options || undefined,
      items: videoItems,
      workflow_id: body?.workflow_id || null,
      step_id: body?.step_id || null,
    }

    const queueResp = await fetch(`${API_BASE}/v1/video/generate`, {
      method: 'POST',
      headers,
      body: JSON.stringify(forwardBody),
      signal: AbortSignal.timeout(20000),
    })
    const queueText = await queueResp.text()
    let queued: any
    try { queued = JSON.parse(queueText) } catch { queued = { message: queueText } }
    if (!queueResp.ok || !queued?.task_id) {
      const errMsg = queued?.detail || queued?.error || 'Failed to queue lipsync task'
      return NextResponse.json({ success: false, message: errMsg, error: errMsg }, { status: queueResp.status || 500 })
    }

    const taskId = queued.task_id as string
    const start = Date.now()
    const timeoutMs = 9 * 60 * 1000
    let statusPayload: any = null
    while (Date.now() - start < timeoutMs) {
      const s = await fetch(`${API_BASE}/v1/tasks/${taskId}`, { signal: AbortSignal.timeout(15000), headers })
      statusPayload = await s.json()
      if (statusPayload.state === 'SUCCESS' && statusPayload.result) break
      if (statusPayload.state === 'FAILURE') break
      await new Promise(r => setTimeout(r, 1500))
    }

    if (!statusPayload) {
      return NextResponse.json({ success: false, message: 'Lip sync generation timed out' }, { status: 504 })
    }

    let resultPayload: any = statusPayload
    if (statusPayload?.state === 'SUCCESS' && statusPayload?.result) {
      resultPayload = statusPayload.result
    }

    if (resultPayload?.success) {
      const output_paths = Array.isArray(resultPayload.output_paths) ? resultPayload.output_paths : []
      return NextResponse.json({ success: true, output_paths, ...resultPayload }, { status: 200 })
    }

    const errMsg = resultPayload?.error || resultPayload?.detail || 'Failed to generate lip sync video(s)'
    return NextResponse.json({ success: false, message: errMsg, error: errMsg, ...(resultPayload || {}) }, { status: 500 })
  } catch (error: any) {
    console.error('[API Route] Error in video/lipsync route:', error)
    return NextResponse.json({ success: false, error: error?.message || 'Invalid request' }, { status: 400 })
  }
}
