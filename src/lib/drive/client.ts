import 'server-only'
import { readFileSync } from 'node:fs'
import { JWT } from 'google-auth-library'
import { recordMetric, reportError } from '@/lib/observe'
import { BRAND_FOLDER_NAME } from './brand'
import { isDriveFileId } from './ids'
import { thumbnailFetchPlan } from './thumbnail-url'

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive'
const GRID_THUMBNAIL_SIZE = 640
const MEDIA_ACCESS_TTL_MS = 60_000
const MEDIA_ACCESS_LIMIT = 400
const WIDE_IMAGE_SIZE = 2000
const CONTENT_HUB_NAME = 'Content Hub'
const CLIENTS_FOLDER_NAME = 'Clients'
const FOLDER_MIME = 'application/vnd.google-apps.folder'
const FILE_FIELDS = 'id,name,mimeType,size,modifiedTime,parents,trashed,thumbnailLink,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis)'

export type DriveListedFile = {
  id: string
  name: string
  mimeType: string
  size?: string
  modifiedTime?: string
  width?: number
  height?: number
  durationMillis?: string
  thumbnailLink?: string
}

type DriveFileResource = {
  id?: string
  name?: string
  mimeType?: string
  size?: string
  modifiedTime?: string
  parents?: string[]
  trashed?: boolean
  thumbnailLink?: string
  imageMediaMetadata?: { width?: number; height?: number }
  videoMediaMetadata?: { width?: number; height?: number; durationMillis?: string }
}

type DriveList = {
  nextPageToken?: string
  files?: DriveFileResource[]
}

type ServiceAccount = {
  client_email: string
  private_key: string
}

let contentHub: Promise<string> | undefined
let clientsFolder: Promise<string | null> | undefined
let jwtClient: JWT | undefined

const FOLDER_NAME_TTL_MS = 5 * 60 * 1000
const MAX_FOLDER_NAMES = 1000
const LIST_CONCURRENCY = 6

const folderNameCache = new Map<string, { name: string; expires: number }>()
const folderNameInflight = new Map<string, Promise<string>>()

type MediaAccess = {
  expires: number
  meta: DriveFileResource
}

const mediaAccess = new Map<string, MediaAccess>()
const mediaAccessInflight = new Map<string, Promise<DriveFileResource>>()

type DriveRequest = {
  method?: 'GET' | 'POST'
  body?: string
  headers?: Headers
}

export type DriveCollectionFolder = {
  id: string
  name: string
  modifiedTime?: string
}

export type DrivePlacedFile = DriveListedFile & {
  collectionId: string | null
  collectionName: string | null
}

export async function listContainedMedia(folderId: string): Promise<DriveListedFile[]> {
  if (!isDriveFileId(folderId)) return []
  const files = await listCollectionFiles(folderId)
  return files.flatMap((file) => {
    const listed = toListedFile(file)
    return listed.id ? [listed] : []
  })
}

export async function readContainedFolder(folderId: string): Promise<{ name: string; modifiedTime: string } | null> {
  if (!isDriveFileId(folderId)) return null
  const folder = await getFile(folderId, 'id,name,mimeType,modifiedTime,trashed')
  if (!folder.id || folder.mimeType !== FOLDER_MIME || !folder.name || folder.trashed) return null
  return { name: folder.name, modifiedTime: folder.modifiedTime ?? '' }
}

export async function listFolderMedia(folderId: string): Promise<DriveListedFile[]> {
  const listed = await listClientFolder(folderId)
  return listed.files
}

export async function listClientFolder(folderId: string): Promise<{
  files: DrivePlacedFile[]
  collections: DriveCollectionFolder[]
}> {
  const started = Date.now()
  try {
    const listed = await listClientFolderNow(folderId)
    recordMetric('drive.list.ms', Date.now() - started)
    return listed
  } catch (error) {
    recordMetric('drive.list.ms', Date.now() - started)
    reportError('drive.list', error)
    throw error
  }
}

