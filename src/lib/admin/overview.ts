import 'server-only'
import { after } from 'next/server'
import type { Timestamp } from 'firebase-admin/firestore'
import type { AdminAccount, AdminCollectionRow, AdminUser, ServiceRequestRow, ServiceRequestStatus } from '@/lib/admin/types'
import { isServiceRequestStatus } from '@/lib/admin/types'
import { ADMIN_USER_PAGE_SIZE, mapAdminUser } from '@/lib/admin/user-map'
import { parseRole } from '@/lib/auth'
import { isDriveFileId } from '@/lib/drive/client'
import { clientLibraryBoardEntry } from '@/lib/drive/library'
import { readCollectionRecords } from '@/lib/drive/publish'
import { adminDb } from '@/lib/firebase/admin'
import { drainJob } from '@/lib/jobs/loop'
import { enqueueJob } from '@/lib/jobs/queue'
import { readLibraryIndex, readLibraryIndexMeta, type LibraryAdminBoard } from '@/lib/library-index/store'
import { reportError } from '@/lib/observe'

const INDEX_READ_CONCURRENCY = 6
const BACKGROUND_SYNC_CONCURRENCY = 3

export type AdminOverview = {
  clientCount: number
  publishedAssets: number
  draftCollections: number
  openRequests: number
  accounts: AdminAccount[]
  collections: AdminCollectionRow[]
  requests: ServiceRequestRow[]
  initialUsers: AdminUser[]
  initialUserPageCount: number
}

export async function loadAdminOverview(): Promise<AdminOverview> {
  const db = adminDb()
  const [users, requestSnap, openRequests] = await Promise.all([
    db.collection('users').orderBy('email').get(),
    db.collection('requests').orderBy('createdAt', 'desc').limit(30).get(),
    db.collection('requests').where('status', 'in', ['new', 'open']).count().get(),
  ])

  const accounts = users.docs.map((account) => {
    const driveFolderId = account.get('driveFolderId')
    const email = text(account.get('email'))
    const name = text(account.get('name'))
    const companyName = text(account.get('companyName'))
    return {
      id: account.id,
      email,
      name,
      companyName,
      label: accountLabel(companyName, name, email, account.id),
      hasFolder: typeof driveFolderId === 'string' && driveFolderId.length > 0,
      role: parseRole(account.get('role')),
      driveFolderId: typeof driveFolderId === 'string' ? driveFolderId : '',
    }
  })

  const initialUsers = users.docs
    .slice(0, ADMIN_USER_PAGE_SIZE)
    .map((item) => mapAdminUser(item.id, item.data()))
  const initialUserPageCount = Math.max(1, Math.ceil(users.docs.length / ADMIN_USER_PAGE_SIZE))

  const clientsWithFolders = accounts.filter((account) => account.role === 'client' && account.hasFolder)
  const indexedReads = await mapWithConcurrency(clientsWithFolders, INDEX_READ_CONCURRENCY, async (account) => ({
    account,
    meta: await readLibraryIndexMeta(account.driveFolderId).catch(() => null),
  }))

  const preparing = indexedReads.filter((entry) => !entry.meta?.board)
  const libraryPending = indexedReads.filter(
    (entry) => entry.meta?.board && !entry.meta.board.collections.some((col) => col.id === entry.account.driveFolderId),
  )
  const preparingIds = new Set(preparing.map((entry) => entry.account.id))
  const refreshTargets = [...preparing, ...libraryPending]
  if (refreshTargets.length > 0) {
    scheduleMissingSync(refreshTargets.map((entry) => ({ uid: entry.account.id, folderId: entry.account.driveFolderId })))
  }

  const boards = await mapWithConcurrency(indexedReads, INDEX_READ_CONCURRENCY, async (entry) => ({
    account: entry.account,
    board: entry.meta?.board ? await withClientLibrary(entry.account.driveFolderId, entry.meta.board) : null,
  }))

  const allCollectionIds: string[] = []
  for (const entry of boards) {
    if (!entry.board) continue
    for (const col of entry.board.collections) allCollectionIds.push(col.id)
  }
  const records = await readCollectionRecords(allCollectionIds)

  let publishedAssets = 0
  let draftCollections = 0
  const collections: AdminCollectionRow[] = []

  for (const entry of boards) {
    if (!entry.board) continue
    const summary = summarizeBoard(entry.account, entry.board, records)
    publishedAssets += summary.publishedAssets
    draftCollections += summary.draftCollections
    collections.push(...summary.collections)
  }

  return {
    clientCount: accounts.filter((account) => account.role === 'client').length,
    publishedAssets,
    draftCollections,
    openRequests: openRequests.data().count,
    accounts: accounts.map((account) => ({
      id: account.id,
      label: account.label,
      hasFolder: account.hasFolder,
      role: account.role,
      preparing: preparingIds.has(account.id),
    })),
    collections,
    requests: requestSnap.docs
      .flatMap((item) => {
        const row = mapRequest(item.id, item.data())
        return row ? [row] : []
      })
      .sort((left, right) => requestStatusRank(left.status) - requestStatusRank(right.status)),
    initialUsers,
    initialUserPageCount,
  }
}

