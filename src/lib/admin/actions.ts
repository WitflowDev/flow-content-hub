'use server'

import { createHash } from 'node:crypto'
import { after } from 'next/server'
import { FieldValue } from 'firebase-admin/firestore'
import { formatVariantId } from '@/data/exports'
import { isServiceRequestStatus } from '@/lib/admin/types'
import { requireAdmin } from '@/lib/auth/admin'
import { isDriveFileId, listContainedMedia, readDirectChildFolder, readFileInFolder, readFolderName } from '@/lib/drive/client'
import { readCollectionRecords, writeCollectionState } from '@/lib/drive/publish'
import { adminDb } from '@/lib/firebase/admin'
import { readUserProfile } from '@/lib/firebase/profile'
import { getSessionUser } from '@/lib/firebase/session'
import { drainJob } from '@/lib/jobs/loop'
import { enqueueJob } from '@/lib/jobs/queue'
import { syncAccountNotices } from '@/lib/notifications/sync'
import { reportError } from '@/lib/observe'
import { formatPhone } from '@/lib/phone/countries'
import { isServiceName } from '@/lib/requests/services'

const MESSAGE_LIMIT = 1000
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/

export async function submitServiceRequest(input: {
  service: string
  message: string
  phoneIso: string
  phoneNumber: string
  assetFileId: string
  idempotencyKey?: string
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const user = await getSessionUser()
  if (!user) return { ok: false, message: 'Sign in before sending a message.' }
  if (!input || typeof input !== 'object') {
    return { ok: false, message: 'That request could not be sent.' }
  }
  if (
    typeof input.service !== 'string' ||
    typeof input.message !== 'string' ||
    typeof input.phoneIso !== 'string' ||
    typeof input.phoneNumber !== 'string' ||
    typeof input.assetFileId !== 'string' ||
    (input.idempotencyKey !== undefined && typeof input.idempotencyKey !== 'string')
  ) {
    return { ok: false, message: 'That request could not be sent.' }
  }
  const rawKey = input.idempotencyKey !== undefined ? input.idempotencyKey.trim() : ''
  if (rawKey && !IDEMPOTENCY_KEY.test(rawKey)) {
    return { ok: false, message: 'That request could not be sent.' }
  }
  if (!isServiceName(input.service)) return { ok: false, message: 'Choose a service.' }
  const message = input.message.trim()
  if (!message) return { ok: false, message: 'Tell us what you need.' }
  if (message.length > MESSAGE_LIMIT) return { ok: false, message: 'Use a shorter message.' }
  const phone = formatPhone(input.phoneIso, input.phoneNumber)
  if (phone === null) return { ok: false, message: 'Enter a valid phone number, or leave it blank.' }
  if (input.assetFileId.length > 128) return { ok: false, message: 'That asset is not in your library.' }

  const profile = await readUserProfile(user.uid)
  const asset = await requestAsset(profile?.driveFolderId ?? '', input.assetFileId.trim())
  if (!asset.ok) return asset
  const docData = {
    userId: user.uid,
    email: user.email ?? profile?.email ?? '',
    name: profile?.name ?? '',
    companyName: profile?.companyName ?? '',
    service: input.service,
    message,
    phone,
    assetFileId: asset.fileId,
    assetTitle: asset.title,
    assetFolderId: asset.folderId,
    status: 'new',
    createdAt: FieldValue.serverTimestamp(),
  }
  try {
    const requests = adminDb().collection('requests')
    if (rawKey) {
      const docId = createHash('sha256').update(`${user.uid}:${rawKey}`).digest('hex').slice(0, 40)
      await requests.doc(docId).create(docData)
    } else {
      await requests.add(docData)
    }
    return { ok: true }
  } catch (error) {
    if (rawKey && isAlreadyExistsError(error)) return { ok: true }
    reportError('requests.submit', error)
    return { ok: false, message: 'Could not send your request. Please try again.' }
  }
}

export async function setRequestStatus(input: {
  id: string
  status: string
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, message: 'Only an admin can update a request.' }
  if (!input || typeof input !== 'object' || typeof input.id !== 'string' || typeof input.status !== 'string') {
    return { ok: false, message: 'That request could not be updated.' }
  }
  if (!isDocId(input.id) || !isServiceRequestStatus(input.status)) {
    return { ok: false, message: 'That request could not be updated.' }
  }
  const ref = adminDb().collection('requests').doc(input.id)
  const existing = await ref.get()
  if (!existing.exists) return { ok: false, message: 'That request could not be updated.' }
  await ref.update({ status: input.status })
  return { ok: true }
}

export async function setCollectionPublished(input: {
  accountId: string
  folderId: string
  published: boolean
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const admin = await requireAdmin()
  if (!admin) return { ok: false, message: 'Only an admin can publish a collection.' }
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.accountId !== 'string' ||
    typeof input.folderId !== 'string' ||
    typeof input.published !== 'boolean'
  ) {
    return { ok: false, message: 'That collection could not be updated.' }
  }
  if (!isDocId(input.accountId) || !isDriveFileId(input.folderId)) {
    return { ok: false, message: 'That collection could not be updated.' }
  }

  const profile = await readUserProfile(input.accountId)
  if (!profile?.driveFolderId) return { ok: false, message: 'This account has no Drive folder.' }
  try {
    await readFolderName(profile.driveFolderId)
  } catch {
    return { ok: false, message: 'This account has no Drive folder.' }
  }
  const folder = await readDirectChildFolder(profile.driveFolderId, input.folderId)
  if (!folder) return { ok: false, message: 'That collection is not in this client folder.' }

  const before = await readCollectionRecords([folder.id])
  const wasPublished = before.get(folder.id)?.published === true
  await writeCollectionState({
    folderId: folder.id,
    accountId: input.accountId,
    title: folder.name,
    published: input.published,
  })
  if (input.published && !wasPublished) {
    const files = await listContainedMedia(folder.id)
    await syncAccountNotices(input.accountId, {
      fileIds: files.filter((file) => !formatVariantId(file.name)).map((file) => file.id),
      folderName: profile.companyName || null,
      hasFolder: true,
    })
  }
  const jobId = await enqueueJob({
    kind: 'sync-library',
    folderId: profile.driveFolderId,
    uid: 'admin',
    requestRerunIfRunning: true,
  })
  after(() => drainJob(jobId))
  return { ok: true }
}

async function requestAsset(
  folderId: string,
  fileId: string,
): Promise<{ ok: true; fileId: string; folderId: string; title: string } | { ok: false; message: string }> {
  if (!fileId) return { ok: true, fileId: '', folderId: '', title: '' }
  if (!isDriveFileId(fileId) || !isDriveFileId(folderId)) {
    return { ok: false, message: 'That asset is not in your library.' }
  }
  try {
    const file = await readFileInFolder(folderId, fileId)
    if (!file) return { ok: false, message: 'That asset is not in your library.' }
    return { ok: true, fileId: file.id, folderId, title: titleFromName(file.name) }
  } catch {
    return { ok: false, message: 'That asset is not in your library.' }
  }
}

function titleFromName(name: string): string {
  const extension = name.lastIndexOf('.')
  const title = extension > 0 ? name.slice(0, extension) : name
  return title.replaceAll('_', ' ').trim() || name
}

function isDocId(value: string): boolean {
  return /^[A-Za-z0-9]{10,128}$/.test(value)
}

function isAlreadyExistsError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const record = error as { code?: unknown; message?: unknown }
  if (record.code === 6 || record.code === 'already-exists') return true
  return typeof record.message === 'string' && record.message.includes('ALREADY_EXISTS')
}
