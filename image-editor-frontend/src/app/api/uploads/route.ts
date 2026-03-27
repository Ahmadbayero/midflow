import { NextRequest, NextResponse } from 'next/server';

const API_BASE = process.env.INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'

// Configure size limits for this route
export const dynamic = 'force-dynamic'; // Force dynamic rendering
export const maxDuration = 60; // Extend timeout to 60 seconds

// This is the correct way to configure body size limits in App Router
export async function POST(request: NextRequest) {
  try {
    console.log('Upload API route called');
    
    // Get the request body as FormData
    const formData = await request.formData();
    const file = formData.get('file');
    
    console.log('Received file:', file ? 'Yes' : 'No', 
                file instanceof File ? `Size: ${(file.size / (1024 * 1024)).toFixed(2)}MB` : '');
    
    // Ensure we have an auth token (prefer incoming Authorization header, then Supabase cookie).
    // This avoids stale cookies overriding fresher client tokens.
    let token =
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '') ||
      request.cookies.get('sb-access-token')?.value

    // Forward the FormData to the backend with Authorization and guest_ref cookie
    const headers: Record<string, string> = {}
    if (token) headers['Authorization'] = `Bearer ${token}`
    const guestRef = request.cookies.get('guest_ref')?.value || ''
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`
    const backendResponse = await fetch(`${API_BASE}/api/uploads/`, {
      method: 'POST',
      body: formData,
      // Extend timeout for large files
      signal: AbortSignal.timeout(50000), // 50 second timeout
      headers,
    });

    // Check if the response is ok
    if (!backendResponse.ok) {
      // Get the error details from the backend
      const status = backendResponse.status
      const errorText = await backendResponse.text();
      let message = errorText
      try {
        const parsed = JSON.parse(errorText)
        message = parsed?.detail || parsed?.message || errorText
      } catch {}
      console.error('Backend error:', { status, message, raw: errorText });
      const code = (status === 403 && (message || '').toLowerCase().includes('upload limit'))
        ? 'UPLOAD_LIMIT'
        : (status === 401 ? 'UNAUTHORIZED' : 'UPLOAD_ERROR')
      return NextResponse.json(
        { message, code },
        { status }
      );
    }

    // Get the response from the backend
    const data = await backendResponse.json();
    console.log('Upload successful, response:', data);

    // Return the response from the backend
    return NextResponse.json(data)
  } catch (error) {
    console.error('Upload route error:', error);
    return NextResponse.json(
      { error: 'Failed to process upload', details: error instanceof Error ? error.message : String(error) },
      { status: 500 }
    );
  }
}

