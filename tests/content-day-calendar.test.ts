import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createContentDayEvent, deleteContentDayEvent, getContentDayEvent } from '@/lib/calendar/content-day'
import { dateKey, firstContentDay, lisbonDateKey } from '@/lib/content-day'

const calendarAuth = vi.hoisted(() => ({
  builds: 0,
  mode: 'ok' as 'ok' | 'invalid-once',
}))

vi.mock('server-only', () => ({}))
vi.mock('google-auth-library', () => ({
  OAuth2Client: class MockOAuth2Client {
    constructor() {
      calendarAuth.builds += 1
    }
    setCredentials() {}
    async getAccessToken() {
      if (calendarAuth.mode === 'invalid-once') {
        calendarAuth.mode = 'ok'
        throw new Error('invalid_grant')
      }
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
  calendarAuth.mode = 'ok'
  vi.useRealTimers()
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

test('retries a quota 403 and does not treat it as an invalid token', async () => {
  vi.useFakeTimers()
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(json({ error: { message: 'User Rate Limit Exceeded', errors: [{ reason: 'userRateLimitExceeded' }] } }, 403))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  globalThis.fetch = fetchMock as unknown as typeof fetch

  const pending = deleteContentDayEvent('flocontentdate20270630')
  await vi.runAllTimersAsync()
  await expect(pending).resolves.toBe('deleted')
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

test('retries 429 and reports an exhausted quota 403 without the refresh-token message', async () => {
  vi.useFakeTimers()
  const fetchMock = vi.fn(async () =>
    json({ error: { message: 'Rate Limit Exceeded', errors: [{ reason: 'rateLimitExceeded' }] } }, 403),
  )
  globalThis.fetch = fetchMock as unknown as typeof fetch

  const pending = deleteContentDayEvent('flocontentdate20270631')
  const assertion = expect(pending).rejects.toThrow('Google Calendar is temporarily busy. Try again in a moment.')
  await vi.runAllTimersAsync()
  await assertion
  expect(fetchMock).toHaveBeenCalledTimes(4)
})

test('401 and insufficientPermissions stay authentication errors and are not retried', async () => {
  const unauthorized = vi.fn().mockResolvedValue(new Response(null, { status: 401 }))
  globalThis.fetch = unauthorized as unknown as typeof fetch
  await expect(deleteContentDayEvent('flocontentdate20270629')).rejects.toThrow(
    'Google Calendar needs a refresh token with calendar access.',
  )
  expect(unauthorized).toHaveBeenCalledTimes(1)

  const forbidden = vi.fn(async () =>
    json({ error: { message: 'Insufficient Permission', errors: [{ reason: 'insufficientPermissions' }] } }, 403),
  )
  globalThis.fetch = forbidden as unknown as typeof fetch
  await expect(deleteContentDayEvent('flocontentdate20270632')).rejects.toThrow(
    'Google Calendar needs a refresh token with calendar access.',
  )
  expect(forbidden).toHaveBeenCalledTimes(1)
})

test('invalid_grant clears the cached calendar client', async () => {
  const before = calendarAuth.builds
  calendarAuth.mode = 'invalid-once'
  await expect(deleteContentDayEvent('flocontentdate20270628')).rejects.toThrow(
    'Google Calendar needs a refresh token with calendar access.',
  )
  globalThis.fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 })) as unknown as typeof fetch
  await deleteContentDayEvent('flocontentdate20270628')
  expect(calendarAuth.builds).toBeGreaterThan(before)
})

test('getContentDayEvent treats 410 as a missing event', async () => {
  globalThis.fetch = vi.fn().mockResolvedValue(new Response(null, { status: 410 })) as unknown as typeof fetch
  await expect(getContentDayEvent('2027-06-23')).resolves.toBeNull()
})

test('createContentDayEvent omits the burned deterministic id and keeps the returned event id', async () => {
  const postedIds: Array<string | undefined> = []
  globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { id?: string }) : undefined
    if (method === 'POST' && body?.id) {
      postedIds.push(body.id)
      return json({ error: { message: 'The requested identifier already exists.' } }, 409)
    }
    if (method === 'GET') return new Response(null, { status: 410 })
    if (method === 'POST') {
      postedIds.push(body?.id)
      return json({ id: 'generatedevent01' }, 200)
    }
    return new Response(null, { status: 500 })
  }) as unknown as typeof fetch

  await expect(
    createContentDayEvent({
      requestId: 'req1',
      date: '2027-06-23',
      company: 'Alpha',
      name: 'Alice',
      email: 'alice@example.com',
      plan: 'Monthly',
    }),
  ).resolves.toBe('generatedevent01')
  expect(postedIds).toEqual(['flocontentdate20270623', undefined])
})

test('firstContentDay uses the Europe/Lisbon civil date, including the minimum of five days', () => {
  expect(lisbonDateKey(new Date('2026-07-15T23:30:00.000Z'))).toBe('2026-07-16')
  expect(lisbonDateKey(new Date('2026-01-15T00:30:00.000Z'))).toBe('2026-01-15')
  expect(dateKey(firstContentDay(new Date('2026-07-15T23:30:00.000Z')).minDate)).toBe('2026-07-21')
})

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}
