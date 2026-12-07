import { beforeEach, describe, expect, test, vi } from 'vitest'
import { POST as completeUploadPost } from '@/app/api/admin/uploads/complete/route'
import { POST as uploadsPost } from '@/app/api/admin/uploads/route'
import { finishUploadBatch, savePhotoFrames } from '@/lib/admin/content'
import {
  finalizeUploadBatch,
  runSeveralFormatUpload,
  runSingleFormatUpload,
} from '@/lib/admin/upload-orchestrator'
import { openBatchTicket, openUploadTicket, sealBatchTicket, sealUploadTicket } from '@/lib/admin/upload-ticket'
import { completeAdminUpload, openAdminUpload, prepareAdminUpload } from '@/lib/admin/uploads'
import { requireAdmin } from '@/lib/auth/admin'
import {
  fileBelongsToFolder,
  listClientFolder,
  listContainedMedia,
  readDirectChildFolder,
  readFolderName,
  readUploadedMedia,
} from '@/lib/drive/client'
import { beginOwnedUpload, createOwnedFolder } from '@/lib/drive/owner'
import { appendCollectionMaps } from '@/lib/drive/publish'
import { attachAssetVariant, attachCustomVariant, saveAssetCopy, saveAssetFrames } from '@/lib/drive/tags'
import { adminDb } from '@/lib/firebase/admin'
import { readUserProfile } from '@/lib/firebase/profile'
import { drainJob } from '@/lib/jobs/loop'
import { enqueueJob } from '@/lib/jobs/queue'
import { syncAccountNotices } from '@/lib/notifications/sync'

vi.mock('server-only', () => ({}))
vi.mock('next/server', () => ({
  after: vi.fn((fn: () => void) => fn()),
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) =>
      new Response(JSON.stringify(body), {
        status: init?.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  },
}))
vi.mock('@/lib/auth/admin', () => ({
  requireAdmin: vi.fn(),
}))
vi.mock('@/lib/firebase/profile', () => ({
  readUserProfile: vi.fn(),
}))
vi.mock('@/lib/drive/cache', () => ({
  invalidateThumbnail: vi.fn(),
  onThumbnailInvalidated: vi.fn(),
}))
vi.mock('@/lib/drive/client', () => ({
  isDriveFileId: (value: string) => /^[A-Za-z0-9_-]{10,128}$/.test(value),
  fileBelongsToFolder: vi.fn(),
  listClientFolder: vi.fn(),
  listContainedMedia: vi.fn(),
  readDirectChildFolder: vi.fn(),
  readFolderName: vi.fn(),
  readUploadedMedia: vi.fn(),
}))
vi.mock('@/lib/drive/owner', () => ({
  beginOwnedUpload: vi.fn(),
  companyFolderName: (value: string) => value.trim().slice(0, 120),
  createOwnedFolder: vi.fn(),
}))
vi.mock('@/lib/drive/tags', () => ({
  attachAssetVariant: vi.fn(),
  attachCustomVariant: vi.fn(),
  deleteAssetCopy: vi.fn(),
  readAssetCopy: vi.fn(),
  saveAssetCopy: vi.fn(),
  saveAssetFrames: vi.fn(),
}))
vi.mock('@/lib/firebase/admin', () => ({
  adminDb: vi.fn(),
}))
vi.mock('@/lib/notifications/sync', () => ({
  syncAccountNotices: vi.fn(),
}))
vi.mock('@/lib/jobs/queue', () => ({
  enqueueJob: vi.fn(),
}))
vi.mock('@/lib/jobs/loop', () => ({
  drainJob: vi.fn(),
}))

const ADMIN_UID = 'adminUser1234567890'
const ACCOUNT_ID = 'clientAcc1234567890'
const CLIENT_FOLDER_ID = 'clientFolder1234567890'
const COLLECTION_FOLDER_ID = 'collectionFolder123456'
const FILE_ID_1 = 'driveFileId_1111111111'
const FILE_ID_2 = 'driveFileId_2222222222'
const FILE_ID_3 = 'driveFileId_3333333333'

function makeInMemoryDb() {
  const store = new Map<string, Record<string, unknown>>()
  const makeDocRef = (path: string) => ({
    get: async () => {
      const data = store.get(path)
      return {
        exists: Boolean(data),
        id: path.split('/').pop() ?? '',
        get: (field: string) => data?.[field],
      }
    },
    set: async (payload: Record<string, unknown>, options?: { merge?: boolean }) => {
      if (options?.merge) {
        store.set(path, { ...(store.get(path) ?? {}), ...payload })
      } else {
        store.set(path, { ...payload })
      }
    },
    delete: async () => {
      store.delete(path)
    },
  })

  return {
    store,
    db: {
      collection: (name: string) => ({
        doc: (id: string) => makeDocRef(`${name}/${id}`),
      }),
      getAll: async (...refs: Array<ReturnType<typeof makeDocRef>>) => Promise.all(refs.map((ref) => ref.get())),
      runTransaction: async <T>(fn: (tx: { get: (ref: ReturnType<typeof makeDocRef>) => ReturnType<ReturnType<typeof makeDocRef>['get']>; set: (ref: ReturnType<typeof makeDocRef>, data: Record<string, unknown>, options?: { merge?: boolean }) => void }) => Promise<T>) => {
        const tx = {
          get: (ref: ReturnType<typeof makeDocRef>) => ref.get(),
          set: (ref: ReturnType<typeof makeDocRef>, data: Record<string, unknown>, options?: { merge?: boolean }) => {
            void ref.set(data, options)
          },
        }
        return fn(tx)
      },
    },
  }
}

