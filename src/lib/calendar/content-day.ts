import 'server-only'
import { OAuth2Client } from 'google-auth-library'
import { dateKey, parseDateKey } from '@/lib/content-day'

const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar'
const TIME_ZONE = 'Europe/Lisbon'
const DAY_START = { hours: 9, minutes: 0 }
const DAY_END = { hours: 18, minutes: 0 }
const FREE_BUSY_CHUNK_DAYS = 84
const CALENDAR_MAX_ATTEMPTS = 4
const LISBON_PARTS_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

type BusyInterval = { start: number; end: number }
type CalendarFailure = 'auth' | 'rate-limit' | 'other'

type FreeBusyResponse = {
  calendars?: Record<string, { busy?: Array<{ start?: string; end?: string }>; errors?: unknown[] }>
}

let cachedClient: OAuth2Client | undefined

export function contentDayCalendarConfigured(): boolean {
  return Boolean(calendarId() && process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET && calendarRefreshToken())
}

export async function busyContentDayKeys(fromKey: string, toKey: string): Promise<string[]> {
  const from = parseDateKey(fromKey)
  const to = parseDateKey(toKey)
  if (!from || !to || from > to) throw new Error('That date range is not available.')
  const span = Math.round((to.getTime() - from.getTime()) / 86_400_000)
  if (span > 400) throw new Error('That date range is not available.')
  const calendar = calendarId()
  if (!calendar) throw new Error('Google Calendar is not connected.')

  const chunks: Array<{ start: Date; end: Date }> = []
  const cursor = new Date(from)
  while (cursor <= to) {
    const chunkEnd = new Date(cursor)
    chunkEnd.setDate(chunkEnd.getDate() + FREE_BUSY_CHUNK_DAYS - 1)
    if (chunkEnd > to) chunkEnd.setTime(to.getTime())
    chunks.push({ start: new Date(cursor), end: chunkEnd })
    cursor.setTime(chunkEnd.getTime())
    cursor.setDate(cursor.getDate() + 1)
  }

  const chunkIntervals = await Promise.all(
    chunks.map((chunk) => freeBusyIntervals(calendar, dateKey(chunk.start), dateKey(chunk.end))),
  )

  const blocked: string[] = []
  chunks.forEach((chunk, index) => {
    const intervals = chunkIntervals[index] ?? []
    const day = new Date(chunk.start)
    while (day <= chunk.end) {
      const key = dateKey(day)
      const windowStart = lisbonInstant(key, DAY_START.hours, DAY_START.minutes)
      const windowEnd = lisbonInstant(key, DAY_END.hours, DAY_END.minutes)
      if (intervals.some((interval) => overlaps(windowStart, windowEnd, interval))) blocked.push(key)
      day.setDate(day.getDate() + 1)
    }
  })
  return blocked
}

async function freeBusyIntervals(calendar: string, fromKey: string, toKey: string): Promise<BusyInterval[]> {
  const timeMin = new Date(lisbonInstant(fromKey, 0, 0))
  const timeMax = new Date(lisbonInstant(toKey, 23, 59) + 60_000)
  const response = await calendarFetch('https://www.googleapis.com/calendar/v3/freeBusy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      timeZone: TIME_ZONE,
      items: [{ id: calendar }],
    }),
  })
  if (!response.ok) throw new Error(await calendarError(response))
  const body = (await response.json()) as FreeBusyResponse
  const entry = body.calendars?.[calendar]
  if (!entry || (entry.errors?.length ?? 0) > 0) throw new Error('Google Calendar availability could not be read.')
  return (entry.busy ?? []).flatMap((interval) => {
    const start = Date.parse(interval.start ?? '')
    const end = Date.parse(interval.end ?? '')
    return Number.isFinite(start) && Number.isFinite(end) ? [{ start, end }] : []
  })
}

type CalendarEventResponse = {
  id?: string
  status?: string
  extendedProperties?: { private?: { flowRequestId?: string; flowDate?: string } }
}

export function contentDayEventId(dateKeyValue: string): string {
  if (!parseDateKey(dateKeyValue)) throw new Error('Choose an available date.')
  return `flocontentdate${dateKeyValue.replaceAll('-', '')}`
}

