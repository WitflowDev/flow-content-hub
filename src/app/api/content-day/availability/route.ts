import { NextResponse } from 'next/server'
import { getCachedBusyContentDayKeys } from '@/lib/calendar/availability-cache'
import { contentDayCalendarConfigured } from '@/lib/calendar/content-day'
import { parseDateKey } from '@/lib/content-day'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_SPAN_DAYS = 370
const AVAILABILITY_CACHE = 'public, s-maxage=60, stale-while-revalidate=120'
const NO_STORE = 'no-store'

export async function GET(request: Request) {
  const url = new URL(request.url)
  const from = url.searchParams.get('from') ?? ''
  const to = url.searchParams.get('to') ?? ''
  const start = parseDateKey(from)
  const end = parseDateKey(to)
  if (!start || !end || end < start) {
    return NextResponse.json(
      { error: 'That date range is not available.' },
      { status: 400, headers: { 'Cache-Control': NO_STORE } },
    )
  }
  const spanDays = Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000))
  if (spanDays > MAX_SPAN_DAYS) {
    return NextResponse.json(
      { error: 'That date range is too wide.' },
      { status: 400, headers: { 'Cache-Control': NO_STORE } },
    )
  }
  if (!contentDayCalendarConfigured()) {
    return NextResponse.json({ configured: false, busy: [] }, { headers: { 'Cache-Control': AVAILABILITY_CACHE } })
  }

  try {
    const busy = await getCachedBusyContentDayKeys(from, to)
    return NextResponse.json({ configured: true, busy }, { headers: { 'Cache-Control': AVAILABILITY_CACHE } })
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Google Calendar availability could not be read.')
    return NextResponse.json(
      { error: 'Google Calendar availability could not be read.' },
      { status: 503, headers: { 'Cache-Control': NO_STORE } },
    )
  }
}