function makeFile(name: string, type = 'image/jpeg', size = 1024): File {
  const file = new File(['x'.repeat(size)], name, { type })
  return file
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-upload-ticket-secret-123456'

  const mem = makeInMemoryDb()
  vi.mocked(adminDb).mockReturnValue(mem.db as never)
  vi.mocked(requireAdmin).mockResolvedValue({ uid: ADMIN_UID, email: 'admin@example.com' } as never)
  vi.mocked(readUserProfile).mockResolvedValue({
    email: 'client@example.com',
    name: 'Client',
    companyName: 'Acme',
    role: 'client',
    driveFolderId: CLIENT_FOLDER_ID,
  } as never)
  vi.mocked(readFolderName).mockResolvedValue('Acme')
  vi.mocked(readDirectChildFolder).mockResolvedValue({ id: COLLECTION_FOLDER_ID, name: 'Summer' })
  vi.mocked(listContainedMedia).mockResolvedValue([])
  vi.mocked(listClientFolder).mockResolvedValue({ collections: [], files: [] } as never)
  vi.mocked(createOwnedFolder).mockResolvedValue({ id: COLLECTION_FOLDER_ID, name: 'Summer' })
  vi.mocked(fileBelongsToFolder).mockResolvedValue(true)
  vi.mocked(beginOwnedUpload).mockResolvedValue('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1')
  vi.mocked(syncAccountNotices).mockResolvedValue(undefined)
  vi.mocked(enqueueJob).mockResolvedValue('sync-library_job')
  vi.mocked(drainJob).mockResolvedValue(undefined as never)
  vi.mocked(saveAssetCopy).mockResolvedValue(undefined)
  vi.mocked(saveAssetFrames).mockResolvedValue(undefined)
  vi.mocked(attachAssetVariant).mockResolvedValue(undefined)
  vi.mocked(attachCustomVariant).mockResolvedValue(undefined)
})