async function listClientFolderNow(folderId: string): Promise<{
  files: DrivePlacedFile[]
  collections: DriveCollectionFolder[]
}> {
  const children = await listChildren(folderId)
  const files: DrivePlacedFile[] = []
  const collectionFolders: DriveFileResource[] = []
  for (const child of children) {
    if (!child.id || !child.name || !child.mimeType) continue
    if (child.name === BRAND_FOLDER_NAME) continue
    if (isMediaMime(child.mimeType)) {
      files.push(placeFile(child, null, null))
      continue
    }
    if (child.mimeType !== FOLDER_MIME) continue
    collectionFolders.push(child)
  }

  const nested = await mapWithConcurrency(collectionFolders, LIST_CONCURRENCY, async (folder) => ({
    folder,
    files: await listCollectionFiles(folder.id ?? ''),
  }))
  const collections: DriveCollectionFolder[] = []
  for (const entry of nested) {
    const folder = entry.folder
    if (!folder.id || !folder.name) continue
    collections.push({ id: folder.id, name: folder.name, modifiedTime: folder.modifiedTime })
    for (const file of entry.files) files.push(placeFile(file, folder.id, folder.name))
  }

  files.sort((left, right) => (right.modifiedTime ?? '').localeCompare(left.modifiedTime ?? ''))
  collections.sort((left, right) => (right.modifiedTime ?? '').localeCompare(left.modifiedTime ?? ''))
  return { files, collections }
}

export async function readFolderName(folderId: string): Promise<string> {
  if (!isDriveFileId(folderId)) throw new Error('That folder is not available.')
  const cached = folderNameCache.get(folderId)
  if (cached && cached.expires > Date.now()) return cached.name
  if (cached) folderNameCache.delete(folderId)

  const inflight = folderNameInflight.get(folderId)
  if (inflight) return inflight

  const pending = fetchFolderName(folderId)
    .then((name) => {
      if (folderNameCache.size >= MAX_FOLDER_NAMES) {
        const oldest = folderNameCache.keys().next().value
        if (oldest !== undefined) folderNameCache.delete(oldest)
      }
      folderNameCache.set(folderId, { name, expires: Date.now() + FOLDER_NAME_TTL_MS })
      return name
    })
    .finally(() => {
      folderNameInflight.delete(folderId)
    })
  folderNameInflight.set(folderId, pending)
  return pending
}

async function fetchFolderName(folderId: string): Promise<string> {
  const folder = await getFile(folderId, 'id,name,mimeType,parents,trashed')
  if (!folder.id || folder.trashed || folder.mimeType !== FOLDER_MIME || !folder.name) {
    throw new Error('That folder is not available.')
  }
  const parents = folder.parents ?? []
  const hubId = await contentHubId()
  if (parents.includes(hubId)) return folder.name
  const clientsId = await clientsFolderId()
  if (clientsId && parents.includes(clientsId)) return folder.name
  throw new Error('That folder is not available.')
}

export async function readFileInFolder(
  folderId: string,
  fileId: string,
): Promise<{ id: string; name: string; mimeType: string; collectionName: string } | null> {
  try {
    const meta = await requireMediaFile(folderId, fileId)
    if (!meta.id || !meta.name || !meta.mimeType) return null
    const parentId = (meta.parents ?? []).find((id) => id !== folderId) ?? ''
    let collectionName = ''
    if (parentId) {
      const parent = await getFile(parentId, 'id,name,parents,trashed').catch(() => null)
      if (parent && !parent.trashed && parent.name) {
        if ((parent.parents ?? []).includes(folderId)) {
          collectionName = parent.name
        } else if (parent.parents?.[0]) {
          const grand = await getFile(parent.parents[0], 'id,name,trashed').catch(() => null)
          if (grand && !grand.trashed && grand.name) collectionName = grand.name
        }
      }
    }
    return { id: meta.id, name: meta.name, mimeType: meta.mimeType, collectionName }
  } catch {
    return null
  }
}

export { isDriveFileId } from './ids'

