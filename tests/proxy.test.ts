import { NextRequest, NextResponse } from 'next/server'
import { afterEach, expect, test, vi } from 'vitest'
import { FLOW_EMAIL_HEADER, FLOW_UID_HEADER, SESSION_COOKIE } from '@/lib/firebase/config'
import { adminAuth } from '@/lib/firebase/admin'
import { proxy } from '@/proxy'
import { reportError } from '@/lib/observe'

vi.mock('@/lib/firebase/admin', () => ({
  adminAuth: vi.fn(),
  adminDb: vi.fn(),
}))
vi.mock('@/lib/observe', () => ({
  recordMetric: vi.fn(),
  reportError: vi.fn(),
}))

afterEach(() => {
  vi.restoreAllMocks()
})

test('a request without a session is refused and a forged user header is ignored', async () => {
  const blocked = await proxy(
    new NextRequest('http://localhost/collections', {
      headers: { [FLOW_UID_HEADER]: 'attacker', [FLOW_EMAIL_HEADER]: 'attacker@example.com' },
    }),
  )
  expect(blocked.status).toBe(307)
  expect(blocked.headers.get('location')).toBe('http://localhost/login')

  const forwarded = vi.spyOn(NextResponse, 'next')
  await proxy(
    new NextRequest('http://localhost/', {
      headers: { [FLOW_UID_HEADER]: 'attacker', [FLOW_EMAIL_HEADER]: 'attacker@example.com' },
    }),
  )
  const headers = forwarded.mock.calls[0]?.[0]?.request?.headers
  expect(headers?.get(FLOW_UID_HEADER)).toBeNull()
  expect(headers?.get(FLOW_EMAIL_HEADER)).toBeNull()

  const apiBlocked = await proxy(
    new NextRequest('http://localhost/api/admin/uploads', {
      method: 'POST',
      headers: { [FLOW_UID_HEADER]: 'attacker', [FLOW_EMAIL_HEADER]: 'attacker@example.com' },
    }),
  )
  expect(apiBlocked.status).toBe(401)
})

test('proxy verifies the session cookie locally and rejects cookies that fail that check', async () => {
  const verifySessionCookie = vi.fn().mockRejectedValue(new Error('auth/session-cookie-revoked'))
  vi.mocked(adminAuth).mockReturnValue({ verifySessionCookie } as unknown as ReturnType<typeof adminAuth>)

  const revokedPage = await proxy(
    new NextRequest('http://localhost/collections', {
      headers: { cookie: `${SESSION_COOKIE}=revoked-cookie` },
    }),
  )
  expect(verifySessionCookie).toHaveBeenCalledWith('revoked-cookie', false)
  expect(revokedPage.status).toBe(307)
  expect(revokedPage.headers.get('location')).toBe('http://localhost/login')

  const revokedApi = await proxy(
    new NextRequest('http://localhost/api/drive/download-zip', {
      method: 'POST',
      headers: { cookie: `${SESSION_COOKIE}=revoked-cookie` },
    }),
  )
  expect(revokedApi.status).toBe(401)
})

test('an expired session can clear its cookie without a valid session', async () => {
  const response = await proxy(new NextRequest('http://localhost/api/auth/expired'))
  expect(response.status).not.toBe(401)
  expect(response.status).not.toBe(307)
  expect(response.headers.get('location')).toBeNull()
})

test('discovery files stay public and are not redirected to the login page', async () => {
  for (const pathname of ['/robots.txt', '/llms.txt', '/sitemap.xml', '/.well-known/ard.json', '/.well-known/ai-catalog.json', '/captions/preview.pt.vtt']) {
    const response = await proxy(new NextRequest(`http://localhost${pathname}`))
    expect(response.status).not.toBe(307)
    expect(response.status).not.toBe(401)
    expect(response.headers.get('location')).toBeNull()
  }
})

test('privacy and terms pages are publicly accessible without a session', async () => {
  const forwarded = vi.spyOn(NextResponse, 'next')

  for (const pathname of ['/privacy', '/terms']) {
    const response = await proxy(
      new NextRequest(`http://localhost${pathname}`, {
        headers: { [FLOW_UID_HEADER]: 'attacker', [FLOW_EMAIL_HEADER]: 'attacker@example.com' },
      }),
    )
    expect(response.status).not.toBe(307)
    expect(response.headers.get('location')).toBeNull()
  }

  expect(forwarded).toHaveBeenCalledTimes(2)
  for (const call of forwarded.mock.calls) {
    const headers = call[0]?.request?.headers
    expect(headers?.get(FLOW_UID_HEADER)).toBeNull()
    expect(headers?.get(FLOW_EMAIL_HEADER)).toBeNull()
  }
})

test('expected session cookie failures stay out of the error log', async () => {
  for (const code of ['auth/session-cookie-expired', 'auth/session-cookie-revoked', 'auth/argument-error']) {
    vi.mocked(adminAuth).mockReturnValue({
      verifySessionCookie: vi.fn().mockRejectedValue(Object.assign(new Error(code), { code })),
    } as unknown as ReturnType<typeof adminAuth>)
    const response = await proxy(
      new NextRequest('http://localhost/collections', {
        headers: { cookie: `${SESSION_COOKIE}=stale` },
      }),
    )
    expect(response.status).toBe(307)
  }
  expect(reportError).not.toHaveBeenCalled()

  vi.mocked(adminAuth).mockReturnValue({
    verifySessionCookie: vi.fn().mockRejectedValue(new Error('Could not load the Admin SDK credential')),
  } as unknown as ReturnType<typeof adminAuth>)
  await proxy(
    new NextRequest('http://localhost/collections', {
      headers: { cookie: `${SESSION_COOKIE}=broken` },
    }),
  )
  expect(reportError).toHaveBeenCalledWith('auth.session', expect.any(Error))
})
