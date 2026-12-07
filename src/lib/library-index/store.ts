import 'server-only'
import { randomUUID } from 'node:crypto'
import { onThumbnailInvalidated } from '@/lib/drive/cache'
import type { LibrarySnapshot } from '@/lib/drive/library'
import { adminDb } from '@/lib/firebase/admin'

// Keep each chunk safely under Firestore's 1 MiB document limit in UTF-8 bytes
// and each WriteBatch safely under the 10 MiB batch payload limit.
const PART_MAX_UTF8_BYTES = 550_000
const WRITE_BATCH_DOCS = 8
const MEMORY_CACHE_TTL_MS = 120_000
const MAX_MEMORY_INDEXES = 200
const THUMB_MEMORY_TTL_MS = 5 * 60_000
const THUMB_MEMORY_MAX_BYTES = 32 * 1024 * 1024
export const GENERATION_RETENTION_MS = 10 * 60_000

export type StoredLibrary = {
  snapshot: LibrarySnapshot
  syncedAt: number
}

type StoredThumb = { mimeType: string; base64: string }

const indexCache = new Map<string, { value: StoredLibrary; expiresAt: number }>()
const indexInflight = new Map<string, Promise<StoredLibrary | null>>()
const indexEpoch = new Map<string, number>()
const thumbCache = new Map<string, { value: StoredThumb; bytes: number; expiresAt: number }>()
const thumbInflight = new Map<string, Promise<StoredThumb | null>>()
let thumbCacheBytes = 0

function thumbCacheKey(folderId: string, fileId: string): string {
  return `${folderId}:${fileId}`
}

function readThumbMemory(folderId: string, fileId: string): StoredThumb | null {
  const key = thumbCacheKey(folderId, fileId)
  const hit = thumbCache.get(key)
  if (!hit) return null
  if (hit.expiresAt <= Date.now()) {
    thumbCache.delete(key)
    thumbCacheBytes -= hit.bytes
    return null
  }
  // Refresh LRU order.
  thumbCache.delete(key)
  thumbCache.set(key, hit)
  return hit.value
}

function writeThumbMemory(folderId: string, fileId: string, value: StoredThumb): void {
  const bytes = value.base64.length + value.mimeType.length
  if (bytes > 600_000) return
  const key = thumbCacheKey(folderId, fileId)
  const existing = thumbCache.get(key)
  if (existing) {
    thumbCache.delete(key)
    thumbCacheBytes -= existing.bytes
  }
  while (thumbCacheBytes + bytes > THUMB_MEMORY_MAX_BYTES && thumbCache.size > 0) {
    const oldestKey = thumbCache.keys().next().value
    if (oldestKey === undefined) break
    const oldest = thumbCache.get(oldestKey)
    thumbCache.delete(oldestKey)
    if (oldest) thumbCacheBytes -= oldest.bytes
  }
  thumbCache.set(key, { value, bytes, expiresAt: Date.now() + THUMB_MEMORY_TTL_MS })
  thumbCacheBytes += bytes
}

function deleteThumbMemory(folderId: string, fileId: string): void {
  const key = thumbCacheKey(folderId, fileId)
  const existing = thumbCache.get(key)
  if (existing) {
    thumbCache.delete(key)
    thumbCacheBytes -= existing.bytes
  }
}

function writeIndexMemory(folderId: string, value: StoredLibrary): void {
  const cached = indexCache.get(folderId)
  if (cached && cached.expiresAt > Date.now() && value.syncedAt < cached.value.syncedAt) return
  if (!indexCache.has(folderId) && indexCache.size >= MAX_MEMORY_INDEXES) {
    const oldest = indexCache.keys().next().value
    if (oldest !== undefined) indexCache.delete(oldest)
  }
  indexCache.set(folderId, { value, expiresAt: Date.now() + MEMORY_CACHE_TTL_MS })
}

export function clearFolderIndexMemory(folderId: string): void {
  indexCache.delete(folderId)
  indexInflight.delete(folderId)
  indexEpoch.set(folderId, (indexEpoch.get(folderId) ?? 0) + 1)
}

export async function deleteStoredThumb(folderId: string, fileId: string): Promise<void> {
  deleteThumbMemory(folderId, fileId)
  if (!folderId || !fileId) return
  await adminDb()
    .collection('libraryIndex')
    .doc(folderId)
    .collection('thumbs')
    .doc(fileId)
    .delete()
    .catch(() => undefined)
}