export async function getContentDayEvent(
  date: string,
): Promise<{ id: string; status: string; requestId: string } | null> {
  const calendar = calendarId()
  if (!calendar) throw new Error('Google Calendar is not connected.')
  const id = contentDayEventId(date)
  const response = await calendarFetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendar)}/events/${encodeURIComponent(id)}`,
    { method: 'GET' },
  )
  if (response.status === 404 || response.status === 410) return null
  if (!response.ok) throw new Error(await calendarError(response))
  const body = (await response.json()) as CalendarEventResponse
  if (!body.id || body.status === 'cancelled') return null
  return {
    id: body.id,
    status: body.status ?? 'confirmed',
    requestId: body.extendedProperties?.private?.flowRequestId ?? '',
  }
}

export async function createContentDayEvent(input: {
  requestId?: string
  date: string
  company: string
  name: string
  email: string
  plan: string
}): Promise<string> {
  const calendar = calendarId()
  if (!calendar) throw new Error('Google Calendar is not connected.')
  const id = contentDayEventId(input.date)
  const eventUrl = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendar)}/events`
  const payload = eventPayload(input, id)
  const response = await calendarFetch(eventUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })

  if (response.status === 409) return replaceBurnedContentDayEvent(eventUrl, id, input, payload)
  if (!response.ok) throw new Error(await calendarError(response))
  return readCreatedEventId(response)
}

export async function deleteContentDayEvent(eventId: string): Promise<'deleted' | 'not-found'> {
  const calendar = calendarId()
  if (!calendar) throw new Error('Google Calendar is not connected.')
  const cleanId = eventId.trim()
  if (!cleanId) throw new Error('The Content Day event ID is missing.')
  const response = await calendarFetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendar)}/events/${encodeURIComponent(cleanId)}`,
    { method: 'DELETE' },
  )
  if (response.status === 404 || response.status === 410) return 'not-found'
  if (response.status === 204 || response.ok) return 'deleted'
  throw new Error(await calendarError(response))
}

function calendarId(): string {
  return process.env.GOOGLE_CALENDAR_ID?.trim() ?? ''
}

function calendarRefreshToken(): string {
  return process.env.GOOGLE_CALENDAR_REFRESH_TOKEN?.trim() || process.env.GOOGLE_OAUTH_REFRESH_TOKEN?.trim() || ''
}

function overlaps(start: number, end: number, interval: BusyInterval): boolean {
  return start < interval.end && interval.start < end
}

function lisbonInstant(dateKeyValue: string, hours: number, minutes: number): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKeyValue)
  if (!match) throw new Error('Choose an available date.')
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const wall = Date.UTC(year, month - 1, day, hours, minutes)
  const first = wall - lisbonOffset(wall)
  return wall - lisbonOffset(first)
}

function lisbonOffset(instant: number): number {
  const parts = LISBON_PARTS_FORMATTER.formatToParts(new Date(instant))
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value)
  const zoned = Date.UTC(value('year'), value('month') - 1, value('day'), value('hour'), value('minute'), value('second'))
  return zoned - instant
}

type ContentDayEventInput = {
  requestId?: string
  date: string
  company: string
  name: string
  email: string
  plan: string
}

function eventPayload(input: ContentDayEventInput, id?: string): Record<string, unknown> {
  return {
    ...(id ? { id } : {}),
    summary: `Content Day · ${input.company}`,
    description: [
      `The client is ${input.name}.`,
      `The email is ${input.email}.`,
      `The plan is ${input.plan}.`,
      'The hours are 09:00 to 18:00.',
    ].join('\n'),
    start: { dateTime: `${input.date}T09:00:00`, timeZone: TIME_ZONE },
    end: { dateTime: `${input.date}T18:00:00`, timeZone: TIME_ZONE },
    extendedProperties: {
      private: {
        flowRequestId: input.requestId ?? '',
        flowDate: input.date,
      },
    },
  }
}

async function replaceBurnedContentDayEvent(
  eventUrl: string,
  id: string,
  input: ContentDayEventInput,
  payload: Record<string, unknown>,
): Promise<string> {
  const existingRes = await calendarFetch(`${eventUrl}/${encodeURIComponent(id)}`, { method: 'GET' })
  if (existingRes.status === 404 || existingRes.status === 410) {
    return insertContentDayEvent(eventUrl, eventPayload(input))
  }
  if (!existingRes.ok) throw new Error(await calendarError(existingRes))
  const existing = (await existingRes.json()) as CalendarEventResponse
  if (existing.status !== 'cancelled') {
    if (input.requestId && existing.extendedProperties?.private?.flowRequestId === input.requestId) {
      return existing.id || id
    }
    throw new Error('That day is already taken on the calendar.')
  }
  const restoredRes = await calendarFetch(`${eventUrl}/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (restoredRes.ok) {
    const restored = (await restoredRes.json()) as CalendarEventResponse
    return restored.id || id
  }
  if (restoredRes.status === 400 || restoredRes.status === 404 || restoredRes.status === 409 || restoredRes.status === 410) {
    return insertContentDayEvent(eventUrl, eventPayload(input))
  }
  throw new Error(await calendarError(restoredRes))
}

