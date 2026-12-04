import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { deleteContentDayEvent } from '@/lib/calendar/content-day'

vi.mock('server-only', () => ({}))
vi.mock('google-auth-library', () => ({
  OAuth2Client: class MockOAuth2Client {
    setCredentials() {}
    async getAccessToken() {
      return { token: 'test-access-token' }
    }
  },
}))

const originalEnv = {
  GOOGLE_CALENDAR_ID: process.env.GOOGLE_CALENDAR_ID,
  GOOGLE_OAUTH_CLIENT_ID: process.env.GOOGLE_OAUTH_CLIENT_ID,
  GOOGLE_OAUTH_CLIENT_SECRET: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
  GOOGLE_CALENDAR_REFRESH_TOKEN: process.env.GOOGLE_CALENDAR_REFRESH_TOKEN,
}

const originalFetch = globalThis.fetch

beforeEach(() => {
  process.env.GOOGLE_CALENDAR_ID = 'primary'
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'client-id'
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'client-secret'
  process.env.GOOGLE_CALENDAR_REFRESH_TOKEN = 'refresh-token'
})

afterEach(() => {
  process.env.GOOGLE_CALENDAR_ID = originalEnv.GOOGLE_CALENDAR_ID
  process.env.GOOGLE_OAUTH_CLIENT_ID = originalEnv.GOOGLE_OAUTH_CLIENT_ID
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = originalEnv.GOOGLE_OAUTH_CLIENT_SECRET
  process.env.GOOGLE_CALENDAR_REFRESH_TOKEN = originalEnv.GOOGLE_CALENDAR_REFRESH_TOKEN
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

test('deleteContentDayEvent returns deleted on 204', async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
  globalThis.fetch = fetchMock as unknown as typeof fetch

  const result = await deleteContentDayEvent('flocontentdate20270623')
  expect(result).toBe('deleted')
  expect(fetchMock).toHaveBeenCalledWith(
    'https://www.googleapis.com/calendar/v3/calendars/primary/events/flocontentdate20270623',
    expect.objectContaining({ method: 'DELETE' }),
  )
})

test('deleteContentDayEvent treats 404 and 410 as not-found', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 410 }))
  globalThis.fetch = fetchMock as unknown as typeof fetch

  expect(await deleteContentDayEvent('flocontentdate20270624')).toBe('not-found')
  expect(await deleteContentDayEvent('flocontentdate20270625')).toBe('not-found')
})

test('deleteContentDayEvent throws clear error on 403 or 500', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
  globalThis.fetch = fetchMock as unknown as typeof fetch

  await expect(deleteContentDayEvent('flocontentdate20270626')).rejects.toThrow(
    'Google Calendar needs a refresh token with calendar access.',
  )
  await expect(deleteContentDayEvent('flocontentdate20270627')).rejects.toThrow(
    'Google Calendar could not be updated.',
  )
})