function forgetThumbMemoryByFile(fileId: string): void {
  for (const key of thumbCache.keys()) {
    if (!key.endsWith(`:${fileId}`)) continue
    const folderId = key.slice(0, key.length - fileId.length - 1)
    deleteThumbMemory(folderId, fileId)
  }
}

if (typeof onThumbnailInvalidated === 'function') {
  onThumbnailInvalidated((fileId, folderId) => {
    forgetThumbMemoryByFile(fileId)
    if (folderId) void deleteStoredThumb(folderId, fileId)
  })
}

export function clearLibraryIndexCache(): void {
  indexCache.clear()
  indexInflight.clear()
  indexEpoch.clear()
  thumbCache.clear()
  thumbInflight.clear()
  thumbCacheBytes = 0
}

type RetainedGeneration = {
  generation: string
  retiredAt: number
}

function parseRetainedGenerations(value: unknown): RetainedGeneration[] {
  if (!Array.isArray(value)) return []
  const out: RetainedGeneration[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.generation !== 'string' || !record.generation) continue
    if (typeof record.retiredAt !== 'number' || !Number.isFinite(record.retiredAt)) continue
    out.push({ generation: record.generation, retiredAt: record.retiredAt })
  }
  return out
}

function parseGenerationTimestamp(docId: string): number {
  const match = /^g(\d+)_/.exec(docId)
  if (!match) return 0
  const ts = Number(match[1])
  return Number.isFinite(ts) ? ts : 0
}

export type LibraryAdminCollection = {
  id: string
  title: string
  count: number
  published: boolean
  coverFileId: string
  coverVideo: boolean
  description: string
  tags: string[]
}

export type LibraryAdminBoard = {
  publishedAssets: number
  collections: LibraryAdminCollection[]
}

export async function writeLibraryIndex(
  folderId: string,
  snapshot: LibrarySnapshot,
  options?: { now?: number; adminBoard?: LibraryAdminBoard },
): Promise<{ version: number; generation: string }> {
  const now = options?.now ?? Date.now()
  const parts = splitUtf8Payload(JSON.stringify(snapshot))
  const generation = `g${now}_${randomUUID().slice(0, 8)}`
  const db = adminDb()
  const index = db.collection('libraryIndex').doc(folderId)
  const partsCol = index.collection('parts')

  // Write new generation chunks in bounded batches before atomically flipping the pointer doc.
  for (let start = 0; start < parts.length; start += WRITE_BATCH_DOCS) {
    const batch = db.batch()
    const end = Math.min(start + WRITE_BATCH_DOCS, parts.length)
    for (let i = start; i < end; i += 1) {
      batch.set(partsCol.doc(`${generation}_${i}`), {
        json: parts[i],
        generation,
        createdAt: now,
      })
    }
    await batch.commit()
  }

  const committed = await db.runTransaction(async (tx) => {
    const existing = await tx.get(index)
    const prevVersion = existing.exists && typeof existing.get('version') === 'number' ? (existing.get('version') as number) : 0
    const prevSyncedAt = existing.exists && typeof existing.get('syncedAt') === 'number' ? (existing.get('syncedAt') as number) : 0
    const prevGeneration =
      existing.exists && typeof existing.get('generation') === 'string' ? (existing.get('generation') as string) : ''
    const existingRetained = existing.exists ? parseRetainedGenerations(existing.get('retainedGenerations')) : []

    const nextVersion = prevVersion + 1
    const syncedAt = Math.max(now, prevSyncedAt + 1)

    const mergedRetained: RetainedGeneration[] = []
    const seen = new Set<string>([generation])
    if (prevGeneration && !seen.has(prevGeneration)) {
      seen.add(prevGeneration)
      mergedRetained.push({ generation: prevGeneration, retiredAt: syncedAt })
    }
    for (const item of existingRetained) {
      if (seen.has(item.generation)) continue
      seen.add(item.generation)
      mergedRetained.push(item)
    }

    const keptRetained = mergedRetained.filter(
      (item, idx) => idx === 0 || syncedAt - item.retiredAt < GENERATION_RETENTION_MS,
    )

    tx.set(
      index,
      {
        syncedAt,
        chunks: parts.length,
        generation,
        version: nextVersion,
        previousGeneration: prevGeneration,
        retainedGenerations: keptRetained,
        ...(options?.adminBoard ? { adminBoard: options.adminBoard } : {}),
      },
      { merge: true },
    )
    return { syncedAt, version: nextVersion, keptRetained }
  })

  writeIndexMemory(folderId, { snapshot, syncedAt: committed.syncedAt })

  // Delete stale chunks outside the retention window while preserving the active generation,
  // retained previous generations, and any in-progress uploads from concurrent workers.
  const keepGenerations = new Set<string>([generation, ...committed.keptRetained.map((item) => item.generation)])
  const saved = await partsCol.select('generation', 'createdAt').get()
  const stale = saved.docs.filter((doc) => {
    const rawGen = doc.get('generation')
    const sep = doc.id.lastIndexOf('_')
    const docGen = typeof rawGen === 'string' && rawGen ? rawGen : sep > 0 ? doc.id.slice(0, sep) : doc.id
    if (keepGenerations.has(docGen)) return false
    const rawCreated = doc.get('createdAt')
    const docCreatedAt =
      typeof rawCreated === 'number' && Number.isFinite(rawCreated) ? rawCreated : parseGenerationTimestamp(doc.id)
    if (docCreatedAt > 0 && committed.syncedAt - docCreatedAt < GENERATION_RETENTION_MS) return false
    return true
  })
  for (let start = 0; start < stale.length; start += 400) {
    const cleanup = db.batch()
    for (const doc of stale.slice(start, start + 400)) cleanup.delete(doc.ref)
    await cleanup.commit()
  }
  return { version: committed.version, generation }
}

