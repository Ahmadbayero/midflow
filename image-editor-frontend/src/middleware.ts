import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

export function middleware(request: NextRequest) {
  const token = request.cookies.get('sb-access-token')?.value

  // Create a URL for redirection
  const loginUrl = request.nextUrl.clone()
  loginUrl.pathname = '/auth'
  loginUrl.searchParams.set('next', request.nextUrl.pathname)

  if (!token) {
    return NextResponse.redirect(loginUrl)
  }

  try {
    // Decode the JWT payload to check if it's an anonymous user
    const parts = token.split('.')
    if (parts.length === 3) {
      const payloadBase64 = parts[1]
      // Replace URL-safe base64 chars
      const base64 = payloadBase64.replace(/-/g, '+').replace(/_/g, '/')
      const payloadString = atob(base64)
      const payload = JSON.parse(payloadString)

      // Supabase anon users typically have is_anonymous true or provider === 'anonymous'
      const isAnonymous = payload?.is_anonymous === true || payload?.app_metadata?.provider === 'anonymous'
      
      if (isAnonymous) {
        return NextResponse.redirect(loginUrl)
      }
    }
  } catch (e) {
    // If token parsing fails, it's safer to require login
    return NextResponse.redirect(loginUrl)
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    /*
     * Match all protected routes.
     * We don't protect `/` or `/auth` here so users can still visit the home page and sign in.
     */
    '/dashboard/:path*',
    '/analytics/:path*',
    '/workflows/:path*',
    '/billing/:path*',
  ],
}
