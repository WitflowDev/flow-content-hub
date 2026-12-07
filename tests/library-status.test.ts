import { beforeEach, expect, test, vi } from 'vitest'
import { GET } from '@/app/api/library/status/route'
import { readLibraryStatus } from '@/lib/drive/library'
import { driveFolderForUser } from '@/lib/drive/resolve'
import { ensureUserProfile } from '@/lib/firebase/profile'
import { getFastSessionUser } from '@/lib/firebase/session'
import { readPreviewTarget } from '@/lib/preview'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/firebase/session', () => ({
  getFastSessionUser: vi.fn(),
}))
vi.mock('@/lib/firebase/profile', () => ({
  ensureUserProfile: vi.fn(),
}))
vi.mock('@/lib/preview', () => ({
  readPreviewTarget: vi.fn(),
}))
vi.mock('@/lib/drive/resolve', () => ({
  driveFolderForUser: vi.fn(),
}))
vi.mock('@/lib/drive/library', () => ({
  readLibraryStatus: vi.fn(),
}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(readPreviewTarget).mockResolvedValue(null)
})

test('GET /api/library/status rejects unauthenticated requests with 401 and no-store', async () => {
  vi.mocked(getFastSessionUser).mockResolvedValue(null)

  const response = await GET(new Request('http://localhost/api/library/status'))
  expect(response.status).toBe(401)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
})

test('GET /api/library/status scopes to the session account and returns ready/preparing/failed states', async () => {
  vi.mocked(getFastSessionUser).mockResolvedValue({ uid: 'user1', email: 'u1@example.com' } as never)
  vi.mocked(ensureUserProfile).mockResolvedValue({
    id: 'user1',
    email: 'u1@example.com',
    driveFolderId: 'folder-user1',
  } as never)
  vi.mocked(driveFolderForUser).mockResolvedValue({ id: 'folder-user1', name: 'User One' })
  vi.mocked(readLibraryStatus).mockResolvedValue({ status: 'ready', version: 12345, error: '' })

  const readyRes = await GET(new Request('http://localhost/api/library/status'))
  expect(readyRes.status).toBe(200)
  expect(readyRes.headers.get('Cache-Control')).toBe('private, no-store')
  expect(await readyRes.json()).toEqual({ status: 'ready', version: 12345, error: '' })
  expect(driveFolderForUser).toHaveBeenCalledWith('user1', 'u1@example.com', 'folder-user1')
  expect(readLibraryStatus).toHaveBeenCalledWith('folder-user1', { retry: false, uid: 'user1' })
})

test('GET /api/library/status respects authorized adminPreview and passes retry=1', async () => {
  vi.mocked(getFastSessionUser).mockResolvedValue({ uid: 'admin1', email: 'admin@example.com' } as never)
  vi.mocked(ensureUserProfile).mockResolvedValue({
    id: 'admin1',
    email: 'admin@example.com',
    driveFolderId: 'folder-admin',
  } as never)
  vi.mocked(readPreviewTarget).mockResolvedValue({
    id: 'client2',
    email: 'c2@example.com',
    driveFolderId: 'folder-client2',
  } as never)
  vi.mocked(driveFolderForUser).mockResolvedValue({ id: 'folder-client2', name: 'Client Two' })
  vi.mocked(readLibraryStatus).mockResolvedValue({ status: 'preparing', version: 0, error: '' })

  const retryRes = await GET(new Request('http://localhost/api/library/status?retry=1'))
  expect(retryRes.status).toBe(200)
  expect(retryRes.headers.get('Cache-Control')).toBe('private, no-store')
  expect(await retryRes.json()).toEqual({ status: 'preparing', version: 0, error: '' })
  expect(driveFolderForUser).toHaveBeenCalledWith('client2', 'c2@example.com', 'folder-client2')
  expect(readLibraryStatus).toHaveBeenCalledWith('folder-client2', { retry: true, uid: 'client2' })
})

test('GET /api/library/status ignores retry=1 on a cross-site request', async () => {
  vi.mocked(getFastSessionUser).mockResolvedValue({ uid: 'user1', email: 'u1@example.com' } as never)
  vi.mocked(ensureUserProfile).mockResolvedValue({
    id: 'user1',
    email: 'u1@example.com',
    driveFolderId: 'folder-user1',
  } as never)
  vi.mocked(driveFolderForUser).mockResolvedValue({ id: 'folder-user1', name: 'User One' })
  vi.mocked(readLibraryStatus).mockResolvedValue({ status: 'preparing', version: 0, error: '' })

  const response = await GET(
    new Request('http://localhost/api/library/status?retry=1', {
      headers: { 'sec-fetch-site': 'cross-site' },
    }),
  )
  expect(response.status).toBe(200)
  expect(readLibraryStatus).toHaveBeenCalledWith('folder-user1', { retry: false, uid: 'user1' })
})
