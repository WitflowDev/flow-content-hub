import { beforeEach, expect, test, vi } from 'vitest'
import { submitServiceRequest } from '@/lib/admin/actions'
import { adminDb } from '@/lib/firebase/admin'
import { readUserProfile } from '@/lib/firebase/profile'
import { getSessionUser } from '@/lib/firebase/session'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/firebase/session', () => ({
  getSessionUser: vi.fn(),
}))
vi.mock('@/lib/firebase/profile', () => ({
  readUserProfile: vi.fn(),
}))
vi.mock('@/lib/firebase/admin', () => ({
  adminDb: vi.fn(),
}))
vi.mock('@/lib/auth/admin', () => ({
  requireAdmin: vi.fn().mockResolvedValue(null),
}))
vi.mock('@/lib/drive/client', () => ({
  isDriveFileId: (v: string) => /^[A-Za-z0-9_-]{10,128}$/.test(v),
  readDirectChildFolder: vi.fn(),
  readFileInFolder: vi.fn(),
  readFolderName: vi.fn(),
}))
vi.mock('@/lib/drive/publish', () => ({
  writeCollectionState: vi.fn(),
}))
vi.mock('@/lib/jobs/loop', () => ({
  drainJob: vi.fn(),
}))
vi.mock('@/lib/jobs/queue', () => ({
  enqueueJob: vi.fn(),
}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getSessionUser).mockResolvedValue({ uid: 'user_1234567890', email: 'client@example.com' } as never)
  vi.mocked(readUserProfile).mockResolvedValue({
    email: 'client@example.com',
    name: 'Client',
    companyName: 'Acme',
    driveFolderId: '',
  } as never)
})

test('submitServiceRequest rejects malformed non-string payloads safely without throwing', async () => {
  const result = await submitServiceRequest({
    service: 123 as unknown as string,
    message: null as unknown as string,
    phoneIso: 'PT',
    phoneNumber: undefined as unknown as string,
    assetFileId: '',
  })
  expect(result.ok).toBe(false)
})

test('submitServiceRequest deduplicates retries with the same idempotencyKey', async () => {
  const createdIds = new Set<string>()
  const createMock = vi.fn(async (id: string) => {
    if (createdIds.has(id)) {
      const err = new Error('ALREADY_EXISTS') as Error & { code?: number }
      err.code = 6
      throw err
    }
    createdIds.add(id)
  })
  vi.mocked(adminDb).mockReturnValue({
    collection: () => ({
      doc: (id: string) => ({
        create: () => createMock(id),
      }),
    }),
  } as never)

  const payload = {
    service: 'Video',
    message: 'Need a reel cut',
    phoneIso: 'PT',
    phoneNumber: '',
    assetFileId: '',
    idempotencyKey: 'req-key-12345678',
  }

  const first = await submitServiceRequest(payload)
  const second = await submitServiceRequest(payload)

  expect(first).toEqual({ ok: true })
  expect(second).toEqual({ ok: true })
  expect(createdIds.size).toBe(1)
  expect(createMock).toHaveBeenCalledTimes(2)
})