describe('upload orchestrator', () => {
  test('never returns ok: true when finalization fails and allows retry without re-uploading', async () => {
    const onUploaded = vi.fn()
    const putToDrive = vi.fn().mockResolvedValue(FILE_ID_1)
    const finishMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, message: 'Index busy' })
      .mockResolvedValueOnce({ ok: true })
    const coverMock = vi.fn().mockResolvedValue({ ok: true })

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const payload = init?.body ? JSON.parse(String(init.body)) : {}
      if (url === '/api/admin/uploads' && payload.prepare) {
        return jsonResponse({ batchToken: 'batch-token', destinationId: COLLECTION_FOLDER_ID })
      }
      if (url === '/api/admin/uploads') {
        return jsonResponse({
          ticket: 'ticket.sig',
          uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
          mimeType: 'image/jpeg',
        })
      }
      if (url === '/api/admin/uploads/complete') {
        return jsonResponse({ ok: true, fileId: payload.fileId })
      }
      return jsonResponse({ error: 'Not found' }, 404)
    })

    const result = await runSingleFormatUpload(
      {
        accountId: ACCOUNT_ID,
        destination: 'new',
        collectionName: 'Summer',
        collectionDescription: '',
        tags: 'campaigns',
        suggestedUse: '',
        useMode: 'shared',
        fileUses: [],
        standardNames: false,
        picked: [makeFile('hero.jpg')],
        maps: [],
        coverIndex: 0,
      },
      {
        fetchImpl: fetchMock as typeof fetch,
        putToDrive,
        setCollectionCover: coverMock,
        saveCollectionMaps: vi.fn(),
        finishUploadBatch: finishMock,
      },
    )

    if (result.ok) onUploaded()

    expect(onUploaded).not.toHaveBeenCalled()
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe('finalization_failed')
      expect(result.uploadedIds).toEqual([FILE_ID_1])
      expect(result.finalizationOk).toBe(false)
      expect(result.finalizationError).toBe('Index busy')
      expect(result.pendingFinalization).not.toBeNull()

      const retried = await finalizeUploadBatch(result.pendingFinalization!, {
        fetchImpl: fetchMock as typeof fetch,
        setCollectionCover: coverMock,
        saveCollectionMaps: vi.fn(),
        finishUploadBatch: finishMock,
      })
      expect(retried.ok).toBe(true)
      expect(putToDrive).toHaveBeenCalledTimes(1)
      expect(coverMock).toHaveBeenCalledTimes(1)
    }
  })

  test('tracks partial uploadedIds via Promise.allSettled and surfaces partial finalization errors', async () => {
    const putToDrive = vi.fn(async (file: File) => {
      if (file.name === 'a.jpg') return FILE_ID_1
      if (file.name === 'b.jpg') throw new Error('Network dropped')
      return FILE_ID_3
    })
    const finishMock = vi.fn().mockResolvedValue({ ok: false, message: 'Firestore unavailable' })
    const saveMapsMock = vi.fn()

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const payload = init?.body ? JSON.parse(String(init.body)) : {}
      if (url === '/api/admin/uploads' && payload.prepare) {
        return jsonResponse({ batchToken: 'batch-token', destinationId: COLLECTION_FOLDER_ID })
      }
      if (url === '/api/admin/uploads') {
        return jsonResponse({
          ticket: `ticket-${payload.fileName}.sig`,
          uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
          mimeType: 'image/jpeg',
        })
      }
      if (url === '/api/admin/uploads/complete') {
        return jsonResponse({ ok: true, fileId: payload.fileId })
      }
      return jsonResponse({ error: 'Not found' }, 404)
    })

    const result = await runSingleFormatUpload(
      {
        accountId: ACCOUNT_ID,
        destination: COLLECTION_FOLDER_ID,
        collectionName: '',
        collectionDescription: '',
        tags: '',
        suggestedUse: '',
        useMode: 'shared',
        fileUses: [],
        standardNames: false,
        picked: [makeFile('a.jpg'), makeFile('b.jpg'), makeFile('c.jpg')],
        maps: [{ id: 'map-1', order: [0, 1], description: 'Carousel' }],
        coverIndex: 0,
      },
      {
        fetchImpl: fetchMock as typeof fetch,
        putToDrive,
        setCollectionCover: vi.fn(),
        saveCollectionMaps: saveMapsMock,
        finishUploadBatch: finishMock,
      },
    )

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.status).toBe('partial')
      expect(result.uploadedIds).toContain(FILE_ID_1)
      expect(result.failedItems.some((item) => item.name === 'b.jpg')).toBe(true)
      expect(result.finalizationOk).toBe(false)
      expect(result.finalizationError).toBe('Firestore unavailable')
      expect(result.pendingFinalization?.completeBatch).toBe(false)
      expect(saveMapsMock).not.toHaveBeenCalled()
      expect(result.uploadedIds).toEqual(expect.arrayContaining([FILE_ID_1, FILE_ID_3]))
      expect(putToDrive).toHaveBeenCalledTimes(3)
    }
  })

  test('keeps uploading the other files when one file fails', async () => {
    const controller = new AbortController()
    const putToDrive = vi.fn(async (file: File) => {
      if (file.name === 'b.jpg') throw new Error('Network dropped')
      return file.name === 'a.jpg' ? FILE_ID_1 : FILE_ID_3
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const payload = init?.body ? JSON.parse(String(init.body)) : {}
      if (init?.signal?.aborted) throw new DOMException('The upload was cancelled.', 'AbortError')
      if (url === '/api/admin/uploads' && payload.prepare) {
        return jsonResponse({ batchToken: 'batch-token', destinationId: COLLECTION_FOLDER_ID })
      }
      if (url === '/api/admin/uploads') {
        return jsonResponse({
          ticket: `ticket-${payload.fileName}.sig`,
          uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
          mimeType: 'image/jpeg',
        })
      }
      if (url === '/api/admin/uploads/complete') return jsonResponse({ ok: true, fileId: payload.fileId })
      return jsonResponse({ error: 'Not found' }, 404)
    })

    const result = await runSingleFormatUpload(
      {
        accountId: ACCOUNT_ID,
        destination: COLLECTION_FOLDER_ID,
        collectionName: '',
        collectionDescription: '',
        tags: '',
        suggestedUse: '',
        useMode: 'shared',
        fileUses: [],
        standardNames: false,
        picked: [makeFile('a.jpg'), makeFile('b.jpg'), makeFile('c.jpg')],
        maps: [],
        coverIndex: 0,
        signal: controller.signal,
      },
      {
        fetchImpl: fetchMock as typeof fetch,
        putToDrive,
        setCollectionCover: vi.fn(),
        saveCollectionMaps: vi.fn(),
        finishUploadBatch: vi.fn().mockResolvedValue({ ok: true }),
      },
    )

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.uploadedIds).toEqual(expect.arrayContaining([FILE_ID_1, FILE_ID_3]))
      expect(result.failedItems).toEqual([{ name: 'b.jpg', reason: 'Network dropped' }])
    }
    expect(controller.signal.aborted).toBe(false)
  })

  test('an explicit abort cancels the batch before files are uploaded', async () => {
    const controller = new AbortController()
    controller.abort()
    const putToDrive = vi.fn()
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException('The upload was cancelled.', 'AbortError')
      return jsonResponse({ error: 'should not run' }, 500)
    })

    const result = await runSingleFormatUpload(
      {
        accountId: ACCOUNT_ID,
        destination: COLLECTION_FOLDER_ID,
        collectionName: '',
        collectionDescription: '',
        tags: '',
        suggestedUse: '',
        useMode: 'shared',
        fileUses: [],
        standardNames: false,
        picked: [makeFile('a.jpg'), makeFile('b.jpg')],
        maps: [],
        coverIndex: 0,
        signal: controller.signal,
      },
      {
        fetchImpl: fetchMock as typeof fetch,
        putToDrive,
        setCollectionCover: vi.fn(),
        saveCollectionMaps: vi.fn(),
        finishUploadBatch: vi.fn(),
      },
    )

    expect(putToDrive).not.toHaveBeenCalled()
    expect(result.ok).toBe(false)
  })

  test('records a failed ready-mode variant for completion retry', async () => {
    const putToDrive = vi.fn().mockResolvedValueOnce(FILE_ID_1).mockResolvedValueOnce(FILE_ID_2)
    const finishMock = vi.fn().mockResolvedValue({ ok: true })
    let variantCompletes = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const payload = init?.body ? JSON.parse(String(init.body)) : {}
      if (url === '/api/admin/uploads' && payload.prepare) {
        return jsonResponse({ batchToken: 'batch-token', destinationId: COLLECTION_FOLDER_ID })
      }
      if (url === '/api/admin/uploads') {
        return jsonResponse({
          ticket: String(payload.fileName).includes('__flowsize__') ? 'variant.sig' : 'main.sig',
          uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
          mimeType: 'image/jpeg',
        })
      }
      if (url === '/api/admin/uploads/complete') {
        if (payload.fileId === FILE_ID_2) {
          variantCompletes += 1
          if (variantCompletes <= 2) return jsonResponse({ error: 'Temporary error' }, 400)
        }
        return jsonResponse({ ok: true, fileId: payload.fileId })
      }
      return jsonResponse({ error: 'Not found' }, 404)
    })

    const result = await runSeveralFormatUpload(
      {
        accountId: ACCOUNT_ID,
        destination: COLLECTION_FOLDER_ID,
        collectionName: '',
        collectionDescription: '',
        tags: '',
        suggestedUse: '',
        standardNames: false,
        severalMode: 'ready',
        prepared: [
          {
            photo: {
              key: 'p1',
              file: makeFile('main.jpg'),
              url: 'blob:1',
              readyFiles: { story: makeFile('story.jpg') },
              makeFormats: [],
              cropFrames: {},
              customs: [],
            },
            customs: [],
          },
        ],
        coverIndex: 0,
      },
      {
        fetchImpl: fetchMock as typeof fetch,
        putToDrive,
        setCollectionCover: vi.fn(),
        saveCollectionMaps: vi.fn(),
        finishUploadBatch: finishMock,
      },
    )

    expect(putToDrive).toHaveBeenCalledTimes(2)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.uploadedIds).toEqual(expect.arrayContaining([FILE_ID_1, FILE_ID_2]))
      expect(result.pendingFinalization?.pendingCompletions).toEqual([
        { fileId: FILE_ID_2, ticket: 'variant.sig', name: 'main__flowsize__story.jpg' },
      ])
      const retried = await finalizeUploadBatch(result.pendingFinalization!, {
        fetchImpl: fetchMock as typeof fetch,
        setCollectionCover: vi.fn(),
        saveCollectionMaps: vi.fn(),
        finishUploadBatch: finishMock,
      })
      expect(retried.ok).toBe(true)
      expect(retried.pending.pendingCompletions).toEqual([])
      expect(putToDrive).toHaveBeenCalledTimes(2)
    }
  })

  test('retains uploaded fileId when /complete fails and retries completion in finalizeUploadBatch', async () => {
    const putToDrive = vi.fn().mockResolvedValue(FILE_ID_1)
    const finishMock = vi.fn().mockResolvedValue({ ok: true })
    let completeAttempts = 0

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const payload = init?.body ? JSON.parse(String(init.body)) : {}
      if (url === '/api/admin/uploads' && payload.prepare) {
        return jsonResponse({ batchToken: 'batch-token', destinationId: COLLECTION_FOLDER_ID })
      }
      if (url === '/api/admin/uploads') {
        return jsonResponse({
          ticket: 'ticket-1.sig',
          uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
          mimeType: 'image/jpeg',
        })
      }
      if (url === '/api/admin/uploads/complete') {
        completeAttempts += 1
        if (completeAttempts <= 2) {
          return jsonResponse({ error: 'Temporary Drive read error' }, 400)
        }
        return jsonResponse({ ok: true, fileId: payload.fileId })
      }
      return jsonResponse({ error: 'Not found' }, 404)
    })

    const result = await runSeveralFormatUpload(
      {
        accountId: ACCOUNT_ID,
        destination: COLLECTION_FOLDER_ID,
        collectionName: '',
        collectionDescription: '',
        tags: '',
        suggestedUse: '',
        standardNames: false,
        severalMode: 'ready',
        prepared: [
          {
            photo: {
              key: 'p1',
              file: makeFile('main.jpg'),
              url: 'blob:1',
              readyFiles: {},
              makeFormats: [],
              cropFrames: {},
              customs: [],
            },
            customs: [],
          },
        ],
        coverIndex: 0,
      },
      {
        fetchImpl: fetchMock as typeof fetch,
        putToDrive,
        setCollectionCover: vi.fn(),
        saveCollectionMaps: vi.fn(),
        finishUploadBatch: finishMock,
      },
    )

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.uploadedIds).toEqual([FILE_ID_1])
      expect(result.pendingFinalization?.pendingCompletions).toHaveLength(1)

      const retried = await finalizeUploadBatch(result.pendingFinalization!, {
        fetchImpl: fetchMock as typeof fetch,
        setCollectionCover: vi.fn(),
        saveCollectionMaps: vi.fn(),
        finishUploadBatch: finishMock,
      })
      expect(retried.ok).toBe(true)
      expect(retried.pending.pendingCompletions).toHaveLength(0)
    }
  })
})

