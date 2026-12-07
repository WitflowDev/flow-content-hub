import type * as NextServer from 'next/server'
import type * as DriveClient from '@/lib/drive/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { GET as thumbGet } from '@/app/api/drive/files/[fileId]/thumbnail/route'
import { busyContentDayKeys } from '@/lib/calendar/content-day'
import { gridThumbnailFromLink, thumbnailForKnownFile } from '@/lib/drive/client'
import { libraryThumb } from '@/lib/drive/library'
import { driveFolderForCurrentUser } from '@/lib/drive/resolve'
import { readStoredThumb } from '@/lib/library-index/store'

vi.mock('server-only', () => ({}))
vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof NextServer>()
  return {
    ...actual,
    after: vi.fn(),
  }
})
vi.mock('google-auth-library', () => ({
  JWT: class {
    async getAccessToken() {
      return { token: 'mock-drive-token' }
    }
  },
  OAuth2Client: class {
    setCredentials() {}
    async getAccessToken() {
      return { token: 'mock-calendar-token' }
    }
  },
}))
vi.mock('@/lib/drive/resolve', () => ({
  driveFolderForCurrentUser: vi.fn(),
}))
vi.mock('@/lib/drive/library', () => ({
  libraryThumb: vi.fn(),
}))
vi.mock('@/lib/library-index/store', () => ({
  readStoredThumb: vi.fn(),
  writeStoredThumb: vi.fn(),
}))
vi.mock('@/lib/jobs/queue', () => ({
  enqueueJob: vi.fn().mockResolvedValue('job-1'),
}))
vi.mock('@/lib/jobs/loop', () => ({
  drainJob: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/drive/client', async (importOriginal) => {
  const actual = await importOriginal<typeof DriveClient>()
  return {
    ...actual,
    gridThumbnailFromLink: vi.fn(),
    thumbnailForKnownFile: vi.fn(),
  }
})

const FILE_ID = 'file1234567890'
const FOLDER_ID = 'folder1234567890'

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(driveFolderForCurrentUser).mockResolvedValue({ id: FOLDER_ID, name: 'Client Folder' })
  vi.mocked(libraryThumb).mockResolvedValue({
    status: 'visible',
    listed: true,
    version: '1',
    link: 'https://lh3.googleusercontent.com/thumb=s220',
    adminPreview: false,
  })
  vi.mocked(readStoredThumb).mockResolvedValue(null)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

test('thumbnail route returns lightweight placeholder when Drive thumbnail is missing or exceeds 400 KB, keeping P0 headers', async () => {
  vi.mocked(gridThumbnailFromLink).mockResolvedValue(null)
  vi.mocked(thumbnailForKnownFile).mockResolvedValue(null)

  const missingRes = await thumbGet(new Request(`http://localhost/api/drive/files/${FILE_ID}/thumbnail`), {
    params: Promise.resolve({ fileId: FILE_ID }),
  })
  expect(missingRes.status).toBe(200)
  expect(missingRes.headers.get('X-Flow-Thumb')).toBe('preparing')
  expect(missingRes.headers.get('Cache-Control')).toBe('private, no-store')

  // Stream larger than MAX_STORED_THUMB_BYTES (400_000) should be aborted and replaced with placeholder.
  const oversizedChunk = new Uint8Array(250_000)
  vi.mocked(gridThumbnailFromLink).mockResolvedValue({
    mimeType: 'image/jpeg',
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(oversizedChunk)
        controller.enqueue(oversizedChunk)
        controller.close()
      },
    }),
  })
  const oversizedRes = await thumbGet(new Request(`http://localhost/api/drive/files/${FILE_ID}/thumbnail`), {
    params: Promise.resolve({ fileId: FILE_ID }),
  })
  expect(oversizedRes.status).toBe(200)
  expect(oversizedRes.headers.get('X-Flow-Thumb')).toBe('preparing')
  expect(oversizedRes.headers.get('Cache-Control')).toBe('private, no-store')

  // P0 hidden check stays fail-closed with 404.
  vi.mocked(libraryThumb).mockResolvedValue({ status: 'hidden', listed: false, adminPreview: false })
  const hiddenRes = await thumbGet(new Request(`http://localhost/api/drive/files/${FILE_ID}/thumbnail`), {
    params: Promise.resolve({ fileId: FILE_ID }),
  })
  expect(hiddenRes.status).toBe(404)
  expect(hiddenRes.headers.get('Cache-Control')).toBe('private, no-store')
})

