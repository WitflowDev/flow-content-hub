import { beforeEach, expect, test, vi } from 'vitest'
import { createAdminUser, deleteAdminUser, updateAdminUser } from '@/lib/admin/users'
import { requireAdmin } from '@/lib/auth/admin'
import { createClientDriveFolder, ownerAccessConfigured, trashOwnedItem } from '@/lib/drive/owner'
import { adminAuth, adminDb } from '@/lib/firebase/admin'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/auth/admin', () => ({
  requireAdmin: vi.fn(),
}))
vi.mock('@/lib/drive/owner', () => ({
  companyFolderName: (value: string) => value.trim() || null,
  createClientDriveFolder: vi.fn(),
  ownerAccessConfigured: vi.fn(),
  trashOwnedItem: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/firebase/admin', () => ({
  adminAuth: vi.fn(),
  adminDb: vi.fn(),
}))

type DocData = Record<string, unknown>

function createInMemoryFirestore(initial: Record<string, DocData>) {
  const store = new Map<string, DocData>(Object.entries(initial))
  let txChain = Promise.resolve()

  const makeSnap = (id: string, data: DocData | undefined) => ({
    id,
    exists: data !== undefined,
    data: () => (data ? { ...data } : undefined),
    get: (field: string) => (data ? data[field] : undefined),
  })

  const makeRef = (path: string) => {
    const id = path.split('/').pop() ?? ''
    return {
      id,
      path,
      get: async () => makeSnap(id, store.get(path)),
      set: async (data: DocData) => {
        store.set(path, { ...store.get(path), ...data })
      },
    }
  }

  const db = {
    collection: (name: string) => ({
      doc: (id: string) => makeRef(`${name}/${id}`),
      where: (field: string, _op: string, value: unknown) => ({
        _query: { name, field, value },
      }),
    }),
    runTransaction: async <T>(fn: (tx: {
      get: (target: { path?: string; _query?: { name: string; field: string; value: unknown } }) => Promise<unknown>
      set: (ref: { path: string }, data: DocData, opts?: { merge?: boolean }) => void
      delete: (ref: { path: string }) => void
    }) => Promise<T>): Promise<T> => {
      // Serialize transactions so concurrent demote/delete tests exercise atomic locking.
      const run = txChain.then(async () => {
        const tx = {
          get: async (target: { path?: string; _query?: { name: string; field: string; value: unknown } }) => {
            if (target.path) {
              const id = target.path.split('/').pop() ?? ''
              return makeSnap(id, store.get(target.path))
            }
            const q = target._query!
            const docs = [...store.entries()]
              .filter(([key, val]) => key.startsWith(`${q.name}/`) && val[q.field] === q.value)
              .map(([key, val]) => makeSnap(key.split('/').pop() ?? '', val))
            return { docs }
          },
          set: (ref: { path: string }, data: DocData, opts?: { merge?: boolean }) => {
            const next = opts?.merge ? { ...store.get(ref.path), ...data } : { ...data }
            store.set(ref.path, next)
          },
          delete: (ref: { path: string }) => {
            store.delete(ref.path)
          },
        }
        return fn(tx)
      })
      txChain = run.then(
        () => undefined,
        () => undefined,
      )
      return run
    },
  }

  return { db, store }
}

const ADMIN_1 = 'adminUser1111111'
const ADMIN_2 = 'adminUser2222222'
const TEST_THEME_COLORS = {
  background: '#ffffff',
  surface: '#f5f5f5',
  text: '#111111',
  muted: '#666666',
  accent: '#000000',
  line: '#e5e5e5',
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireAdmin).mockResolvedValue({ uid: ADMIN_1, email: 'admin1@example.com' })
  vi.mocked(ownerAccessConfigured).mockReturnValue(true)
})

