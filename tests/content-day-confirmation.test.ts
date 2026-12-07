import { beforeEach, expect, test, vi } from 'vitest'
import { confirmContentDay, deleteContentDay, rejectContentDay } from '@/lib/admin/content-day'
import { requireAdmin } from '@/lib/auth/admin'
import { invalidateContentDayAvailabilityCache } from '@/lib/calendar/availability-cache'
import {
  busyContentDayKeys,
  contentDayCalendarConfigured,
  createContentDayEvent,
  deleteContentDayEvent,
  getContentDayEvent,
} from '@/lib/calendar/content-day'
import { clientContentDayStatus } from '@/lib/content-day'
import {
  listAccountContentDays,
  listConfirmedContentDays,
  listRequestedContentDays,
  markContentDayConfirmed,
  ContentDayDateReservedError,
  saveContentDayRequest,
} from '@/lib/content-day-requests'
import { adminDb } from '@/lib/firebase/admin'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/firebase/admin', () => ({
  adminDb: vi.fn(),
}))
vi.mock('@/lib/auth/admin', () => ({
  requireAdmin: vi.fn(),
}))
vi.mock('@/lib/calendar/availability-cache', () => ({
  invalidateContentDayAvailabilityCache: vi.fn(),
}))
vi.mock('@/lib/calendar/content-day', () => ({
  busyContentDayKeys: vi.fn(),
  contentDayCalendarConfigured: vi.fn(),
  contentDayEventId: vi.fn((d: string) => `flocontentdate${d.replaceAll('-', '')}`),
  createContentDayEvent: vi.fn(),
  deleteContentDayEvent: vi.fn(),
  getContentDayEvent: vi.fn(),
}))

type DocData = Record<string, unknown>

