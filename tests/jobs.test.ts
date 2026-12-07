import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { GET } from '@/app/api/cron/jobs/route'
import { syncLibraryFolder } from '@/lib/drive/library'
import { adminDb } from '@/lib/firebase/admin'
import {
  claimJob,
  claimSpecificJob,
  completeJob,
  enqueueJob,
  failJob,
  readJob,
  renewJobLease,
  requeueJob,
} from '@/lib/jobs/queue'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/firebase/admin', () => ({
  adminDb: vi.fn(),
}))
vi.mock('@/lib/observe', () => ({
  reportError: vi.fn(),
}))
vi.mock('@/lib/drive/library', () => ({
  syncLibraryFolder: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/jobs/warm', () => ({
  warmFolderThumbnails: vi.fn().mockResolvedValue({ more: false, nextCursor: 0 }),
}))
vi.mock('@/lib/jobs/press-kit', () => ({
  buildPressKit: vi.fn().mockResolvedValue('/tmp/press-kit.zip'),
}))
vi.mock('@/lib/jobs/zip', () => ({
  buildCollectionZip: vi.fn().mockResolvedValue('/tmp/collection.zip'),
}))

type DocData = Record<string, unknown>

function createInMemoryFirestore(initial: Record<string, DocData> = {}) {
  const store = new Map<string, DocData>(Object.entries(initial))
  let autoId = 0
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
      update: async (data: DocData) => {
        if (!store.has(path)) throw new Error(`Missing document ${path}`)
        store.set(path, { ...store.get(path), ...data })
      },
    }
  }

  function makeQuery(
    colName: string,
    filters: Array<{ field: string; op: string; value: unknown }> = [],
    order: { field: string; dir: 'asc' | 'desc' } | null = null,
    limitCount = Infinity,
  ) {
    return {
      where: (field: string, op: string, value: unknown) =>
        makeQuery(colName, [...filters, { field, op, value }], order, limitCount),
      orderBy: (field: string, dir: 'asc' | 'desc' = 'asc') =>
        makeQuery(colName, filters, { field, dir }, limitCount),
      limit: (count: number) => makeQuery(colName, filters, order, count),
      get: async () => {
        const matched = [...store.entries()]
          .filter(([key, val]) => {
            if (!key.startsWith(`${colName}/`)) return false
            return filters.every((f) => {
              const current = val[f.field]
              if (f.op === '==') return current === f.value
              if (f.op === '<=') return typeof current === 'number' && typeof f.value === 'number' && current <= f.value
              return false
            })
          })
          .sort((a, b) => {
            if (!order) return 0
            const left = Number(a[1][order.field] ?? 0)
            const right = Number(b[1][order.field] ?? 0)
            return order.dir === 'asc' ? left - right : right - left
          })
          .slice(0, limitCount)
          .map(([key, val]) => makeSnap(key.split('/').pop() ?? '', val, key))
        return { docs: matched }
      },
    }
  }

  const db = {
    collection: (name: string) => ({
      doc: (id?: string) => {
        const resolved = id ?? `auto_${++autoId}`
        return makeRef(`${name}/${resolved}`)
      },
      where: (field: string, op: string, value: unknown) => makeQuery(name, [{ field, op, value }]),
    }),
    runTransaction: async <T>(
      fn: (tx: {
        get: (ref: { path: string }) => Promise<ReturnType<typeof makeSnap>>
        set: (ref: { path: string }, data: DocData, opts?: { merge?: boolean }) => void
        update: (ref: { path: string }, data: DocData) => void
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
          update: (ref: { path: string }, data: DocData) => {
            if (!store.has(ref.path)) throw new Error(`Missing document ${ref.path}`)
            store.set(ref.path, { ...store.get(ref.path), ...data })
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

const ORIGINAL_CRON_SECRET = process.env.CRON_SECRET

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  if (ORIGINAL_CRON_SECRET === undefined) delete process.env.CRON_SECRET
  else process.env.CRON_SECRET = ORIGINAL_CRON_SECRET
})

test('expired lease rejects late writes from the stale worker without overwriting the active worker', async () => {
  const { db, store } = createInMemoryFirestore()
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)

  const jobId = await enqueueJob({ kind: 'sync-library', folderId: 'folderA', uid: 'user1' })
  const workerA = await claimSpecificJob(jobId)
  expect(workerA).not.toBeNull()
  expect(workerA!.leaseToken).toBeTruthy()

  // Simulate lease expiration so Worker B can reclaim the job.
  store.set(`jobs/${jobId}`, { ...store.get(`jobs/${jobId}`), leaseUntil: Date.now() - 1000 })

  const workerB = await claimSpecificJob(jobId)
  expect(workerB).not.toBeNull()
  expect(workerB!.leaseToken).not.toBe(workerA!.leaseToken)
  expect(workerB!.attempts).toBe(2)

  // Stale Worker A attempts to complete, fail, requeue, or renew — all must be rejected.
  const lateComplete = await completeJob(jobId, workerA!.leaseToken, '/stale/path')
  expect(lateComplete).toEqual({ applied: false, rerunQueued: false })
  expect(await failJob(jobId, workerA!.leaseToken, workerA!.attempts, new Error('late failure'))).toBe(false)
  expect(await requeueJob(jobId, workerA!.leaseToken, 500)).toBe(false)
  expect(await renewJobLease(jobId, workerA!.leaseToken)).toBe(false)

  // Worker B still owns the running job.
  const current = await readJob(jobId)
  expect(current?.status).toBe('running')
  expect(current?.leaseToken).toBe(workerB!.leaseToken)

  // Worker B completes cleanly.
  const validComplete = await completeJob(jobId, workerB!.leaseToken, '/fresh/path')
  expect(validComplete).toEqual({ applied: true, rerunQueued: false })
  const finished = await readJob(jobId)
  expect(finished?.status).toBe('done')
  expect(finished?.filePath).toBe('/fresh/path')
})

test('enqueueJob marks rerunRequested while sync-library is running and completeJob re-queues atomically', async () => {
  const { db } = createInMemoryFirestore()
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)

  const jobId = await enqueueJob({ kind: 'sync-library', folderId: 'folderSync', uid: 'user1' })
  const claimed = await claimSpecificJob(jobId)
  expect(claimed).not.toBeNull()

  // Collection publish happens while sync-library is in progress.
  await enqueueJob({
    kind: 'sync-library',
    folderId: 'folderSync',
    uid: 'admin',
    requestRerunIfRunning: true,
  })

  const midRun = await readJob(jobId)
  expect(midRun?.rerunRequested).toBe(true)

  const outcome = await completeJob(jobId, claimed!.leaseToken)
  expect(outcome).toEqual({ applied: true, rerunQueued: true })

  const afterComplete = await readJob(jobId)
  expect(afterComplete?.status).toBe('queued')
  expect(afterComplete?.attempts).toBe(0)
  expect(afterComplete?.rerunRequested).toBe(false)
})

test('claimJob filters future runAt in Firestore query so eligible and expired jobs are never starved', async () => {
  const now = Date.now()
  const initial: Record<string, DocData> = {}
  for (let i = 0; i < 20; i += 1) {
    initial[`jobs/future_${i}`] = {
      kind: 'warm-thumbnails',
      folderId: `f_${i}`,
      uid: 'u1',
      collectionId: '',
      fileIds: [],
      status: 'queued',
      attempts: 0,
      runAt: now + 60_000 + i,
      leaseUntil: 0,
      leaseToken: '',
      rerunRequested: false,
      warmCursor: 0,
      error: '',
      filePath: '',
    }
  }
  initial['jobs/ready_now'] = {
    kind: 'sync-library',
    folderId: 'readyFolder',
    uid: 'u1',
    collectionId: '',
    fileIds: [],
    status: 'queued',
    attempts: 0,
    runAt: now - 1000,
    leaseUntil: 0,
    leaseToken: '',
    rerunRequested: false,
    warmCursor: 0,
    error: '',
    filePath: '',
  }
  initial['jobs/expired_running'] = {
    kind: 'warm-thumbnails',
    folderId: 'expiredFolder',
    uid: 'u1',
    collectionId: '',
    fileIds: [],
    status: 'running',
    attempts: 1,
    runAt: now - 10_000,
    leaseUntil: now - 500,
    leaseToken: 'old-token',
    rerunRequested: false,
    warmCursor: 40,
    error: '',
    filePath: '',
  }

  const { db } = createInMemoryFirestore(initial)
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)

  const first = await claimJob()
  expect(first?.id).toBe('ready_now')

  const second = await claimJob()
  expect(second?.id).toBe('expired_running')
  expect(second?.warmCursor).toBe(40)

  const third = await claimJob()
  expect(third).toBeNull()
})

