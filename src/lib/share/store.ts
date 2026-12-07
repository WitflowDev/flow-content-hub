import 'server-only'
import { randomBytes } from 'node:crypto'
import { cache } from 'react'
import { FieldValue, Timestamp } from 'firebase-admin/firestore'
import { isDriveFileId } from '@/lib/drive/ids'
import { adminDb } from '@/lib/firebase/admin'
import { isShareToken, resolveSharedFolder, shareExpiresAtMs } from '@/lib/share/policy'

export { isShareToken } from '@/lib/share/policy'

export type ShareRecord = {
  folderId: string
  ownerId: string
  expiresAtMs: number | null
}

export async function ensureCollectionShare(folderId: string, days: number): Promise<string> {
  if (!isDriveFileId(folderId)) throw new Error('That collection is not available.')
  const expiresAt = Timestamp.fromMillis(shareExpiresAtMs(days, Date.now()))
  const collection = adminDb().collection('collections').doc(folderId)
  const token = await adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(collection)
    const saved = snap.get('shareToken')
    if (typeof saved === 'string' && isShareToken(saved)) {
      tx.set(adminDb().collection('shares').doc(saved), { folderId, expiresAt }, { merge: true })
      return saved
    }
    const created = randomBytes(32).toString('base64url')
    tx.set(adminDb().collection('shares').doc(created), {
      folderId,
      createdAt: FieldValue.serverTimestamp(),
      expiresAt,
    })
    tx.set(collection, { shareToken: created, driveFolderId: folderId }, { merge: true })
    return created
  })
  return token
}

const fetchShare = cache(async function fetchShare(token: string): Promise<ShareRecord | null> {
  const saved = await adminDb().collection('shares').doc(token).get()
  const shareFolderId = saved.get('folderId')
  if (!saved.exists || typeof shareFolderId !== 'string' || !isDriveFileId(shareFolderId)) return null
  const collection = await adminDb().collection('collections').doc(shareFolderId).get()
  const expiresAtMs = expiryMillis(saved.get('expiresAt'))
  const folderId = resolveSharedFolder({
    token,
    shareFolderId,
    collectionToken: collection.get('shareToken'),
    published: collection.get('published'),
    expiresAtMs,
    nowMs: Date.now(),
  })
  if (!folderId) return null
  const profileId = collection.get('profileId')
  return {
    folderId,
    ownerId: typeof profileId === 'string' ? profileId : '',
    expiresAtMs,
  }
})

export async function readShare(token: string): Promise<ShareRecord | null> {
  if (!isShareToken(token)) return null
  return fetchShare(token)
}

function expiryMillis(value: unknown): number | null {
  if (value == null) return null
  if (value instanceof Timestamp) return value.toMillis()
  if (typeof value === 'object') {
    const record = value as { seconds?: unknown; nanoseconds?: unknown }
    const seconds = record.seconds
    const nanoseconds = record.nanoseconds
    if (typeof seconds === 'number' && Number.isFinite(seconds)) {
      const nanos = typeof nanoseconds === 'number' && Number.isFinite(nanoseconds) ? nanoseconds : 0
      return seconds * 1000 + Math.floor(nanos / 1_000_000)
    }
  }
  return 0
}
