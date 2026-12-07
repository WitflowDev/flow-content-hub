import { beforeEach, expect, test, vi } from 'vitest'
import { saveAccountName } from '@/lib/auth/account'
import { adminDb } from '@/lib/firebase/admin'
import { getSessionUser } from '@/lib/firebase/session'
import { readPreviewTarget } from '@/lib/preview'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/firebase/session', () => ({
  getSessionUser: vi.fn(),
}))
vi.mock('@/lib/firebase/admin', () => ({
  adminDb: vi.fn(),
}))
vi.mock('@/lib/preview', () => ({
  readPreviewTarget: vi.fn(),
}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getSessionUser).mockResolvedValue({ uid: 'user1234567890', email: 'client@example.com' })
  vi.mocked(readPreviewTarget).mockResolvedValue(null)
})

test('saveAccountName rejects a trimmed name longer than 120 characters', async () => {
  const update = vi.fn()
  vi.mocked(adminDb).mockReturnValue({
    collection: () => ({
      doc: () => ({ update }),
    }),
  } as never)

  const saved = await saveAccountName(`  ${'a'.repeat(121)}  `)
  expect(saved).toBe(false)
  expect(adminDb).not.toHaveBeenCalled()
  expect(update).not.toHaveBeenCalled()
})

test('saveAccountName stores a trimmed name of 120 characters', async () => {
  const update = vi.fn().mockResolvedValue(undefined)
  vi.mocked(adminDb).mockReturnValue({
    collection: () => ({
      doc: () => ({ update }),
    }),
  } as never)

  const name = 'a'.repeat(120)
  const saved = await saveAccountName(`  ${name}  `)
  expect(saved).toBe(true)
  expect(update).toHaveBeenCalledWith({ name })
})