function readAdminBoard(value: unknown): LibraryAdminBoard | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.publishedAssets !== 'number' || !Number.isFinite(record.publishedAssets)) return null
  if (!Array.isArray(record.collections)) return null
  const collections: LibraryAdminCollection[] = []
  for (const entry of record.collections) {
    if (!entry || typeof entry !== 'object') continue
    const row = entry as Record<string, unknown>
    if (typeof row.id !== 'string' || !row.id || typeof row.title !== 'string') continue
    collections.push({
      id: row.id,
      title: row.title,
      count: typeof row.count === 'number' && Number.isFinite(row.count) ? row.count : 0,
      published: row.published !== false,
      coverFileId: typeof row.coverFileId === 'string' ? row.coverFileId : '',
      coverVideo: row.coverVideo === true,
      description: typeof row.description === 'string' ? row.description : '',
      tags: Array.isArray(row.tags) ? row.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 12) : [],
    })
  }
  return { publishedAssets: record.publishedAssets, collections }
}

export async function readLibraryIndexMeta(
  folderId: string,
): Promise<{ syncedAt: number; chunks: number; version: number; board: LibraryAdminBoard | null } | null> {
  const index = await adminDb().collection('libraryIndex').doc(folderId).get()
  if (!index.exists) return null
  const chunks = index.get('chunks')
  const syncedAt = index.get('syncedAt')
  const version = index.get('version')
  if (typeof chunks !== 'number' || chunks < 1 || typeof syncedAt !== 'number' || syncedAt <= 0) return null
  return {
    syncedAt,
    chunks,
    version: typeof version === 'number' && Number.isFinite(version) ? version : 0,
    board: readAdminBoard(index.get('adminBoard')),
  }
}

export async function readLibraryIndex(folderId: string): Promise<StoredLibrary | null> {
  const cached = indexCache.get(folderId)
  if (cached && cached.expiresAt > Date.now()) return cached.value
  if (cached) indexCache.delete(folderId)

  const inflight = indexInflight.get(folderId)
  if (inflight) return inflight

  const epoch = indexEpoch.get(folderId) ?? 0
  const pending = fetchLibraryIndex(folderId)
    .then((result) => {
      if (result && (indexEpoch.get(folderId) ?? 0) === epoch) writeIndexMemory(folderId, result)
      return result
    })
    .finally(() => {
      indexInflight.delete(folderId)
    })
  indexInflight.set(folderId, pending)
  return pending
}

