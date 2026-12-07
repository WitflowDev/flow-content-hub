import { beforeEach, expect, test, vi } from 'vitest'
import { POST } from '@/app/api/content-day/requests/route'
import { busyContentDayKeys, contentDayCalendarConfigured } from '@/lib/calendar/content-day'
import { dateKey, firstContentDay } from '@/lib/content-day'
import { isContentDayDateReserved, saveContentDayRequest } from '@/lib/content-day-requests'
import { getSessionUser } from '@/lib/firebase/session'
import { reportError } from '@/lib/observe'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/firebase/session', () => ({
  getSessionUser: vi.fn(),
}))
vi.mock('@/lib/calendar/content-day', () => ({
  busyContentDayKeys: vi.fn(),
  contentDayCalendarConfigured: vi.fn(),
}))
vi.mock('@/lib/content-day-requests', () => ({
  isContentDayDateReserved: vi.fn(),
  saveContentDayRequest: vi.fn(),
}))
vi.mock('@/lib/observe', () => ({
  reportError: vi.fn(),
}))

const bookingDate = dateKey(firstContentDay(new Date('2026-12-07T12:00:00Z')).date)

function bookingRequest(): Request {
  return new Request('http://localhost/api/content-day/requests', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      company: 'Flow',
      plan: 'monthly',
      date: bookingDate,
    }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getSessionUser).mockResolvedValue({ uid: 'user1234567890', email: 'ada@example.com' })
  vi.mocked(isContentDayDateReserved).mockResolvedValue(false)
})

test('POST /api/content-day/requests reports a Calendar failure before answering the client', async () => {
  vi.mocked(contentDayCalendarConfigured).mockReturnValue(true)
  vi.mocked(busyContentDayKeys).mockRejectedValue(new Error('calendar down'))

  const response = await POST(bookingRequest())

  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({ error: 'Google Calendar availability could not be read.' })
  expect(reportError).toHaveBeenCalledWith('content-day.calendar', expect.any(Error))
  expect(saveContentDayRequest).not.toHaveBeenCalled()
})

test('POST /api/content-day/requests reports a Firestore failure before answering the client', async () => {
  vi.mocked(contentDayCalendarConfigured).mockReturnValue(false)
  vi.mocked(saveContentDayRequest).mockRejectedValue(new Error('firestore down'))

  const response = await POST(bookingRequest())

  expect(response.status).toBe(500)
  expect(await response.json()).toEqual({ error: 'The request could not be saved.' })
  expect(reportError).toHaveBeenCalledWith('content-day.save', expect.any(Error))
})
