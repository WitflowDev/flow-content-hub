import 'server-only'
import { randomUUID } from 'node:crypto'
import type { DocumentSnapshot } from 'firebase-admin/firestore'
import { adminDb } from '@/lib/firebase/admin'

export const JOB_KINDS = ['sync-library', 'warm-thumbnails', 'collection-zip', 'press-kit'] as const

export type JobKind = (typeof JOB_KINDS)[number]
export type JobStatus = 'queued' | 'running' | 'done' | 'error'

export type JobRecord = {
  id: string
  kind: JobKind
  folderId: string
  uid: string
  collectionId: string
  fileIds: string[]
  status: JobStatus
  attempts: number
  runAt: number
  leaseUntil: number
  leaseToken: string
  rerunRequested: boolean
  warmCursor: number
  error: string
  filePath: string
}

const MAX_ATTEMPTS = 3
export const LEASE_MS = 5 * 60 * 1000
// Stay under the lease so a platform kill cannot overlap the next claim.
export const CRON_MAX_DURATION_SECONDS = 240
export const CRON_TIME_BUDGET_MS = 210_000
const JOB_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

export async function enqueueJob(input: {
  kind: JobKind
  folderId: string
  uid: string
  collectionId?: string
  fileIds?: string[]
  requestRerunIfRunning?: boolean
  warmCursor?: number
}): Promise<string> {
  const db = adminDb()
  const fixed = input.kind === 'collection-zip' || input.kind === 'press-kit' ? '' : `${input.kind}_${input.folderId}`
  const ref = fixed ? db.collection('jobs').doc(fixed) : db.collection('jobs').doc()

  const payload = {
    kind: input.kind,
    folderId: input.folderId,
    uid: input.uid,
    collectionId: input.collectionId ?? '',
    fileIds: input.fileIds ?? [],
    status: 'queued' as const,
    attempts: 0,
    runAt: Date.now(),
    leaseUntil: 0,
    leaseToken: '',
    rerunRequested: false,
    warmCursor: typeof input.warmCursor === 'number' && input.warmCursor >= 0 ? input.warmCursor : 0,
    error: '',
    filePath: '',
  }

  if (!fixed) {
    await ref.set(payload)
    return ref.id
  }

  await db.runTransaction(async (tx) => {
    const existing = await tx.get(ref)
    if (!existing.exists) {
      tx.set(ref, payload)
      return
    }
    const status = existing.get('status')
    const leaseUntil = numberField(existing.get('leaseUntil'))
    const now = Date.now()
    if (status === 'queued') {
      const patch: Record<string, unknown> = { runAt: payload.runAt }
      if (typeof input.warmCursor === 'number' && input.warmCursor >= 0) patch.warmCursor = input.warmCursor
      tx.update(ref, patch)
      return
    }
    if (status === 'running' && leaseUntil > now) {
      if (input.kind === 'sync-library' || input.requestRerunIfRunning === true) {
        tx.update(ref, { rerunRequested: true })
      }
      return
    }
    if (status === 'running') return
    tx.set(ref, payload)
  })
  return ref.id
}

export async function claimJob(): Promise<JobRecord | null> {
  const db = adminDb()
  const now = Date.now()
  const [waitingSnap, runningSnap] = await Promise.all([
    db.collection('jobs').where('status', '==', 'queued').where('runAt', '<=', now).orderBy('runAt', 'asc').limit(10).get(),
    db
      .collection('jobs')
      .where('status', '==', 'running')
      .where('leaseUntil', '<=', now)
      .orderBy('leaseUntil', 'asc')
      .limit(10)
      .get(),
  ])

  for (const candidate of [...waitingSnap.docs, ...runningSnap.docs]) {
    const claimed = await claimSpecificJob(candidate.id)
    if (claimed) return claimed
  }
  return null
}

export async function claimSpecificJob(id: string): Promise<JobRecord | null> {
  if (!JOB_ID_PATTERN.test(id)) return null
  const db = adminDb()
  const ref = db.collection('jobs').doc(id)
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists) return null
    const now = Date.now()
    const status = snap.get('status')
    const runAt = numberField(snap.get('runAt'))
    const leaseUntil = numberField(snap.get('leaseUntil'))
    const isQueuedReady = status === 'queued' && runAt <= now
    const isExpiredRunning = status === 'running' && leaseUntil <= now
    if (!isQueuedReady && !isExpiredRunning) return null
    const attempts = numberField(snap.get('attempts'))
    if (attempts >= MAX_ATTEMPTS) {
      tx.update(snap.ref, {
        status: 'error',
        error: 'The job exceeded its retry limit.',
        leaseUntil: 0,
        leaseToken: '',
      })
      return null
    }
    const nextAttempts = attempts + 1
    const nextLease = now + LEASE_MS
    const leaseToken = randomUUID()
    tx.update(snap.ref, {
      status: 'running',
      attempts: nextAttempts,
      leaseUntil: nextLease,
      leaseToken,
      rerunRequested: false,
    })
    return toRecord(snap.id, snap, {
      status: 'running',
      attempts: nextAttempts,
      leaseUntil: nextLease,
      leaseToken,
      rerunRequested: false,
    })
  })
}

