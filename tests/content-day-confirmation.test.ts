import { beforeEach, expect, test, vi } from 'vitest'
import { confirmContentDay } from '@/lib/admin/content-day'
import { requireAdmin } from '@/lib/auth/admin'
import {
  busyContentDayKeys,
  contentDayCalendarConfigured,
  createContentDayEvent,
  getContentDayEvent,
} from '@/lib/calendar/content-day'
import { adminDb } from '@/lib/firebase/admin'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/firebase/admin', () => ({
  adminDb: vi.fn(),
}))
vi.mock('@/lib/auth/admin', () => ({
  requireAdmin: vi.fn(),
}))
vi.mock('@/lib/calendar/content-day', () => ({
  busyContentDayKeys: vi.fn(),
  contentDayCalendarConfigured: vi.fn(),
  createContentDayEvent: vi.fn(),
  getContentDayEvent: vi.fn(),
}))

type DocData = Record<string, unknown>

function createInMemoryFirestore(initial: Record<string, DocData> = {}) {
  const store = new Map<string, DocData>(Object.entries(initial))
  let txChain = Promise.resolve()

  const makeSnap = (id: string, data: DocData | undefined, path: string) => ({
    id,
    ref: makeRef(path),
    exists: data !== undefined,
    data: () => (data ? { ...data } : undefined),
    get: (field: string) => (data ? data[field] : undefined),
  })

  function makeRef(path: string) {
    const id = path.split('/').pop() ?? ''
    return {
      id,
      path,
      get: async () => makeSnap(id, store.get(path), path),
      set: async (data: DocData, opts?: { merge?: boolean }) => {
        const next = opts?.merge ? { ...store.get(path), ...data } : { ...data }
        store.set(path, next)
      },
    }
  }

  const db = {
    collection: (name: string) => ({
      doc: (id: string) => makeRef(`${name}/${id}`),
    }),
    runTransaction: async <T>(
      fn: (tx: {
        get: (ref: { path: string }) => Promise<ReturnType<typeof makeSnap>>
        set: (ref: { path: string }, data: DocData, opts?: { merge?: boolean }) => void
        delete: (ref: { path: string }) => void
      }) => Promise<T>,
    ): Promise<T> => {
      const run = txChain.then(async () => {
        const tx = {
          get: async (ref: { path: string }) => {
            const id = ref.path.split('/').pop() ?? ''
            return makeSnap(id, store.get(ref.path), ref.path)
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

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireAdmin).mockResolvedValue({ uid: 'admin1', email: 'admin@flow.pt' } as never)
  vi.mocked(contentDayCalendarConfigured).mockReturnValue(true)
  vi.mocked(busyContentDayKeys).mockResolvedValue([])
  vi.mocked(getContentDayEvent).mockResolvedValue(null)
})

test('concurrent confirmation of two requests for the same Lisbon date allows only one event', async () => {
  const { db, store } = createInMemoryFirestore({
    'contentDayRequests/reqA': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-06-15',
      status: 'requested',
    },
    'contentDayRequests/reqB': {
      accountId: 'acc2',
      name: 'Bob',
      email: 'bob@example.com',
      company: 'Beta Co',
      plan: 'quarterly',
      date: '2027-06-15',
      status: 'requested',
    },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)
  vi.mocked(createContentDayEvent).mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 15))
    return 'flocontentdate20270615'
  })

  const [resA, resB] = await Promise.all([
    confirmContentDay({ id: 'reqA' }),
    confirmContentDay({ id: 'reqB' }),
  ])

  expect([resA.ok, resB.ok].sort()).toEqual([false, true])
  expect(createContentDayEvent).toHaveBeenCalledTimes(1)
  expect(store.get('contentDayReservations/2027-06-15')?.status).toBe('confirmed')
  expect(store.get('contentDayReservations/2027-06-15')?.requestId).toBe('reqA')
  expect(store.get('contentDayRequests/reqA')?.status).toBe('confirmed')
  expect(store.get('contentDayRequests/reqB')?.status).toBe('requested')
})

test('recovers a stuck confirming request when the deterministic Calendar event already exists', async () => {
  const { db, store } = createInMemoryFirestore({
    'contentDayRequests/reqStuck': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-06-16',
      status: 'confirming',
      claimToken: 'old-claim',
    },
    'contentDayReservations/2027-06-16': {
      date: '2027-06-16',
      status: 'confirming',
      requestId: 'reqStuck',
      claimToken: 'old-claim',
      claimedAt: Date.now() - 120_000,
    },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)
  vi.mocked(getContentDayEvent).mockResolvedValue({
    id: 'flocontentdate20270616',
    status: 'confirmed',
    requestId: 'reqStuck',
  })

  const result = await confirmContentDay({ id: 'reqStuck' })
  expect(result).toEqual({ ok: true })
  expect(createContentDayEvent).not.toHaveBeenCalled()
  expect(store.get('contentDayRequests/reqStuck')?.status).toBe('confirmed')
  expect(store.get('contentDayRequests/reqStuck')?.eventId).toBe('flocontentdate20270616')
  expect(store.get('contentDayReservations/2027-06-16')?.status).toBe('confirmed')
})

test('catch block does not reopen request to requested if Calendar event already exists', async () => {
  const { db, store } = createInMemoryFirestore({
    'contentDayRequests/reqPartial': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-06-17',
      status: 'requested',
    },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)

  // Simulate Calendar creation succeeding remotely while throwing (e.g. network timeout after write).
  vi.mocked(createContentDayEvent).mockRejectedValueOnce(new Error('Upstream timeout'))
  vi.mocked(getContentDayEvent)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({
      id: 'flocontentdate20270617',
      status: 'confirmed',
      requestId: 'reqPartial',
    })

  const result = await confirmContentDay({ id: 'reqPartial' })
  expect(result).toEqual({ ok: true })
  expect(store.get('contentDayRequests/reqPartial')?.status).toBe('confirmed')
  expect(store.get('contentDayReservations/2027-06-17')?.status).toBe('confirmed')
})
