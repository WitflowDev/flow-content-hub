import { NextResponse } from 'next/server'
import { SESSION_COOKIE, sessionCookieOptions } from '@/lib/firebase/config'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export function GET(request: Request) {
  const login = new URL('/login', request.url)
  const response = NextResponse.redirect(login, 307)
  response.cookies.set(SESSION_COOKIE, '', sessionCookieOptions(0))
  return response
}
