import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { beginOwnedUpload, trashOwnedItem } from '@/lib/drive/owner'

const ownerAuth = vi.hoisted(() => ({
  builds: 0,
  mode: 'ok' as 'ok' | 'invalid-once',
}))

vi.mock('server-only', () => ({}))
vi.mock('google-auth-library', () => ({
  OAuth2Client: class {
    constructor() {
      ownerAuth.builds += 1
    }
    setCredentials(): void {}
    async getAccessToken(): Promise<{ token: string }> {
      if (ownerAuth.mode === 'invalid-once') {
        ownerAuth.mode = 'ok'
        throw new Error('invalid_grant')
      }
      return { token: 'ya29.test-access' }
    }
  },
}))

const originalFetch = globalThis.fetch

beforeEach(() => {
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'client-id'
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'client-secret'
  process.env.GOOGLE_OAUTH_REFRESH_TOKEN = 'refresh-token'
  vi.useFakeTimers()
})

afterEach(() => {
  ownerAuth.mode = 'ok'
  globalThis.fetch = originalFetch
  vi.useRealTimers()
})

test('retries beginOwnedUpload on 429 and userRateLimitExceeded before starting the session', async () => {
  const statuses = [429, 403, 200]
  const fetchMock = vi.fn(async () => {
    const status = statuses.shift() ?? 500
    if (status === 403) {
      return json({ error: { message: 'User rate limit exceeded', errors: [{ reason: 'userRateLimitExceeded' }] } }, 403)
    }
    if (status === 200) {
      return new Response(null, {
        status: 200,
        headers: { location: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=abc' },
      })
    }
    return json({ error: { message: 'Rate Limit Exceeded' } }, status)
  })
  globalThis.fetch = fetchMock as typeof fetch

  const pending = beginOwnedUpload({
    parentId: 'folder1234567890',
    name: 'clip.mp4',
    mimeType: 'video/mp4',
    size: 1024,
    origin: 'https://hub.example',
  })
  await vi.runAllTimersAsync()

  await expect(pending).resolves.toBe('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=abc')
  expect(fetchMock).toHaveBeenCalledTimes(3)
})

test('retries owner metadata calls on transient 5xx', async () => {
  let calls = 0
  globalThis.fetch = vi.fn(async () => {
    calls += 1
    if (calls === 1) return json({ error: { message: 'Backend error' } }, 503)
    return json({ id: 'file1234567890' }, 200)
  }) as typeof fetch

  const pending = trashOwnedItem('file1234567890')
  await vi.runAllTimersAsync()
  await expect(pending).resolves.toBeUndefined()
  expect(calls).toBe(2)
})

test('does not retry a 403 that is not userRateLimitExceeded', async () => {
  const fetchMock = vi.fn(async () =>
    json({ error: { message: 'Insufficient permissions', errors: [{ reason: 'insufficientPermissions' }] } }, 403),
  )
  globalThis.fetch = fetchMock as typeof fetch

  await expect(
    beginOwnedUpload({
      parentId: 'folder1234567890',
      name: 'clip.mp4',
      mimeType: 'video/mp4',
      size: 1024,
      origin: 'https://hub.example',
    }),
  ).rejects.toThrow(/Insufficient permissions|Google Drive/)
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('invalid_grant drops the cached owner client before the next upload', async () => {
  const before = ownerAuth.builds
  ownerAuth.mode = 'invalid-once'
  await expect(
    beginOwnedUpload({
      parentId: 'folder1234567890',
      name: 'clip.mp4',
      mimeType: 'video/mp4',
      size: 1024,
      origin: 'https://hub.example',
    }),
  ).rejects.toThrow(/invalid_grant/)

  globalThis.fetch = vi.fn(async () => {
    return new Response(null, {
      status: 200,
      headers: { location: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=abc' },
    })
  }) as typeof fetch
  const pending = beginOwnedUpload({
    parentId: 'folder1234567890',
    name: 'clip.mp4',
    mimeType: 'video/mp4',
    size: 1024,
    origin: 'https://hub.example',
  })
  await vi.runAllTimersAsync()
  await expect(pending).resolves.toContain('upload_id=abc')
  expect(ownerAuth.builds).toBeGreaterThan(before)
})

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}
