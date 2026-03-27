import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000'

export async function GET(request: NextRequest) {
  try {
    // Prefer explicit Authorization header, then Supabase cookie.
    // This avoids stale cookie values overriding a fresh in-memory token.
    let token =
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
      request.cookies.get('sb-access-token')?.value

    const headers: Record<string, string> = {}
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`

    const resp = await fetch(`${API_BASE}/v1/auth/me`, { headers, signal: AbortSignal.timeout(15000) })
    const text = await resp.text()
    let data: any
    try { data = JSON.parse(text) } catch { data = { message: text } }

    const res = NextResponse.json(data, { status: resp.status })
    const setCookie = resp.headers.get('set-cookie')
    if (setCookie) {
      res.headers.set('set-cookie', setCookie)
    }
    if (resp.status === 401 || resp.status === 403) {
      // Clear stale sb-access-token cookie
      res.cookies.set('sb-access-token', '', { path: '/', maxAge: 0 })
    }
    return res
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Auth error' }, { status: 400 })
  }
}
