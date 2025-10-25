import { NextRequest, NextResponse } from 'next/server'

export const maxDuration = 600 // 10 minutes
export const dynamic = 'force-dynamic'

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()

    // Acquire token from Supabase cookie or Authorization header
    let token =
      request.cookies.get('sb-access-token')?.value ||
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '')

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
    const hasMasks = rawItems.some((it: any) => Array.isArray(it?.mask_uris) && it.mask_uris.length > 0)

    // If masks are present, generate cutouts first, then pass cutouts to inpaint
    let inpaintItems: Array<{ image_path: string; output_path: string; options?: Record<string, any>; prompt?: string }> = []
    if (hasMasks) {
      const cutBatch = rawItems.map((it: any) => ({
        image_path: toWebPath(it?.image_uri),
        mask_paths: (it?.mask_uris || []).map((m: string) => toWebPath(m)),
        output_path: toWebPath(it?.output_uri).replace(/filled\.png$/i, 'cutout.png'),
      }))

      // If expected cutouts already exist, reuse them and skip re-running the batch
      const allExist = await (async () => {
        try {
          const checks = await Promise.all(
            cutBatch.map(async (it: any) => {
              const web = it.output_path as string
              const url = `${API_BASE}${web}`
              try {
                const resp = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(6000) })
                return resp.ok
              } catch {
                return false
              }
            })
          )
          return checks.length > 0 && checks.every(Boolean)
        } catch { return false }
      })()

      let cutOutPaths: string[] = []
      if (allExist) {
        cutOutPaths = cutBatch.map((b: any) => b.output_path)
      } else {
        // Queue cutouts batch
        const cutQueueResp = await fetch(`${API_BASE}/v1/vision/apply-cutouts-with-masks-batch`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ batch_data: cutBatch, workflow_id: body?.workflow_id || null, step_id: body?.step_id || null }),
          signal: AbortSignal.timeout(20000),
        })
        const cutQueueText = await cutQueueResp.text()
        let cutQueued: any
        try { cutQueued = JSON.parse(cutQueueText) } catch { cutQueued = { message: cutQueueText } }
        if (!cutQueueResp.ok || !cutQueued?.task_id) {
          const errMsg = cutQueued?.detail || cutQueued?.error || 'Failed to queue cutouts task'
          return NextResponse.json({ success: false, message: errMsg, error: errMsg }, { status: cutQueueResp.status || 500 })
        }

        // Poll cutouts task
        const cutTaskId = cutQueued.task_id as string
        const cutStart = Date.now()
        const cutTimeoutMs = 5 * 60 * 1000
        let cutStatus: any = null
        while (Date.now() - cutStart < cutTimeoutMs) {
          const s = await fetch(`${API_BASE}/v1/tasks/${cutTaskId}`, { signal: AbortSignal.timeout(15000), headers })
          cutStatus = await s.json()
          if (cutStatus.state === 'SUCCESS' && cutStatus.result) break
          if (cutStatus.state === 'FAILURE') break
          await new Promise(r => setTimeout(r, 1200))
        }

        if (!cutStatus || cutStatus.state !== 'SUCCESS' || !cutStatus.result?.success) {
          const errMsg = cutStatus?.result?.error || cutStatus?.detail || 'Cutouts failed'
          return NextResponse.json({ success: false, message: errMsg, error: errMsg, ...(cutStatus?.result || {}) }, { status: 500 })
        }
        cutOutPaths = Array.isArray(cutStatus.result.output_paths) ? cutStatus.result.output_paths : []
      }

      inpaintItems = rawItems.map((it: any, i: number) => ({
        image_path: toWebPath(cutOutPaths[i] || toWebPath(it?.image_uri)),
        output_path: toWebPath(it?.output_uri),
        options: it?.options || undefined,
        prompt: it?.prompt || undefined,
      }))
    } else {
      // No masks: pass original images
      inpaintItems = rawItems.map((it: any) => ({
        image_path: toWebPath(it?.image_uri),
        output_path: toWebPath(it?.output_uri),
        options: it?.options || undefined,
        prompt: it?.prompt || undefined,
      }))
    }

    // Derive per-item prompts when available from prompt_per_image or multi-line prompt
    try {
      const rawPI = typeof body?.prompt_per_image === 'string' ? body.prompt_per_image : ''
      let perList = rawPI
        .split(/\r?\n|,/)
        .map((s: string) => s.trim())
        .filter((s: string) => s.length > 0)
      if (perList.length === 0 && typeof body?.prompt === 'string') {
        const splitFromPrompt = (body.prompt || '')
          .split(/\r?\n|,/)
          .map((s: string) => s.trim())
          .filter((s: string) => s.length > 0)
        if (splitFromPrompt.length > 1) perList = splitFromPrompt
      }
      if (perList.length > 0) {
        inpaintItems = inpaintItems.map((it, i) => ({
          ...it,
          prompt: (it.prompt && String(it.prompt).trim().length > 0)
            ? it.prompt
            : (perList[i] || (typeof body?.prompt === 'string' ? body.prompt : undefined)),
        }))
      }
    } catch {}

    const forwardBody = {
      mode: 'inpaint',
      provider_id: body?.provider_id,
      model_id: body?.model_id,
      prompt: body?.prompt || null,
      options: body?.options || undefined,
      items: inpaintItems,
      workflow_id: body?.workflow_id || null,
      step_id: body?.step_id || null,
    }

    // 1) Queue Celery image generation task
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
      const errMsg = queued?.detail || queued?.error || 'Failed to queue image generation task'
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
      return NextResponse.json({ success: false, message: 'Image generation timed out' }, { status: 504 })
    }

    // 3) Normalize and return result
    let resultPayload: any = statusPayload
    if (statusPayload?.state === 'SUCCESS' && statusPayload?.result) {
      resultPayload = statusPayload.result
    }

    if (resultPayload?.success) {
      const input_paths = Array.isArray(inpaintItems) ? inpaintItems.map(it => it.image_path) : []
      return NextResponse.json({ success: true, input_paths, ...resultPayload }, { status: 200 })
    }

    const errMsg = resultPayload?.error || resultPayload?.detail || 'Failed to generate image(s)'
    return NextResponse.json({ success: false, message: errMsg, error: errMsg, ...(resultPayload || {}) }, { status: 500 })
  } catch (error: any) {
    console.error('[API Route] Error in image/inpaint route:', error)
    return NextResponse.json({ success: false, error: error?.message || 'Invalid request' }, { status: 400 })
  }
}
