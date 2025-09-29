import { NextRequest, NextResponse } from 'next/server'

// Extend the timeout for this long-running endpoint
export const maxDuration = 600 // 10 minutes timeout
export const dynamic = 'force-dynamic'

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

export async function POST(request: NextRequest) {
  try {
    // Parse request from client
    const body = await request.json()

    // Acquire token from Supabase cookie or Authorization header
    let token =
      request.cookies.get('sb-access-token')?.value ||
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '')

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    // Map frontend request to backend schema (AutoMaskAndSelectRequest)
    const forwardBody = {
      // Workflow context
      workflow_id: body?.workflow_id,
      step_id: body?.step_id,
      // Required fields
      user_request: body?.user_request,
      exemplar_image_path: body?.exemplar_image_path,
      exemplar_binary_mask_path: body?.exemplar_binary_mask_path,
      exemplar_mask_data: body?.exemplar_mask_data,
      // Targets expected as [{ mediaId, serverFilePath }]
      targets: Array.isArray(body?.targets)
        ? body.targets.map((t: any) => ({ mediaId: t.mediaId, serverFilePath: t.serverFilePath }))
        : [],
      // Options passthrough
      options: body?.options,
    }

    // 1) Queue Celery vision task
    const queueResp = await fetch(`${API_BASE}/v1/vision/auto-mask-and-select`, {
      method: 'POST',
      headers,
      body: JSON.stringify(forwardBody),
      signal: AbortSignal.timeout(15000),
    })
    const queueText = await queueResp.text()
    let queued: any
    try { queued = JSON.parse(queueText) } catch { queued = { message: queueText } }
    if (!queueResp.ok || !queued?.task_id) {
      const errMsg = queued?.detail || queued?.error || 'Failed to queue mask selection task'
      return NextResponse.json({ success: false, message: errMsg, error: errMsg }, { status: queueResp.status || 500 })
    }

    // 2) Poll task status until completion
    const taskId = queued.task_id as string
    const start = Date.now()
    const timeoutMs = 9 * 60 * 1000 // 9 minutes
    let resultPayload: any = null
    while (Date.now() - start < timeoutMs) {
      const s = await fetch(`${API_BASE}/v1/tasks/${taskId}`, { signal: AbortSignal.timeout(15000), headers })
      const st = await s.json()
      if (st.state === 'SUCCESS' && st.result) { resultPayload = st.result; break }
      if (st.state === 'FAILURE') { resultPayload = st; break }
      await new Promise(r => setTimeout(r, 1500))
    }

    if (!resultPayload) {
      return NextResponse.json({ success: false, message: 'Mask selection timed out' }, { status: 504 })
    }

    // 3) Return model result shape expected by frontend service
    if (resultPayload.success && resultPayload.result) {
      return NextResponse.json({ success: true, ...resultPayload.result }, { status: 200 })
    }

    const errMsg = resultPayload.error || resultPayload.detail || 'Failed to select masks'
    return NextResponse.json({ success: false, message: errMsg, error: errMsg }, { status: 500 })
  } catch (error: any) {
    console.error('[API Route] Error in selections route:', error)
    return NextResponse.json({ success: false, error: error?.message || 'Invalid request' }, { status: 400 })
  }
}