function createInMemoryFirestore(initial: Record<string, DocData> = {}) {
  const store = new Map<string, DocData>(Object.entries(initial))
  const queries: Array<Array<{ field: string; op: string; value: unknown }>> = []
  let txChain = Promise.resolve()
  let autoId = 0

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

  function makeQuery(name: string, filters: Array<{ field: string; op: string; value: unknown }>, cap?: number) {
    const execute = async () => {
      queries.push(filters)
      const prefix = `${name}/`
      const docs = Array.from(store.entries())
        .filter(([path, data]) => {
          if (!path.startsWith(prefix) || path.slice(prefix.length).includes('/')) return false
          return filters.every(({ field, op, value }) => {
            if (op === '==') return data[field] === value
            if (op === 'in' && Array.isArray(value)) return value.includes(data[field])
            return false
          })
        })
        .slice(0, cap ?? Number.POSITIVE_INFINITY)
        .map(([path, data]) => makeSnap(path.slice(prefix.length), data, path))
      return { docs }
    }
    return {
      where: (field: string, op: string, value: unknown) => makeQuery(name, [...filters, { field, op, value }], cap),
      limit: (n: number) => makeQuery(name, filters, n),
      get: execute,
      execute,
    }
  }

  const db = {
    collection: (name: string) => ({
      doc: (id?: string) => makeRef(`${name}/${id ?? `auto${++autoId}`}`),
      where: (field: string, op: string, value: unknown) => makeQuery(name, [{ field, op, value }]),
    }),
    runTransaction: async <T>(
      fn: (tx: {
        get: (target: { path?: string; execute?: () => Promise<unknown> }) => Promise<unknown>
        set: (ref: { path: string }, data: DocData, opts?: { merge?: boolean }) => void
        delete: (ref: { path: string }) => void
      }) => Promise<T>,
    ): Promise<T> => {
      const run = txChain.then(async () => {
        const tx = {
          get: async (target: { path?: string; execute?: () => Promise<unknown> }) => {
            if (target.execute) return target.execute()
            const path = target.path ?? ''
            const id = path.split('/').pop() ?? ''
            return makeSnap(id, store.get(path), path)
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

  return { db, store, queries }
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
  expect(store.get('contentDayRequests/reqB')?.status).toBe('rejected')
  expect(store.get('contentDayRequests/reqB')?.rejectReason).toBe('date-taken')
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

test('rejectContentDay marks a pending request as rejected without calling Google Calendar', async () => {
  const { db, store } = createInMemoryFirestore({
    'contentDayRequests/reqOpen': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-06-21',
      status: 'requested',
    },
    'contentDayRequests/reqConfirmed': {
      accountId: 'acc2',
      name: 'Bob',
      email: 'bob@example.com',
      company: 'Beta Co',
      plan: 'quarterly',
      date: '2027-06-22',
      status: 'confirmed',
      eventId: 'flocontentdate20270622',
    },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)

  const openRes = await rejectContentDay({ id: 'reqOpen' })
  expect(openRes).toEqual({ ok: true })
  expect(store.get('contentDayRequests/reqOpen')?.status).toBe('rejected')
  expect(createContentDayEvent).not.toHaveBeenCalled()
  expect(deleteContentDayEvent).not.toHaveBeenCalled()

  const confirmedRes = await rejectContentDay({ id: 'reqConfirmed' })
  expect(confirmedRes).toEqual({ ok: false, message: 'That Content Day request is no longer open.' })
  expect(store.get('contentDayRequests/reqConfirmed')?.status).toBe('confirmed')

  vi.mocked(requireAdmin).mockResolvedValueOnce(null as never)
  const nonAdminRes = await rejectContentDay({ id: 'reqOpen' })
  expect(nonAdminRes).toEqual({ ok: false, message: 'Only an admin can reject a Content Day request.' })
})

test('deleteContentDay removes Calendar event, marks Firestore request as cancelled, frees reservation, and invalidates cache', async () => {
  const { db, store } = createInMemoryFirestore({
    'contentDayRequests/reqDel': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-06-23',
      status: 'confirmed',
      eventId: 'flocontentdate20270623',
    },
    'contentDayReservations/2027-06-23': {
      date: '2027-06-23',
      status: 'confirmed',
      requestId: 'reqDel',
      eventId: 'flocontentdate20270623',
    },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)
  vi.mocked(deleteContentDayEvent).mockImplementationOnce(async () => {
    expect(store.get('contentDayRequests/reqDel')?.status).toBe('cancelling')
    expect(store.get('contentDayReservations/2027-06-23')?.status).toBe('cancelling')
    return 'deleted'
  })

  const result = await deleteContentDay({ id: 'reqDel' })
  expect(result).toEqual({ ok: true })
  expect(deleteContentDayEvent).toHaveBeenCalledWith('flocontentdate20270623')
  expect(store.get('contentDayRequests/reqDel')?.status).toBe('cancelled')
  expect(store.has('contentDayReservations/2027-06-23')).toBe(false)
  expect(invalidateContentDayAvailabilityCache).toHaveBeenCalledTimes(1)
})

test('deleteContentDay succeeds when Google Calendar event is already gone (404/410)', async () => {
  const { db, store } = createInMemoryFirestore({
    'contentDayRequests/reqGone': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-06-24',
      status: 'confirmed',
      eventId: 'flocontentdate20270624',
    },
    'contentDayReservations/2027-06-24': {
      date: '2027-06-24',
      status: 'confirmed',
      requestId: 'reqGone',
      eventId: 'flocontentdate20270624',
    },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)
  vi.mocked(deleteContentDayEvent).mockResolvedValueOnce('not-found')

  const result = await deleteContentDay({ id: 'reqGone' })
  expect(result).toEqual({ ok: true })
  expect(store.get('contentDayRequests/reqGone')?.status).toBe('cancelled')
  expect(store.has('contentDayReservations/2027-06-24')).toBe(false)
})

test('listRequestedContentDays and listConfirmedContentDays return pending and confirmed requests sorted by date', async () => {
  const { db } = createInMemoryFirestore({
    'contentDayRequests/reqP2': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-07-10',
      status: 'requested',
    },
    'contentDayRequests/reqP1': {
      accountId: 'acc2',
      name: 'Bob',
      email: 'bob@example.com',
      company: 'Beta Co',
      plan: 'quarterly',
      date: '2027-07-02',
      status: 'confirming',
    },
    'contentDayRequests/reqC2': {
      accountId: 'acc3',
      name: 'Carol',
      email: 'carol@example.com',
      company: 'Gamma Co',
      plan: 'semiannual',
      date: '2027-08-12',
      status: 'confirmed',
      eventId: 'flocontentdate20270812',
    },
    'contentDayRequests/reqC1': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-08-03',
      status: 'confirmed',
      eventId: 'flocontentdate20270803',
    },
    'contentDayRequests/reqCancel': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-08-01',
      status: 'cancelling',
      eventId: 'flocontentdate20270801',
    },
    'contentDayRequests/reqX': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-06-11',
      status: 'cancelled',
      cancelledAt: 1700000005000,
    },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)

  const pending = await listRequestedContentDays()
  expect(pending.map((row) => row.id)).toEqual(['reqP1', 'reqP2'])

  const confirmed = await listConfirmedContentDays()
  expect(confirmed.map((row) => row.id)).toEqual(['reqCancel', 'reqC1', 'reqC2'])

  const clientRows = await listAccountContentDays('acc1')
  expect(clientRows.map((row) => row.id)).toEqual(['reqX', 'reqC1', 'reqCancel', 'reqP2'])
})

test('clientContentDayStatus maps all request states to Pending confirmation, Confirmed, and Cancelled', () => {
  expect(clientContentDayStatus('requested')).toEqual({ tone: 'pending', label: 'Pending confirmation' })
  expect(clientContentDayStatus('confirming')).toEqual({ tone: 'pending', label: 'Pending confirmation' })
  expect(clientContentDayStatus('confirmed')).toEqual({ tone: 'confirmed', label: 'Confirmed' })
  expect(clientContentDayStatus('cancelling')).toEqual({ tone: 'cancelled', label: 'Cancelled' })
  expect(clientContentDayStatus('rejected')).toEqual({ tone: 'cancelled', label: 'Cancelled' })
  expect(clientContentDayStatus('cancelled')).toEqual({ tone: 'cancelled', label: 'Cancelled' })
})

test('deleteContentDay preserves Firestore records and returns error when Calendar deletion fails', async () => {
  const { db, store } = createInMemoryFirestore({
    'contentDayRequests/reqFail': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-06-25',
      status: 'confirmed',
      eventId: 'flocontentdate20270625',
    },
    'contentDayReservations/2027-06-25': {
      date: '2027-06-25',
      status: 'confirmed',
      requestId: 'reqFail',
      eventId: 'flocontentdate20270625',
    },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)
  vi.mocked(deleteContentDayEvent).mockRejectedValueOnce(new Error('Google Calendar could not be updated.'))

  const result = await deleteContentDay({ id: 'reqFail' })
  expect(result).toEqual({ ok: false, message: 'Google Calendar could not be updated.' })
  expect(store.get('contentDayRequests/reqFail')?.status).toBe('cancelling')
  expect(store.get('contentDayReservations/2027-06-25')?.status).toBe('cancelling')
  expect(invalidateContentDayAvailabilityCache).not.toHaveBeenCalled()

  vi.mocked(deleteContentDayEvent).mockResolvedValueOnce('deleted')
  const retry = await deleteContentDay({ id: 'reqFail' })
  expect(retry).toEqual({ ok: true })
  expect(deleteContentDayEvent).toHaveBeenCalledTimes(2)
  expect(store.get('contentDayRequests/reqFail')?.status).toBe('cancelled')
  expect(store.has('contentDayReservations/2027-06-25')).toBe(false)
})

test('deleteContentDay deletes the Calendar event again when the request is already cancelled', async () => {
  const { db, store } = createInMemoryFirestore({
    'contentDayRequests/reqAgain': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-06-26',
      status: 'cancelled',
      eventId: 'flocontentdate20270626',
    },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)
  vi.mocked(deleteContentDayEvent).mockResolvedValueOnce('not-found')

  const result = await deleteContentDay({ id: 'reqAgain' })
  expect(result).toEqual({ ok: true })
  expect(deleteContentDayEvent).toHaveBeenCalledWith('flocontentdate20270626')
  expect(store.get('contentDayRequests/reqAgain')?.status).toBe('cancelled')
})

test('markContentDayConfirmed throws when the claim token does not match and leaves the request unconfirmed', async () => {
  const { db, store } = createInMemoryFirestore({
    'contentDayRequests/reqTok': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-06-18',
      status: 'confirming',
      claimToken: 'token-a',
    },
    'contentDayReservations/2027-06-18': {
      date: '2027-06-18',
      status: 'confirming',
      requestId: 'reqTok',
      claimToken: 'token-a',
    },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)

  await expect(markContentDayConfirmed('reqTok', '2027-06-18', 'evt1', 'token-b')).rejects.toThrow(
    'The Content Day confirmation could not be saved.',
  )
  expect(store.get('contentDayRequests/reqTok')?.status).toBe('confirming')
  expect(store.get('contentDayReservations/2027-06-18')?.status).toBe('confirming')
})

test('saveContentDayRequest reuses an open request without a compound status query', async () => {
  const { db, store, queries } = createInMemoryFirestore({
    'contentDayRequests/open1': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-09-01',
      status: 'requested',
    },
    'contentDayRequests/kept': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-09-02',
      status: 'confirmed',
      eventId: 'evt',
    },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)

  const saved = await saveContentDayRequest({
    accountId: 'acc1',
    name: 'Alice',
    email: 'alice@example.com',
    company: 'Alpha Co',
    plan: 'quarterly',
    date: '2027-09-04',
  })

  expect(saved.id).toBe('open1')
  expect(saved.status).toBe('requested')
  expect(store.get('contentDayRequests/open1')?.date).toBe('2027-09-04')
  expect(store.get('contentDayRequests/kept')?.status).toBe('confirmed')
  expect(queries.some((filters) => filters.some((filter) => filter.field === 'status'))).toBe(false)
  expect(queries.some((filters) => filters.some((filter) => filter.field === 'accountId' && filter.op === '=='))).toBe(true)
})

test('saveContentDayRequest refuses a date whose reservation is held inside the transaction', async () => {
  const open = {
    accountId: 'acc1',
    name: 'Alice',
    email: 'alice@example.com',
    company: 'Alpha Co',
    plan: 'monthly',
    date: '2027-09-01',
    status: 'requested',
  }
  const input = {
    accountId: 'acc1',
    name: 'Alice',
    email: 'alice@example.com',
    company: 'Alpha Co',
    plan: 'quarterly' as const,
    date: '2027-09-04',
  }
  const held = ['confirmed', 'cancelling'] as const
  for (const status of held) {
    const { db, store } = createInMemoryFirestore({
      'contentDayRequests/open1': { ...open },
      'contentDayReservations/2027-09-04': { status, requestId: 'other', date: '2027-09-04' },
    })
    vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)
    await expect(saveContentDayRequest(input)).rejects.toBeInstanceOf(ContentDayDateReservedError)
    expect(store.get('contentDayRequests/open1')?.date).toBe('2027-09-01')
    expect(store.get('contentDayReservations/2027-09-04')?.status).toBe(status)
  }

  const now = Date.now()
  const live = createInMemoryFirestore({
    'contentDayRequests/open1': { ...open },
    'contentDayReservations/2027-09-04': { status: 'confirming', claimedAt: now, requestId: 'other' },
  })
  vi.mocked(adminDb).mockReturnValue(live.db as unknown as ReturnType<typeof adminDb>)
  await expect(saveContentDayRequest(input)).rejects.toBeInstanceOf(ContentDayDateReservedError)
  expect(live.store.get('contentDayRequests/open1')?.date).toBe('2027-09-01')

  const expired = createInMemoryFirestore({
    'contentDayRequests/open1': { ...open },
    'contentDayReservations/2027-09-04': { status: 'confirming', claimedAt: now - 120_000, requestId: 'other' },
  })
  vi.mocked(adminDb).mockReturnValue(expired.db as unknown as ReturnType<typeof adminDb>)
  const saved = await saveContentDayRequest(input)
  expect(saved.id).toBe('open1')
  expect(expired.store.get('contentDayRequests/open1')?.date).toBe('2027-09-04')
})

test('rejectContentDay recovers an expired confirming request and leaves a live claim alone', async () => {
  const now = Date.now()
  const { db, store } = createInMemoryFirestore({
    'contentDayRequests/expired': {
      accountId: 'acc1',
      name: 'Alice',
      email: 'alice@example.com',
      company: 'Alpha Co',
      plan: 'monthly',
      date: '2027-09-10',
      status: 'confirming',
      confirmStartedAt: now - 120_000,
      claimToken: 'old',
    },
    'contentDayReservations/2027-09-10': {
      date: '2027-09-10',
      status: 'confirming',
      requestId: 'expired',
      claimToken: 'old',
      claimedAt: now - 120_000,
    },
    'contentDayRequests/live': {
      accountId: 'acc2',
      name: 'Bob',
      email: 'bob@example.com',
      company: 'Beta Co',
      plan: 'quarterly',
      date: '2027-09-11',
      status: 'confirming',
      confirmStartedAt: now,
      claimToken: 'live',
    },
    'contentDayReservations/2027-09-11': {
      date: '2027-09-11',
      status: 'confirming',
      requestId: 'live',
      claimToken: 'live',
      claimedAt: now,
    },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)

  const expired = await rejectContentDay({ id: 'expired' })
  expect(expired).toEqual({ ok: true })
  expect(store.get('contentDayRequests/expired')?.status).toBe('rejected')
  expect(store.has('contentDayReservations/2027-09-10')).toBe(false)

  const live = await rejectContentDay({ id: 'live' })
  expect(live).toEqual({ ok: false, message: 'That Content Day request is no longer open.' })
  expect(store.get('contentDayRequests/live')?.status).toBe('confirming')
  expect(store.get('contentDayReservations/2027-09-11')?.status).toBe('confirming')
})
