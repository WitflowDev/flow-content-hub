import 'server-only'
import { randomUUID } from 'node:crypto'
import { FieldValue } from 'firebase-admin/firestore'
import {
  isContentDayPlan,
  parseDateKey,
  type ContentDayPlanId,
  type ContentDayRequest,
  type ContentDayRequestStatus,
} from '@/lib/content-day'
import { adminDb } from '@/lib/firebase/admin'

const COLLECTION = 'contentDayRequests'
const RESERVATIONS = 'contentDayReservations'
const DOC_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const CONFIRM_LEASE_MS = 60_000
const LIST_LIMIT = 200

export class ContentDayDateReservedError extends Error {
  constructor() {
    super('That day is no longer available.')
    this.name = 'ContentDayDateReservedError'
  }
}

export type ClaimContentDayResult =
  | { status: 'claimed'; request: ContentDayRequest; claimToken: string; recovered: boolean }
  | { status: 'already-confirmed'; request: ContentDayRequest; eventId: string }
  | { status: 'date-taken'; date: string }
  | { status: 'not-open' }

export async function saveContentDayRequest(input: {
  accountId: string
  name: string
  email: string
  company: string
  plan: ContentDayPlanId
  date: string
}): Promise<ContentDayRequest> {
  const db = adminDb()
  return db.runTransaction(async (tx) => {
    const resSnap = await tx.get(db.collection(RESERVATIONS).doc(input.date))
    if (
      resSnap.exists &&
      reservationBlocksRequest(text(resSnap.get('status')), numberField(resSnap.get('claimedAt')), Date.now())
    ) {
      throw new ContentDayDateReservedError()
    }
    const query = db.collection(COLLECTION).where('accountId', '==', input.accountId).limit(LIST_LIMIT)
    const existing = await tx.get(query)
    const open = existing.docs.find((doc) => text(doc.get('status')) === 'requested')
    const ref = open?.ref ?? db.collection(COLLECTION).doc()
    tx.set(ref, {
      accountId: input.accountId,
      name: input.name,
      email: input.email,
      company: input.company,
      plan: input.plan,
      date: input.date,
      status: 'requested',
      createdAt: FieldValue.serverTimestamp(),
      eventId: '',
    })
    return {
      id: ref.id,
      accountId: input.accountId,
      name: input.name,
      email: input.email,
      company: input.company,
      plan: input.plan,
      date: input.date,
      status: 'requested',
      eventId: '',
      updatedAtMs: Date.now(),
    }
  })
}

export async function listRequestedContentDays(): Promise<ContentDayRequest[]> {
  const snap = await adminDb()
    .collection(COLLECTION)
    .where('status', 'in', ['requested', 'confirming'])
    .limit(LIST_LIMIT)
    .get()
  return snap.docs
    .flatMap((item) => {
      const row = readRequest(item.id, item.data() as Record<string, unknown>)
      return row ? [row] : []
    })
    .sort((a, b) => a.date.localeCompare(b.date))
}

export async function listAccountContentDays(accountId: string): Promise<ContentDayRequest[]> {
  const cleanId = accountId.trim()
  if (!cleanId) return []
  const snap = await adminDb()
    .collection(COLLECTION)
    .where('accountId', '==', cleanId)
    .limit(LIST_LIMIT)
    .get()
  return snap.docs
    .flatMap((item) => {
      const row = readRequest(item.id, item.data() as Record<string, unknown>)
      return row ? [row] : []
    })
    .sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0) || b.date.localeCompare(a.date))
}

export async function listConfirmedContentDays(): Promise<ContentDayRequest[]> {
  const snap = await adminDb()
    .collection(COLLECTION)
    .where('status', 'in', ['confirmed', 'cancelling'])
    .limit(LIST_LIMIT)
    .get()
  return snap.docs
    .flatMap((item) => {
      const row = readRequest(item.id, item.data() as Record<string, unknown>)
      return row ? [row] : []
    })
    .sort((a, b) => a.date.localeCompare(b.date))
}

export async function rejectContentDayRequest(id: string, reason = ''): Promise<'rejected' | 'not-open'> {
  if (!DOC_ID_PATTERN.test(id)) return 'not-open'
  const db = adminDb()
  const ref = db.collection(COLLECTION).doc(id)
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists) return 'not-open'
    const row = readRequest(snap.id, (snap.data() ?? {}) as Record<string, unknown>)
    if (!row || (row.status !== 'requested' && row.status !== 'confirming')) return 'not-open'
    if (row.status === 'confirming') {
      const started = numberField(snap.get('confirmStartedAt'))
      if (reason !== 'date-taken' && started > 0 && Date.now() - started < CONFIRM_LEASE_MS) return 'not-open'
      const resSnap = await tx.get(db.collection(RESERVATIONS).doc(row.date))
      const resStatus = resSnap.exists ? text(resSnap.get('status')) : ''
      const resRequestId = resSnap.exists ? text(resSnap.get('requestId')) : ''
      if (resRequestId === row.id && (resStatus === 'confirmed' || resStatus === 'cancelling')) return 'not-open'
      if (resSnap.exists && resRequestId === row.id && resStatus === 'confirming') tx.delete(resSnap.ref)
    }
    tx.set(
      ref,
      {
        status: 'rejected',
        claimToken: '',
        rejectReason: reason,
        rejectedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    )
    return 'rejected'
  })
}

