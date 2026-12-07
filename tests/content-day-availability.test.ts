import { beforeEach, expect, test, vi } from 'vitest'
import { GET } from '@/app/api/content-day/availability/route'
import { getCachedBusyContentDayKeys } from '@/lib/calendar/availability-cache'
import { contentDayCalendarConfigured } from '@/lib/calendar/content-day'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/calendar/availability-cache', () => ({
  getCachedBusyContentDayKeys: vi.fn(),
}))
vi.mock('@/lib/calendar/content-day', () => ({
  contentDayCalendarConfigured: vi.fn(),
}))

const SHARED_CACHE = 'public, s-maxage=60, stale-while-revalidate=120'

beforeEach(() => {
  vi.clearAllMocks()
})

test('availability 200 responses are shared for 60s and errors stay uncached', async () => {
  vi.mocked(contentDayCalendarConfigured).mockReturnValue(true)
  vi.mocked(getCachedBusyContentDayKeys).mockResolvedValue(['2026-06-02'])

  const ok = await GET(new Request('http://localhost/api/content-day/availability?from=2026-06-01&to=2026-06-03'))
  expect(ok.status).toBe(200)
  expect(ok.headers.get('Cache-Control')).toBe(SHARED_CACHE)
  await expect(ok.json()).resolves.toEqual({ configured: true, busy: ['2026-06-02'] })

  vi.mocked(contentDayCalendarConfigured).mockReturnValue(false)
  const unconfigured = await GET(new Request('http://localhost/api/content-day/availability?from=2026-06-01&to=2026-06-03'))
  expect(unconfigured.status).toBe(200)
  expect(unconfigured.headers.get('Cache-Control')).toBe(SHARED_CACHE)

  const invalid = await GET(new Request('http://localhost/api/content-day/availability?from=nope&to=2026-06-03'))
  expect(invalid.status).toBe(400)
  expect(invalid.headers.get('Cache-Control')).toBe('no-store')

  vi.mocked(contentDayCalendarConfigured).mockReturnValue(true)
  vi.mocked(getCachedBusyContentDayKeys).mockRejectedValue(new Error('calendar down'))
  const failed = await GET(new Request('http://localhost/api/content-day/availability?from=2026-06-01&to=2026-06-03'))
  expect(failed.status).toBe(503)
  expect(failed.headers.get('Cache-Control')).toBe('no-store')
})
