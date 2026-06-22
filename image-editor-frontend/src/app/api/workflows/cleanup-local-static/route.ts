import { NextRequest, NextResponse } from 'next/server';

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
const ADMIN_API_SECRET = process.env.ADMIN_API_SECRET || '';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    // Prefer explicit Authorization header, then Supabase cookie.
    // This avoids stale cookies overriding fresher client tokens.
    let token =
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
      request.cookies.get('sb-access-token')?.value;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const guestRef = request.cookies.get('guest_ref')?.value || '';
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`;
    if (ADMIN_API_SECRET) headers['x-admin-secret'] = ADMIN_API_SECRET;

    const resp = await fetch(`${API_BASE}/v1/static/cleanup_local`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body ?? {}),
    });

    const text = await resp.text();
    let data: any;
    try { data = JSON.parse(text); } catch { data = { message: text }; }

    if (!resp.ok) {
      const msg = data?.detail || data?.message || `HTTP ${resp.status}`;
      return NextResponse.json({ success: false, message: msg, error: msg }, { status: resp.status || 500 });
    }

    return NextResponse.json(data, { status: 200 });
  } catch (error: any) {
    const msg = typeof error?.message === 'string' ? error.message : 'Invalid JSON in request body';
    return NextResponse.json({ success: false, message: msg, error: msg }, { status: 400 });
  }
}
