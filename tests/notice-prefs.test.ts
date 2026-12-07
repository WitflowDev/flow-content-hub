import { beforeEach, expect, test, vi } from 'vitest'
import { adminDb } from '@/lib/firebase/admin'
import { syncAccountNotices } from '@/lib/notifications/sync'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/firebase/admin', () => ({
  adminDb: vi.fn(),
}))
vi.mock('@/lib/firebase/session', () => ({
  getFastSessionUser: vi.fn(),
}))

const USER_ID = 'user1234567890'

beforeEach(() => {
  vi.clearAllMocks()
})

test('syncAccountNotices respects notification preferences', async () => {
  const written: string[] = []
  const prefs = { newContent: false, collectionReady: true }
  vi.mocked(adminDb).mockReturnValue(noticeDb(prefs, written) as never)

  await syncAccountNotices(USER_ID, {
    fileIds: ['file1234567890'],
    folderName: 'Acme',
    hasFolder: true,
  })
  expect(written).toEqual(['folder-ready'])

  written.length = 0
  prefs.newContent = true
  prefs.collectionReady = false
  await syncAccountNotices(USER_ID, {
    fileIds: ['file1234567890'],
    folderName: 'Acme',
    hasFolder: true,
  })
  expect(written).toEqual(['file:file1234567890'])
})

function noticeDb(
  prefs: { newContent: boolean; collectionReady: boolean },
  written: string[],
) {
  return {
    collection: (name: string) => ({
      doc: (id: string) => ({
        id,
        get: async () => ({
          exists: name === 'users',
          get: (field: string) => (field === 'notificationPrefs' ? prefs : undefined),
        }),
        collection: () => ({
          doc: (noticeId: string) => ({ id: noticeId }),
        }),
      }),
    }),
    getAll: async () => [],
    batch: () => ({
      set: (ref: { id: string }) => {
        written.push(ref.id)
      },
      commit: async () => undefined,
    }),
  }
}