function summarizeBoard(
  account: { id: string; label: string; driveFolderId: string },
  board: LibraryAdminBoard,
  records: Awaited<ReturnType<typeof readCollectionRecords>>,
): { publishedAssets: number; draftCollections: number; collections: AdminCollectionRow[] } {
  let draftCollections = 0
  const rows: AdminCollectionRow[] = board.collections.flatMap((col) => {
    if (col.id === account.driveFolderId) {
      if (col.count === 0) return []
      return {
        id: col.id,
        title: col.title,
        count: col.count,
        published: true,
        accountId: account.id,
        accountLabel: account.label,
        clientFolderId: account.driveFolderId,
        coverFileId: col.coverFileId || null,
        coverVideo: col.coverVideo,
        description: '',
        tags: [],
      }
    }
    const record = records.get(col.id)
    const published = record ? record.published : col.published
    if (!published) draftCollections += 1
    const coverFileId = record?.coverFileId || col.coverFileId
    return {
      id: col.id,
      title: col.title,
      count: col.count,
      published,
      accountId: account.id,
      accountLabel: account.label,
      clientFolderId: account.driveFolderId,
      coverFileId: coverFileId || null,
      coverVideo: col.coverVideo,
      description: record ? record.description : col.description,
      tags: record ? record.tags : col.tags,
    }
  })
  return { publishedAssets: board.publishedAssets, draftCollections, collections: rows }
}

async function withClientLibrary(folderId: string, board: LibraryAdminBoard): Promise<LibraryAdminBoard> {
  if (board.collections.some((col) => col.id === folderId)) return board
  const indexed = await readLibraryIndex(folderId).catch(() => null)
  if (!indexed) return board
  return { ...board, collections: [clientLibraryBoardEntry(indexed.snapshot, folderId), ...board.collections] }
}

function scheduleMissingSync(targets: Array<{ uid: string; folderId: string }>): void {
  try {
    after(async () => {
      await mapWithConcurrency(targets, BACKGROUND_SYNC_CONCURRENCY, async (target) => {
        try {
          const jobId = await enqueueJob({
            kind: 'sync-library',
            folderId: target.folderId,
            uid: target.uid,
          })
          await drainJob(jobId)
        } catch (error) {
          reportError('admin.sync', error)
        }
      })
    })
  } catch {
    // Ignore outside request lifecycle.
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex
      nextIndex += 1
      results[current] = await worker(items[current])
    }
  })
  await Promise.all(workers)
  return results
}

function mapRequest(id: string, data: Record<string, unknown>): ServiceRequestRow | null {
  const service = text(data.service)
  const message = text(data.message)
  const status = text(data.status)
  if (!service || !message || !isServiceRequestStatus(status)) return null
  const name = text(data.name)
  const companyName = text(data.companyName)
  const email = text(data.email)
  const who = companyName || name || email || 'Client'
  return {
    id,
    service,
    message,
    phone: text(data.phone),
    assetTitle: text(data.assetTitle),
    assetHref: requestAssetHref(text(data.assetFileId), text(data.assetFolderId)),
    person: initials(name, email),
    meta: `${who} · ${relativeTime(toDate(data.createdAt))}`,
    status,
  }
}

function requestAssetHref(fileId: string, folderId: string): string {
  if (!fileId || !folderId || !isDriveFileId(fileId) || !isDriveFileId(folderId)) return ''
  return `/admin/asset/${fileId}?folder=${folderId}`
}

function accountLabel(companyName: unknown, name: unknown, email: unknown, id: string): string {
  return text(companyName).trim() || text(name).trim() || text(email).trim() || id
}

function initials(name: string, email: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  const first = parts[0]
  const second = parts[1]
  if (first && second) return `${first[0] ?? ''}${second[0] ?? ''}`.toUpperCase()
  if (first && first.length >= 2) return first.slice(0, 2).toUpperCase()
  const local = email.split('@')[0] ?? ''
  return (local.slice(0, 2) || 'FL').toUpperCase()
}

function relativeTime(date: Date | null): string {
  if (!date) return 'Just now'
  const minutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60000))
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days === 1) return 'Yesterday'
  return `${days}d ago`
}

function toDate(value: unknown): Date | null {
  if (value && typeof value === 'object' && 'toDate' in value && typeof (value as Timestamp).toDate === 'function') {
    return (value as Timestamp).toDate()
  }
  return null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function requestStatusRank(status: ServiceRequestStatus): number {
  switch (status) {
    case 'new':
      return 0
    case 'open':
      return 1
    case 'done':
      return 2
    default: {
      const unexpected: never = status
      return unexpected
    }
  }
}