export async function downloadClientFile(folderId: string, fileId: string): Promise<{
  name: string
  mimeType: string
  body: ReadableStream<Uint8Array>
  collectionId: string
}> {
  const meta = await requireMediaFile(folderId, fileId)
  const media = await originalMedia(fileId)
  const collectionId = (meta.parents ?? []).find((parentId) => parentId !== folderId) ?? ''
  return {
    name: meta.name ?? 'download',
    mimeType: meta.mimeType ?? media.mimeType,
    body: media.body,
    collectionId,
  }
}

export type VerifiedZipSource = {
  id: string
  name: string
  collectionId: string
  expectedSize?: number
  modifiedAt?: Date
  open: () => Promise<ReadableStream<Uint8Array>>
}

export async function prepareClientZipEntries(
  folderId: string,
  fileIds: readonly string[],
): Promise<VerifiedZipSource[]> {
  const uniqueIds = [...new Set(fileIds.filter((id) => isDriveFileId(id)))]
  const parentCache: ParentLookupCache = new Map()
  const results = new Array<VerifiedZipSource | null>(uniqueIds.length).fill(null)
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(6, uniqueIds.length) }, async () => {
    while (nextIndex < uniqueIds.length) {
      const current = nextIndex
      nextIndex += 1
      const fileId = uniqueIds[current]
      if (!fileId) continue
      try {
        const meta = await requireMediaFile(folderId, fileId, parentCache)
        const expectedSize = meta.size ? Number(meta.size) : undefined
        const modifiedAt = meta.modifiedTime ? new Date(meta.modifiedTime) : undefined
        const collectionId = (meta.parents ?? []).find((parentId) => parentId !== folderId) ?? ''
        results[current] = {
          id: fileId,
          name: meta.name ?? fileId,
          collectionId,
          expectedSize: expectedSize && Number.isFinite(expectedSize) ? expectedSize : undefined,
          modifiedAt: modifiedAt && !Number.isNaN(modifiedAt.getTime()) ? modifiedAt : undefined,
          open: async () => (await originalMedia(fileId)).body,
        }
      } catch {
        results[current] = null
      }
    }
  })
  await Promise.all(workers)
  return results.filter((entry): entry is VerifiedZipSource => entry !== null)
}

export async function openClientVideo(
  folderId: string,
  fileId: string,
  range: string | null,
): Promise<{
  name: string
  mimeType: string
  status: number
  body: ReadableStream<Uint8Array>
  contentLength: string | null
  contentRange: string | null
}> {
  const meta = await requireMediaFile(folderId, fileId)
  if (!meta.mimeType?.startsWith('video/')) throw new Error('That file is not available.')
  const headers = new Headers()
  if (range) headers.set('Range', range)
  const response = await driveFetch(`files/${fileId}?alt=media&supportsAllDrives=true`, { headers })
  if (!response.ok || !response.body) throw new Error(`Google Drive request failed (${response.status}).`)
  return {
    name: meta.name ?? 'video',
    mimeType: meta.mimeType,
    status: response.status,
    body: response.body,
    contentLength: response.headers.get('content-length'),
    contentRange: response.headers.get('content-range'),
  }
}

export async function wideClientImage(folderId: string, fileId: string): Promise<{
  mimeType: string
  body: ReadableStream<Uint8Array>
}> {
  const meta = await requireMediaFile(folderId, fileId)
  if (!meta.mimeType?.startsWith('image/')) throw new Error('That file is not available.')
  const wide = await loadThumbnail(meta, WIDE_IMAGE_SIZE, false)
  if (wide) return wide
  const image = await originalMedia(fileId)
  return { mimeType: meta.mimeType, body: image.body }
}

