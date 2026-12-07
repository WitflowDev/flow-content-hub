'use server'

import { revalidatePath } from 'next/cache'
import { invalidateContentDayAvailabilityCache } from '@/lib/calendar/availability-cache'
import {
  busyContentDayKeys,
  contentDayCalendarConfigured,
  contentDayEventId,
  createContentDayEvent,
  deleteContentDayEvent,
  getContentDayEvent,
} from '@/lib/calendar/content-day'
import { canRequestContentDay, contentDayPlans, firstContentDay, parseDateKey } from '@/lib/content-day'
import {
  beginContentDayCancellation,
  cancelConfirmedContentDayRecord,
  claimContentDayForConfirm,
  markContentDayConfirmed,
  readContentDayForCancel,
  rejectContentDayRequest,
  releaseContentDayClaim,
} from '@/lib/content-day-requests'
import { requireAdmin } from '@/lib/auth/admin'

type Result = { ok: true } | { ok: false; message: string }

function revalidateContentDayViews(): void {
  try {
    revalidatePath('/admin')
    revalidatePath('/content-day')
  } catch {
    // Ignore when executed outside a Next.js request context (e.g. unit tests).
  }
}

function confirmedResult(): Result {
  invalidateContentDayAvailabilityCache()
  revalidateContentDayViews()
  return { ok: true }
}

async function rejectTakenDate(id: string): Promise<Result> {
  await rejectContentDayRequest(id, 'date-taken').catch(() => undefined)
  return { ok: false, message: 'That day is already taken on the calendar.' }
}

export async function confirmContentDay(input: { id: string }): Promise<Result> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, message: 'Only an admin can confirm a Content Day.' }
  if (!contentDayCalendarConfigured()) {
    return { ok: false, message: 'Google Calendar is not connected yet.' }
  }

  const claim = await claimContentDayForConfirm(input.id)
  if (claim.status === 'already-confirmed') return confirmedResult()
  if (claim.status === 'date-taken') return rejectTakenDate(input.id)
  if (claim.status === 'not-open') {
    return { ok: false, message: 'That Content Day request is no longer open.' }
  }

  const { request, claimToken } = claim
  const date = parseDateKey(request.date)
  if (!date || !canRequestContentDay(date, firstContentDay().minDate)) {
    await releaseContentDayClaim(request.id, request.date, claimToken).catch(() => undefined)
    return { ok: false, message: 'That date can no longer be booked.' }
  }

  let createdEventId = ''
  try {
    const existing = await getContentDayEvent(request.date)
    if (existing) {
      if (existing.requestId === request.id) {
        createdEventId = existing.id
        await markContentDayConfirmed(request.id, request.date, existing.id, claimToken)
        return confirmedResult()
      }
      await releaseContentDayClaim(request.id, request.date, claimToken).catch(() => undefined)
      return rejectTakenDate(request.id)
    }

    const busy = await busyContentDayKeys(request.date, request.date)
    if (busy.includes(request.date)) {
      await releaseContentDayClaim(request.id, request.date, claimToken).catch(() => undefined)
      return rejectTakenDate(request.id)
    }

    createdEventId = await createContentDayEvent({
      requestId: request.id,
      date: request.date,
      company: request.company,
      name: request.name,
      email: request.email,
      plan: contentDayPlans[request.plan].name,
    })
    await markContentDayConfirmed(request.id, request.date, createdEventId, claimToken)
    return confirmedResult()
  } catch (error) {
    if (!createdEventId) {
      const existing = await getContentDayEvent(request.date).catch(() => null)
      if (existing && existing.requestId === request.id) {
        try {
          await markContentDayConfirmed(request.id, request.date, existing.id, claimToken)
          return confirmedResult()
        } catch {
          // Leave in confirming so a retry can reconcile without reopening the slot.
        }
      } else if (!existing) {
        await releaseContentDayClaim(request.id, request.date, claimToken).catch(() => undefined)
      }
    }
    const message = error instanceof Error ? error.message : ''
    if (message.length > 0 && message.length <= 180) return { ok: false, message }
    return { ok: false, message: 'The Content Day could not be added to Google Calendar.' }
  }
}

export async function rejectContentDay(input: { id: string }): Promise<Result> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, message: 'Only an admin can reject a Content Day request.' }
  const outcome = await rejectContentDayRequest(input.id)
  if (outcome !== 'rejected') {
    return { ok: false, message: 'That Content Day request is no longer open.' }
  }
  revalidateContentDayViews()
  return { ok: true }
}

export async function deleteContentDay(input: { id: string }): Promise<Result> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, message: 'Only an admin can delete a Content Day.' }
  const row = await readContentDayForCancel(input.id)
  if (!row) {
    return { ok: false, message: 'That confirmed Content Day was not found.' }
  }
  const eventId = row.eventId || contentDayEventId(row.date)
  const calendarReady = contentDayCalendarConfigured()
  if (!calendarReady && row.eventId) {
    return { ok: false, message: 'Google Calendar is not connected yet.' }
  }
  if (row.status === 'confirmed') {
    try {
      await beginContentDayCancellation(row.id, row.date)
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      if (message.length > 0 && message.length <= 180) return { ok: false, message }
      return { ok: false, message: 'The Content Day could not be removed.' }
    }
  }
  let removedEvent = false
  if (calendarReady) {
    try {
      await deleteContentDayEvent(eventId)
      removedEvent = true
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      if (message.length > 0 && message.length <= 180) return { ok: false, message }
      return { ok: false, message: 'The Content Day could not be removed from Google Calendar.' }
    }
  }

  try {
    await cancelConfirmedContentDayRecord(row.id, row.date)
  } catch (error) {
    if (!removedEvent) {
      const message = error instanceof Error ? error.message : ''
      if (message.length > 0 && message.length <= 180) return { ok: false, message }
      return { ok: false, message: 'The Content Day could not be removed.' }
    }
    try {
      await cancelConfirmedContentDayRecord(row.id, row.date)
    } catch {
      return { ok: false, message: 'The Content Day could not be removed.' }
    }
  }
  invalidateContentDayAvailabilityCache()
  revalidateContentDayViews()
  return { ok: true }
}
