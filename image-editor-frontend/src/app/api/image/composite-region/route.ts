import { NextRequest, NextResponse } from 'next/server'

export const maxDuration = 120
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

    const baseImagePath = String(body?.base_image_path || '').trim()
    const regionImagePath = String(body?.region_image_path || '').trim()
    const outputUri = String(body?.output_uri || '').trim()
    const x = Number(body?.x)
    const y = Number(body?.y)
    const width = Number(body?.width)
    const height = Number(body?.height)

    if (!baseImagePath || !regionImagePath) {
      return NextResponse.json({ success: false, error: 'Missing image paths for region composite' }, { status: 400 })
    }
    if (![x, y, width, height].every(Number.isFinite)) {
      return NextResponse.json({ success: false, error: 'Invalid composite dimensions' }, { status: 400 })
    }

    const payload = {
      base_image_path: baseImagePath,
      region_image_path: regionImagePath,
      output_uri: outputUri || undefined,
      x,
      y,
      width,
      height,
      workflow_id: body?.workflow_id || null,
      step_id: body?.step_id || null,
    }

    const resp = await fetch(`${API_BASE}/v1/vision/composite-image-region`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000),
    })

    const text = await resp.text()
    let data: any
    try {
      data = JSON.parse(text)
    } catch {
      data = { message: text }
    }

    if (!resp.ok || !data?.success) {
      const message = data?.detail || data?.error || data?.message || 'Failed to composite image region'
      return NextResponse.json(
        {
          success: false,
          error: message,
          message,
          debug_error: cleanErrorString(data?.detail || data?.error || data?.message),
        },
        { status: resp.status || 500 },
      )
    }

    return NextResponse.json({ success: true, ...data }, { status: 200 })
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: cleanErrorString(error?.message) || 'Invalid composite request' },
      { status: 400 },
    )
  }
}