export async function renewJobLease(
  id: string,
  leaseToken: string,
  extraFields?: { warmCursor?: number },
): Promise<boolean> {
  if (!JOB_ID_PATTERN.test(id) || !leaseToken) return false
  const db = adminDb()
  const ref = db.collection('jobs').doc(id)
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists) return false
    if (snap.get('status') !== 'running' || text(snap.get('leaseToken')) !== leaseToken) {
      return false
    }
    const patch: Record<string, unknown> = { leaseUntil: Date.now() + LEASE_MS }
    if (typeof extraFields?.warmCursor === 'number' && extraFields.warmCursor >= 0) {
      patch.warmCursor = extraFields.warmCursor
    }
    tx.update(ref, patch)
    return true
  })
}

export async function completeJob(
  id: string,
  leaseToken: string,
  filePath = '',
): Promise<{ applied: boolean; rerunQueued: boolean }> {
  if (!JOB_ID_PATTERN.test(id) || !leaseToken) return { applied: false, rerunQueued: false }
  const db = adminDb()
  const ref = db.collection('jobs').doc(id)
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists) return { applied: false, rerunQueued: false }
    if (snap.get('status') !== 'running' || text(snap.get('leaseToken')) !== leaseToken) {
      return { applied: false, rerunQueued: false }
    }
    if (snap.get('rerunRequested') === true) {
      tx.update(ref, {
        status: 'queued',
        error: '',
        filePath: '',
        leaseUntil: 0,
        leaseToken: '',
        attempts: 0,
        rerunRequested: false,
        runAt: Date.now(),
      })
      return { applied: true, rerunQueued: true }
    }
    tx.update(ref, {
      status: 'done',
      error: '',
      filePath,
      leaseUntil: 0,
      leaseToken: '',
      rerunRequested: false,
      warmCursor: 0,
      finishedAt: Date.now(),
    })
    return { applied: true, rerunQueued: false }
  })
}

export async function requeueJob(
  id: string,
  leaseToken: string,
  delayMs = 1000,
  warmCursor?: number,
): Promise<boolean> {
  if (!JOB_ID_PATTERN.test(id) || !leaseToken) return false
  const db = adminDb()
  const ref = db.collection('jobs').doc(id)
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists) return false
    if (snap.get('status') !== 'running' || text(snap.get('leaseToken')) !== leaseToken) {
      return false
    }
    const patch: Record<string, unknown> = {
      status: 'queued',
      error: '',
      leaseUntil: 0,
      leaseToken: '',
      attempts: 0,
      runAt: Date.now() + delayMs,
    }
    if (typeof warmCursor === 'number' && warmCursor >= 0) {
      patch.warmCursor = warmCursor
    }
    tx.update(ref, patch)
    return true
  })
}

export async function failJob(id: string, leaseToken: string, attempts: number, error: unknown): Promise<boolean> {
  if (!JOB_ID_PATTERN.test(id) || !leaseToken) return false
  const message = error instanceof Error ? error.message : 'The job failed.'
  const again = attempts < MAX_ATTEMPTS
  const db = adminDb()
  const ref = db.collection('jobs').doc(id)
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists) return false
    if (snap.get('status') !== 'running' || text(snap.get('leaseToken')) !== leaseToken) {
      return false
    }
    tx.update(ref, {
      status: again ? 'queued' : 'error',
      error: message,
      leaseUntil: 0,
      leaseToken: '',
      runAt: Date.now() + attempts * 30_000,
    })
    return true
  })
}

export async function readJob(id: string): Promise<JobRecord | null> {
  if (!JOB_ID_PATTERN.test(id)) return null
  const snap = await adminDb().collection('jobs').doc(id).get()
  if (!snap.exists) return null
  return toRecord(snap.id, snap, {
    status: jobStatus(snap.get('status')),
    attempts: numberField(snap.get('attempts')),
    leaseUntil: numberField(snap.get('leaseUntil')),
    leaseToken: text(snap.get('leaseToken')),
    rerunRequested: snap.get('rerunRequested') === true,
  })
}

function toRecord(
  id: string,
  snap: DocumentSnapshot,
  overrides: {
    status: JobStatus
    attempts: number
    leaseUntil: number
    leaseToken: string
    rerunRequested: boolean
  },
): JobRecord | null {
  const kind = snap.get('kind')
  if (!isJobKind(kind)) return null
  const fileIds = snap.get('fileIds')
  return {
    id,
    kind,
    folderId: text(snap.get('folderId')),
    uid: text(snap.get('uid')),
    collectionId: text(snap.get('collectionId')),
    fileIds: Array.isArray(fileIds) ? fileIds.filter((item): item is string => typeof item === 'string') : [],
    status: overrides.status,
    attempts: overrides.attempts,
    runAt: numberField(snap.get('runAt')),
    leaseUntil: overrides.leaseUntil,
    leaseToken: overrides.leaseToken,
    rerunRequested: overrides.rerunRequested,
    warmCursor: numberField(snap.get('warmCursor')),
    error: text(snap.get('error')),
    filePath: text(snap.get('filePath')),
  }
}

function isJobKind(value: unknown): value is JobKind {
  return typeof value === 'string' && (JOB_KINDS as readonly string[]).includes(value)
}

function jobStatus(value: unknown): JobStatus {
  switch (value) {
    case 'queued':
    case 'running':
    case 'done':
    case 'error':
      return value
    default:
      return 'error'
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function numberField(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
