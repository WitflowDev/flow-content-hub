import type * as NextServer from 'next/server'
import { beforeEach, expect, test, vi } from 'vitest'
import { GET as downloadFileGet } from '@/app/api/drive/files/[fileId]/route'
import { GET as previewGet } from '@/app/api/drive/files/[fileId]/preview/route'
import { GET as thumbGet } from '@/app/api/drive/files/[fileId]/thumbnail/route'
import { POST as downloadZipPost } from '@/app/api/drive/download-zip/route'
import { GET as pressKitGet, POST as pressKitPost } from '@/app/api/drive/press-kit/route'
import { POST as legacyZipsPost } from '@/app/api/drive/zips/route'
import { downloadClientFile, prepareClientZipEntries } from '@/lib/drive/client'
import { readCollectionRecords } from '@/lib/drive/publish'
import { driveFolderForCurrentUser } from '@/lib/drive/resolve'
import { readAssetCopy } from '@/lib/drive/tags'
import { getFastSessionUser, getSessionUser } from '@/lib/firebase/session'
import { enqueueJob } from '@/lib/jobs/queue'
import { readLibraryIndex, readStoredThumb } from '@/lib/library-index/store'
import { readPreviewTarget } from '@/lib/preview'

vi.mock('server-only', () => ({}))
vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof NextServer>()
  return {
    ...actual,
    after: vi.fn(),
  }
})
vi.mock('@/lib/firebase/session', () => ({
  getSessionUser: vi.fn(),
  getFastSessionUser: vi.fn(),
}))
vi.mock('@/lib/drive/resolve', () => ({
  driveFolderForCurrentUser: vi.fn(),
}))
vi.mock('@/lib/preview', () => ({
  readPreviewTarget: vi.fn(),
}))
vi.mock('@/lib/library-index/store', () => ({
  readLibraryIndex: vi.fn(),
  readStoredThumb: vi.fn(),
  writeStoredThumb: vi.fn(),
}))
vi.mock('@/lib/drive/publish', () => ({
  readCollectionRecords: vi.fn(),
}))
vi.mock('@/lib/drive/tags', () => ({
  readAssetCopy: vi.fn(),
}))
vi.mock('@/lib/drive/client', () => ({
  isDriveFileId: (value: string) => /^[A-Za-z0-9_-]{10,128}$/.test(value),
  downloadClientFile: vi.fn(),
  prepareClientZipEntries: vi.fn(),
  wideClientImage: vi.fn(),
  gridThumbnailFromLink: vi.fn(),
  thumbnailForKnownFile: vi.fn(),
}))
vi.mock('@/lib/jobs/queue', () => ({
  enqueueJob: vi.fn(),
}))
vi.mock('@/lib/jobs/loop', () => ({
  drainJob: vi.fn(),
}))

const FILE_ID_1 = 'file1234567890'
const FILE_ID_2 = 'file0987654321'
const FOLDER_ID = 'folder1234567890'
const COL_ID = 'col1234567890'

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getSessionUser).mockResolvedValue({ uid: 'user1234567890', email: 'client@example.com' })
  vi.mocked(getFastSessionUser).mockResolvedValue({ uid: 'user1234567890', email: 'client@example.com' })
  vi.mocked(driveFolderForCurrentUser).mockResolvedValue({ id: FOLDER_ID, name: 'Client Folder' })
  vi.mocked(readPreviewTarget).mockResolvedValue(null)
  vi.mocked(readCollectionRecords).mockResolvedValue(new Map())
  vi.mocked(readAssetCopy).mockResolvedValue(new Map())
  vi.mocked(readStoredThumb).mockResolvedValue(null)
})

test('blocks individual download, ZIP, legacy ZIP and press-kit when library index is missing (fail-closed)', async () => {
  vi.mocked(readLibraryIndex).mockResolvedValue(null)

  const fileRes = await downloadFileGet(new Request(`http://localhost/api/drive/files/${FILE_ID_1}`), {
    params: Promise.resolve({ fileId: FILE_ID_1 }),
  })
  expect(fileRes.status).toBe(404)
  expect(downloadClientFile).not.toHaveBeenCalled()

  const zipRes = await downloadZipPost(
    new Request('http://localhost/api/drive/download-zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileIds: [FILE_ID_1, FILE_ID_2] }),
    }),
  )
  expect(zipRes.status).toBe(404)
  expect(prepareClientZipEntries).not.toHaveBeenCalled()

  const legacyRes = await legacyZipsPost(
    new Request('http://localhost/api/drive/zips', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileIds: [FILE_ID_1, FILE_ID_2] }),
    }),
  )
  expect(legacyRes.status).toBe(404)
  expect(enqueueJob).not.toHaveBeenCalled()

  const pressGetRes = await pressKitGet(new Request(`http://localhost/api/drive/press-kit?fileId=${FILE_ID_1}`))
  expect(pressGetRes.status).toBe(404)

  const pressPostRes = await pressKitPost(
    new Request('http://localhost/api/drive/press-kit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: FILE_ID_1 }),
    }),
  )
  expect(pressPostRes.status).toBe(404)
})

