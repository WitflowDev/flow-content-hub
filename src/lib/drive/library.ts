import 'server-only'
import { after } from 'next/server'
import { formatVariantId } from '@/data/exports'
import type { Collection, MediaItem, Orientation } from '@/data/types'
import { FAVORITES_SLUG } from '@/lib/favorites'
import { ensureUserProfile } from '@/lib/firebase/profile'
import { getSessionUser } from '@/lib/firebase/session'
import { drainJob } from '@/lib/jobs/loop'
import { enqueueJob, readJob } from '@/lib/jobs/queue'
import type { JobPace } from '@/lib/jobs/pace'
import {
  readLibraryIndex,
  readLibraryIndexMeta,
  writeLibraryIndex,
  type LibraryAdminBoard,
  type LibraryAdminCollection,
} from '@/lib/library-index/store'
import { recordMetric } from '@/lib/observe'
import { embargoActive } from '@/lib/press'
import { readPreviewTarget } from '@/lib/preview'
import { listClientFolder, readFolderName, type DriveCollectionFolder, type DrivePlacedFile } from './client'
import { readCollectionRecords, type CollectionRecord } from './publish'
import { readAssetCopy, type AssetCopy } from './tags'

const INDEX_FRESH_MS = 300_000

type LibraryView = {
  items: MediaItem[]
  collections: Collection[]
  folderName: string | null
  hasFolder: boolean
  preparing: boolean
  version: number
}

export type LibraryStatusView = {
  status: 'ready' | 'preparing' | 'failed'
  version: number
  error: string
}

export type ViewedAccount = {
  userId: string
  email: string | null
  driveFolderId: string | null
  favoriteFileIds: string[]
  includeDrafts: boolean
}

export type LibrarySnapshot = {
  items: MediaItem[]
  collections: Collection[]
  fileIds: string[]
  thumbs: Record<string, string>
}

export type ListedThumb =
  | { status: 'unindexed'; listed: false; adminPreview: boolean }
  | { status: 'hidden'; listed: false; adminPreview: false }
  | { status: 'visible'; listed: true; link: string | null; version: string; adminPreview: boolean }

export async function loadViewedAccount(): Promise<ViewedAccount | null> {
  const user = await getSessionUser()
  if (!user) return null
  const [profile, previewTarget] = await Promise.all([ensureUserProfile(user), readPreviewTarget()])
  const viewed = previewTarget ?? profile
  return {
    userId: viewed.id,
    email: viewed.email,
    driveFolderId: viewed.driveFolderId,
    favoriteFileIds: viewed.favoriteFileIds,
    includeDrafts: previewTarget !== null,
  }
}

export async function readLibraryStatus(
  folderId: string,
  options?: { retry?: boolean; uid?: string },
): Promise<LibraryStatusView> {
  const [meta, indexed, job] = await Promise.all([
    readLibraryIndexMeta(folderId),
    readLibraryIndex(folderId),
    readJob(`sync-library_${folderId}`),
  ])
  if (!indexed) {
    if (options?.retry && (!job || job.status === 'error')) {
      const jobId = await enqueueJob({
        kind: 'sync-library',
        folderId,
        uid: options.uid ?? 'user',
        requestRerunIfRunning: true,
      })
      scheduleDrain(jobId)
      return { status: 'preparing', version: meta?.syncedAt ?? 0, error: '' }
    }
    if (!meta && job?.status === 'error') {
      return { status: 'failed', version: 0, error: job.error || 'Your library could not be prepared.' }
    }
    return { status: 'preparing', version: meta?.syncedAt ?? 0, error: '' }
  }
  return { status: 'ready', version: meta?.syncedAt ?? indexed.syncedAt, error: '' }
}