async function insertContentDayEvent(eventUrl: string, payload: Record<string, unknown>): Promise<string> {
  const response = await calendarFetch(eventUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!response.ok) throw new Error(await calendarError(response))
  return readCreatedEventId(response)
}

async function readCreatedEventId(response: Response): Promise<string> {
  const created = (await response.json()) as CalendarEventResponse
  if (!created.id) throw new Error('The Content Day could not be added to Google Calendar.')
  return created.id
}

async function calendarFetch(url: string, init: { method?: string; headers?: HeadersInit; body?: string }): Promise<Response> {
  for (let attempt = 1; attempt <= CALENDAR_MAX_ATTEMPTS; attempt += 1) {
    const token = await calendarAccessToken()
    const headers = new Headers(init.headers)
    headers.set('Authorization', `Bearer ${token}`)
    const response = await fetch(url, { method: init.method, headers, body: init.body })
    if (response.ok || response.status === 404 || response.status === 409 || response.status === 410) return response
    const failure = await classifyCalendarFailure(response)
    if (failure === 'rate-limit' && attempt < CALENDAR_MAX_ATTEMPTS) {
      await response.body?.cancel().catch(() => undefined)
      await delay(calendarRetryDelayMs(attempt))
      continue
    }
    return response
  }
  throw new Error('Google Calendar could not be updated.')
}

function calendarRetryDelayMs(attempt: number): number {
  const base = Math.min(2000, 200 * 2 ** (attempt - 1))
  return base + Math.floor(Math.random() * 100)
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

async function calendarAccessToken(): Promise<string> {
  try {
    const access = await calendarClient().getAccessToken()
    if (!access.token) throw new Error('Google Calendar is not connected.')
    return access.token
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (/invalid_grant/i.test(message)) cachedClient = undefined
    if (/insufficient|scope|unauthorized|invalid_grant/i.test(message)) {
      throw new Error('Google Calendar needs a refresh token with calendar access.')
    }
    throw new Error('Google Calendar is not connected.')
  }
}

function calendarClient(): OAuth2Client {
  if (cachedClient) return cachedClient
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET
  const refreshToken = calendarRefreshToken()
  if (!clientId || !clientSecret || !refreshToken) throw new Error('Google Calendar is not connected.')
  const client = new OAuth2Client({ clientId, clientSecret })
  client.setCredentials({ refresh_token: refreshToken, scope: CALENDAR_SCOPE })
  cachedClient = client
  return client
}

async function calendarError(response: Response): Promise<string> {
  return calendarErrorMessage(await classifyCalendarFailure(response))
}

async function classifyCalendarFailure(response: Response): Promise<CalendarFailure> {
  if (response.status === 429) return 'rate-limit'
  let message = ''
  let reasons: string[] = []
  try {
    const body = (await response.clone().json()) as {
      error?: { message?: string; errors?: Array<{ reason?: string }> }
    }
    message = body.error?.message ?? ''
    reasons = (body.error?.errors ?? []).map((item) => item.reason ?? '').filter(Boolean)
  } catch {
    message = ''
  }
  if (/invalid_grant/i.test(message)) cachedClient = undefined
  if (
    reasons.some((reason) => reason === 'userRateLimitExceeded' || reason === 'rateLimitExceeded') ||
    /userRateLimitExceeded|rateLimitExceeded/i.test(message)
  ) {
    return 'rate-limit'
  }
  if (
    response.status === 401 ||
    /invalid_grant|insufficientPermissions/i.test(message) ||
    reasons.includes('insufficientPermissions')
  ) {
    return 'auth'
  }
  if (response.status === 403) return 'auth'
  return 'other'
}

function calendarErrorMessage(failure: CalendarFailure): string {
  switch (failure) {
    case 'auth':
      return 'Google Calendar needs a refresh token with calendar access.'
    case 'rate-limit':
      return 'Google Calendar is temporarily busy. Try again in a moment.'
    case 'other':
      return 'Google Calendar could not be updated.'
    default: {
      const unexpected: never = failure
      return unexpected
    }
  }
}
