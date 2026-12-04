import { beforeEach, expect, test, vi } from 'vitest'
import type { User } from 'firebase/auth'
import { signOut } from 'firebase/auth'
import { endSession, establishSession } from '@/lib/firebase/browser-session'

vi.mock('@/lib/firebase', () => ({
  auth: vi.fn(() => ({ currentUser: null })),
}))

vi.mock('firebase/auth', () => ({
  onAuthStateChanged: vi.fn(),
  signOut: vi.fn().mockResolvedValue(undefined),
}))

function fakeUser(uid: string, token = `token-${uid}`): User {
  return {
    uid,
    getIdToken: vi.fn().mockResolvedValue(token),
  } as unknown as User
}

beforeEach(() => {
  vi.clearAllMocks()
})

test('establishSession deduplicates concurrent calls for the same uid', async () => {
  let resolveFetch!: (response: Response) => void
  const fetchMock = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        resolveFetch = resolve
      }),
  )
  vi.stubGlobal('fetch', fetchMock)

  const user = fakeUser('user-a')
  const p1 = establishSession(user)
  const p2 = establishSession(user)
  expect(p1).toBe(p2)

  await Promise.resolve()
  expect(fetchMock).toHaveBeenCalledTimes(1)

  resolveFetch(new Response('{}', { status: 200 }))
  await Promise.all([p1, p2])
})

test('establishSession isolates distinct users and does not inherit another user promise', async () => {
  let resolveB!: (response: Response) => void
  const fetchMock = vi.fn<typeof fetch>(
    () =>
      new Promise<Response>((resolve) => {
        resolveB = resolve
      }),
  )
  vi.stubGlobal('fetch', fetchMock)

  const pA = establishSession(fakeUser('user-a', 'tok-a'))
  const pB = establishSession(fakeUser('user-b', 'tok-b'))
  expect(pA).not.toBe(pB)

  await Promise.resolve()
  await Promise.resolve()
  // User A was superseded by User B before posting, so only User B posts its token.
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/auth/session',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ idToken: 'tok-b' }),
    }),
  )

  resolveB(new Response('{}', { status: 200 }))
  await Promise.all([pA, pB])

  // User A's stale completion must not DELETE User B's active session.
  const deletes = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE')
  expect(deletes).toHaveLength(0)
})

test('endSession during in-flight establishSession sends at most one DELETE /api/auth/session', async () => {
  let resolvePost!: (response: Response) => void
  const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      return new Promise<Response>((resolve) => {
        resolvePost = resolve
      })
    }
    return Promise.resolve(new Response('{}', { status: 200 }))
  })
  vi.stubGlobal('fetch', fetchMock)

  const pendingEstablish = establishSession(fakeUser('user-a'))
  await Promise.resolve()
  await Promise.resolve()

  const endPromise = endSession()
  resolvePost(new Response('{}', { status: 200 }))

  await Promise.all([pendingEstablish, endPromise])

  expect(signOut).toHaveBeenCalledTimes(1)
  const deletes = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE')
  expect(deletes).toHaveLength(1)
})