async function fetchLibraryIndex(folderId: string): Promise<StoredLibrary | null> {
  const index = await adminDb().collection('libraryIndex').doc(folderId).get()
  const chunks = index.get('chunks')
  const syncedAt = index.get('syncedAt')
  const generation = index.get('generation')
  if (!index.exists || typeof chunks !== 'number' || chunks < 1 || typeof syncedAt !== 'number') return null
  const prefix = typeof generation === 'string' && generation.length > 0 ? `${generation}_` : ''
  const parts = await Promise.all(
    Array.from({ length: chunks }, (_, part) => index.ref.collection('parts').doc(`${prefix}${part}`).get()),
  )
  const json = parts.map((part) => (typeof part.get('json') === 'string' ? part.get('json') : '')).join('')
  if (!json) return null
  try {
    const parsed: unknown = JSON.parse(json)
    if (!isSnapshot(parsed)) return null
    return { snapshot: parsed, syncedAt }
  } catch {
    return null
  }
}

export async function listStoredThumbIds(folderId: string): Promise<Set<string>> {
  const snap = await adminDb().collection('libraryIndex').doc(folderId).collection('thumbs').select().get()
  return new Set(snap.docs.map((doc) => doc.id))
}

export async function listExistingThumbIds(folderId: string, fileIds: readonly string[]): Promise<Set<string>> {
  if (fileIds.length === 0) return new Set()
  const db = adminDb()
  const thumbsCol = db.collection('libraryIndex').doc(folderId).collection('thumbs')
  const refs = fileIds.map((fileId) => thumbsCol.doc(fileId))
  const snaps = await db.getAll(...refs)
  return new Set(snaps.filter((snap) => snap.exists).map((snap) => snap.id))
}

export async function readStoredThumb(
  folderId: string,
  fileId: string,
): Promise<{ mimeType: string; base64: string } | null> {
  const cached = readThumbMemory(folderId, fileId)
  if (cached) return cached

  const key = thumbCacheKey(folderId, fileId)
  const inflight = thumbInflight.get(key)
  if (inflight) return inflight

  const pending = adminDb()
    .collection('libraryIndex')
    .doc(folderId)
    .collection('thumbs')
    .doc(fileId)
    .get()
    .then((saved) => {
      if (!saved.exists || saved.get('skipped') === true) return null
      const mimeType = saved.get('mimeType')
      const base64 = saved.get('base64')
      if (typeof mimeType !== 'string' || typeof base64 !== 'string' || base64.length === 0) return null
      const thumb = { mimeType, base64 }
      writeThumbMemory(folderId, fileId, thumb)
      return thumb
    })
    .finally(() => {
      thumbInflight.delete(key)
    })
  thumbInflight.set(key, pending)
  return pending
}

export async function writeStoredThumb(
  folderId: string,
  fileId: string,
  thumb: { mimeType: string; base64: string },
): Promise<void> {
  writeThumbMemory(folderId, fileId, thumb)
  await adminDb()
    .collection('libraryIndex')
    .doc(folderId)
    .collection('thumbs')
    .doc(fileId)
    .set({ mimeType: thumb.mimeType, base64: thumb.base64, skipped: false, updatedAt: Date.now() })
}

export async function markSkippedThumb(folderId: string, fileId: string): Promise<void> {
  deleteThumbMemory(folderId, fileId)
  await adminDb()
    .collection('libraryIndex')
    .doc(folderId)
    .collection('thumbs')
    .doc(fileId)
    .set({ skipped: true, updatedAt: Date.now() })
}

function splitUtf8Payload(json: string): string[] {
  if (json.length === 0) return ['']
  const parts: string[] = []
  let start = 0
  while (start < json.length) {
    // Fast estimate: every char is at most 3 UTF-8 bytes (or 4 for surrogate pairs).
    let end = Math.min(json.length, start + Math.floor(PART_MAX_UTF8_BYTES / 2))
    while (end < json.length) {
      const nextEnd = Math.min(json.length, end + 32_768)
      if (Buffer.byteLength(json.slice(start, nextEnd), 'utf8') > PART_MAX_UTF8_BYTES) break
      end = nextEnd
    }
    while (end > start + 1 && Buffer.byteLength(json.slice(start, end), 'utf8') > PART_MAX_UTF8_BYTES) {
      end -= 4096
    }
    // Avoid splitting a UTF-16 surrogate pair across chunks.
    if (end < json.length && end > start) {
      const code = json.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) end -= 1
    }
    if (end <= start) end = Math.min(json.length, start + 1)
    parts.push(json.slice(start, end))
    start = end
  }
  return parts
}

function isSnapshot(value: unknown): value is LibrarySnapshot {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return Array.isArray(record.items) && Array.isArray(record.collections) && Array.isArray(record.fileIds) && !!record.thumbs
}
