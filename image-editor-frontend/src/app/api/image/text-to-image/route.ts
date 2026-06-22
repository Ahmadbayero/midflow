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

    // Normalize helper for static:// -> /static/
    const toWebPath = (p?: string): string => {
      if (!p || typeof p !== 'string') return ''
      if (p.startsWith('static://')) return '/static/' + p.slice('static://'.length).replace(/^\//, '')
      return p
    }

    const rawItems = Array.isArray(body?.items) ? body.items : []

    // Build txt2img items; allow per-item prompt and optional init/chain flags
    const txt2imgItems: Array<{ output_path: string; prompt?: string; options?: Record<string, any>; init_image_path?: string; image_uris?: string[]; init_from_prev?: boolean; init_from_index?: number }> = rawItems.map((it: any, i: number) => ({
      output_path: toWebPath(it?.output_uri) || `/static/processed/${body?.workflow_id || 'run'}/${i}/generated.png`,
      prompt: typeof it?.prompt === 'string' ? it.prompt : undefined,
      options: it?.options || undefined,
      init_image_path: toWebPath(it?.init_image_uri || it?.image_uri),
      image_uris: Array.isArray(it?.image_uris) ? it.image_uris.map((uri: string) => toWebPath(uri)).filter(Boolean) : undefined,
      init_from_prev: Boolean(it?.init_from_prev) || undefined,
      init_from_index: Number.isInteger(it?.init_from_index) ? Number(it?.init_from_index) : undefined,
    }))

    const anyHasInit = txt2imgItems.some(it => typeof it.init_image_path === 'string' && it.init_image_path.length > 0)
    const isSequential = Boolean(body?.sequential) || (!anyHasInit && txt2imgItems.some(it => it.init_from_prev || typeof it.init_from_index === 'number'))

    const forwardBody = {
      mode: isSequential ? 'text_to_image_sequential' : 'text_to_image',
      provider_id: body?.provider_id,
      model_id: body?.model_id,
      prompt: body?.prompt || null,
      options: body?.options || undefined,
      items: txt2imgItems,
      workflow_id: body?.workflow_id || null,
      step_id: body?.step_id || null,
    }

    // 1) Queue Celery text-to-image task via generic generate endpoint
    const queueResp = await fetch(`${API_BASE}/v1/image/generate`, {
      method: 'POST',
      headers,
      body: JSON.stringify(forwardBody),
      signal: AbortSignal.timeout(20000),
    })
    const queueText = await queueResp.text()
    let queued: any
    try { queued = JSON.parse(queueText) } catch { queued = { message: queueText } }
    if (!queueResp.ok || !queued?.task_id) {
      const errMsg = queued?.detail || queued?.error || 'Failed to queue text-to-image task'
      return NextResponse.json({ success: false, message: errMsg, error: errMsg }, { status: queueResp.status || 500 })
    }

    // 2) Poll task status until completion
    const taskId = queued.task_id as string
    const start = Date.now()
    const timeoutMs = 9 * 60 * 1000 // 9 minutes
    let statusPayload: any = null
    while (Date.now() - start < timeoutMs) {
      const s = await fetch(`${API_BASE}/v1/tasks/${taskId}`, { signal: AbortSignal.timeout(15000), headers })
      statusPayload = await s.json()
      if (statusPayload.state === 'SUCCESS' && statusPayload.result) break
      if (statusPayload.state === 'FAILURE') break
      await new Promise(r => setTimeout(r, 1500))
    }

    if (!statusPayload) {
      return NextResponse.json({ success: false, message: 'Text-to-image generation timed out' }, { status: 504 })
    }

    // 3) Normalize and return result
    let resultPayload: any = statusPayload
    if (statusPayload?.state === 'SUCCESS' && statusPayload?.result) {
      resultPayload = statusPayload.result
    }

    if (resultPayload?.success) {
      const output_paths = Array.isArray(resultPayload.output_paths) ? resultPayload.output_paths : []
      return NextResponse.json({ success: true, output_paths, ...resultPayload }, { status: 200 })
    }

    const errMsg = resultPayload?.error || resultPayload?.detail || 'Failed to generate image(s)'
    return NextResponse.json({ success: false, message: errMsg, error: errMsg, ...(resultPayload || {}) }, { status: 500 })
  } catch (error: any) {
    console.error('[API Route] Error in image/text-to-image route:', error)
    return NextResponse.json({ success: false, error: error?.message || 'Invalid request' }, { status: 400 })
  }
}