describe('single-pass Drive prepare with standard names', () => {
  test('lists client folder only once for a brand-new collection', async () => {
    vi.mocked(listClientFolder).mockResolvedValue({ collections: [], files: [] } as never)

    const prepared = await prepareAdminUpload(ADMIN_UID, {
      accountId: ACCOUNT_ID,
      destinationId: '',
      collectionName: 'Autumn Launch',
      collectionDescription: 'Desc',
      includeStandardStarts: true,
    })

    expect(listClientFolder).toHaveBeenCalledTimes(1)
    expect(createOwnedFolder).toHaveBeenCalledTimes(1)
    expect(prepared.destinationId).toBe(COLLECTION_FOLDER_ID)
    expect(prepared.standardStarts).toEqual({ photo: 1, video: 1 })
  })

  test('lists client folder only once for an existing named collection and computes next numbers', async () => {
    vi.mocked(listClientFolder).mockResolvedValue({
      collections: [{ id: COLLECTION_FOLDER_ID, name: 'Autumn Launch' }],
      files: [
        { id: FILE_ID_1, name: 'Photo #2.jpg', collectionId: COLLECTION_FOLDER_ID },
        { id: FILE_ID_2, name: 'Video #4.mp4', collectionId: COLLECTION_FOLDER_ID },
      ],
    } as never)

    const prepared = await prepareAdminUpload(ADMIN_UID, {
      accountId: ACCOUNT_ID,
      destinationId: '',
      collectionName: 'Autumn Launch',
      collectionDescription: '',
      includeStandardStarts: true,
    })

    expect(listClientFolder).toHaveBeenCalledTimes(1)
    expect(createOwnedFolder).not.toHaveBeenCalled()
    expect(prepared.destinationId).toBe(COLLECTION_FOLDER_ID)
    expect(prepared.standardStarts).toEqual({ photo: 3, video: 5 })
  })
})

