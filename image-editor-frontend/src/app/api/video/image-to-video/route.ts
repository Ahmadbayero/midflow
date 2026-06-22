import { NextRequest, NextResponse } from 'next/server'

export const maxDuration = 600
export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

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

    // Normalize helper for static:// -> /static/
    const toWebPath = (p?: string): string => {
      if (!p || typeof p !== 'string') return ''
      if (p.startsWith('static://')) return '/static/' + p.slice('static://'.length).replace(/^\//, '')
      return p
    }

    const rawItems = Array.isArray(body?.items) ? body.items : []

    // Build image-to-video items; allow per-item prompt, options, and start/end frames
    const videoItems: Array<{
      output_path: string
      prompt?: string
      options?: Record<string, any>
      init_image_path?: string
      end_image_path?: string
      ref_image_uris?: string[]
      reference_video_path?: string
    }> = rawItems.map((it: any, i: number) => {
      const initPath = toWebPath(it?.init_image_uri || it?.image_uri)
      const endPath = toWebPath(it?.end_image_uri)
      const refImageUris = Array.isArray(it?.ref_image_uris)
        ? it.ref_image_uris.map((uri: any) => toWebPath(typeof uri === 'string' ? uri : '')).filter(Boolean)
        : undefined
      const referenceVideoPath = toWebPath(it?.reference_video_uri || it?.reference_video_path)
      return {
        output_path:
          toWebPath(it?.output_uri) || `/static/processed/${body?.workflow_id || 'run'}/${i}/generated.mp4`,
        prompt: typeof it?.prompt === 'string' ? it.prompt : undefined,
        options: it?.options || undefined,
        init_image_path: initPath || undefined,
        end_image_path: endPath || undefined,
        ref_image_uris: refImageUris && refImageUris.length > 0 ? refImageUris : undefined,
        reference_video_path: referenceVideoPath || undefined,
      }
    })

    const isSequential = body?.sequential === true
    const forwardBody = {
      mode: isSequential ? 'image_to_video_sequential' : 'image_to_video',
      provider_id: body?.provider_id,
      model_id: body?.model_id,
      prompt: body?.prompt || null,
      options: body?.options || undefined,
      items: videoItems,
      workflow_id: body?.workflow_id || null,
      step_id: body?.step_id || null,
    }

    // 1) Queue Celery image-to-video task via generic generate endpoint
    const queueResp = await fetch(`${API_BASE}/v1/video/generate`, {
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
      const errMsg = queued?.detail || queued?.error || 'Failed to queue image-to-video task'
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
        { success: false, message: 'Image-to-video generation timed out' },
        { status: 504 },
      )
    }

    // 3) Normalize and return result
    let resultPayload: any = statusPayload
    if (statusPayload?.state === 'SUCCESS' && statusPayload?.result) {
      resultPayload = statusPayload.result
    }

    if (resultPayload?.success) {
      const output_paths = Array.isArray(resultPayload.output_paths)
        ? resultPayload.output_paths
        : []
      return NextResponse.json({ success: true, output_paths, ...resultPayload }, { status: 200 })
    }

    const errMsg = resultPayload?.error || resultPayload?.detail || 'Failed to generate video(s)'
    return NextResponse.json(
      { success: false, message: errMsg, error: errMsg, ...(resultPayload || {}) },
      { status: 500 },
    )
  } catch (error: any) {
    console.error('[API Route] Error in video/image-to-video route:', error)
    return NextResponse.json(
      { success: false, error: error?.message || 'Invalid request' },
      { status: 400 },
    )
  }
}