export async function readContainedImage(
  folderId: string,
  fileId: string,
): Promise<{ mimeType: string; bytes: Uint8Array } | null> {
  try {
    const meta = await requireMediaFile(folderId, fileId)
    if (!meta.id || !meta.mimeType?.startsWith('image/')) return null
    const size = Number(meta.size ?? 0)
    if (!Number.isFinite(size) || size <= 0 || size > 2_500_000) return null
    const media = await originalMedia(meta.id)
    const bytes = new Uint8Array(await new Response(media.body).arrayBuffer())
    if (bytes.byteLength === 0 || bytes.byteLength > 2_500_000) return null
    return { mimeType: meta.mimeType, bytes }
  } catch {
    return null
  }
}

export async function thumbnailClientFile(
  folderId: string,
  fileId: string,
  _allowOriginal = false,
): Promise<{
  mimeType: string
  body: ReadableStream<Uint8Array>
} | null> {
  void _allowOriginal
  const meta = await requireMediaFile(folderId, fileId)
  return thumbnailFromMeta(meta)
}

export async function thumbnailForKnownFile(fileId: string): Promise<{
  mimeType: string
  body: ReadableStream<Uint8Array>
} | null> {
  if (!isDriveFileId(fileId)) return null
  const meta = await getFile(fileId, FILE_FIELDS)
  if (!meta.id || !meta.mimeType || meta.mimeType === FOLDER_MIME || !isMediaMime(meta.mimeType)) return null
  return thumbnailFromMeta(meta)
}

export function gridThumbnailFromLink(link: string): Promise<{
  mimeType: string
  body: ReadableStream<Uint8Array>
} | null> {
  return loadThumbnail({ thumbnailLink: link }, GRID_THUMBNAIL_SIZE, true)
}

export function wideThumbnailFromLink(link: string): Promise<{
  mimeType: string
  body: ReadableStream<Uint8Array>
} | null> {
  return loadThumbnail({ thumbnailLink: link }, WIDE_IMAGE_SIZE, false)
}

export async function wideThumbnailForKnownFile(fileId: string): Promise<{
  mimeType: string
  body: ReadableStream<Uint8Array>
} | null> {
  if (!isDriveFileId(fileId)) return null
  const meta = await getFile(fileId, FILE_FIELDS)
  if (!meta.id || !meta.mimeType?.startsWith('image/')) return null
  return loadThumbnail(meta, WIDE_IMAGE_SIZE, false)
}

async function thumbnailFromMeta(meta: DriveFileResource): Promise<{
  mimeType: string
  body: ReadableStream<Uint8Array>
} | null> {
  return loadThumbnail(meta, GRID_THUMBNAIL_SIZE, true)
}

async function loadThumbnail(
  meta: DriveFileResource,
  size: number,
  allowSmaller: boolean,
): Promise<{ mimeType: string; body: ReadableStream<Uint8Array> } | null> {
  if (!meta.thumbnailLink) return null
  const sized = sizedThumbnailUrl(meta.thumbnailLink, size)
  if (sized) {
    const image = await fetchThumbnail(sized)
    if (image) return image
    if (!allowSmaller || sized === meta.thumbnailLink) return null
  }
  if (!allowSmaller) return null
  return fetchThumbnail(meta.thumbnailLink)
}

async function fetchThumbnail(url: string): Promise<{ mimeType: string; body: ReadableStream<Uint8Array> } | null> {
  const plan = thumbnailFetchPlan(url)
  if (!plan) return null
  try {
    const headers = new Headers()
    if (plan.authorize) {
      const token = await accessToken()
      headers.set('Authorization', `Bearer ${token}`)
    }
    const thumbnail = await fetch(plan.href, { headers })
    if (!thumbnail.ok || !thumbnail.body) return null
    const mimeType = thumbnail.headers.get('content-type') || 'image/jpeg'
    if (!mimeType.startsWith('image/')) return null
    return { mimeType, body: thumbnail.body }
  } catch {
    return null
  }
}

async function originalMedia(fileId: string): Promise<{ mimeType: string; body: ReadableStream<Uint8Array> }> {
  const response = await driveFetch(`files/${fileId}?alt=media&supportsAllDrives=true`)
  if (!response.ok || !response.body) throw new Error(`Google Drive request failed (${response.status}).`)
  return { mimeType: response.headers.get('content-type') || 'application/octet-stream', body: response.body }
}