test('blocks draft collection and embargoed asset even when stale index still lists them, including 304', async () => {
  vi.mocked(readLibraryIndex).mockResolvedValue({
    syncedAt: 1_700_000_000_000,
    snapshot: {
      collections: [
        {
          slug: COL_ID,
          title: 'Launch',
          count: 2,
          date: '1 Jan 2026',
          updatedAt: '2026-01-01',
          description: '',
          tags: [],
          maps: [],
          ids: [`drive-${FILE_ID_1}`, `drive-${FILE_ID_2}`],
          cover: [],
          published: true,
        },
      ],
      items: [
        {
          id: `drive-${FILE_ID_1}`,
          title: 'Drafted',
          type: 'Photography',
          file: 'a.jpg',
          size: '1 MB',
          src: `/api/drive/files/${FILE_ID_1}/thumbnail?v=1`,
          channel: '',
          orientation: 'Landscape',
          collection: 'Launch',
          collectionId: COL_ID,
          position: '50% 50%',
          description: '',
          driveFileId: FILE_ID_1,
        },
        {
          id: `drive-${FILE_ID_2}`,
          title: 'Embargoed',
          type: 'Photography',
          file: 'b.jpg',
          size: '1 MB',
          src: `/api/drive/files/${FILE_ID_2}/thumbnail?v=1`,
          channel: '',
          orientation: 'Landscape',
          collection: '',
          collectionId: '',
          position: '50% 50%',
          description: '',
          driveFileId: FILE_ID_2,
        },
      ],
      fileIds: [FILE_ID_1, FILE_ID_2],
      thumbs: {},
    },
  })

  // Collection was unpublished in Firestore after last sync; FILE_ID_2 is under embargo.
  vi.mocked(readCollectionRecords).mockResolvedValue(
    new Map([[COL_ID, { published: false, description: '', tags: [], maps: [], coverFileId: '' }]]),
  )
  vi.mocked(readAssetCopy).mockResolvedValue(
    new Map([
      [
        FILE_ID_2,
        {
          tags: [],
          suggestedUse: '',
          exports: [],
          variants: {},
          customVariants: [],
          crops: {},
          customCrops: [],
          press: { credit: 'Flow', license: 'credit', captionApproved: true, embargoUntil: '2099-12-31' },
        },
      ],
    ]),
  )

  const zipRes = await downloadZipPost(
    new Request('http://localhost/api/drive/download-zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileIds: [FILE_ID_1, FILE_ID_2] }),
    }),
  )
  expect(zipRes.status).toBe(404)

  const preview304 = await previewGet(
    new Request(`http://localhost/api/drive/files/${FILE_ID_1}/preview`, {
      headers: { 'if-none-match': `W/"preview-${FILE_ID_1}-1"` },
    }),
    { params: Promise.resolve({ fileId: FILE_ID_1 }) },
  )
  expect(preview304.status).toBe(404)

  const thumb304 = await thumbGet(
    new Request(`http://localhost/api/drive/files/${FILE_ID_2}/thumbnail`, {
      headers: { 'if-none-match': `W/"thumb-${FILE_ID_2}-1"` },
    }),
    { params: Promise.resolve({ fileId: FILE_ID_2 }) },
  )
  expect(thumb304.status).toBe(404)
})

test('preserves authorized admin preview access when index is missing', async () => {
  vi.mocked(readLibraryIndex).mockResolvedValue(null)
  vi.mocked(readPreviewTarget).mockResolvedValue({
    id: 'client12345678',
    email: 'client@example.com',
    name: 'Client',
    companyName: 'Client Co',
    driveFolderId: FOLDER_ID,
    role: 'client',
    onboardingDone: true,
    interfaceTheme: 'studio',
    flowLogo: 'black',
    logoFileId: null,
    bannerFileId: null,
    themeColors: {},
    favoriteFileIds: [],
  })
  vi.mocked(downloadClientFile).mockResolvedValue({
    name: 'photo.jpg',
    mimeType: 'image/jpeg',
    collectionId: COL_ID,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]))
        controller.close()
      },
    }),
  })

  const fileRes = await downloadFileGet(new Request(`http://localhost/api/drive/files/${FILE_ID_1}`), {
    params: Promise.resolve({ fileId: FILE_ID_1 }),
  })
  expect(fileRes.status).toBe(200)
})