export async function loadDriveLibrary(
  userId: string,
  _email: string | null | undefined,
  driveFolderId: string | null,
  includeDrafts = false,
): Promise<LibraryView> {
  const empty: LibraryView = { items: [], collections: [], folderName: null, hasFolder: false, preparing: false, version: 0 }
  if (!driveFolderId) return empty
  const [folderName, indexed, job] = await Promise.all([
    readFolderName(driveFolderId).then(
      (name) => ({ ok: true as const, name }),
      (error: unknown) => ({ ok: false as const, missing: isMissingFolderError(error) }),
    ),
    readLibraryIndex(driveFolderId),
    readJob(`sync-library_${driveFolderId}`).catch(() => null),
  ])
  const syncing = job?.status === 'queued' || job?.status === 'running'
  if (!folderName.ok) {
    if (folderName.missing) return empty
    if (!syncing && !indexed) scheduleIndexRefresh(driveFolderId, userId, true)
    if (!indexed) {
      recordMetric('library.index.miss')
      return { items: [], collections: [], folderName: null, hasFolder: true, preparing: true, version: 0 }
    }
    recordMetric('library.index.hit')
    const projected = cachedProjection(indexed.snapshot, indexed.syncedAt, includeDrafts)
    return {
      items: projected.items,
      collections: projected.collections,
      folderName: null,
      hasFolder: true,
      preparing: true,
      version: indexed.syncedAt,
    }
  }
  if (syncing) {
    if (!indexed) {
      recordMetric('library.index.miss')
      return { items: [], collections: [], folderName: folderName.name, hasFolder: true, preparing: true, version: 0 }
    }
    recordMetric('library.index.hit')
    const projected = cachedProjection(indexed.snapshot, indexed.syncedAt, includeDrafts)
    return {
      items: projected.items,
      collections: projected.collections,
      folderName: folderName.name,
      hasFolder: true,
      preparing: true,
      version: indexed.syncedAt,
    }
  }
  const fresh = indexed !== null && Date.now() - indexed.syncedAt < INDEX_FRESH_MS
  if (!fresh) scheduleIndexRefresh(driveFolderId, userId, indexed === null)
  if (!indexed) {
    recordMetric('library.index.miss')
    return { items: [], collections: [], folderName: folderName.name, hasFolder: true, preparing: true, version: 0 }
  }
  recordMetric('library.index.hit')
  const projected = cachedProjection(indexed.snapshot, indexed.syncedAt, includeDrafts)
  return {
    items: projected.items,
    collections: projected.collections,
    folderName: folderName.name,
    hasFolder: true,
    preparing: false,
    version: indexed.syncedAt,
  }
}

function isMissingFolderError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : ''
  if (message === 'That folder is not available.') return true
  if (/Google Drive request failed \(404\)/.test(message)) return true
  if (/file not found/i.test(message)) return true
  return false
}

export function toCompactMediaItem(item: MediaItem): MediaItem {
  return {
    id: item.id,
    title: item.title,
    type: item.type,
    file: item.file,
    size: item.size,
    duration: item.duration,
    src: item.src,
    channel: item.channel,
    tags: item.tags,
    orientation: item.orientation,
    collection: item.collection,
    collectionId: item.collectionId,
    position: item.position,
    description: item.description,
    driveFileId: item.driveFileId,
    bytes: item.bytes,
    exports: item.exports,
    year: item.year,
    credit: item.credit,
  }
}

export async function loadHomeLibrary(account: ViewedAccount): Promise<LibraryView> {
  const library = await loadDriveLibrary(account.userId, account.email, account.driveFolderId, account.includeDrafts)
  if (!library.hasFolder || library.preparing) return library
  const latestItems = library.items.slice(0, 4).map(toCompactMediaItem)
  const firstCollection = library.collections[0]
  const byId = new Map(latestItems.map((item) => [item.id, item]))
  if (firstCollection) {
    const needed = new Set(firstCollection.cover.slice(0, 3))
    for (const item of library.items) {
      if (needed.has(item.id) && !byId.has(item.id)) {
        byId.set(item.id, toCompactMediaItem(item))
      }
    }
  }
  return {
    ...library,
    items: [...byId.values()],
    collections: firstCollection ? [firstCollection] : [],
  }
}

export async function loadContentLibrary(account: ViewedAccount): Promise<LibraryView> {
  const library = await loadDriveLibrary(account.userId, account.email, account.driveFolderId, account.includeDrafts)
  if (!library.hasFolder || library.preparing) return library
  return {
    ...library,
    items: library.items.map(toCompactMediaItem),
  }
}