test('GET /api/cron/jobs enforces CRON_SECRET and drains eligible jobs when authorized', async () => {
  const { db } = createInMemoryFirestore()
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)

  delete process.env.CRON_SECRET
  const unconfigured = await GET(new Request('http://localhost/api/cron/jobs'))
  expect(unconfigured.status).toBe(503)

  process.env.CRON_SECRET = 'cron-secret-value'
  const missingAuth = await GET(new Request('http://localhost/api/cron/jobs'))
  expect(missingAuth.status).toBe(401)

  const wrongAuth = await GET(
    new Request('http://localhost/api/cron/jobs', {
      headers: { authorization: 'Bearer wrong-secret' },
    }),
  )
  expect(wrongAuth.status).toBe(401)

  const jobId = await enqueueJob({ kind: 'sync-library', folderId: 'cronFolder', uid: 'u1' })
  const authorized = await GET(
    new Request('http://localhost/api/cron/jobs', {
      headers: { authorization: 'Bearer cron-secret-value' },
    }),
  )
  expect(authorized.status).toBe(200)
  const body = (await authorized.json()) as { ok: boolean; processed: number; succeeded: number; failed: number }
  expect(body).toMatchObject({ ok: true, processed: 1, succeeded: 1, failed: 0 })
  expect(syncLibraryFolder).toHaveBeenCalledWith('cronFolder', expect.anything())

  const done = await readJob(jobId)
  expect(done?.status).toBe('done')
})