test('prevents concurrent demotion or deletion from leaving zero admins', async () => {
  const { db, store } = createInMemoryFirestore({
    [`users/${ADMIN_1}`]: { email: 'admin1@example.com', role: 'admin', name: 'A1', companyName: '' },
    [`users/${ADMIN_2}`]: { email: 'admin2@example.com', role: 'admin', name: 'A2', companyName: '' },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)
  vi.mocked(adminAuth).mockReturnValue({
    getUser: vi.fn().mockResolvedValue({ uid: ADMIN_2 }),
    updateUser: vi.fn().mockResolvedValue({}),
    deleteUser: vi.fn().mockResolvedValue(undefined),
    revokeRefreshTokens: vi.fn().mockResolvedValue(undefined),
  } as unknown as ReturnType<typeof adminAuth>)

  vi.mocked(createClientDriveFolder).mockResolvedValue({ id: 'folder1234567890', name: 'Client Co' })
  vi.mocked(requireAdmin)
    .mockResolvedValueOnce({ uid: ADMIN_1, email: 'admin1@example.com' })
    .mockResolvedValueOnce({ uid: ADMIN_2, email: 'admin2@example.com' })

  const [demoteRes, deleteRes] = await Promise.all([
    updateAdminUser({
      id: ADMIN_2,
      name: 'A2',
      email: 'admin2@example.com',
      companyName: 'Client Co',
      role: 'client',
      password: '',
      interfaceTheme: 'studio',
      flowLogo: 'black',
      themeColors: TEST_THEME_COLORS,
    }),
    deleteAdminUser(ADMIN_1),
  ])
  const concurrentSuccesses = [demoteRes, deleteRes].filter((r) => r.ok)
  const concurrentFailures = [demoteRes, deleteRes].filter((r) => !r.ok)
  expect(concurrentSuccesses).toHaveLength(1)
  expect(concurrentFailures).toEqual([{ ok: false, message: 'Keep at least one admin.' }])
  expect(
    [...store.entries()].filter(([key, val]) => key.startsWith('users/') && val.role === 'admin'),
  ).toHaveLength(1)

  // Reset store with 2 admins and test concurrent deletions.
  store.set(`users/${ADMIN_1}`, { email: 'admin1@example.com', role: 'admin', name: 'A1', companyName: '' })
  store.set(`users/${ADMIN_2}`, { email: 'admin2@example.com', role: 'admin', name: 'A2', companyName: '' })

  vi.mocked(requireAdmin)
    .mockResolvedValueOnce({ uid: ADMIN_1, email: 'admin1@example.com' })
    .mockResolvedValueOnce({ uid: ADMIN_2, email: 'admin2@example.com' })

  const [res1, res2] = await Promise.all([deleteAdminUser(ADMIN_2), deleteAdminUser(ADMIN_1)])
  const successes = [res1, res2].filter((r) => r.ok)
  const failures = [res1, res2].filter((r) => !r.ok)
  expect(successes).toHaveLength(1)
  expect(failures).toEqual([{ ok: false, message: 'Keep at least one admin.' }])

  const remainingAdmins = [...store.entries()].filter(
    ([key, val]) => key.startsWith('users/') && val.role === 'admin',
  )
  expect(remainingAdmins).toHaveLength(1)
})

test('validates malformed non-string inputs at runtime without throwing', async () => {
  const result = await createAdminUser({
    name: null as unknown as string,
    email: 123 as unknown as string,
    companyName: '',
    role: 'client',
    password: 'secret',
    interfaceTheme: 'studio',
    flowLogo: 'black',
    themeColors: {} as never,
  })
  expect(result).toEqual({ ok: false, message: 'Enter valid account details.' })
})

test('fails creation cleanly if client Drive folder creation fails (no account without folder)', async () => {
  const { db } = createInMemoryFirestore({})
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)
  const createUser = vi.fn()
  vi.mocked(adminAuth).mockReturnValue({ createUser } as unknown as ReturnType<typeof adminAuth>)
  vi.mocked(createClientDriveFolder).mockRejectedValue(new Error('Drive unavailable'))

  const result = await createAdminUser({
    name: 'Client',
    email: 'client@example.com',
    companyName: 'Client Co',
    role: 'client',
    password: 'password123',
    interfaceTheme: 'studio',
    flowLogo: 'black',
    themeColors: TEST_THEME_COLORS,
  })
  expect(result).toEqual({ ok: false, message: 'The client folder could not be created.' })
  expect(createUser).not.toHaveBeenCalled()
})

test('updateAdminUser rejects auth/user-not-found instead of reporting false success', async () => {
  const { db } = createInMemoryFirestore({
    [`users/${ADMIN_2}`]: { email: 'admin2@example.com', role: 'admin', name: 'A2', companyName: '', driveFolderId: '' },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)
  vi.mocked(adminAuth).mockReturnValue({
    getUser: vi.fn().mockRejectedValue({ code: 'auth/user-not-found' }),
  } as unknown as ReturnType<typeof adminAuth>)

  const result = await updateAdminUser({
    id: ADMIN_2,
    name: 'A2',
    email: 'admin2@example.com',
    companyName: '',
    role: 'admin',
    password: '',
    interfaceTheme: 'studio',
    flowLogo: 'black',
    themeColors: TEST_THEME_COLORS,
  })
  expect(result).toEqual({ ok: false, message: 'That account was not found in authentication.' })
  expect(trashOwnedItem).not.toHaveBeenCalled()
})
