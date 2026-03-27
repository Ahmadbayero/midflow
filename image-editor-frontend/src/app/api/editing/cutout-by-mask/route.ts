import { NextRequest, NextResponse } from 'next/server'

export const maxDuration = 600
export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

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

    const image_path = typeof body?.image_path === 'string' ? body.image_path : ''
    const mask_paths = Array.isArray(body?.mask_paths) ? body.mask_paths : []
    const mask_items = Array.isArray(body?.mask_items) ? body.mask_items : []
    const keep_selection = typeof body?.keep_selection === 'boolean' ? body.keep_selection : true

    if (!image_path) {
      return NextResponse.json({ success: false, message: 'Missing image_path', error: 'Missing image_path' }, { status: 400 })
    }
    if ((!Array.isArray(mask_paths) || mask_paths.length === 0) && (!Array.isArray(mask_items) || mask_items.length === 0)) {
      return NextResponse.json({ success: false, message: 'Missing masks', error: 'Missing masks' }, { status: 400 })
    }

    const stamp = Date.now()
    const rand = Math.random().toString(36).slice(2, 8)
    const output_path = typeof body?.output_path === 'string' && body.output_path
      ? body.output_path
      : `/static/processed/editor/${stamp}_${rand}_cutout.png`

    const workflow_id = typeof body?.workflow_id === 'string' ? body.workflow_id : null
    const step_id = typeof body?.step_id === 'string' ? body.step_id : null

    const queueResp = await fetch(`${API_BASE}/v1/vision/apply-cutouts-with-masks`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ image_path, mask_paths, mask_items, output_path, keep_selection, workflow_id, step_id }),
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
      const errMsg = queued?.detail || queued?.error || queued?.message || 'Failed to queue cutout'
      return NextResponse.json({ success: false, message: errMsg, error: errMsg }, { status: queueResp.status || 500 })
    }

    const taskId = queued.task_id as string
    const start = Date.now()
    const timeoutMs = 6 * 60 * 1000
    let statusPayload: any = null

    while (Date.now() - start < timeoutMs) {
      const s = await fetch(`${API_BASE}/v1/tasks/${taskId}`, { signal: AbortSignal.timeout(15000), headers })
      statusPayload = await s.json()
      if (statusPayload.state === 'SUCCESS' && statusPayload.result) break
      if (statusPayload.state === 'FAILURE') break
      await sleep(1200)
    }

    if (!statusPayload) {
      return NextResponse.json({ success: false, message: 'Cutout timed out', error: 'Cutout timed out' }, { status: 504 })
    }

    let resultPayload: any = statusPayload
    if (statusPayload?.state === 'SUCCESS' && statusPayload?.result) {
      resultPayload = statusPayload.result
    }

    if (resultPayload?.success) {
      return NextResponse.json({
        success: true,
        message: 'Cutout complete',
        output_path: resultPayload.output_path || output_path,
        output_paths: resultPayload.output_paths || undefined,
      }, { status: 200 })
    }

    const errMsg = resultPayload?.error || resultPayload?.detail || resultPayload?.message || 'Cutout failed'
    return NextResponse.json({ success: false, message: errMsg, error: errMsg, ...(resultPayload || {}) }, { status: 500 })
  } catch (error: any) {
    console.error('[API Route] Error in editing/cutout-by-mask route:', error)
    return NextResponse.json({ success: false, error: error?.message || 'Invalid request' }, { status: 400 })
  }
}
