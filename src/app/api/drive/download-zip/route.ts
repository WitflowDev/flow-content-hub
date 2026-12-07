import { after } from 'next/server'
import { recordDownloads } from '@/lib/admin/downloads'
import { prepareClientZipEntries } from '@/lib/drive/client'
import { isDriveFileId } from '@/lib/drive/ids'
import { filterVisibleFileIds } from '@/lib/drive/library'
import { MAX_ZIP_FILES, selectZipFiles, type ZipSelection } from '@/lib/drive/zip-request'
import { driveFolderForCurrentUser } from '@/lib/drive/resolve'
import { getSessionUser } from '@/lib/firebase/session'
import { contentDisposition } from '@/lib/http/disposition'
import { releaseInflight, streamHoldingInflight, tryAcquireInflight } from '@/lib/http/inflight'
import { isSameOrigin } from '@/lib/http/same-origin'
import { reportError } from '@/lib/observe'
import { readPreviewTarget } from '@/lib/preview'
import { createZipStream } from '@/lib/zipStream'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

const MAX_CONCURRENT_ZIPS = 3

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return new Response('Forbidden', { status: 403 })

  const user = await getSessionUser()
  if (!user) return new Response('Sign in to download.', { status: 401 })

  const folder = await driveFolderForCurrentUser()
  if (!folder) return new Response('Not found', { status: 404 })

  const parsed = await parseZipRequest(request)
  if (!parsed) return new Response('No files selected.', { status: 400 })
  if (!parsed.ok) return rejectZipSelection(parsed.reason)

  let fileIds = [...new Set(parsed.fileIds.filter((id) => isDriveFileId(id)))]
  if (fileIds.length === 0) return new Response('No files selected.', { status: 400 })

  const slot = `zip:${user.uid}`
  if (!tryAcquireInflight(slot, MAX_CONCURRENT_ZIPS)) {
    return new Response('Too many downloads in progress.', { status: 429 })
  }
  let handedOff = false
  try {
    fileIds = await filterVisibleFileIds(folder.id, fileIds)
    if (fileIds.length === 0) return new Response('Not found', { status: 404 })

    const entries = await prepareClientZipEntries(folder.id, fileIds)
    if (entries.length === 0) return new Response('Not found', { status: 404 })

    const preview = await readPreviewTarget()
    if (!preview) {
      const uid = user.uid
      const recorded = entries.map((entry) => ({
        uid,
        fileId: entry.id,
        collectionId: entry.collectionId,
        name: entry.name,
      }))
      after(async () => {
        try {
          await recordDownloads(recorded)
        } catch (error: unknown) {
          reportError('downloads.record', error)
        }
      })
    }

    const archiveName = buildZipFilename(parsed.name || folder.name || 'Flow_Content')
    const stream = streamHoldingInflight(slot, createZipStream(entries))
    handedOff = true
    return new Response(stream, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': contentDisposition(archiveName, false),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } finally {
    if (!handedOff) releaseInflight(slot)
  }
}

async function parseZipRequest(request: Request): Promise<ZipSelection | null> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase()
  try {
    if (contentType.includes('application/json')) {
      const body = (await request.json()) as { fileIds?: unknown; name?: unknown }
      return selectZipFiles(body.fileIds, body.name)
    }
    const form = await request.formData()
    return selectZipFiles(form.getAll('fileId'), form.get('name'))
  } catch {
    return null
  }
}

function rejectZipSelection(reason: Exclude<ZipSelection, { ok: true }>['reason']): Response {
  switch (reason) {
    case 'too-many':
      return new Response(`Select up to ${MAX_ZIP_FILES} files at a time.`, { status: 400 })
    case 'invalid':
      return new Response('No files selected.', { status: 400 })
    default: {
      const unexpected: never = reason
      return unexpected
    }
  }
}

function buildZipFilename(rawName: string): string {
  const cleaned = rawName
    .replace(/[\r\n"/\\:*?<>|]+/g, ' ')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80)
  const base = cleaned || 'Flow_Content'
  return base.toLowerCase().endsWith('.zip') ? base : `${base}.zip`
}
