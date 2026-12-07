import { beforeEach, expect, test, vi } from 'vitest'
import { adminAuth } from '@/lib/firebase/admin'
import { getFastSessionUser, getSessionUser } from '@/lib/firebase/session'

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (name === 'flow_session' ? { value: 'session-token' } : undefined),
  })),
}))
vi.mock('@/lib/firebase/admin', () => ({
  adminAuth: vi.fn(),
}))

beforeEach(() => {
  vi.clearAllMocks()
})

test('getSessionUser checks revocation and getFastSessionUser verifies the cookie locally', async () => {
  const verifySessionCookie = vi.fn(async () => ({ uid: 'user1234567890', email: 'client@example.com' }))
  vi.mocked(adminAuth).mockReturnValue({ verifySessionCookie } as unknown as ReturnType<typeof adminAuth>)

  const session = await getSessionUser()
  expect(session).toEqual({ uid: 'user1234567890', email: 'client@example.com' })
  expect(verifySessionCookie).toHaveBeenCalledWith('session-token', true)

  verifySessionCookie.mockClear()
  const fast = await getFastSessionUser()
  expect(fast).toEqual({ uid: 'user1234567890', email: 'client@example.com' })
  expect(verifySessionCookie).toHaveBeenCalledWith('session-token', false)
  expect(verifySessionCookie).toHaveBeenCalledTimes(1)
})
