import { beforeEach, expect, test, vi } from 'vitest'
import { deleteAdminCollection, deleteAdminPosts, updateAdminCollection, updateAdminPost } from '@/lib/admin/content'
import { requireAdmin } from '@/lib/auth/admin'
import { listClientFolder, listContainedMedia, readDirectChildFolder, readFolderName } from '@/lib/drive/client'
import { renameOwnedItem, trashOwnedItem } from '@/lib/drive/owner'
import { deleteCollectionState, dropRemovedFiles, writeCollectionCover, writeCollectionMaps, writeCollectionState } from '@/lib/drive/publish'
import { readUserProfile } from '@/lib/firebase/profile'

vi.mock('server-only', () => ({}))
vi.mock('next/server', () => ({
  after: vi.fn(),
}))
vi.mock('@/lib/auth/admin', () => ({
  requireAdmin: vi.fn(),
}))
vi.mock('@/lib/firebase/profile', () => ({
  readUserProfile: vi.fn(),
}))
vi.mock('@/lib/drive/client', () => ({
  isDriveFileId: (value: string) => /^[A-Za-z0-9_-]{10,128}$/.test(value),
  listClientFolder: vi.fn(),
  listContainedMedia: vi.fn(),
  readDirectChildFolder: vi.fn(),
  readFolderName: vi.fn(),
}))
vi.mock('@/lib/drive/owner', () => ({
  companyFolderName: (value: string) => {
    const cleaned = value.replace(/[\\/]/g, '').trim()
    return cleaned || null
  },
  renameOwnedItem: vi.fn(),
  trashOwnedItem: vi.fn(),
}))
vi.mock('@/lib/drive/publish', () => ({
  appendCollectionMaps: vi.fn(),
  deleteCollectionState: vi.fn(),
  dropRemovedFiles: vi.fn(),
  readCollectionRecords: vi.fn(),
  writeCollectionCover: vi.fn(),
  writeCollectionMaps: vi.fn(),
  writeCollectionState: vi.fn(),
}))
vi.mock('@/lib/drive/tags', () => ({
  deleteAssetCopy: vi.fn(),
  readAssetCopy: vi.fn().mockResolvedValue(new Map()),
  saveAssetCopy: vi.fn(),
}))
vi.mock('@/lib/drive/cache', () => ({
  invalidateThumbnail: vi.fn(),
  onThumbnailInvalidated: vi.fn(),
}))
vi.mock('@/lib/jobs/queue', () => ({
  enqueueJob: vi.fn().mockResolvedValue('job1'),
}))
vi.mock('@/lib/jobs/loop', () => ({
  drainJob: vi.fn(),
}))
vi.mock('@/lib/notifications/sync', () => ({
  syncAccountNotices: vi.fn(),
}))
vi.mock('@/lib/admin/photo-frames', () => ({
  persistPhotoFrames: vi.fn(),
}))
vi.mock('@/lib/admin/uploads', () => ({
  lookupStandardStarts: vi.fn(),
}))

const ACCOUNT = 'clientUser1111'
const FOLDER = 'folder1234567890'
const FILE = 'file12345678901'

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireAdmin).mockResolvedValue({ uid: 'adminUser1111111', email: 'admin@example.com' })
  vi.mocked(readUserProfile).mockResolvedValue({
    id: ACCOUNT,
    email: 'client@example.com',
    name: 'Client',
    companyName: 'Client Co',
    driveFolderId: 'clientfolder123',
    role: 'client',
    onboardingDone: true,
    interfaceTheme: 'studio',
    flowLogo: 'black',
    logoFileId: null,
    bannerFileId: null,
    themeColors: {},
    favoriteFileIds: [],
  })
  vi.mocked(readFolderName).mockResolvedValue('Client Co')
  vi.mocked(readDirectChildFolder).mockResolvedValue({ id: FOLDER, name: 'Launch' })
  vi.mocked(listContainedMedia).mockResolvedValue([{ id: FILE, name: 'shore.jpg', mimeType: 'image/jpeg' }])
})