test('claimSpecificJob dead-letters a job that already used every attempt', async () => {
  const now = Date.now()
  const { db, store } = createInMemoryFirestore({
    'jobs/sync-library_stuck': {
      kind: 'sync-library',
      folderId: 'stuck',
      uid: 'u1',
      collectionId: '',
      fileIds: [],
      status: 'running',
      attempts: 3,
      runAt: now - 1000,
      leaseUntil: now - 1000,
      leaseToken: 'old',
      rerunRequested: false,
      warmCursor: 0,
      error: '',
      filePath: '',
    },
  })
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)

  const claimed = await claimSpecificJob('sync-library_stuck')
  expect(claimed).toBeNull()
  expect(store.get('jobs/sync-library_stuck')?.status).toBe('error')
  expect(store.get('jobs/sync-library_stuck')?.leaseToken).toBe('')

  const again = await claimSpecificJob('sync-library_stuck')
  expect(again).toBeNull()
})

test('enqueueJob updates a queued job in place and leaves an expired running job for claim', async () => {
  const { db, store } = createInMemoryFirestore()
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)

  const queuedId = await enqueueJob({ kind: 'warm-thumbnails', folderId: 'warmFolder', uid: 'u1', warmCursor: 4 })
  store.set(`jobs/${queuedId}`, { ...store.get(`jobs/${queuedId}`), attempts: 2, error: 'keep' })
  await enqueueJob({ kind: 'warm-thumbnails', folderId: 'warmFolder', uid: 'u1', warmCursor: 18 })
  const queued = await readJob(queuedId)
  expect(queued?.status).toBe('queued')
  expect(queued?.warmCursor).toBe(18)
  expect(queued?.attempts).toBe(2)
  expect(store.get(`jobs/${queuedId}`)?.error).toBe('keep')

  const runningId = await enqueueJob({ kind: 'sync-library', folderId: 'runFolder', uid: 'u1' })
  const claimed = await claimSpecificJob(runningId)
  expect(claimed).not.toBeNull()
  store.set(`jobs/${runningId}`, { ...store.get(`jobs/${runningId}`), leaseUntil: Date.now() - 50 })
  await enqueueJob({ kind: 'sync-library', folderId: 'runFolder', uid: 'admin', warmCursor: 9 })
  const running = await readJob(runningId)
  expect(running?.status).toBe('running')
  expect(running?.leaseToken).toBe(claimed?.leaseToken)
  expect(running?.warmCursor).toBe(0)
})
