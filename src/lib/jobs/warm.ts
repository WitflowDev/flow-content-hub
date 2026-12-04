import 'server-only'
import { gridThumbnailFromLink, thumbnailForKnownFile } from '@/lib/drive/client'
import { listExistingThumbIds, markSkippedThumb, readLibraryIndex, writeStoredThumb } from '@/lib/library-index/store'

const WARM_BATCH = 40
const WARM_CONCURRENCY = 5
const MAX_SCAN_SLICES = 5
const MAX_THUMB_BYTES = 400_000

const inFlightThumbs = new Set<string>()

export async function warmFolderThumbnails(
  folderId: string,
  startCursor = 0,
): Promise<{ more: boolean; nextCursor: number }> {
  const indexed = await readLibraryIndex(folderId)
  if (!indexed || indexed.snapshot.fileIds.length === 0) return { more: false, nextCursor: 0 }

  const allFileIds = indexed.snapshot.fileIds
  const total = allFileIds.length
  let scanCursor = Math.max(0, Math.min(startCursor, total))
  const batch: string[] = []

  for (let sliceCount = 0; sliceCount < MAX_SCAN_SLICES && scanCursor < total && batch.length < WARM_BATCH; sliceCount += 1) {
    const slice = allFileIds.slice(scanCursor, scanCursor + WARM_BATCH)
    scanCursor += slice.length
    const existing = await listExistingThumbIds(folderId, slice)
    for (const fileId of slice) {
      if (existing.has(fileId)) continue
      const key = `${folderId}:${fileId}`
      if (inFlightThumbs.has(key)) continue
      batch.push(fileId)
      if (batch.length >= WARM_BATCH) break
    }
  }

  const hasMore = scanCursor < total
  const nextCursor = hasMore ? scanCursor : 0
  if (batch.length === 0) return { more: hasMore, nextCursor }

  let cursor = 0
  const workers = Array.from({ length: Math.min(WARM_CONCURRENCY, batch.length) }, async () => {
    while (cursor < batch.length) {
      const current = cursor
      cursor += 1
      const fileId = batch[current]
      if (!fileId) continue
      const key = `${folderId}:${fileId}`
      if (inFlightThumbs.has(key)) continue
      inFlightThumbs.add(key)
      try {
        const link = indexed.snapshot.thumbs[fileId] ?? null
        const image = link ? await gridThumbnailFromLink(link) : await thumbnailForKnownFile(fileId)
        if (!image) {
          await markSkippedThumb(folderId, fileId).catch(() => undefined)
          continue
        }
        const bytes = Buffer.from(await new Response(image.body).arrayBuffer())
        if (bytes.byteLength === 0 || bytes.byteLength > MAX_THUMB_BYTES) {
          await markSkippedThumb(folderId, fileId).catch(() => undefined)
          continue
        }
        await writeStoredThumb(folderId, fileId, { mimeType: image.mimeType, base64: bytes.toString('base64') }).catch(
          () => undefined,
        )
      } finally {
        inFlightThumbs.delete(key)
      }
    }
  })

  await Promise.all(workers)
  return { more: hasMore, nextCursor }
}