export async function readContentDayForCancel(id: string): Promise<ContentDayRequest | null> {
  if (!DOC_ID_PATTERN.test(id)) return null
  const snap = await adminDb().collection(COLLECTION).doc(id).get()
  if (!snap.exists) return null
  const row = readRequest(snap.id, (snap.data() ?? {}) as Record<string, unknown>)
  if (!row || (row.status !== 'confirmed' && row.status !== 'cancelling' && row.status !== 'cancelled')) return null
  return row
}

export async function beginContentDayCancellation(id: string, date: string): Promise<void> {
  if (!DOC_ID_PATTERN.test(id) || !parseDateKey(date)) {
    throw new Error('The Content Day could not be removed.')
  }
  const db = adminDb()
  const ref = db.collection(COLLECTION).doc(id)
  const resRef = db.collection(RESERVATIONS).doc(date)
  await db.runTransaction(async (tx) => {
    const [snap, resSnap] = await Promise.all([tx.get(ref), tx.get(resRef)])
    const status = snap.exists ? text(snap.get('status')) : ''
    if (status === 'cancelling' || status === 'cancelled') return
    if (status !== 'confirmed') throw new Error('That confirmed Content Day was not found.')
    if (resSnap.exists && text(resSnap.get('requestId')) !== id) {
      throw new Error('That confirmed Content Day was not found.')
    }
    tx.set(ref, { status: 'cancelling', claimToken: '' }, { merge: true })
    tx.set(
      resRef,
      {
        date,
        status: 'cancelling',
        requestId: id,
        eventId: text(snap.get('eventId')),
        claimToken: '',
      },
      { merge: true },
    )
  })
}

export async function cancelConfirmedContentDayRecord(id: string, date: string): Promise<void> {
  if (!DOC_ID_PATTERN.test(id) || !parseDateKey(date)) return
  const db = adminDb()
  const ref = db.collection(COLLECTION).doc(id)
  const resRef = db.collection(RESERVATIONS).doc(date)
  await db.runTransaction(async (tx) => {
    const [snap, resSnap] = await Promise.all([tx.get(ref), tx.get(resRef)])
    if (snap.exists) {
      tx.set(
        ref,
        {
          status: 'cancelled',
          claimToken: '',
          cancelledAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      )
    }
    if (resSnap.exists && text(resSnap.get('requestId')) === id) {
      tx.delete(resRef)
    }
  })
}

export async function isContentDayDateReserved(date: string, now = Date.now()): Promise<boolean> {
  if (!parseDateKey(date)) return false
  const snap = await adminDb().collection(RESERVATIONS).doc(date).get()
  if (!snap.exists) return false
  return reservationBlocksRequest(text(snap.get('status')), numberField(snap.get('claimedAt')), now)
}

function reservationBlocksRequest(status: string, claimedAt: number, now: number): boolean {
  if (status === 'confirmed' || status === 'cancelling') return true
  if (status === 'confirming') return now - claimedAt < CONFIRM_LEASE_MS
  return false
}

export async function claimContentDayForConfirm(
  id: string,
  options?: { now?: number },
): Promise<ClaimContentDayResult> {
  if (!DOC_ID_PATTERN.test(id)) return { status: 'not-open' }
  const now = options?.now ?? Date.now()
  const db = adminDb()
  const ref = db.collection(COLLECTION).doc(id)
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists) return { status: 'not-open' }
    const row = readRequest(snap.id, (snap.data() ?? {}) as Record<string, unknown>)
    if (!row) return { status: 'not-open' }
    if (row.status === 'cancelling') return { status: 'not-open' }
    if (row.status === 'confirmed') {
      return { status: 'already-confirmed', request: row, eventId: text(snap.get('eventId')) }
    }

    const resRef = db.collection(RESERVATIONS).doc(row.date)
    const resSnap = await tx.get(resRef)
    if (resSnap.exists) {
      const resStatus = text(resSnap.get('status'))
      const resRequestId = text(resSnap.get('requestId'))
      const resEventId = text(resSnap.get('eventId'))
      const resClaimedAt = numberField(resSnap.get('claimedAt'))

      if (resStatus === 'cancelling') return { status: 'date-taken', date: row.date }

      if (resStatus === 'confirmed') {
        if (resRequestId === row.id) {
          tx.set(
            ref,
            {
              status: 'confirmed',
              eventId: resEventId,
              claimToken: '',
              confirmedAt: FieldValue.serverTimestamp(),
            },
            { merge: true },
          )
          return {
            status: 'already-confirmed',
            request: { ...row, status: 'confirmed' },
            eventId: resEventId,
          }
        }
        return { status: 'date-taken', date: row.date }
      }

      if (resStatus === 'confirming' && now - resClaimedAt < CONFIRM_LEASE_MS) {
        return resRequestId === row.id ? { status: 'not-open' } : { status: 'date-taken', date: row.date }
      }
    }

    const claimToken = randomUUID()
    tx.set(
      resRef,
      {
        date: row.date,
        status: 'confirming',
        requestId: row.id,
        claimToken,
        claimedAt: now,
        eventId: '',
      },
      { merge: true },
    )
    tx.set(
      ref,
      {
        status: 'confirming',
        claimToken,
        confirmStartedAt: now,
      },
      { merge: true },
    )
    return {
      status: 'claimed',
      request: { ...row, status: 'confirming' },
      claimToken,
      recovered: row.status === 'confirming',
    }
  })
}

