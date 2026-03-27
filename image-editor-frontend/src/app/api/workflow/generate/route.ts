import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const backendUrl = `${API_BASE}/v1/ai/create-workflow`
    // Prefer explicit Authorization header, then Supabase cookie.
    // This avoids stale cookies overriding fresher client tokens.
    let token =
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
      request.cookies.get('sb-access-token')?.value
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    // Queue task
    const resp = await fetch(backendUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    })

    const text = await resp.text()
    let queued: any
    try { queued = JSON.parse(text) } catch { queued = { message: text } }
    if (!resp.ok || !queued?.task_id) {
      return NextResponse.json({ success: false, message: queued?.detail || queued?.error || 'Failed to queue workflow generation' }, { status: resp.status || 500 })
    }

    // Poll task status
    const taskId = queued.task_id as string
    const start = Date.now()
    const timeoutMs = 240000 // 4 minutes
    let resultPayload: any = null
    while (Date.now() - start < timeoutMs) {
      const pollHeaders: Record<string, string> = {}
      if (token) pollHeaders['Authorization'] = `Bearer ${token}`
      if (guestRef) pollHeaders['Cookie'] = `guest_ref=${guestRef}`
      const s = await fetch(`${API_BASE}/v1/tasks/${taskId}`, {
        headers: pollHeaders,
        signal: AbortSignal.timeout(15000),
      })
      const st = await s.json()
      if (st.state === 'SUCCESS' && st.result) {
        resultPayload = st.result
        break
      }
      if (st.state === 'FAILURE') {
        resultPayload = st
        break
      }
      await new Promise(r => setTimeout(r, 1500))
    }

    if (!resultPayload) {
      return NextResponse.json({ success: false, message: 'Generation timed out' }, { status: 504 })
    }

    // Transform to WorkflowResponse shape expected by frontend
    if (resultPayload.success && resultPayload.workflow) {
      const wf = resultPayload.workflow
      const out = {
        success: true,
        message: 'Workflow generated',
        workflow_id: wf.id,
        workflow_name: wf.task || 'Workflow',
        steps: wf.steps || [],
        graph_spec: wf.graph_spec || {},
      }
      return NextResponse.json(out, { status: 200 })
    }

    // Error case
    const errMsg = resultPayload.error || resultPayload.detail || 'Failed to generate workflow'
    return NextResponse.json({ success: false, message: errMsg, error: errMsg, suggestions: resultPayload.suggestions }, { status: 500 })
  } catch (error) {
    console.error('[API Route] /api/workflow/generate error:', error)
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }
}

