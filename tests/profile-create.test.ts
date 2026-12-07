import { beforeEach, expect, test, vi } from 'vitest'
import { adminDb } from '@/lib/firebase/admin'
import { ensureUserProfile } from '@/lib/firebase/profile'
import { reportError } from '@/lib/observe'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/firebase/admin', () => ({
  adminDb: vi.fn(),
}))
vi.mock('@/lib/observe', () => ({
  reportError: vi.fn(),
}))
vi.mock('@/lib/favorites/store', () => ({
  favoriteIds: () => [],
}))

beforeEach(() => {
  vi.clearAllMocks()
})

test('ensureUserProfile throws when Firestore cannot create or confirm the profile', async () => {
  const get = vi.fn().mockResolvedValue({ exists: false, data: () => undefined })
  const create = vi.fn().mockRejectedValue(new Error('firestore down'))
  vi.mocked(adminDb).mockReturnValue({
    collection: () => ({
      doc: () => ({ get, create }),
    }),
  } as unknown as ReturnType<typeof adminDb>)

  await expect(ensureUserProfile({ uid: 'user1234567890', email: 'ada@example.com' })).rejects.toThrow('firestore down')
  expect(reportError).toHaveBeenCalledWith('profile.create', expect.any(Error))
  expect(create).toHaveBeenCalledOnce()
})