export async function loadCollectionsLibrary(account: ViewedAccount): Promise<LibraryView> {
  const library = await loadDriveLibrary(account.userId, account.email, account.driveFolderId, account.includeDrafts)
  if (!library.hasFolder || library.preparing) return library
  const neededIds = new Set<string>()
  for (const collection of library.collections) {
    for (const id of collection.cover) neededIds.add(id)
  }
  for (const fileId of account.favoriteFileIds) {
    neededIds.add(`drive-${fileId}`)
  }
  return {
    ...library,
    items: library.items.filter((item) => neededIds.has(item.id)).map(toCompactMediaItem),
  }
}

export async function loadCollectionDetailLibrary(account: ViewedAccount, slug: string): Promise<LibraryView> {
  const library = await loadDriveLibrary(account.userId, account.email, account.driveFolderId, account.includeDrafts)
  if (!library.hasFolder || library.preparing) return library
  if (slug === FAVORITES_SLUG) {
    const favSet = new Set(account.favoriteFileIds)
    return {
      ...library,
      items: library.items
        .filter((item) => Boolean(item.driveFileId && favSet.has(item.driveFileId)))
        .map(toCompactMediaItem),
      collections: [],
    }
  }
  const collection = library.collections.find((entry) => entry.slug === slug) ?? null
  if (!collection) {
    return { ...library, items: [], collections: [] }
  }
  const needed = new Set<string>([...collection.ids, ...collection.cover])
  for (const map of collection.maps ?? []) {
    for (const fileId of map.fileIds) needed.add(`drive-${fileId}`)
  }
  return {
    ...library,
    items: library.items.filter((item) => needed.has(item.id)).map(toCompactMediaItem),
    collections: [collection],
  }
}

export async function loadAssetDetailLibrary(account: ViewedAccount, assetId: string): Promise<LibraryView> {
  const library = await loadDriveLibrary(account.userId, account.email, account.driveFolderId, account.includeDrafts)
  if (!library.hasFolder || library.preparing) return library
  const index = library.items.findIndex((item) => item.id === assetId)
  if (index === -1) {
    return { ...library, items: [], collections: [] }
  }
  const items: MediaItem[] = []
  const prev = index > 0 ? library.items[index - 1] : undefined
  const current = library.items[index]
  const next = index < library.items.length - 1 ? library.items[index + 1] : undefined
  if (prev) items.push(toCompactMediaItem(prev))
  if (current) items.push(current)
  if (next) items.push(toCompactMediaItem(next))
  return {
    ...library,
    items,
    collections: [],
  }
}

export function clientLibraryBoardEntry(snapshot: LibrarySnapshot, folderId: string): LibraryAdminCollection {
  const loose = snapshot.items.filter(isLooseLibraryItem)
  const cover = loose.find((item) => item.driveFileId) ?? loose[0]
  const fromCover = cover?.driveFileId
  const coverFileId =
    typeof fromCover === 'string' && fromCover
      ? fromCover
      : cover?.id.startsWith('drive-')
        ? cover.id.slice('drive-'.length)
        : ''
  return {
    id: folderId,
    title: 'Library',
    count: loose.length,
    published: true,
    coverFileId,
    coverVideo: cover?.type === 'Video',
    description: '',
    tags: [],
  }
}

function isLooseLibraryItem(item: MediaItem): boolean {
  if (item.collectionId !== undefined) return item.collectionId === ''
  return item.collection === ''
}

export function buildLibraryAdminBoard(snapshot: LibrarySnapshot, folderId = ''): LibraryAdminBoard {
  const draftIds = new Set<string>()
  const draftTitles = new Set<string>()
  for (const col of snapshot.collections) {
    if (col.published === false) {
      draftIds.add(col.slug)
      draftTitles.add(col.title)
    }
  }
  let publishedAssets = 0
  for (const item of snapshot.items) {
    const isDraft =
      item.collectionId !== undefined
        ? item.collectionId !== '' && draftIds.has(item.collectionId)
        : item.collection !== '' && draftTitles.has(item.collection)
    if (!isDraft) publishedAssets += 1
  }
  const itemById = new Map(snapshot.items.map((item) => [item.id, item]))
  const named = snapshot.collections.slice(0, folderId ? 199 : 200).map((col) => {
    const chosenId = col.cover[0] ?? col.ids[0] ?? ''
    const coverItem = itemById.get(chosenId)
    const fromItem = coverItem?.driveFileId
    const coverFileId =
      typeof fromItem === 'string' && fromItem
        ? fromItem
        : chosenId.startsWith('drive-')
          ? chosenId.slice('drive-'.length)
          : ''
    return {
      id: col.slug,
      title: col.title.slice(0, 180),
      count: col.count,
      published: col.published !== false,
      coverFileId,
      coverVideo: coverItem?.type === 'Video',
      description: (col.description ?? '').slice(0, 500),
      tags: (col.tags ?? []).filter((tag) => typeof tag === 'string').slice(0, 12),
    }
  })
  const collections = folderId ? [clientLibraryBoardEntry(snapshot, folderId), ...named] : named
  return { publishedAssets, collections }
}