test('updateAdminCollection refuses a non-admin and saves a client collection', async () => {
  vi.mocked(requireAdmin).mockResolvedValueOnce(null)
  const refused = await updateAdminCollection({
    accountId: ACCOUNT,
    folderId: FOLDER,
    title: 'Launch Day',
    description: 'Notes',
    tags: '',
    published: true,
    coverFileId: '',
    maps: [],
  })
  expect(refused).toEqual({ ok: false, message: 'Only an admin can edit a collection.' })
  expect(writeCollectionState).not.toHaveBeenCalled()

  vi.mocked(requireAdmin).mockResolvedValue({ uid: 'adminUser1111111', email: 'admin@example.com' })
  const saved = await updateAdminCollection({
    accountId: ACCOUNT,
    folderId: FOLDER,
    title: 'Launch Day',
    description: 'Notes',
    tags: 'summer',
    published: true,
    coverFileId: '',
    maps: [],
  })
  expect(saved).toEqual({ ok: true })
  expect(renameOwnedItem).toHaveBeenCalledWith(FOLDER, 'Launch Day')
  expect(writeCollectionState).toHaveBeenCalledWith(
    expect.objectContaining({ folderId: FOLDER, accountId: ACCOUNT, title: 'Launch Day', published: true }),
  )
  expect(writeCollectionCover).toHaveBeenCalledWith(FOLDER, '')
  expect(writeCollectionMaps).toHaveBeenCalledWith(FOLDER, [])
})

test('deleteAdminCollection removes the folder and its saved state', async () => {
  const result = await deleteAdminCollection({ accountId: ACCOUNT, folderId: FOLDER })
  expect(result).toEqual({ ok: true })
  expect(trashOwnedItem).toHaveBeenCalledWith(FILE)
  expect(trashOwnedItem).toHaveBeenCalledWith(FOLDER)
  expect(deleteCollectionState).toHaveBeenCalledWith(FOLDER)
})

test('deleteAdminCollection keeps the client folder when the library is opened', async () => {
  vi.mocked(listClientFolder).mockResolvedValue({ files: [], collections: [] })
  const result = await deleteAdminCollection({ accountId: ACCOUNT, folderId: 'clientfolder123' })
  expect(result).toEqual({ ok: false, message: 'Delete the files inside the library. The library itself stays.' })
  expect(trashOwnedItem).not.toHaveBeenCalled()
})

test('deleteAdminPosts removes loose library files and leaves collection files', async () => {
  vi.mocked(listClientFolder).mockResolvedValue({
    files: [
      { id: FILE, name: 'shore.jpg', mimeType: 'image/jpeg', collectionId: null, collectionName: null },
      { id: 'nestedfile123456', name: 'nested.jpg', mimeType: 'image/jpeg', collectionId: FOLDER, collectionName: 'Launch' },
    ],
    collections: [],
  })
  const result = await deleteAdminPosts({
    accountId: ACCOUNT,
    folderId: 'clientfolder123',
    fileIds: [FILE, 'nestedfile123456'],
  })
  expect(result).toEqual({ ok: true })
  expect(trashOwnedItem).toHaveBeenCalledWith(FILE)
  expect(trashOwnedItem).not.toHaveBeenCalledWith('clientfolder123')
  expect(trashOwnedItem).not.toHaveBeenCalledWith('nestedfile123456')
  expect(dropRemovedFiles).toHaveBeenCalledWith('clientfolder123', [FILE])
})

test('updateAdminPost rejects an empty title before writing', async () => {
  const result = await updateAdminPost({
    accountId: ACCOUNT,
    folderId: FOLDER,
    fileId: FILE,
    title: ' ',
    description: '',
    tags: '',
    credit: '',
    license: '',
    captionApproved: false,
    embargoUntil: '',
  })
  expect(result).toEqual({ ok: false, message: 'Enter a title.' })
  expect(renameOwnedItem).not.toHaveBeenCalled()
})
