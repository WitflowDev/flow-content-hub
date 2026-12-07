import { afterEach, expect, test, vi } from 'vitest'
import { readUploadedMedia } from '@/lib/drive/client'

const jwtAuth = vi.hoisted(() => ({
  builds: 0,
  mode: 'ok' as 'ok' | 'invalid-once',
}))

vi.mock('server-only', () => ({}))
vi.mock('google-auth-library', () => ({
  JWT: class {
    constructor() {
      jwtAuth.builds += 1
    }
    async getAccessToken(): Promise<{ token: string }> {
      if (jwtAuth.mode === 'invalid-once') {
        jwtAuth.mode = 'ok'
        throw new Error('invalid_grant')
      }
      return { token: 'ya29.jwt' }
    }
  },
}))

const originalFetch = globalThis.fetch
const originalAccount = process.env.GOOGLE_SERVICE_ACCOUNT_JSON

afterEach(() => {
  jwtAuth.mode = 'ok'
  globalThis.fetch = originalFetch
  if (originalAccount === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON
  else process.env.GOOGLE_SERVICE_ACCOUNT_JSON = originalAccount
})

test('invalid_grant clears the cached drive jwt client', async () => {
  process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({
    client_email: 'sa@example.iam.gserviceaccount.com',
    private_key: 'test-key',
  })
  const before = jwtAuth.builds
  jwtAuth.mode = 'invalid-once'
  await expect(readUploadedMedia('file1234567890')).rejects.toThrow(/invalid_grant/)

  globalThis.fetch = vi.fn(async () => {
    return new Response(
      JSON.stringify({
        id: 'file1234567890',
        name: 'a.jpg',
        mimeType: 'image/jpeg',
        parents: ['folder1234567890'],
        size: '12',
        trashed: false,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }) as typeof fetch
  const media = await readUploadedMedia('file1234567890')
  expect(media?.id).toBe('file1234567890')
  expect(jwtAuth.builds).toBeGreaterThan(before)
})
