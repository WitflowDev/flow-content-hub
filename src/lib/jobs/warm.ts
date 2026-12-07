import 'server-only'
import { gridThumbnailFromLink, thumbnailForKnownFile } from '@/lib/drive/client'
import type { JobPace } from '@/lib/jobs/pace'
import { listExistingThumbIds, markSkippedThumb, readLibraryIndex, writeStoredThumb } from '@/lib/library-index/store'

const WARM_BATCH = 40
const WARM_CONCURRENCY = 5
const MAX_SCAN_SLICES = 5
const MAX_THUMB_BYTES = 400_000

const inFlightThumbs = new Set<string>()

export async function warmFolderThumbnails(
  folderId: string,
  startCursor = 0,
  pace?: JobPace,
): Promise<{ more: boolean; nextCursor: number }> {
  const indexed = await readLibraryIndex(folderId)
  if (!indexed || indexed.snapshot.fileIds.length === 0) return { more: false, nextCursor: 0 }

  const allFileIds = indexed.snapshot.fileIds
  const total = allFileIds.length
  let index = Math.max(0, Math.min(startCursor, total))
  let warmed = 0

  for (let sliceCount = 0; sliceCount < MAX_SCAN_SLICES && index < total && warmed < WARM_BATCH; sliceCount += 1) {
    if (pace && !(await pace.beat(index))) return { more: true, nextCursor: index }
    const slice = allFileIds.slice(index, index + WARM_BATCH)
    const existing = await listExistingThumbIds(folderId, slice)
    let cursor = 0
    let halted = false
    const workers = Array.from({ length: Math.min(WARM_CONCURRENCY, slice.length) }, async () => {
      while (!halted && cursor < slice.length && warmed < WARM_BATCH) {
        if (pace && !(await pace.beat(index + cursor))) {
          halted = true
          return
        }
        const current = cursor
        cursor += 1
        const fileId = slice[current]
        if (!fileId || existing.has(fileId)) continue
        const key = `${folderId}:${fileId}`
        if (inFlightThumbs.has(key)) continue
        inFlightThumbs.add(key)
        warmed += 1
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
    if (halted) return { more: true, nextCursor: index }
    index += slice.length
  }

  const hasMore = index < total
  return { more: hasMore, nextCursor: hasMore ? index : 0 }
}