export async function syncLibraryFolder(folderId: string, pace?: JobPace): Promise<{ completed: boolean }> {
  const snapshot = await buildSnapshot(folderId, true, pace)
  if (!snapshot) return { completed: false }
  await writeLibraryIndex(folderId, snapshot, { adminBoard: buildLibraryAdminBoard(snapshot, folderId) })
  return { completed: true }
}

function scheduleDrain(jobId: string): void {
  try {
    after(async () => {
      await drainJob(jobId)
    })
  } catch {
    // Outside a Next.js request context (e.g., background worker or tests), the job queue handles it.
  }
}

function scheduleIndexRefresh(folderId: string, userId: string, runNow: boolean): void {
  try {
    after(async () => {
      const jobId = await enqueueJob({ kind: 'sync-library', folderId, uid: userId })
      if (runNow) await drainJob(jobId)
    })
  } catch {
    // Outside a Next.js request context (e.g., background worker or tests), the job queue handles it.
  }
}

export async function adminLibraryThumbMeta(
  folderId: string,
  fileId: string,
): Promise<{ link: string | null; version: string } | null> {
  const indexed = await readLibraryIndex(folderId)
  if (!indexed) return null
  const projected = cachedProjection(indexed.snapshot, indexed.syncedAt, true)
  return projected.fileMeta.get(fileId) ?? null
}

export async function sharedCollectionThumbMeta(
  clientFolderId: string,
  collectionFolderId: string,
  fileId: string,
): Promise<{ link: string | null; version: string } | null> {
  const indexed = await readLibraryIndex(clientFolderId)
  if (!indexed) return null
  const projected = cachedProjection(indexed.snapshot, indexed.syncedAt, false)
  const item = projected.itemByFileId.get(fileId)
  if (!item || item.collectionId !== collectionFolderId) return null
  const meta = projected.fileMeta.get(fileId)
  if (!meta) return null
  const { allowed } = await checkLiveVisibility([{ fileId, assetId: meta.assetId, collectionId: meta.collectionId }])
  if (!allowed.has(fileId)) return null
  return { link: meta.link, version: meta.version }
}

export async function libraryThumb(folderId: string, fileId: string): Promise<ListedThumb> {
  const includeDrafts = (await readPreviewTarget()) !== null
  const indexed = await readLibraryIndex(folderId)
  if (!indexed) return { status: 'unindexed', listed: false, adminPreview: includeDrafts }
  const projected = cachedProjection(indexed.snapshot, indexed.syncedAt, includeDrafts)
  const meta = projected.fileMeta.get(fileId)
  if (!meta) return { status: 'hidden', listed: false, adminPreview: false }
  if (!includeDrafts) {
    const { allowed } = await checkLiveVisibility([{ fileId, assetId: meta.assetId, collectionId: meta.collectionId }])
    if (!allowed.has(fileId)) return { status: 'hidden', listed: false, adminPreview: false }
  }
  return {
    status: 'visible',
    listed: true,
    link: meta.link,
    version: meta.version,
    adminPreview: includeDrafts,
  }
}

export async function readVisibleLibraryItem(folderId: string, fileId: string): Promise<MediaItem | null> {
  const includeDrafts = (await readPreviewTarget()) !== null
  const indexed = await readLibraryIndex(folderId)
  if (!indexed) return null
  const projected = cachedProjection(indexed.snapshot, indexed.syncedAt, includeDrafts)
  const item = projected.itemByFileId.get(fileId)
  if (!item) return null
  if (includeDrafts) return item
  const meta = projected.fileMeta.get(fileId)
  const assetId = meta?.assetId ?? item.driveFileId ?? fileId
  const collectionId = meta?.collectionId ?? item.collectionId ?? ''
  const { allowed, assets } = await checkLiveVisibility([{ fileId, assetId, collectionId }])
  if (!allowed.has(fileId)) return null
  const liveCopy = assets.get(assetId)
  if (!liveCopy) return item
  return {
    ...item,
    description: liveCopy.suggestedUse || item.description,
    credit: liveCopy.press.credit,
    license: liveCopy.press.license,
    captionApproved: liveCopy.press.captionApproved,
    embargoUntil: liveCopy.press.embargoUntil,
  }
}

