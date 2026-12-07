import { beforeEach, expect, test, vi } from 'vitest'
import { registerAccount } from '@/lib/auth/register'
import { createClientDriveFolder, ownerAccessConfigured } from '@/lib/drive/owner'
import { adminDb } from '@/lib/firebase/admin'
import { getSessionUser } from '@/lib/firebase/session'
import { reportError } from '@/lib/observe'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/drive/owner', () => ({
  companyFolderName: (value: string) => {
    const cleaned = value.trim()
    return cleaned || null
  },
  createClientDriveFolder: vi.fn(),
  ownerAccessConfigured: vi.fn(),
}))
vi.mock('@/lib/firebase/admin', () => ({
  adminDb: vi.fn(),
}))
vi.mock('@/lib/firebase/session', () => ({
  getSessionUser: vi.fn(),
}))
vi.mock('@/lib/notifications/sync', () => ({
  syncAccountNotices: vi.fn(),
}))
vi.mock('@/lib/observe', () => ({
  reportError: vi.fn(),
}))

type DocData = Record<string, unknown>

function memoryDb() {
  const store = new Map<string, DocData>()
  const makeRef = (path: string) => ({
    path,
    set: async (data: DocData, opts?: { merge?: boolean }) => {
      store.set(path, opts?.merge ? { ...store.get(path), ...data } : { ...data })
    },
  })
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => makeRef(`${name}/${id}`),
    }),
    runTransaction: async (
      fn: (tx: {
        get: (target: { path: string }) => Promise<{ get: (field: string) => unknown }>
        set: (target: { path: string }, data: DocData, opts?: { merge?: boolean }) => void
      }) => Promise<unknown>,
    ) =>
      fn({
        get: async (target) => ({
          get: (field: string) => store.get(target.path)?.[field],
        }),
        set: (target, data, opts) => {
          store.set(target.path, opts?.merge ? { ...store.get(target.path), ...data } : { ...data })
        },
      }),
  }
  return { db, store }
}

const details = {
  companyName: 'Client Co',
  taxNumber: '123',
  address: 'Lisbon',
  postalCode: '1000-001',
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getSessionUser).mockResolvedValue({ uid: 'user1234567890', email: 'ada@example.com' })
})

test('registerAccount fails when Drive owner access is not configured', async () => {
  const { db, store } = memoryDb()
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)
  vi.mocked(ownerAccessConfigured).mockReturnValue(false)

  const result = await registerAccount(details)

  expect(result).toEqual({
    status: 'error',
    message: 'Your content folder could not be created. Try again in a moment.',
  })
  expect(createClientDriveFolder).not.toHaveBeenCalled()
  expect(store.get('users/user1234567890')?.driveFolderId).toBeUndefined()
  expect(store.get('users/user1234567890')?.companyName).toBeUndefined()
  expect(reportError).toHaveBeenCalledWith('register.folder', expect.any(Error))
})

test('registerAccount fails when the client Drive folder cannot be created', async () => {
  const { db, store } = memoryDb()
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)
  vi.mocked(ownerAccessConfigured).mockReturnValue(true)
  vi.mocked(createClientDriveFolder).mockRejectedValue(new Error('Drive unavailable'))

  const result = await registerAccount(details)

  expect(result).toEqual({
    status: 'error',
    message: 'Your content folder could not be created. Try again in a moment.',
  })
  expect(store.get('users/user1234567890')?.driveFolderId).toBeUndefined()
  expect(store.get('users/user1234567890')?.companyName).toBeUndefined()
  expect(reportError).toHaveBeenCalledWith('register.folder', expect.any(Error))
})