describe('runtime payload validation on upload routes', () => {
  test('rejects non-admin requests with 403', async () => {
    vi.mocked(requireAdmin).mockResolvedValueOnce(null)
    const res = await uploadsPost(
      new Request('http://localhost/api/admin/uploads', {
        method: 'POST',
        body: JSON.stringify({ prepare: true, accountId: ACCOUNT_ID }),
      }),
    )
    expect(res.status).toBe(403)
  })

  test('rejects malformed payloads on /api/admin/uploads', async () => {
    const badPayloads = [
      'not-json',
      [],
      { prepare: true, accountId: 123, destinationId: '', collectionName: '', collectionDescription: '' },
      { prepare: true, accountId: ACCOUNT_ID, destinationId: 'bad', collectionName: '', collectionDescription: '' },
      {
        accountId: ACCOUNT_ID,
        destinationId: '',
        collectionName: '',
        collectionDescription: '',
        fileName: 'a.jpg',
        mimeType: 'image/jpeg',
        size: -10,
        tags: '',
        suggestedUse: '',
      },
      {
        accountId: ACCOUNT_ID,
        destinationId: '',
        collectionName: '',
        collectionDescription: '',
        fileName: 'a.jpg',
        mimeType: 'image/jpeg',
        size: 100,
        tags: '',
        suggestedUse: '',
        formats: 'instagram-post',
      },
      {
        accountId: ACCOUNT_ID,
        destinationId: '',
        collectionName: '',
        collectionDescription: '',
        fileName: 'a.jpg',
        mimeType: 'image/jpeg',
        size: 100,
        tags: '',
        suggestedUse: '',
        variantParentId: FILE_ID_1,
        variantFormat: 'unknown-format',
      },
    ]

    for (const payload of badPayloads) {
      const res = await uploadsPost(
        new Request('http://localhost/api/admin/uploads', {
          method: 'POST',
          body: typeof payload === 'string' ? payload : JSON.stringify(payload),
        }),
      )
      expect(res.status).toBe(400)
    }
  })

  test('rejects malformed payloads on /api/admin/uploads/complete and accepts valid completion', async () => {
    const badComplete = [
      'not-json',
      [],
      { ticket: '', fileId: FILE_ID_1 },
      { ticket: 'no-dot-token', fileId: FILE_ID_1 },
      { ticket: 'valid.sig', fileId: 'short' },
    ]

    for (const payload of badComplete) {
      const res = await completeUploadPost(
        new Request('http://localhost/api/admin/uploads/complete', {
          method: 'POST',
          body: typeof payload === 'string' ? payload : JSON.stringify(payload),
        }),
      )
      expect(res.status).toBe(400)
    }

    vi.mocked(readUploadedMedia).mockResolvedValueOnce({
      id: FILE_ID_1,
      name: 'hero.jpg',
      parentId: COLLECTION_FOLDER_ID,
      mimeType: 'image/jpeg',
      bytes: 1024,
    } as never)

    const ticket = sealUploadTicket({
      uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
      mimeType: 'image/jpeg',
      size: 1024,
      adminUid: ADMIN_UID,
      accountId: ACCOUNT_ID,
      destinationId: COLLECTION_FOLDER_ID,
      tags: ['campaigns'],
      suggestedUse: '',
      formats: [],
      fileName: 'hero.jpg',
      variantParentId: '',
      variantFormat: null,
      variantCustomId: '',
      variantCustomLabel: '',
      variantCustomWidth: 0,
      variantCustomHeight: 0,
    })

    const okRes = await completeUploadPost(
      new Request('http://localhost/api/admin/uploads/complete', {
        method: 'POST',
        body: JSON.stringify({ ticket, fileId: FILE_ID_1 }),
      }),
    )
    expect(okRes.status).toBe(200)
    await expect(okRes.json()).resolves.toEqual({ ok: true, fileId: FILE_ID_1 })
    expect(saveAssetFrames).not.toHaveBeenCalled()
  })

  test('saves formats, crops, and customs inline in /api/admin/uploads/complete when provided', async () => {
    vi.mocked(readUploadedMedia).mockResolvedValueOnce({
      id: FILE_ID_1,
      name: 'hero.jpg',
      parentId: COLLECTION_FOLDER_ID,
      mimeType: 'image/jpeg',
      bytes: 1024,
    } as never)

    const ticket = sealUploadTicket({
      uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
      mimeType: 'image/jpeg',
      size: 1024,
      adminUid: ADMIN_UID,
      accountId: ACCOUNT_ID,
      destinationId: COLLECTION_FOLDER_ID,
      tags: ['campaigns'],
      suggestedUse: 'Feed',
      formats: [],
      fileName: 'hero.jpg',
      variantParentId: '',
      variantFormat: null,
      variantCustomId: '',
      variantCustomLabel: '',
      variantCustomWidth: 0,
      variantCustomHeight: 0,
    })

    const res = await completeUploadPost(
      new Request('http://localhost/api/admin/uploads/complete', {
        method: 'POST',
        body: JSON.stringify({
          ticket,
          fileId: FILE_ID_1,
          formats: ['instagram-post', 'story'],
          crops: {
            'instagram-post': { x: -0.2, y: 1.4, zoom: 5 },
            story: { x: 0.4, y: 0.6, zoom: 1.5 },
          },
          customs: [
            {
              id: 'custom-square-1',
              label: '  Square  ',
              width: 1080,
              height: 1080,
              frame: { x: 0.5, y: 0.5, zoom: 0.5 },
            },
          ],
        }),
      }),
    )

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ ok: true, fileId: FILE_ID_1 })
    expect(saveAssetCopy).toHaveBeenCalledWith(FILE_ID_1, ACCOUNT_ID, ['campaigns'], 'Feed', [])
    expect(saveAssetFrames).toHaveBeenCalledWith(
      FILE_ID_1,
      ACCOUNT_ID,
      ['instagram-post', 'story'],
      {
        'instagram-post': { x: 0, y: 1, zoom: 3 },
        story: { x: 0.4, y: 0.6, zoom: 1.5 },
      },
      [
        {
          id: 'custom-square-1',
          label: 'Square',
          width: 1080,
          height: 1080,
          frame: { x: 0.5, y: 0.5, zoom: 1 },
        },
      ],
    )
  })

  test('rejects malformed formats, crops, or customs on /api/admin/uploads/complete', async () => {
    const ticket = sealUploadTicket({
      uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
      mimeType: 'image/jpeg',
      size: 1024,
      adminUid: ADMIN_UID,
      accountId: ACCOUNT_ID,
      destinationId: COLLECTION_FOLDER_ID,
      tags: [],
      suggestedUse: '',
      formats: [],
      fileName: 'hero.jpg',
      variantParentId: '',
      variantFormat: null,
      variantCustomId: '',
      variantCustomLabel: '',
      variantCustomWidth: 0,
      variantCustomHeight: 0,
    })

    const badBodies = [
      { ticket, fileId: FILE_ID_1, formats: 'instagram-post' },
      { ticket, fileId: FILE_ID_1, formats: ['instagram-post'], crops: {} },
      { ticket, fileId: FILE_ID_1, formats: ['instagram-post'], crops: { 'instagram-post': { x: Number.NaN, y: 0.5, zoom: 1 } } },
      { ticket, fileId: FILE_ID_1, formats: [], crops: [], customs: [] },
      {
        ticket,
        fileId: FILE_ID_1,
        formats: [],
        crops: {},
        customs: Array.from({ length: 9 }, (_, index) => ({
          id: `custom-size-${index + 1}`,
          label: `Size ${index + 1}`,
          width: 500,
          height: 500,
          frame: { x: 0.5, y: 0.5, zoom: 1 },
        })),
      },
      {
        ticket,
        fileId: FILE_ID_1,
        formats: [],
        crops: {},
        customs: [{ id: 'bad-id', label: 'Square', width: 500, height: 500, frame: { x: 0.5, y: 0.5, zoom: 1 } }],
      },
      {
        ticket,
        fileId: FILE_ID_1,
        formats: [],
        crops: {},
        customs: [{ id: 'custom-square-1', label: 'Square', width: 10, height: 500, frame: { x: 0.5, y: 0.5, zoom: 1 } }],
      },
    ]

    for (const body of badBodies) {
      const res = await completeUploadPost(
        new Request('http://localhost/api/admin/uploads/complete', {
          method: 'POST',
          body: JSON.stringify(body),
        }),
      )
      expect(res.status).toBe(400)
    }
    expect(saveAssetFrames).not.toHaveBeenCalled()
  })

  test('rejects formats/crops/customs for video or variant uploads on /api/admin/uploads/complete', async () => {
    vi.mocked(readUploadedMedia).mockResolvedValueOnce({
      id: FILE_ID_1,
      name: 'clip.mp4',
      parentId: COLLECTION_FOLDER_ID,
      mimeType: 'video/mp4',
      bytes: 1024,
    } as never)

    const videoTicket = sealUploadTicket({
      uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
      mimeType: 'video/mp4',
      size: 1024,
      adminUid: ADMIN_UID,
      accountId: ACCOUNT_ID,
      destinationId: COLLECTION_FOLDER_ID,
      tags: [],
      suggestedUse: '',
      formats: [],
      fileName: 'clip.mp4',
      variantParentId: '',
      variantFormat: null,
      variantCustomId: '',
      variantCustomLabel: '',
      variantCustomWidth: 0,
      variantCustomHeight: 0,
    })

    const videoRes = await completeUploadPost(
      new Request('http://localhost/api/admin/uploads/complete', {
        method: 'POST',
        body: JSON.stringify({
          ticket: videoTicket,
          fileId: FILE_ID_1,
          formats: ['instagram-post'],
          crops: { 'instagram-post': { x: 0.5, y: 0.5, zoom: 1 } },
          customs: [],
        }),
      }),
    )
    expect(videoRes.status).toBe(400)

    vi.mocked(readUploadedMedia).mockResolvedValueOnce({
      id: FILE_ID_2,
      name: 'hero__flowsize__story.jpg',
      parentId: COLLECTION_FOLDER_ID,
      mimeType: 'image/jpeg',
      bytes: 1024,
    } as never)

    const variantTicket = sealUploadTicket({
      uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
      mimeType: 'image/jpeg',
      size: 1024,
      adminUid: ADMIN_UID,
      accountId: ACCOUNT_ID,
      destinationId: COLLECTION_FOLDER_ID,
      tags: [],
      suggestedUse: '',
      formats: [],
      fileName: 'hero__flowsize__story.jpg',
      variantParentId: FILE_ID_1,
      variantFormat: 'story',
      variantCustomId: '',
      variantCustomLabel: '',
      variantCustomWidth: 0,
      variantCustomHeight: 0,
    })

    const variantRes = await completeUploadPost(
      new Request('http://localhost/api/admin/uploads/complete', {
        method: 'POST',
        body: JSON.stringify({
          ticket: variantTicket,
          fileId: FILE_ID_2,
          formats: ['instagram-post'],
          crops: { 'instagram-post': { x: 0.5, y: 0.5, zoom: 1 } },
          customs: [],
        }),
      }),
    )
    expect(variantRes.status).toBe(400)
    expect(saveAssetFrames).not.toHaveBeenCalled()
    expect(saveAssetCopy).not.toHaveBeenCalled()
    expect(attachAssetVariant).not.toHaveBeenCalled()
  })

  test('rejects completion when Drive does not return a file size', async () => {
    vi.mocked(readUploadedMedia).mockResolvedValueOnce({
      id: FILE_ID_1,
      name: 'hero.jpg',
      parentId: COLLECTION_FOLDER_ID,
      mimeType: 'image/jpeg',
      bytes: 0,
    } as never)

    const ticket = sealUploadTicket({
      uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
      mimeType: 'image/jpeg',
      size: 1024,
      adminUid: ADMIN_UID,
      accountId: ACCOUNT_ID,
      destinationId: COLLECTION_FOLDER_ID,
      tags: [],
      suggestedUse: '',
      formats: [],
      fileName: 'hero.jpg',
      variantParentId: '',
      variantFormat: null,
      variantCustomId: '',
      variantCustomLabel: '',
      variantCustomWidth: 0,
      variantCustomHeight: 0,
    })

    await expect(completeAdminUpload(ADMIN_UID, ticket, FILE_ID_1)).rejects.toThrow('The file could not be saved to Drive.')
    expect(saveAssetCopy).not.toHaveBeenCalled()
  })

  test('runSeveralFormatUpload sends formats/crops/customs in /complete and preserves them on retry', async () => {
    const putToDrive = vi.fn().mockResolvedValue(FILE_ID_1)
    const finishMock = vi.fn().mockResolvedValue({ ok: true })
    const completePayloads: Array<Record<string, unknown>> = []
    let completeAttempts = 0

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const payload = init?.body ? JSON.parse(String(init.body)) : {}
      if (url === '/api/admin/uploads' && payload.prepare) {
        return jsonResponse({ batchToken: 'batch-token', destinationId: COLLECTION_FOLDER_ID })
      }
      if (url === '/api/admin/uploads') {
        return jsonResponse({
          ticket: 'ticket-make.sig',
          uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
          mimeType: 'image/jpeg',
        })
      }
      if (url === '/api/admin/uploads/complete') {
        completePayloads.push(payload)
        completeAttempts += 1
        if (completeAttempts <= 2) {
          return jsonResponse({ error: 'Temporary error' }, 400)
        }
        return jsonResponse({ ok: true, fileId: payload.fileId })
      }
      return jsonResponse({ error: 'Not found' }, 404)
    })

    const result = await runSeveralFormatUpload(
      {
        accountId: ACCOUNT_ID,
        destination: COLLECTION_FOLDER_ID,
        collectionName: '',
        collectionDescription: '',
        tags: '',
        suggestedUse: '',
        standardNames: false,
        severalMode: 'make',
        prepared: [
          {
            photo: {
              key: 'p1',
              file: makeFile('main.jpg'),
              url: 'blob:1',
              readyFiles: {},
              makeFormats: ['instagram-post'],
              cropFrames: { 'instagram-post': { x: 0.25, y: 0.75, zoom: 1.5 } },
              customs: [],
            },
            customs: [{ name: 'Square', width: 1080, height: 1080, frame: { x: 0.5, y: 0.5, zoom: 1.2 } }],
          },
        ],
        coverIndex: 0,
      },
      {
        fetchImpl: fetchMock as typeof fetch,
        putToDrive,
        setCollectionCover: vi.fn(),
        saveCollectionMaps: vi.fn(),
        finishUploadBatch: finishMock,
      },
    )

    expect(result.ok).toBe(false)
    expect(completePayloads).toHaveLength(2)
    expect(completePayloads[0]).toEqual({
      ticket: 'ticket-make.sig',
      fileId: FILE_ID_1,
      formats: ['instagram-post'],
      crops: { 'instagram-post': { x: 0.25, y: 0.75, zoom: 1.5 } },
      customs: [
        {
          id: 'custom-square-1',
          label: 'Square',
          width: 1080,
          height: 1080,
          frame: { x: 0.5, y: 0.5, zoom: 1.2 },
        },
      ],
    })

    if (!result.ok && result.pendingFinalization) {
      const retried = await finalizeUploadBatch(result.pendingFinalization, {
        fetchImpl: fetchMock as typeof fetch,
        setCollectionCover: vi.fn(),
        saveCollectionMaps: vi.fn(),
        finishUploadBatch: finishMock,
      })
      expect(retried.ok).toBe(true)
      expect(completePayloads).toHaveLength(3)
      expect(completePayloads[2]).toEqual(completePayloads[0])
    }
  })

  test('savePhotoFrames Server Action continues to work for post-upload manual edits', async () => {
    vi.mocked(readUploadedMedia).mockResolvedValueOnce({
      id: FILE_ID_1,
      name: 'hero.jpg',
      parentId: COLLECTION_FOLDER_ID,
      mimeType: 'image/jpeg',
      bytes: 1024,
    } as never)

    const result = await savePhotoFrames({
      accountId: ACCOUNT_ID,
      fileId: FILE_ID_1,
      formats: ['story'],
      crops: { story: { x: 0.3, y: 0.7, zoom: 1.4 } },
      customs: [],
    })

    expect(result).toEqual({ ok: true })
    expect(saveAssetFrames).toHaveBeenCalledWith(
      FILE_ID_1,
      ACCOUNT_ID,
      ['story'],
      { story: { x: 0.3, y: 0.7, zoom: 1.4 } },
      [],
    )
    expect(enqueueJob).toHaveBeenCalledWith({
      kind: 'sync-library',
      folderId: CLIENT_FOLDER_ID,
      uid: 'admin',
    })
  })
})