export async function filterVisibleFileIds(folderId: string, fileIds: readonly string[]): Promise<string[]> {
  const includeDrafts = (await readPreviewTarget()) !== null
  const indexed = await readLibraryIndex(folderId)
  if (!indexed) return includeDrafts ? [...fileIds] : []
  const projected = cachedProjection(indexed.snapshot, indexed.syncedAt, includeDrafts)
  const matched = fileIds.filter((id) => projected.fileMeta.has(id))
  if (includeDrafts || matched.length === 0) return matched
  const entries = matched.map((id) => {
    const meta = projected.fileMeta.get(id)!
    return { fileId: id, assetId: meta.assetId, collectionId: meta.collectionId }
  })
  const { allowed } = await checkLiveVisibility(entries)
  return matched.filter((id) => allowed.has(id))
}

async function checkLiveVisibility(
  entries: ReadonlyArray<{ fileId: string; assetId: string; collectionId: string }>,
): Promise<{ allowed: Set<string>; assets: Map<string, AssetCopy> }> {
  if (entries.length === 0) return { allowed: new Set(), assets: new Map() }
  const collectionIds = [...new Set(entries.map((entry) => entry.collectionId).filter(Boolean))]
  const assetIds = [...new Set(entries.map((entry) => entry.assetId).filter(Boolean))]
  const [collections, assets] = await Promise.all([
    readCollectionRecords(collectionIds),
    readAssetCopy(assetIds),
  ])
  const allowed = new Set<string>()
  for (const entry of entries) {
    if (entry.collectionId && collections.get(entry.collectionId)?.published === false) continue
    const press = assets.get(entry.assetId)?.press
    if (press && embargoActive(press.embargoUntil)) continue
    allowed.add(entry.fileId)
  }
  return { allowed, assets }
}

type FileMeta = {
  link: string | null
  version: string
  assetId: string
  collectionId: string
}

type ProjectedIndex = {
  dayKey: string
  items: MediaItem[]
  collections: Collection[]
  fileIds: string[]
  itemByFileId: Map<string, MediaItem>
  fileMeta: Map<string, FileMeta>
}

const projectionMemo = new WeakMap<LibrarySnapshot, { drafts?: ProjectedIndex; published?: ProjectedIndex }>()

function cachedProjection(snapshot: LibrarySnapshot, syncedAt: number, includeDrafts: boolean): ProjectedIndex {
  const dayKey = new Date().toISOString().slice(0, 10)
  const bucket = projectionMemo.get(snapshot) ?? {}
  const existing = includeDrafts ? bucket.drafts : bucket.published
  if (existing && existing.dayKey === dayKey) return existing

  const projected = projectSnapshot(snapshot, includeDrafts)
  const items = projected.items.map((item) => stampThumbVersion(item, syncedAt))
  const itemByFileId = new Map<string, MediaItem>()
  const versionByFileId = new Map<string, string>()
  const ownershipByFileId = new Map<string, { assetId: string; collectionId: string }>()
  const fallback = String(syncedAt)

  for (const item of items) {
    const version = extractVersion(item.src, fallback)
    const assetId = item.driveFileId ?? ''
    const collectionId = item.collectionId ?? ''
    if (item.driveFileId) {
      itemByFileId.set(item.driveFileId, item)
      versionByFileId.set(item.driveFileId, version)
      ownershipByFileId.set(item.driveFileId, { assetId, collectionId })
    }
    if (item.variants) {
      for (const variant of Object.values(item.variants)) {
        if (variant?.fileId) {
          versionByFileId.set(variant.fileId, version)
          ownershipByFileId.set(variant.fileId, { assetId: assetId || variant.fileId, collectionId })
        }
      }
    }
    if (item.customVariants) {
      for (const variant of item.customVariants) {
        if (variant.fileId) {
          versionByFileId.set(variant.fileId, version)
          ownershipByFileId.set(variant.fileId, { assetId: assetId || variant.fileId, collectionId })
        }
      }
    }
  }

  const fileMeta = new Map<string, FileMeta>()
  for (const id of projected.fileIds) {
    const owner = ownershipByFileId.get(id)
    fileMeta.set(id, {
      link: snapshot.thumbs[id] ?? null,
      version: versionByFileId.get(id) ?? fallback,
      assetId: owner?.assetId ?? id,
      collectionId: owner?.collectionId ?? '',
    })
  }

  const entry: ProjectedIndex = {
    dayKey,
    items,
    collections: projected.collections,
    fileIds: projected.fileIds,
    itemByFileId,
    fileMeta,
  }
  if (includeDrafts) bucket.drafts = entry
  else bucket.published = entry
  projectionMemo.set(snapshot, bucket)
  return entry
}

