import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()

    // Acquire token from Supabase cookie first, then Authorization header
    let token =
      request.cookies.get('sb-access-token')?.value ||
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '')

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    // Call backend refinement agent endpoint to refine steps, then materialize PlanV2
    const steps = body?.current_steps ?? body?.current_workflow_steps ?? []
    const previous_graph_spec = body?.previous_graph_spec ?? body?.previous_plan
    const original_task = body?.original_task || body?.refinement_request || ''
    const llm_model = body?.llm_model
    const media_contexts = body?.media_contexts ?? []
    const chat_history = body?.chat_history ?? []

    const resp = await fetch(`${API_BASE}/v1/ai/planner/refine-steps`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        original_task,
        refinement_request: body?.refinement_request || '',
        current_steps: steps,
        media_contexts,
        chat_history,
        llm_model,
        previous_graph_spec,
      }),
      // Allow longer time for two LLM calls (refine + plan); configurable via env
      signal: AbortSignal.timeout(Number(process.env.NEXT_PUBLIC_REFINEMENT_TIMEOUT_MS || 180000)),
    })
    const text = await resp.text()
    let payload: any
    try { payload = JSON.parse(text) } catch { payload = { message: text } }
    if (!resp.ok || !payload?.success) {
      const errMsg = payload?.error || payload?.detail || 'Failed to refine workflow'
      const status = !resp.ok ? (resp.status || 500) : 500
      return NextResponse.json({ success: false, message: errMsg, error: errMsg }, { status })
    }

    const wf = payload.workflow || {}
    const out = {
      success: true,
      message: 'Workflow refined',
      workflow_id: wf.id || '',
      workflow_name: wf.task || original_task || 'Workflow',
      steps: Array.isArray(wf.steps) ? wf.steps : steps,
      graph_spec: wf.graph_spec || previous_graph_spec || {},
    }
    return NextResponse.json(out, { status: 200 })
  } catch (error: any) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      console.error('[API Route] /api/workflow/refine timeout:', error)
      return NextResponse.json({ success: false, message: 'Refine request timed out', error: String(error) }, { status: 504 })
    }
    console.error('[API Route] /api/workflow/refine error:', error)
    const msg = typeof error?.message === 'string' ? error.message : 'Invalid request'
    return NextResponse.json({ success: false, message: msg, error: msg }, { status: 400 })
  }
}