function sizedThumbnailUrl(link: string, size: number): string | null {
  if (/=s\d+/.test(link)) return link.replace(/=s\d+/, `=s${size}`)
  if (/[?&]sz=w?\d+/.test(link)) return link.replace(/([?&]sz=)w?\d+/, `$1w${size}`)
  if (/=w\d+(?:-h\d+)?/.test(link)) return link.replace(/=w\d+(?:-h\d+)?/, `=s${size}`)
  if (link.includes('?')) return null
  return `${link}=s${size}`
}

type ParentLookupCache = Map<string, Promise<DriveFileResource>>

async function requireMediaFile(
  folderId: string,
  fileId: string,
  parentCache?: ParentLookupCache,
): Promise<DriveFileResource> {
  if (!isDriveFileId(fileId) || !isDriveFileId(folderId)) throw new Error('That file is not available.')
  const key = `${folderId}:${fileId}`
  const cached = mediaAccess.get(key)
  if (cached && cached.expires > Date.now()) return cached.meta
  if (cached) mediaAccess.delete(key)

  if (!parentCache) {
    const inflight = mediaAccessInflight.get(key)
    if (inflight) return inflight
  }

  const pending = loadMediaFile(folderId, fileId, parentCache)
    .then((meta) => {
      rememberMediaAccess(key, meta)
      return meta
    })
    .finally(() => {
      if (!parentCache) mediaAccessInflight.delete(key)
    })
  if (!parentCache) mediaAccessInflight.set(key, pending)
  return pending
}

async function loadMediaFile(
  folderId: string,
  fileId: string,
  parentCache?: ParentLookupCache,
): Promise<DriveFileResource> {
  const meta = await getFile(fileId, FILE_FIELDS)
  if (!meta.id || !meta.mimeType || meta.trashed || meta.mimeType === FOLDER_MIME || !isMediaMime(meta.mimeType)) {
    throw new Error('That file is not available.')
  }
  const inside = await fileIsInside(meta, folderId, parentCache)
  if (!inside) throw new Error('That file is not available.')
  return meta
}

export async function fileBelongsToFolder(folderId: string, fileId: string): Promise<boolean> {
  try {
    await requireMediaFile(folderId, fileId)
    return true
  } catch {
    return false
  }
}

function rememberMediaAccess(key: string, meta: DriveFileResource) {
  if (mediaAccess.size >= MEDIA_ACCESS_LIMIT) {
    const oldest = mediaAccess.keys().next().value
    if (oldest) mediaAccess.delete(oldest)
  }
  mediaAccess.set(key, { expires: Date.now() + MEDIA_ACCESS_TTL_MS, meta })
}

async function getParentMeta(parentId: string, parentCache?: ParentLookupCache): Promise<DriveFileResource> {
  if (!parentCache) return getFile(parentId, 'id,parents,trashed')
  const cached = parentCache.get(parentId)
  if (cached) return cached
  const pending = getFile(parentId, 'id,parents,trashed').catch((error) => {
    parentCache.delete(parentId)
    throw error
  })
  parentCache.set(parentId, pending)
  return pending
}

async function fileIsInside(
  file: DriveFileResource,
  rootId: string,
  parentCache?: ParentLookupCache,
): Promise<boolean> {
  const seen = new Set<string>()
  let pending = file.parents ?? []
  for (let depth = 0; depth < 4 && pending.length > 0; depth += 1) {
    if (pending.includes(rootId)) return true
    const ids = pending.filter((parentId) => {
      if (seen.has(parentId)) return false
      seen.add(parentId)
      return true
    })
    if (ids.length === 0) return false
    const parents = await Promise.all(ids.map((parentId) => getParentMeta(parentId, parentCache)))
    const liveParents = parents.filter((parent) => !parent.trashed)
    pending = liveParents.flatMap((parent) => parent.parents ?? [])
  }
  return false
}