function stampThumbVersion(item: MediaItem, syncedAt: number): MediaItem {
  if (!item.src.includes('/thumbnail')) return item
  const splitAt = item.src.indexOf('?')
  const path = splitAt === -1 ? item.src : item.src.slice(0, splitAt)
  const query = splitAt === -1 ? '' : item.src.slice(splitAt + 1)
  const params = new URLSearchParams(query)
  const current = params.get('v') ?? '0'
  const marker = String(syncedAt)
  params.set('v', current.endsWith(`:${marker}`) ? current : `${current}:${marker}`)
  return { ...item, src: `${path}?${params.toString()}` }
}

function extractVersion(src: string | undefined, fallback: string): string {
  if (!src) return fallback
  const query = src.split('?')[1]
  if (!query) return fallback
  return new URLSearchParams(query).get('v') || fallback
}

function projectSnapshot(snapshot: LibrarySnapshot, includeDrafts: boolean): {
  items: MediaItem[]
  collections: Collection[]
  fileIds: string[]
} {
  if (includeDrafts) {
    return { items: snapshot.items, collections: snapshot.collections, fileIds: snapshot.fileIds }
  }
  const collections = snapshot.collections.filter((collection) => collection.published !== false)
  const collectionIds = new Set(collections.map((collection) => collection.slug))
  const titles = new Set(collections.map((collection) => collection.title))
  const items = snapshot.items.filter((item) => {
    if (embargoActive(item.embargoUntil ?? '')) return false
    if (item.collectionId !== undefined) {
      return item.collectionId === '' || collectionIds.has(item.collectionId)
    }
    return item.collection === '' || titles.has(item.collection)
  })
  const visible = new Set<string>()
  for (const item of items) {
    if (item.driveFileId) visible.add(item.driveFileId)
    if (item.variants) {
      for (const variant of Object.values(item.variants)) {
        if (variant?.fileId) visible.add(variant.fileId)
      }
    }
    if (item.customVariants) {
      for (const variant of item.customVariants) {
        if (variant.fileId) visible.add(variant.fileId)
      }
    }
  }
  return {
    items,
    collections,
    fileIds: snapshot.fileIds.filter((fileId) => visible.has(fileId)),
  }
}

async function buildSnapshot(folderId: string, includeDrafts: boolean, pace?: JobPace): Promise<LibrarySnapshot | null> {
  if (pace && !(await pace.beat())) return null
  const listed = await listClientFolder(folderId)
  if (pace && !(await pace.beat())) return null
  const records = await readCollectionRecords(listed.collections.map((entry) => entry.id))
  if (pace && !(await pace.beat())) return null
  const hidden = includeDrafts
    ? new Set<string>()
    : new Set([...records].filter(([, record]) => !record.published).map(([id]) => id))
  const collections = listed.collections.filter((entry) => !hidden.has(entry.id))
  const files = listed.files.filter((file) => !file.collectionId || !hidden.has(file.collectionId))
  const visible = files.filter((file) => !formatVariantId(file.name))
  const copy = await readAssetCopy(visible.map((file) => file.id))
  const thumbs: Record<string, string> = {}
  for (const file of files) {
    if (file.thumbnailLink) thumbs[file.id] = file.thumbnailLink
  }
  return {
    items: visible.map((file) => toMediaItem(file, file.collectionName ?? '', copy.get(file.id))),
    collections: collections.map((entry) => toCollection(entry, visible, records.get(entry.id))),
    fileIds: files.map((file) => file.id),
    thumbs,
  }
}

