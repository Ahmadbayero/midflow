import { NextRequest } from 'next/server'

export const dynamic = 'force-dynamic'

const PLAUSIBLE_BASE = 'http://187.124.171.31:63718'

function rewritePlausibleScript(body: string, requestOrigin: string): string {
  if (!body) return body
  return body
    .split(PLAUSIBLE_BASE)
    .join(requestOrigin)
    .split(PLAUSIBLE_BASE.replaceAll('/', '\\/'))
    .join(requestOrigin.replaceAll('/', '\\/'))
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ script: string }> }) {
  const { script } = await params

  try {
    const upstream = await fetch(`${PLAUSIBLE_BASE}/js/${encodeURIComponent(script)}`, {
      headers: {
        Accept: 'application/javascript, text/javascript, */*;q=0.1',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    })

    const body = await upstream.text()
    const rewrittenBody = rewritePlausibleScript(body, request.nextUrl.origin)

    return new Response(rewrittenBody, {
      status: upstream.status,
      headers: {
        'Content-Type': upstream.headers.get('content-type') || 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        Pragma: 'no-cache',
        Expires: '0',
      },
    })
  } catch (error: any) {
    return new Response(error?.message || 'Failed to load analytics script', {
      status: 502,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        Pragma: 'no-cache',
        Expires: '0',
      },
    })
  }
}