async function listCollectionFiles(folderId: string): Promise<DriveFileResource[]> {
  if (!folderId) return []
  const children = await listChildren(folderId)
  const files: DriveFileResource[] = []
  const nestedFolderIds: string[] = []
  for (const child of children) {
    if (!child.id || !child.name || !child.mimeType) continue
    if (isMediaMime(child.mimeType)) {
      files.push(child)
      continue
    }
    if (child.mimeType !== FOLDER_MIME) continue
    nestedFolderIds.push(child.id)
  }
  const nested = await mapWithConcurrency(nestedFolderIds, LIST_CONCURRENCY, (id) => listChildren(id))
  for (const group of nested) {
    for (const file of group) {
      if (!file.id || !file.name || !file.mimeType || !isMediaMime(file.mimeType)) continue
      files.push(file)
    }
  }
  return files
}

async function listChildren(folderId: string): Promise<DriveFileResource[]> {
  return listQuery(`${quote(folderId)} in parents and trashed = false`, `nextPageToken,files(${FILE_FIELDS})`)
}

function placeFile(file: DriveFileResource, collectionId: string | null, collectionName: string | null): DrivePlacedFile {
  return { ...toListedFile(file), collectionId, collectionName }
}

function toListedFile(file: DriveFileResource): DriveListedFile {
  return {
    id: file.id ?? '',
    name: file.name ?? '',
    mimeType: file.mimeType ?? '',
    size: file.size,
    modifiedTime: file.modifiedTime,
    width: file.imageMediaMetadata?.width ?? file.videoMediaMetadata?.width,
    height: file.imageMediaMetadata?.height ?? file.videoMediaMetadata?.height,
    durationMillis: file.videoMediaMetadata?.durationMillis,
    thumbnailLink: file.thumbnailLink,
  }
}

async function clientsFolderId(): Promise<string | null> {
  clientsFolder ??= findClientsFolderId()
  try {
    return await clientsFolder
  } catch (error) {
    clientsFolder = undefined
    throw error
  }
}

