import { NextRequest, NextResponse } from 'next/server'

export const maxDuration = 600 // 10 minutes
export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

const cleanErrorString = (value: unknown): string => {
  if (typeof value === 'string') return value.trim()
  if (value && typeof value === 'object') {
    try {
      const message = (value as any).message
      if (typeof message === 'string' && message.trim()) return message.trim()
    } catch {}
  }
  return ''
}

const toFriendlyImageEditMessage = ({
  rawMessage,
  providerId,
  modelId,
  stage,
}: {
  rawMessage: unknown
  providerId?: string
  modelId?: string
  stage?: 'annotate' | 'cutout' | 'generate' | 'request'
}): string => {
  const raw = cleanErrorString(rawMessage)
  const lower = raw.toLowerCase()
  const provider = String(providerId || '').trim().toLowerCase()
  const model = String(modelId || '').trim()

  if (provider === 'atlascloud') {
    if (
      lower.includes('could not find the selected model') ||
      lower === 'not found' ||
      (lower.includes('atlascloud error 400') && lower.includes('not found'))
    ) {
      return model
        ? `The selected AtlasCloud model (${model}) is unavailable right now. Try another model or switch to Replicate.`
        : 'The selected AtlasCloud model is unavailable right now. Try another model or switch to Replicate.'
    }
    if (
      lower.includes('atlascloud rejected the request') ||
      lower.includes('invalid argument') ||
      lower.includes('invalid input') ||
      lower.includes('validation')
    ) {
      return 'The selected model could not process this edit with the current inputs. Try adjusting the prompt or choose another model.'
    }
  }

  if (lower.includes('timed out') || lower.includes('timeout')) {
    return 'The image edit took too long to finish. Please try again.'
  }

  if (stage === 'annotate') {
    return 'We could not prepare your selection for editing. Please try again.'
  }

  if (stage === 'cutout') {
    return 'We could not prepare the selected area for editing. Please try again.'
  }

  if (stage === 'generate' || stage === 'request') {
    return raw || 'We could not complete this edit. Please try again.'
  }

  return raw || 'We could not complete this edit. Please try again.'
}

const makeErrorResponse = ({
  rawMessage,
  status,
  providerId,
  modelId,
  stage,
  extra,
}: {
  rawMessage: unknown
  status: number
  providerId?: string
  modelId?: string
  stage?: 'annotate' | 'cutout' | 'generate' | 'request'
  extra?: Record<string, unknown>
}) => {
  const message = toFriendlyImageEditMessage({ rawMessage, providerId, modelId, stage })
  const debugError = cleanErrorString(rawMessage)
  const safeExtra = { ...(extra || {}) }
  delete (safeExtra as any).message
  delete (safeExtra as any).error
  delete (safeExtra as any).debug_error
  return NextResponse.json(
    {
      success: false,
      ...safeExtra,
      message,
      error: message,
      debug_error: debugError || undefined,
    },
    { status }
  )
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
    const hasMasks = rawItems.some((it: any) =>
      (Array.isArray(it?.mask_uris) && it.mask_uris.length > 0) ||
      (Array.isArray(it?.mask_items) && it.mask_items.length > 0)
    )

    const hasBoxes = rawItems.some((it: any) =>
      Array.isArray(it?.boxes) && it.boxes.length > 0
    )

    const useAnnotated = Boolean(body?.use_annotated_image) && (hasMasks || hasBoxes)
    const annotateDrawMaskOverlay = body?.annotate_draw_mask_overlay === undefined
      ? true
      : Boolean(body?.annotate_draw_mask_overlay)

    // If masks are present, generate cutouts first, then pass cutouts to inpaint
    let inpaintItems: Array<{ image_path: string; output_path: string; options?: Record<string, any>; prompt?: string }> = []
    if (useAnnotated) {
      const annotatedPaths: string[] = []

      for (const it of rawItems) {
        const imageUri = toWebPath(it?.image_uri)
        const maskUris = (Array.isArray(it?.mask_uris) ? it.mask_uris : []).map((m: string) => toWebPath(m))
        const maskItems = Array.isArray(it?.mask_items) ? it.mask_items : []
        const boxes = Array.isArray(it?.boxes) ? it.boxes : []

        const annotateResp = await fetch(`${API_BASE}/v1/vision/annotate-image`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            image_uri: imageUri,
            mask_uris: maskUris,
            mask_items: maskItems,
            boxes,
            draw_mask_overlay: annotateDrawMaskOverlay,
            workflow_id: body?.workflow_id || null,
            step_id: body?.step_id || null,
          }),
          signal: AbortSignal.timeout(45000),
        })

        const annotateText = await annotateResp.text()
        let annotateData: any
        try { annotateData = JSON.parse(annotateText) } catch { annotateData = { message: annotateText } }
        if (!annotateResp.ok || !annotateData?.success || !annotateData?.annotated_path) {
          const errMsg = annotateData?.detail || annotateData?.error || annotateData?.message || 'Failed to generate annotated image'
          return makeErrorResponse({
            rawMessage: errMsg,
            status: annotateResp.status || 500,
            providerId: body?.provider_id,
            modelId: body?.model_id,
            stage: 'annotate',
          })
        }
        annotatedPaths.push(String(annotateData.annotated_path))
      }

      inpaintItems = rawItems.map((it: any, i: number) => ({
        image_path: toWebPath(annotatedPaths[i] || toWebPath(it?.image_uri)),
        output_path: toWebPath(it?.output_uri),
        options: it?.options || undefined,
        prompt: it?.prompt || undefined,
      }))
    } else if (hasMasks) {
      const cutBatch = rawItems.map((it: any) => ({
        image_path: toWebPath(it?.image_uri),
        mask_paths: (it?.mask_uris || []).map((m: string) => toWebPath(m)),
        mask_items: Array.isArray(it?.mask_items) ? it.mask_items : [],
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
          return makeErrorResponse({
            rawMessage: errMsg,
            status: cutQueueResp.status || 500,
            providerId: body?.provider_id,
            modelId: body?.model_id,
            stage: 'cutout',
          })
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
          return makeErrorResponse({
            rawMessage: errMsg,
            status: 500,
            providerId: body?.provider_id,
            modelId: body?.model_id,
            stage: 'cutout',
            extra: cutStatus?.result || {},
          })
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
      return makeErrorResponse({
        rawMessage: errMsg,
        status: queueResp.status || 500,
        providerId: body?.provider_id,
        modelId: body?.model_id,
        stage: 'request',
      })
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
      return makeErrorResponse({
        rawMessage: 'Image generation timed out',
        status: 504,
        providerId: body?.provider_id,
        modelId: body?.model_id,
        stage: 'generate',
      })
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
    return makeErrorResponse({
      rawMessage: errMsg,
      status: 500,
      providerId: body?.provider_id,
      modelId: body?.model_id,
      stage: 'generate',
      extra: resultPayload || {},
    })
  } catch (error: any) {
    console.error('[API Route] Error in image/inpaint route:', error)
    return makeErrorResponse({
      rawMessage: error?.message || 'Invalid request',
      status: 400,
      stage: 'request',
    })
  }
}
