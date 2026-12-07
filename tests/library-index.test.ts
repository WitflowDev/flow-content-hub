import { beforeEach, expect, test, vi } from 'vitest'
import type { LibrarySnapshot } from '@/lib/drive/library'
import { adminDb } from '@/lib/firebase/admin'
import {
  clearLibraryIndexCache,
  GENERATION_RETENTION_MS,
  readLibraryIndex,
  writeLibraryIndex,
} from '@/lib/library-index/store'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/firebase/admin', () => ({
  adminDb: vi.fn(),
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
      collection: (sub: string) => makeCollection(`${path}/${sub}`),
    }
  }

  function makeCollection(prefix: string) {
    return {
      doc: (id: string) => makeRef(`${prefix}/${id}`),
      select: () => ({
        get: async () => {
          const docs = [...store.entries()]
            .filter(([key]) => key.startsWith(`${prefix}/`) && !key.slice(prefix.length + 1).includes('/'))
            .map(([key, val]) => makeSnap(key.split('/').pop() ?? '', val, key))
          return { docs }
        },
      }),
    }
  }

  const db = {
    collection: (name: string) => makeCollection(name),
    batch: () => {
      const ops: Array<() => void> = []
      return {
        set: (ref: { path: string }, data: DocData) => {
          ops.push(() => store.set(ref.path, { ...data }))
        },
        delete: (ref: { path: string }) => {
          ops.push(() => store.delete(ref.path))
        },
        commit: async () => {
          for (const op of ops) op()
        },
      }
    },
    runTransaction: async <T>(
      fn: (tx: {
        get: (ref: { path: string }) => Promise<ReturnType<typeof makeSnap>>
        set: (ref: { path: string }, data: DocData, opts?: { merge?: boolean }) => void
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

function makeSnapshot(label: string): LibrarySnapshot {
  return {
    items: [],
    collections: [
      {
        slug: `col-${label}`,
        title: `Collection ${label}`,
        count: 0,
        date: '1 Dec 2026',
        updatedAt: '2026-12-01T00:00:00Z',
        description: '',
        tags: [],
        maps: [],
        ids: [],
        cover: [],
        published: true,
      },
    ],
    fileIds: [`file-${label}`],
    thumbs: {},
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  clearLibraryIndexCache()
})

test('writeLibraryIndex increments version monotonically and retains previous and in-progress generations', async () => {
  const { db, store } = createInMemoryFirestore()
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)

  const t1 = 1_000_000
  const gen1 = await writeLibraryIndex('folder1', makeSnapshot('v1'), { now: t1 })
  expect(gen1.version).toBe(1)

  const t2 = t1 + 1000
  const gen2 = await writeLibraryIndex('folder1', makeSnapshot('v2'), { now: t2 })
  expect(gen2.version).toBe(2)

  // Simulate another concurrent worker staging chunks that have not flipped the pointer yet.
  const concurrentTime = t1 + GENERATION_RETENTION_MS + 300_000
  store.set('libraryIndex/folder1/parts/g_concurrent_0', {
    json: '{"partial":true}',
    generation: 'g_concurrent',
    createdAt: concurrentTime,
  })

  // Write generation 3 past the retention window of generation 1.
  const t3 = t1 + GENERATION_RETENTION_MS + 400_000
  const gen3 = await writeLibraryIndex('folder1', makeSnapshot('v3'), { now: t3 })
  expect(gen3.version).toBe(3)

  // Active generation 3, immediately previous generation 2, and recent concurrent worker chunks are preserved.
  expect(store.has(`libraryIndex/folder1/parts/${gen3.generation}_0`)).toBe(true)
  expect(store.has(`libraryIndex/folder1/parts/${gen2.generation}_0`)).toBe(true)
  expect(store.has('libraryIndex/folder1/parts/g_concurrent_0')).toBe(true)

  // Expired generation 1 is cleaned up.
  expect(store.has(`libraryIndex/folder1/parts/${gen1.generation}_0`)).toBe(false)

  clearLibraryIndexCache()
  const loaded = await readLibraryIndex('folder1')
  expect(loaded?.snapshot.fileIds).toEqual(['file-v3'])
})

test('readLibraryIndex keeps a written index in memory for 120s and a later write replaces it', async () => {
  const { db } = createInMemoryFirestore()
  vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)
  const start = 1_700_000_000_000
  const now = vi.spyOn(Date, 'now').mockReturnValue(start)
  try {
    await writeLibraryIndex('folder-mem', makeSnapshot('warm'), { now: start })
    vi.mocked(adminDb).mockImplementation(() => {
      throw new Error('firestore should stay unused while the memory entry is fresh')
    })
    const warm = await readLibraryIndex('folder-mem')
    expect(warm?.snapshot.fileIds).toEqual(['file-warm'])

    now.mockReturnValue(start + 119_000)
    const stillWarm = await readLibraryIndex('folder-mem')
    expect(stillWarm?.snapshot.fileIds).toEqual(['file-warm'])

    vi.mocked(adminDb).mockReturnValue(db as unknown as ReturnType<typeof adminDb>)
    const replacedAt = start + 119_000
    await writeLibraryIndex('folder-mem', makeSnapshot('replaced'), { now: replacedAt })
    vi.mocked(adminDb).mockImplementation(() => {
      throw new Error('firestore should stay unused after an in-instance write')
    })
    const replaced = await readLibraryIndex('folder-mem')
    expect(replaced?.snapshot.fileIds).toEqual(['file-replaced'])

    now.mockReturnValue(replacedAt + 121_000)
    await expect(readLibraryIndex('folder-mem')).rejects.toThrow('firestore should stay unused')
  } finally {
    now.mockRestore()
  }
})
