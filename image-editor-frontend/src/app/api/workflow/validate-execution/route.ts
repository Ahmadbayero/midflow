import { NextRequest, NextResponse } from 'next/server';

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    
    // Prefer explicit Authorization header, then Supabase cookie.
    // This avoids stale cookies overriding fresher client tokens.
    let token =
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
      request.cookies.get('sb-access-token')?.value;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    
    // Include guest_ref cookie for free/anonymous users
    const guestRef = request.cookies.get('guest_ref')?.value || '';
    if (guestRef) {
      headers['Cookie'] = `guest_ref=${guestRef}`;
    }
    
    // Forward to backend validation endpoint
    const response = await fetch(`${API_BASE}/v1/ai/planner/validate-execution`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('[API Route] Validation failed:', errorText);
      return NextResponse.json(
        { error: `Validation request failed: ${response.statusText}` },
        { status: response.status }
      );
    }

    const result = await response.json();
    return NextResponse.json(result);
  } catch (error: any) {
    console.error('[API Route] Validation error:', error);
    return NextResponse.json(
      { error: error.message || 'Validation request failed' },
      { status: 500 }
    );
  }
}