function toCollection(folder: DriveCollectionFolder, files: DrivePlacedFile[], record: CollectionRecord | undefined): Collection {
  const members = files
    .filter((file) => file.collectionId === folder.id)
    .sort((left, right) => (right.modifiedTime ?? '').localeCompare(left.modifiedTime ?? ''))
  const ids = members.map((file) => `drive-${file.id}`)
  return {
    slug: folder.id,
    title: folder.name,
    count: ids.length,
    date: formatCollectionDate(folder.modifiedTime ?? members[0]?.modifiedTime),
    updatedAt: folder.modifiedTime ?? members[0]?.modifiedTime ?? '',
    description: record?.description ?? '',
    tags: record?.tags ?? [],
    maps: record?.maps ?? [],
    ids,
    cover: chosenCover(ids, record?.coverFileId ?? ''),
    published: record ? record.published : true,
  }
}

function chosenCover(ids: string[], coverFileId: string): string[] {
  const chosen = coverFileId ? `drive-${coverFileId}` : ''
  if (chosen && ids.includes(chosen)) return [chosen]
  return ids.slice(0, 9)
}

function formatCollectionDate(value: string | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date)
}

function toMediaItem(file: DrivePlacedFile, collection: string, copy: AssetCopy | undefined): MediaItem {
  const type = file.mimeType.startsWith('video/') ? 'Video' : 'Photography'
  const duration = type === 'Video' ? formatDuration(file.durationMillis) : undefined
  const tags = copy?.tags ?? []
  return {
    id: `drive-${file.id}`,
    title: titleFromName(file.name),
    type,
    file: file.name,
    size: formatSize(file.size),
    duration,
    src: `/api/drive/files/${file.id}/thumbnail?v=${encodeURIComponent(file.modifiedTime ?? '0')}`,
    channel: tags[0] ?? '',
    tags,
    orientation: orientationFor(type, file.width, file.height),
    collection,
    collectionId: file.collectionId ?? '',
    position: '50% 50%',
    description: copy?.suggestedUse ?? '',
    driveFileId: file.id,
    bytes: byteCount(file.size),
    exports: type === 'Photography' ? (copy?.exports ?? []) : [],
    variants: type === 'Photography' ? copy?.variants : undefined,
    customVariants: type === 'Photography' && copy && copy.customVariants.length > 0 ? copy.customVariants : undefined,
    crops: type === 'Photography' && copy && Object.keys(copy.crops).length > 0 ? copy.crops : undefined,
    customCrops: type === 'Photography' && copy && copy.customCrops.length > 0 ? copy.customCrops : undefined,
    year: yearOf(file.modifiedTime),
    credit: copy?.press.credit ?? '',
    license: copy?.press.license ?? '',
    captionApproved: copy?.press.captionApproved ?? false,
    embargoUntil: copy?.press.embargoUntil ?? '',
  }
}

function yearOf(modified: string | undefined): number | undefined {
  if (!modified) return undefined
  const year = Number(modified.slice(0, 4))
  if (!Number.isInteger(year) || year < 1990 || year > 2100) return undefined
  return year
}

function byteCount(size: string | undefined): number | undefined {
  const bytes = Number(size)
  if (!Number.isFinite(bytes) || bytes <= 0) return undefined
  return bytes
}

function titleFromName(name: string): string {
  const extension = name.lastIndexOf('.')
  const title = extension > 0 ? name.slice(0, extension) : name
  return title.replaceAll('_', ' ').trim() || name
}

function formatSize(size: string | undefined): string {
  const bytes = Number(size)
  if (!Number.isFinite(bytes) || bytes <= 0) return 'Unknown size'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDuration(durationMillis: string | undefined): string | undefined {
  const millis = Number(durationMillis)
  if (!Number.isFinite(millis) || millis <= 0) return undefined
  const total = Math.round(millis / 1000)
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}

function orientationFor(type: 'Video' | 'Photography', width: number | undefined, height: number | undefined): Orientation {
  if (!width || !height) return 'Landscape'
  const ratio = width / height
  if (ratio > 1.15) return 'Landscape'
  if (ratio < 0.87) return type === 'Video' ? 'Vertical' : 'Portrait'
  return 'Square'
}