test('successful thumbnail responses are privately cacheable and 304 keeps the same ETag', async () => {
  vi.mocked(readStoredThumb).mockResolvedValue({
    mimeType: 'image/jpeg',
    base64: Buffer.from('thumb').toString('base64'),
  })

  const url = `http://localhost/api/drive/files/${FILE_ID}/thumbnail`
  const fresh = await thumbGet(new Request(url), { params: Promise.resolve({ fileId: FILE_ID }) })
  expect(fresh.status).toBe(200)
  expect(fresh.headers.get('Cache-Control')).toBe('private, max-age=300, stale-while-revalidate=60')
  expect(fresh.headers.get('ETag')).toBe(`W/"thumb-${FILE_ID}-1"`)

  const revalidated = await thumbGet(
    new Request(url, { headers: { 'if-none-match': `W/"thumb-${FILE_ID}-1"` } }),
    { params: Promise.resolve({ fileId: FILE_ID }) },
  )
  expect(revalidated.status).toBe(304)
  expect(revalidated.headers.get('ETag')).toBe(`W/"thumb-${FILE_ID}-1"`)
  expect(revalidated.headers.get('Cache-Control')).toBe('private, max-age=300, stale-while-revalidate=60')
})

test('actual thumbnailForKnownFile never falls back to ?alt=media when thumbnailLink is absent', async () => {
  const actualClient = await vi.importActual<typeof DriveClient>('@/lib/drive/client')
  vi.stubEnv('GOOGLE_SERVICE_ACCOUNT_JSON', JSON.stringify({ client_email: 'sa@example.com', private_key: 'mock' }))

  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes(`/files/${FILE_ID}`) && !url.includes('alt=media')) {
      return new Response(JSON.stringify({ id: FILE_ID, mimeType: 'image/jpeg' }), { status: 200 })
    }
    throw new Error(`Unexpected fetch to ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)

  const result = await actualClient.thumbnailForKnownFile(FILE_ID)
  expect(result).toBeNull()
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes('alt=media'))).toBe(false)
})

test('busyContentDayKeys reuses Intl.DateTimeFormat and respects Lisbon winter/summer offsets', async () => {
  vi.stubEnv('GOOGLE_CALENDAR_ID', 'cal@example.com')
  vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', 'client-id')
  vi.stubEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'client-secret')
  vi.stubEnv('GOOGLE_CALENDAR_REFRESH_TOKEN', 'refresh-token')

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('calendar/v3/freeBusy')) {
        return new Response(
          JSON.stringify({
            calendars: {
              'cal@example.com': {
                busy: [
                  // Winter (WET, UTC+0): overlaps 2026-01-15 09:00-18:00 Lisbon
                  { start: '2026-01-15T10:00:00Z', end: '2026-01-15T11:00:00Z' },
                  // Summer (WEST, UTC+1): 17:30Z is 18:30 Lisbon, outside 09:00-18:00 Lisbon
                  { start: '2026-07-15T17:30:00Z', end: '2026-07-15T18:30:00Z' },
                  // Summer (WEST, UTC+1): 08:30Z is 09:30 Lisbon, inside 09:00-18:00 Lisbon
                  { start: '2026-07-16T08:30:00Z', end: '2026-07-16T09:30:00Z' },
                ],
              },
            },
          }),
          { status: 200 },
        )
      }
      throw new Error(`Unexpected fetch to ${url}`)
    }),
  )

  const spy = vi.spyOn(Intl, 'DateTimeFormat')
  const winterBusy = await busyContentDayKeys('2026-01-14', '2026-01-16')
  const summerBusy = await busyContentDayKeys('2026-07-14', '2026-07-17')
  expect(spy).not.toHaveBeenCalled()
  expect(winterBusy).toEqual(['2026-01-15'])
  expect(summerBusy).toEqual(['2026-07-16'])
})
