import 'server-only'
import { formatVariantId } from '@/data/exports'
import { listContainedMedia, readContainedFolder } from '@/lib/drive/client'
import { readCollectionRecords } from '@/lib/drive/publish'
import { readAssetCopy, type AssetCopy } from '@/lib/drive/tags'
import { lisbonDateKey } from '@/lib/content-day'
import { embargoActive } from '@/lib/press'
import { readShare } from '@/lib/share/store'
import type { SharedCollectionView } from '@/lib/share/types'

const SHARED_VIEW_TTL_MS = 20_000
const MAX_SHARED_VIEWS = 100
const sharedViewCache = new Map<string, { value: SharedCollectionView | null; dayKey: string; expiresAt: number; embargoKey: string }>()
const sharedViewInflight = new Map<string, Promise<SharedCollectionView | null>>()

export async function loadSharedCollection(token: string): Promise<SharedCollectionView | null> {
  const share = await readShare(token)
  if (!share) return null
  const dayKey = lisbonDateKey()
  const key = `${token}:${share.folderId}`
  const hit = sharedViewCache.get(key)
  if (hit && hit.expiresAt > Date.now() && hit.dayKey === dayKey && (await embargoKeyStillCurrent(hit.embargoKey))) return hit.value

  const inflight = sharedViewInflight.get(key)
  if (inflight) return inflight

  const pending = fetchSharedCollection(share.folderId)
    .then((loaded) => {
      if (sharedViewCache.size >= MAX_SHARED_VIEWS) {
        const oldest = sharedViewCache.keys().next().value
        if (oldest !== undefined) sharedViewCache.delete(oldest)
      }
      sharedViewCache.set(key, {
        value: loaded?.view ?? null,
        dayKey,
        expiresAt: Date.now() + SHARED_VIEW_TTL_MS,
        embargoKey: loaded?.embargoKey ?? '',
      })
      return loaded?.view ?? null
    })
    .finally(() => {
      sharedViewInflight.delete(key)
    })
  sharedViewInflight.set(key, pending)
  return pending
}

async function embargoKeyStillCurrent(embargoKey: string): Promise<boolean> {
  const ids = embargoKey ? embargoKey.split('|').map((part) => part.slice(0, part.indexOf('='))).filter(Boolean) : []
  if (ids.length === 0) return embargoKey === ''
  const copy = await readAssetCopy(ids)
  return embargoSignature(ids, copy) === embargoKey
}

function embargoSignature(fileIds: string[], copy: Map<string, AssetCopy>): string {
  return fileIds
    .map((id) => `${id}=${copy.get(id)?.press.embargoUntil ?? ''}`)
    .sort()
    .join('|')
}

async function fetchSharedCollection(folderId: string): Promise<{ view: SharedCollectionView; embargoKey: string } | null> {
  const [folder, rawListed, records] = await Promise.all([
    readContainedFolder(folderId),
    listContainedMedia(folderId),
    readCollectionRecords([folderId]),
  ])
  if (!folder) return null
  const listed = rawListed.filter((file) => !formatVariantId(file.name))
  const copy = await readAssetCopy(listed.map((file) => file.id))
  const record = records.get(folderId)
  const embargoKey = embargoSignature(
    listed.map((file) => file.id),
    copy,
  )
  const visible = listed.filter((file) => !embargoActive(copy.get(file.id)?.press.embargoUntil ?? ''))
  const ids = new Set(visible.map((file) => file.id))
  const files = [...visible]
    .sort((left, right) => (right.modifiedTime ?? '').localeCompare(left.modifiedTime ?? ''))
    .map((file) => ({
      id: file.id,
      title: titleFromName(file.name),
      fileName: file.name,
      type: file.mimeType.startsWith('video/') ? ('Video' as const) : ('Photography' as const),
      description: copy.get(file.id)?.suggestedUse ?? '',
    }))
  return {
    embargoKey,
    view: {
      title: folder.name,
      description: record?.description ?? '',
      date: formatDate(folder.modifiedTime),
      files,
      maps: (record?.maps ?? [])
        .map((map) => ({ description: map.description, fileIds: map.fileIds.filter((id) => ids.has(id)) }))
        .filter((map) => map.fileIds.length >= 2),
    },
  }
}

function titleFromName(name: string): string {
  const extension = name.lastIndexOf('.')
  const title = extension > 0 ? name.slice(0, extension) : name
  return title.replaceAll('_', ' ').trim() || name
}

function formatDate(value: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date)
}