describe('idempotent finalization', () => {
  test('completeAdminUpload is safe to repeat with the same ticket and fileId', async () => {
    vi.mocked(readUploadedMedia).mockResolvedValue({
      id: FILE_ID_1,
      name: 'hero.jpg',
      parentId: COLLECTION_FOLDER_ID,
      mimeType: 'image/jpeg',
      bytes: 1024,
    } as never)

    const ticket = sealUploadTicket({
      uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
      mimeType: 'image/jpeg',
      size: 1024,
      adminUid: ADMIN_UID,
      accountId: ACCOUNT_ID,
      destinationId: COLLECTION_FOLDER_ID,
      tags: ['campaigns'],
      suggestedUse: 'Feed',
      formats: [],
      fileName: 'hero.jpg',
      variantParentId: '',
      variantFormat: null,
      variantCustomId: '',
      variantCustomLabel: '',
      variantCustomWidth: 0,
      variantCustomHeight: 0,
    })

    await expect(completeAdminUpload(ADMIN_UID, ticket, FILE_ID_1)).resolves.toBe(FILE_ID_1)
    await expect(completeAdminUpload(ADMIN_UID, ticket, FILE_ID_1)).resolves.toBe(FILE_ID_1)
    expect(saveAssetCopy).toHaveBeenCalledTimes(2)
  })

  test('appendCollectionMaps deduplicates identical maps on retry', async () => {
    const mem = makeInMemoryDb()
    vi.mocked(adminDb).mockReturnValue(mem.db as never)

    await appendCollectionMaps(COLLECTION_FOLDER_ID, [
      { fileIds: [FILE_ID_1, FILE_ID_2], description: 'First caption' },
    ])
    await appendCollectionMaps(COLLECTION_FOLDER_ID, [
      { fileIds: [FILE_ID_1, FILE_ID_2], description: 'Updated caption' },
    ])

    const saved = mem.store.get(`collections/${COLLECTION_FOLDER_ID}`)
    expect(saved?.maps).toEqual([{ fileIds: [FILE_ID_1, FILE_ID_2], description: 'Updated caption' }])
  })

  test('finishUploadBatch deduplicates fileIds and rejects malformed inputs safely', async () => {
    const bad = await finishUploadBatch({
      accountId: 123 as unknown as string,
      fileIds: null as unknown as string[],
    })
    expect(bad.ok).toBe(false)

    vi.mocked(listClientFolder).mockResolvedValue({
      collections: [],
      files: [
        { id: FILE_ID_1, name: 'one.jpg', collectionId: null },
        { id: FILE_ID_2, name: 'two.jpg', collectionId: COLLECTION_FOLDER_ID },
        { id: FILE_ID_3, name: 'draft.jpg', collectionId: 'draftFolder123456789' },
      ],
    } as never)
    const mem = makeInMemoryDb()
    mem.store.set(`collections/${COLLECTION_FOLDER_ID}`, { published: true })
    mem.store.set('collections/draftFolder123456789', { published: false })
    vi.mocked(adminDb).mockReturnValue(mem.db as never)

    const result = await finishUploadBatch({
      accountId: ACCOUNT_ID,
      fileIds: [FILE_ID_1, FILE_ID_1, FILE_ID_2, FILE_ID_3],
    })
    expect(result).toEqual({ ok: true })
    expect(syncAccountNotices).toHaveBeenCalledWith(ACCOUNT_ID, {
      fileIds: [FILE_ID_1, FILE_ID_2],
      folderName: 'Acme',
      hasFolder: true,
    })
  })
})