async function findClientsFolderId(): Promise<string | null> {
  const hubId = await contentHubId()
  const children = await listQuery(
    `${quote(hubId)} in parents and name = ${quote(CLIENTS_FOLDER_NAME)} and mimeType = '${FOLDER_MIME}' and trashed = false`,
    'nextPageToken,files(id,name)',
  )
  return children.find((item) => item.id && item.name === CLIENTS_FOLDER_NAME)?.id ?? null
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

async function contentHubId(): Promise<string> {
  contentHub ??= findContentHubId()
  try {
    return await contentHub
  } catch (error) {
    contentHub = undefined
    throw error
  }
}

async function findContentHubId(): Promise<string> {
  const parents = await listQuery(
    `name = ${quote(CONTENT_HUB_NAME)} and mimeType = '${FOLDER_MIME}' and trashed = false`,
    'nextPageToken,files(id,name)',
  )
  const parent = parents.find((item) => item.id && item.name === CONTENT_HUB_NAME)
  if (!parent?.id) throw new Error('The Content Hub folder is not available.')
  return parent.id
}

async function listQuery(query: string, fields: string): Promise<DriveFileResource[]> {
  const files: DriveFileResource[] = []
  let pageToken = ''
  do {
    const params = new URLSearchParams({
      q: query,
      fields,
      pageSize: '1000',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    })
    if (pageToken) params.set('pageToken', pageToken)
    const body = await driveJson<DriveList>(`files?${params.toString()}`)
    files.push(...(body.files ?? []))
    pageToken = body.nextPageToken ?? ''
  } while (pageToken)
  return files
}

async function getFile(fileId: string, fields: string): Promise<DriveFileResource> {
  const params = new URLSearchParams({ fields, supportsAllDrives: 'true' })
  return driveJson<DriveFileResource>(`files/${fileId}?${params.toString()}`)
}

async function driveJson<T>(path: string, request?: DriveRequest): Promise<T> {
  const response = await driveFetch(path, request)
  if (!response.ok) throw new Error(await driveError(response))
  return (await response.json()) as T
}

async function driveFetch(path: string, request?: DriveRequest): Promise<Response> {
  const token = await accessToken()
  const headers = new Headers({ Authorization: `Bearer ${token}` })
  request?.headers?.forEach((value, key) => {
    if (key.toLowerCase() === 'authorization') return
    headers.set(key, value)
  })
  if (request?.body) headers.set('Content-Type', 'application/json')
  return fetch(`https://www.googleapis.com/drive/v3/${path}`, {
    method: request?.method ?? 'GET',
    headers,
    body: request?.body,
  })
}

async function accessToken(): Promise<string> {
  try {
    const client = driveClient()
    const access = await client.getAccessToken()
    if (!access.token) throw new Error('Google Drive credentials are not configured.')
    return access.token
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (/invalid_grant/i.test(message)) jwtClient = undefined
    throw error
  }
}

function driveClient(): JWT {
  if (jwtClient) return jwtClient
  const credentials = readCredentials()
  jwtClient = new JWT({
    email: credentials.client_email,
    key: credentials.private_key,
    scopes: [DRIVE_SCOPE],
  })
  return jwtClient
}

function readCredentials(): ServiceAccount {
  const inline = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()
  if (inline) {
    const parsed = parseServiceAccount(inline)
    if (!parsed) throw new Error('Google Drive credentials are not configured.')
    return parsed
  }
  const keyFile = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_PATH
  if (!keyFile) throw new Error('Google Drive credentials are not configured.')
  let raw: string
  try {
    raw = readFileSync(keyFile, 'utf8')
  } catch {
    throw new Error('Google Drive credentials are not configured.')
  }
  const parsed = parseServiceAccount(raw)
  if (!parsed) throw new Error('Google Drive credentials are not configured.')
  return parsed
}

function parseServiceAccount(raw: string): ServiceAccount | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    return isServiceAccount(parsed) ? parsed : null
  } catch {
    return null
  }
}

function isServiceAccount(value: unknown): value is ServiceAccount {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.client_email === 'string' && typeof record.private_key === 'string' && record.private_key.length > 0
}

async function driveError(response: Response): Promise<string> {
  const fallback = `Google Drive request failed (${response.status}).`
  try {
    const body = (await response.json()) as { error?: { message?: string } }
    const message = body.error?.message
    if (!message || message.length > 240) return fallback
    if (message.includes('PRIVATE') || message.includes('BEGIN')) return fallback
    return message
  } catch {
    return fallback
  }
}

function quote(value: string): string {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
}

function isMediaMime(mimeType: string): boolean {
  return mimeType.startsWith('image/') || mimeType.startsWith('video/')
}

export async function readUploadedMedia(fileId: string): Promise<{
  id: string
  name: string
  mimeType: string
  parentId: string
  bytes: number
} | null> {
  if (!isDriveFileId(fileId)) return null
  const file = await getFile(fileId, 'id,name,mimeType,parents,size,trashed')
  if (!file.id || !file.name || !file.mimeType || file.trashed || !isMediaMime(file.mimeType)) return null
  const parentId = file.parents?.[0] ?? ''
  const bytes = Number(file.size ?? '')
  if (!isDriveFileId(parentId)) return null
  return {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    parentId,
    bytes: Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 0,
  }
}

export async function readDirectChildFolder(
  parentId: string,
  childId: string,
): Promise<{ id: string; name: string } | null> {
  if (!isDriveFileId(parentId) || !isDriveFileId(childId)) return null
  const folder = await getFile(childId, 'id,name,mimeType,parents,trashed')
  if (!folder.id || !folder.name || folder.trashed || folder.mimeType !== FOLDER_MIME) return null
  if (folder.name === BRAND_FOLDER_NAME) return null
  if (!(folder.parents ?? []).includes(parentId)) return null
  return { id: folder.id, name: folder.name }
}
