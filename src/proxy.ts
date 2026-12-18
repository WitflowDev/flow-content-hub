import { NextResponse, type NextRequest } from 'next/server'
import { parseRole } from '@/lib/auth'
import { adminAuth, adminDb } from '@/lib/firebase/admin'
import { FLOW_EMAIL_HEADER, FLOW_UID_HEADER, SESSION_COOKIE } from '@/lib/firebase/config'
import { recordMetric, reportError } from '@/lib/observe'

type SessionStamp = {
  uid: string
  email: string | null
}

export async function proxy(request: NextRequest) {
  // Server actions verify the cookie themselves. Strip any client-supplied stamp first.
  if (request.headers.has('next-action')) return continueWithUser(request, null)

  const path = request.nextUrl.pathname
  // High-frequency media routes authenticate directly via getFastSessionUser() (local JWT check).
  // The cron route authenticates directly via CRON_SECRET Bearer token.
  if (path.startsWith('/api/drive/files/') || path.startsWith('/api/brand/') || path === '/api/cron/jobs') {
    return continueWithUser(request, null)
  }
  const user = await sessionUser(request.cookies.get(SESSION_COOKIE)?.value)
  const isPublic =
    path === '/' ||
    path === '/login' ||
    path === '/reset-password' ||
    path === '/privacy' ||
    path === '/terms' ||
    path === '/robots.txt' ||
    path === '/llms.txt' ||
    path === '/sitemap.xml' ||
    path.startsWith('/.well-known/') ||
    path.startsWith('/captions/') ||
    path === '/api/auth/session' ||
    path === '/api/auth/expired' ||
    path.startsWith('/share/') ||
    path.startsWith('/api/share/') ||
    path === '/api/content-day/availability'

  if (!user && !isPublic) {
    if (path.startsWith('/api/')) {
      return NextResponse.json({ ok: false, error: 'Unauthorized', message: 'Please sign in again.' }, { status: 401 })
    }
    return redirectTo(request, '/login')
  }

  if (user && (path === '/login' || path === '/onboarding')) return redirectTo(request, '/home')

  if (user && (path.startsWith('/admin') || path.startsWith('/api/admin/'))) {
    const profile = await adminDb().collection('users').doc(user.uid).get()
    if (parseRole(profile.get('role')) !== 'admin') {
      if (path.startsWith('/api/')) {
        return NextResponse.json({ ok: false, error: 'Forbidden', message: 'Only an admin can do that.' }, { status: 403 })
      }
      return redirectTo(request, '/home')
    }
  }

  return continueWithUser(request, user)
}

async function sessionUser(token: string | undefined): Promise<SessionStamp | null> {
  if (!token) return null
  try {
    const decoded = await adminAuth().verifySessionCookie(token, false)
    return { uid: decoded.uid, email: decoded.email ?? null }
  } catch (error) {
    recordMetric('auth.rejected')
    if (!isExpectedSessionFailure(error)) reportError('auth.session', error)
    return null
  }
}

const EXPECTED_SESSION_FAILURES = new Set([
  'auth/session-cookie-expired',
  'auth/session-cookie-revoked',
  'auth/argument-error',
])

function isExpectedSessionFailure(error: unknown): boolean {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    return EXPECTED_SESSION_FAILURES.has(error.code)
  }
  return error instanceof Error && EXPECTED_SESSION_FAILURES.has(error.message)
}

function continueWithUser(request: NextRequest, user: SessionStamp | null) {
  const headers = new Headers(request.headers)
  headers.delete(FLOW_UID_HEADER)
  headers.delete(FLOW_EMAIL_HEADER)
  if (user) {
    headers.set(FLOW_UID_HEADER, user.uid)
    if (user.email) headers.set(FLOW_EMAIL_HEADER, user.email)
  }
  return NextResponse.next({ request: { headers } })
}

function redirectTo(request: NextRequest, pathname: string) {
  const url = request.nextUrl.clone()
  url.pathname = pathname
  return NextResponse.redirect(url)
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|assets/|downloads/|captions/|\\.well-known/|robots\\.txt|llms\\.txt|sitemap\\.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|zip|ico|vtt|mp4|webm|woff2)$).*)',
  ],
}