describe('upload ticket lifetime and destination', () => {
  function ticketInput(batchToken: string) {
    return {
      accountId: ACCOUNT_ID,
      destinationId: '',
      collectionName: '',
      collectionDescription: '',
      fileName: 'hero.jpg',
      mimeType: 'image/jpeg',
      size: 1024,
      tags: '',
      suggestedUse: '',
      formats: [],
      variantParentId: '',
      variantFormat: null,
      variantCustomId: '',
      variantCustomLabel: '',
      variantCustomWidth: 0,
      variantCustomHeight: 0,
      batchToken,
      origin: 'http://localhost:3000',
    }
  }

  test('keeps upload and batch tickets valid for three hours', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'))
    try {
      const uploadTicket = sealUploadTicket({
        uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1',
        mimeType: 'image/jpeg',
        size: 1024,
        adminUid: ADMIN_UID,
        accountId: ACCOUNT_ID,
        destinationId: COLLECTION_FOLDER_ID,
        tags: [],
        suggestedUse: '',
        formats: [],
        fileName: 'hero.jpg',
        variantParentId: '',
        variantFormat: null,
        variantCustomId: '',
        variantCustomLabel: '',
        variantCustomWidth: 0,
        variantCustomHeight: 0,
      })
      const batchTicket = sealBatchTicket({
        adminUid: ADMIN_UID,
        accountId: ACCOUNT_ID,
        clientFolderId: CLIENT_FOLDER_ID,
        destinationId: COLLECTION_FOLDER_ID,
      })

      vi.setSystemTime(new Date('2026-06-01T00:21:00.000Z'))
      expect(openUploadTicket(uploadTicket, ADMIN_UID)).not.toBeNull()
      expect(openBatchTicket(batchTicket, ADMIN_UID)).not.toBeNull()

      vi.setSystemTime(new Date('2026-06-01T02:59:59.999Z'))
      expect(openUploadTicket(uploadTicket, ADMIN_UID)).not.toBeNull()
      expect(openBatchTicket(batchTicket, ADMIN_UID)).not.toBeNull()

      vi.setSystemTime(new Date('2026-06-01T03:00:00.000Z'))
      expect(openUploadTicket(uploadTicket, ADMIN_UID)).toBeNull()
      expect(openBatchTicket(batchTicket, ADMIN_UID)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  test('rejects a filled batch ticket that cannot be opened instead of using the client root', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'))
    const batchTicket = sealBatchTicket({
      adminUid: ADMIN_UID,
      accountId: ACCOUNT_ID,
      clientFolderId: CLIENT_FOLDER_ID,
      destinationId: COLLECTION_FOLDER_ID,
    })
    vi.setSystemTime(new Date('2026-06-01T03:00:00.000Z'))
    try {
      await expect(openAdminUpload(ADMIN_UID, ticketInput(batchTicket))).rejects.toThrow(
        'The upload session expired. Start the upload again.',
      )
      await expect(openAdminUpload(ADMIN_UID, ticketInput('not-a-valid.ticket'))).rejects.toThrow(
        'The upload session expired. Start the upload again.',
      )
      expect(beginOwnedUpload).not.toHaveBeenCalled()
      expect(readFolderName).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  test('still resolves a destination when the batch ticket is empty', async () => {
    const session = await openAdminUpload(ADMIN_UID, ticketInput(''))
    expect(session.destinationId).toBe(CLIENT_FOLDER_ID)
    expect(beginOwnedUpload).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: CLIENT_FOLDER_ID, name: 'hero.jpg' }),
    )
  })
})