export async function releaseContentDayClaim(id: string, date: string, claimToken: string): Promise<void> {
  if (!DOC_ID_PATTERN.test(id) || !parseDateKey(date) || !claimToken) return
  const db = adminDb()
  const ref = db.collection(COLLECTION).doc(id)
  const resRef = db.collection(RESERVATIONS).doc(date)
  await db.runTransaction(async (tx) => {
    const [snap, resSnap] = await Promise.all([tx.get(ref), tx.get(resRef)])
    if (snap.exists && snap.get('status') === 'confirming' && text(snap.get('claimToken')) === claimToken) {
      tx.set(ref, { status: 'requested', claimToken: '' }, { merge: true })
    }
    if (
      resSnap.exists &&
      resSnap.get('status') === 'confirming' &&
      text(resSnap.get('requestId')) === id &&
      text(resSnap.get('claimToken')) === claimToken
    ) {
      tx.delete(resRef)
    }
  })
}

export async function requestedContentDay(id: string): Promise<ContentDayRequest | null> {
  if (!DOC_ID_PATTERN.test(id)) return null
  const snap = await adminDb().collection(COLLECTION).doc(id).get()
  if (!snap.exists) return null
  const row = readRequest(snap.id, (snap.data() ?? {}) as Record<string, unknown>)
  if (!row || row.status !== 'requested') return null
  return row
}

export async function markContentDayConfirmed(
  id: string,
  date: string,
  eventId: string,
  claimToken?: string,
): Promise<void> {
  if (!DOC_ID_PATTERN.test(id) || !parseDateKey(date)) {
    throw new Error('The Content Day confirmation could not be saved.')
  }
  const db = adminDb()
  const ref = db.collection(COLLECTION).doc(id)
  const resRef = db.collection(RESERVATIONS).doc(date)
  await db.runTransaction(async (tx) => {
    const [snap, resSnap] = await Promise.all([tx.get(ref), tx.get(resRef)])
    if (claimToken) {
      const reqToken = snap.exists ? text(snap.get('claimToken')) : ''
      const resToken = resSnap.exists ? text(resSnap.get('claimToken')) : ''
      if ((snap.exists && reqToken && reqToken !== claimToken) || (resSnap.exists && resToken && resToken !== claimToken)) {
        throw new Error('The Content Day confirmation could not be saved.')
      }
    }
    tx.set(
      ref,
      {
        status: 'confirmed',
        eventId,
        claimToken: '',
        confirmedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    )
    tx.set(
      resRef,
      {
        date,
        status: 'confirmed',
        requestId: id,
        eventId,
        claimToken: '',
        confirmedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    )
  })
}

function readRequest(id: string, data: Record<string, unknown>): ContentDayRequest | null {
  const plan = text(data.plan)
  const date = text(data.date)
  const status = text(data.status)
  if (!isContentDayPlan(plan) || !parseDateKey(date)) return null
  if (!isRequestStatus(status)) return null
  const name = text(data.name)
  const email = text(data.email)
  const company = text(data.company)
  const accountId = text(data.accountId)
  if (!name || !email || !company || !accountId) return null
  const updatedAtMs = Math.max(
    timestampMs(data.cancelledAt),
    timestampMs(data.rejectedAt),
    timestampMs(data.confirmedAt),
    timestampMs(data.createdAt),
  )
  return { id, accountId, name, email, company, plan, date, status, eventId: text(data.eventId), updatedAtMs }
}

function isRequestStatus(value: string): value is ContentDayRequestStatus {
  switch (value) {
    case 'requested':
    case 'confirming':
    case 'confirmed':
    case 'cancelling':
    case 'rejected':
    case 'cancelled':
      return true
    default:
      return false
  }
}

function timestampMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (value instanceof Date) return value.getTime()
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    const ms = (value as { toMillis: () => number }).toMillis()
    return Number.isFinite(ms) ? ms : 0
  }
  return 0
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function numberField(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
