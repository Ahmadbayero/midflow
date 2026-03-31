import { NextRequest } from 'next/server'

export const dynamic = 'force-dynamic'

const PLAUSIBLE_BASE = 'http://187.124.171.31:63718'

async function forwardEvent(request: NextRequest) {
  const body = await request.text()
  const headers = new Headers()

  const contentType = request.headers.get('content-type')
  const userAgent = request.headers.get('user-agent')
  const forwardedFor = request.headers.get('x-forwarded-for') || request.headers.get('cf-connecting-ip')

  if (contentType) headers.set('content-type', contentType)
  if (userAgent) headers.set('user-agent', userAgent)
  if (forwardedFor) headers.set('x-forwarded-for', forwardedFor)

  const upstream = await fetch(`${PLAUSIBLE_BASE}/api/event`, {
    method: 'POST',
    headers,
    body,
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  })

  const text = await upstream.text()

  return new Response(text, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') || 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}

export async function POST(request: NextRequest) {
  try {
    return await forwardEvent(request)
  } catch (error: any) {
    return new Response(error?.message || 'Failed to send analytics event', {
      status: 502,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    })
  }
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      Allow: 'POST, OPTIONS',
      'Cache-Control': 'no-store',
    },
  })
}
