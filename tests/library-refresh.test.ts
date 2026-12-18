import { beforeEach, expect, test, vi } from 'vitest'
import { readFolderName } from '@/lib/drive/client'
import { buildLibraryAdminBoard, loadDriveLibrary, type LibrarySnapshot } from '@/lib/drive/library'
import { drainJob } from '@/lib/jobs/loop'
import { enqueueJob, readJob } from '@/lib/jobs/queue'
import { readLibraryIndex } from '@/lib/library-index/store'

const { tasks } = vi.hoisted(() => ({
  tasks: [] as Array<() => Promise<void>>,
}))

vi.mock('server-only', () => ({}))
vi.mock('next/server', () => ({
  after: (task: () => Promise<void>) => {
    tasks.push(task)
  },
}))
vi.mock('@/lib/drive/client', () => ({
  readFolderName: vi.fn(),
  listClientFolder: vi.fn(),
}))
vi.mock('@/lib/jobs/loop', () => ({
  drainJob: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/jobs/queue', () => ({
  enqueueJob: vi.fn().mockResolvedValue('sync-library_folder1234567890'),
  readJob: vi.fn(),
}))
vi.mock('@/lib/library-index/store', () => ({
  readLibraryIndex: vi.fn(),
  readLibraryIndexMeta: vi.fn(),
  writeLibraryIndex: vi.fn(),
}))
vi.mock('@/lib/observe', () => ({
  recordMetric: vi.fn(),
}))

const FOLDER_ID = 'folder1234567890'
const USER_ID = 'user1234567890'

function stored(syncedAt: number) {
  const snapshot: LibrarySnapshot = { items: [], collections: [], fileIds: [], thumbs: {} }
  return { snapshot, syncedAt }
}

beforeEach(() => {
  tasks.length = 0
  vi.clearAllMocks()
  vi.mocked(readFolderName).mockResolvedValue('Client')
  vi.mocked(readJob).mockResolvedValue(null)
  vi.mocked(enqueueJob).mockResolvedValue('sync-library_folder1234567890')
})

test('loadDriveLibrary reads the folder name and the index together', async () => {
  let releaseName: (name: string) => void = () => {}
  let releaseIndex: (value: null) => void = () => {}
  vi.mocked(readFolderName).mockReturnValue(new Promise((resolve) => { releaseName = resolve }))
  vi.mocked(readLibraryIndex).mockReturnValue(new Promise((resolve) => { releaseIndex = resolve }))

  const pending = loadDriveLibrary(USER_ID, 'client@example.com', FOLDER_ID, false)
  expect(readFolderName).toHaveBeenCalledWith(FOLDER_ID)
  expect(readLibraryIndex).toHaveBeenCalledWith(FOLDER_ID)

  releaseName('Client')
  releaseIndex(null)
  const view = await pending
  expect(view.preparing).toBe(true)
  expect(view.folderName).toBe('Client')
})

test('a missing index is synced inside after(), and a stale index is only enqueued', async () => {
  vi.mocked(readLibraryIndex).mockResolvedValue(null)
  const missing = await loadDriveLibrary(USER_ID, 'client@example.com', FOLDER_ID, false)
  expect(missing.preparing).toBe(true)
  expect(enqueueJob).not.toHaveBeenCalled()
  expect(tasks).toHaveLength(1)
  const missingTask = tasks[0]
  if (!missingTask) throw new Error('missing index refresh was not scheduled')
  await missingTask()
  expect(enqueueJob).toHaveBeenCalledWith({ kind: 'sync-library', folderId: FOLDER_ID, uid: USER_ID })
  expect(drainJob).toHaveBeenCalledWith('sync-library_folder1234567890')

  tasks.length = 0
  vi.mocked(enqueueJob).mockClear()
  vi.mocked(drainJob).mockClear()
  vi.mocked(readLibraryIndex).mockResolvedValue(stored(Date.now() - 300_001))
  const stale = await loadDriveLibrary(USER_ID, 'client@example.com', FOLDER_ID, false)
  expect(stale.preparing).toBe(false)
  expect(enqueueJob).not.toHaveBeenCalled()
  expect(tasks).toHaveLength(1)
  const staleTask = tasks[0]
  if (!staleTask) throw new Error('stale index refresh was not scheduled')
  await staleTask()
  expect(enqueueJob).toHaveBeenCalledWith({ kind: 'sync-library', folderId: FOLDER_ID, uid: USER_ID })
  expect(drainJob).not.toHaveBeenCalled()

  tasks.length = 0
  vi.mocked(enqueueJob).mockClear()
  vi.mocked(readLibraryIndex).mockResolvedValue(stored(Date.now()))
  await loadDriveLibrary(USER_ID, 'client@example.com', FOLDER_ID, false)
  expect(tasks).toHaveLength(0)
  expect(enqueueJob).not.toHaveBeenCalled()
})

test('a running sync-library job keeps the current index in preparing', async () => {
  vi.mocked(readJob).mockResolvedValue({ status: 'running' } as never)
  vi.mocked(readLibraryIndex).mockResolvedValue(stored(123))
  const view = await loadDriveLibrary(USER_ID, 'client@example.com', FOLDER_ID, false)
  expect(view.preparing).toBe(true)
  expect(view.hasFolder).toBe(true)
  expect(view.version).toBe(123)
  expect(tasks).toHaveLength(0)
})

test('a transient Drive folder lookup stays preparing', async () => {
  vi.mocked(readFolderName).mockRejectedValue(new Error('Google Drive request failed (503)'))
  vi.mocked(readLibraryIndex).mockResolvedValue(null)
  const view = await loadDriveLibrary(USER_ID, 'client@example.com', FOLDER_ID, false)
  expect(view.hasFolder).toBe(true)
  expect(view.preparing).toBe(true)
})

test('the client library counts as a collection on the admin board', () => {
  const snapshot: LibrarySnapshot = {
    items: [
      {
        id: 'drive-loose1234567890',
        title: 'Shore',
        type: 'Photography',
        file: 'shore.jpg',
        size: '1 MB',
        src: '',
        channel: '',
        orientation: 'Landscape',
        collection: '',
        collectionId: '',
        position: '50% 50%',
        description: '',
        driveFileId: 'loose1234567890',
      },
      {
        id: 'drive-nested123456789',
        title: 'Launch',
        type: 'Photography',
        file: 'launch.jpg',
        size: '1 MB',
        src: '',
        channel: '',
        orientation: 'Landscape',
        collection: 'Launch',
        collectionId: 'collection123456',
        position: '50% 50%',
        description: '',
        driveFileId: 'nested123456789',
      },
    ],
    collections: [],
    fileIds: ['loose1234567890', 'nested123456789'],
    thumbs: {},
  }
  const board = buildLibraryAdminBoard(snapshot, FOLDER_ID)
  expect(board.collections[0]).toMatchObject({
    id: FOLDER_ID,
    title: 'Library',
    count: 1,
    published: true,
    coverFileId: 'loose1234567890',
  })
  expect(board.publishedAssets).toBe(2)
})

test('a missing Drive folder is not treated as preparing', async () => {
  vi.mocked(readFolderName).mockRejectedValue(new Error('That folder is not available.'))
  const view = await loadDriveLibrary(USER_ID, 'client@example.com', FOLDER_ID, false)
  expect(view.hasFolder).toBe(false)
  expect(view.preparing).toBe(false)
})
