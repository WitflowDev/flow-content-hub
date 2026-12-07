import type { PhotoDraft, ReadyCustomSize } from '@/components/admin/PhotoFormats'
import type { DraftMap } from '@/components/screens/UploadMaps'
import { CENTER_CROP, customFormatId, EXPORT_FORMATS, variantFileName, type ExportId } from '@/data/exports'
import { finishUploadBatch, saveCollectionMaps, setCollectionCover } from '@/lib/admin/content'
import { putResumableToDrive } from '@/lib/admin/driveResumablePut'
import type { PhotoFramesInput } from '@/lib/admin/photo-frames-validation'

export const UPLOAD_SLOTS = 3
export const FINISH_BATCH_CHUNK = 200

export type StandardStarts = { photo: number; video: number }

export type PendingCompletion = {
  fileId: string
  ticket: string
  name: string
  frames?: PhotoFramesInput
}

export type FailedUploadItem = {
  name: string
  reason: string
}

export type PendingFinalization = {
  accountId: string
  destinationId: string
  uploadedIds: string[]
  pendingCompletions: PendingCompletion[]
  coverFileId: string | null
  coverApplied: boolean
  maps: Array<{ fileIds: string[]; description: string }>
  mapsApplied: boolean
  completeBatch: boolean
}

export type UploadBatchResult =
  | {
      ok: true
      status: 'completed'
      destinationId: string
      uploadedIds: string[]
      savedNames: string[]
    }
  | {
      ok: false
      status: 'finalization_failed' | 'partial' | 'failed'
      error: string
      destinationId: string
      uploadedIds: string[]
      savedNames: string[]
      failedItems: FailedUploadItem[]
      finalizationOk: boolean
      finalizationError: string | null
      pendingFinalization: PendingFinalization | null
    }

export type UploadOrchestratorDeps = {
  fetchImpl?: typeof fetch
  putToDrive?: typeof putResumableToDrive
  setCollectionCover?: typeof setCollectionCover
  saveCollectionMaps?: typeof saveCollectionMaps
  finishUploadBatch?: typeof finishUploadBatch
}

export class CompletionUploadError extends Error {
  readonly fileId: string
  readonly ticket: string
  readonly fileName: string
  readonly frames?: PhotoFramesInput

  constructor(message: string, details: { fileId: string; ticket: string; fileName: string; frames?: PhotoFramesInput }) {
    super(message)
    this.name = 'CompletionUploadError'
    this.fileId = details.fileId
    this.ticket = details.ticket
    this.fileName = details.fileName
    this.frames = details.frames
  }
}

export function buildStandardFileNames(files: File[], starts: StandardStarts): string[] {
  let photo = starts.photo
  let video = starts.video
  return files.map((file) => {
    const videoFile = isVideoFile(file)
    const number = videoFile ? video : photo
    if (videoFile) video += 1
    else photo += 1
    if (number > 9999) throw new Error('This folder already has too many standard names.')
    return `${videoFile ? 'Video' : 'Photo'} #${number}${fileExtension(file)}`
  })
}

export function isVideoFile(file: File): boolean {
  if (file.type.startsWith('video/')) return true
  const extension = fileExtension(file)
  return extension === '.mp4' || extension === '.mov' || extension === '.webm'
}

export function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true
  return /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name)
}

export function fileExtension(file: File): string {
  const dot = file.name.lastIndexOf('.')
  const fromName = dot > 0 ? file.name.slice(dot).toLowerCase() : ''
  if (/^\.[a-z0-9]{2,5}$/.test(fromName)) return fromName
  switch (file.type) {
    case 'image/jpeg':
      return '.jpg'
    case 'image/png':
      return '.png'
    case 'image/webp':
      return '.webp'
    case 'image/gif':
      return '.gif'
    case 'image/heic':
      return '.heic'
    case 'image/heif':
      return '.heif'
    case 'video/mp4':
      return '.mp4'
    case 'video/quicktime':
      return '.mov'
    case 'video/webm':
      return '.webm'
    default:
      return ''
  }
}

export function limiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0
  const waiting: Array<() => void> = []
  return function limit<T>(task: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const start = () => {
        active += 1
        task().then(resolve, reject).finally(() => {
          active -= 1
          const next = waiting.shift()
          if (next) next()
        })
      }
      if (active < max) start()
      else waiting.push(start)
    })
  }
}

export function formatUploadProgress(loadedParts: number[], totalBytes: number, done: number, totalFiles: number): string {
  if (totalBytes <= 0) return `Uploading ${done} of ${totalFiles}`
  const loaded = loadedParts.reduce((sum, value) => sum + value, 0)
  const percent = Math.min(100, Math.max(0, Math.round((loaded / totalBytes) * 100)))
  return `Uploading ${percent}% (${done}/${totalFiles})`
}

export async function finishBatchChunked(
  accountId: string,
  fileIds: string[],
  finishFn: typeof finishUploadBatch = finishUploadBatch,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const uniqueIds = [...new Set(fileIds.filter((id) => id.length > 0))]
  if (uniqueIds.length === 0) return { ok: true }
  try {
    if (uniqueIds.length <= FINISH_BATCH_CHUNK) {
      return await finishFn({ accountId, fileIds: uniqueIds })
    }
    for (let start = 0; start < uniqueIds.length; start += FINISH_BATCH_CHUNK) {
      const result = await finishFn({
        accountId,
        fileIds: uniqueIds.slice(start, start + FINISH_BATCH_CHUNK),
      })
      if (!result.ok) return result
    }
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error && error.message ? error.message : 'The library could not be refreshed.',
    }
  }
}

export async function prepareUpload(
  input: {
    accountId: string
    destinationId: string
    collectionName: string
    collectionDescription: string
    includeStandardStarts?: boolean
  },
  options?: { signal?: AbortSignal },
  deps?: UploadOrchestratorDeps,
): Promise<{ batchToken: string; destinationId: string; standardStarts?: StandardStarts }> {
  const fetchFn = deps?.fetchImpl ?? fetch
  const started = await fetchFn('/api/admin/uploads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: options?.signal,
    body: JSON.stringify({
      prepare: true,
      accountId: input.accountId,
      destinationId: input.destinationId,
      collectionName: input.collectionName,
      collectionDescription: input.collectionDescription,
      includeStandardStarts: Boolean(input.includeStandardStarts),
    }),
  })
  const body: unknown = await started.json().catch(() => null)
  if (!started.ok || !isPreparedUpload(body)) throw new Error(messageFrom(body, 'The upload could not be started.'))
  return body
}

export async function completeUploadedFile(
  input: { ticket: string; fileId: string; frames?: PhotoFramesInput },
  deps?: UploadOrchestratorDeps,
): Promise<{ fileId: string }> {
  const fetchFn = deps?.fetchImpl ?? fetch
  const payload = input.frames
    ? {
        ticket: input.ticket,
        fileId: input.fileId,
        formats: input.frames.formats,
        crops: input.frames.crops,
        customs: input.frames.customs,
      }
    : { ticket: input.ticket, fileId: input.fileId }
  const saved = await fetchFn('/api/admin/uploads/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const savedBody: unknown = await saved.json().catch(() => null)
  if (!saved.ok || !isSavedFile(savedBody)) {
    throw new Error(messageFrom(savedBody, 'The file could not be saved to Drive.'))
  }
  return { fileId: savedBody.fileId }
}

export async function uploadOne(
  input: {
    file: File
    fileName: string
    accountId: string
    batchToken: string
    tags: string
    suggestedUse: string
    formats: ExportId[]
    frames?: PhotoFramesInput
    variant?: { parentId: string; format?: ExportId; customId?: string; customLabel?: string; customWidth?: number; customHeight?: number }
  },
  options?: {
    signal?: AbortSignal
    onProgress?: (loadedBytes: number) => void
    onDriveUploaded?: (entry: PendingCompletion) => void
  },
  deps?: UploadOrchestratorDeps,
): Promise<{ fileId: string }> {
  const fetchFn = deps?.fetchImpl ?? fetch
  const putFn = deps?.putToDrive ?? putResumableToDrive
  const started = await fetchFn('/api/admin/uploads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: options?.signal,
    body: JSON.stringify({
      accountId: input.accountId,
      destinationId: '',
      collectionName: '',
      collectionDescription: '',
      fileName: input.fileName,
      mimeType: input.file.type,
      size: input.file.size,
      tags: input.tags,
      suggestedUse: input.suggestedUse,
      formats: input.formats,
      batchToken: input.batchToken,
      variantParentId: input.variant?.parentId ?? '',
      variantFormat: input.variant?.format ?? null,
      variantCustomId: input.variant?.customId ?? '',
      variantCustomLabel: input.variant?.customLabel ?? '',
      variantCustomWidth: input.variant?.customWidth ?? 0,
      variantCustomHeight: input.variant?.customHeight ?? 0,
    }),
  })
  const startedBody: unknown = await started.json().catch(() => null)
  if (!started.ok || !isUploadSession(startedBody)) throw new Error(messageFrom(startedBody, 'The upload could not be started.'))

  const fileId = await putFn(
    input.file,
    startedBody.mimeType || 'application/octet-stream',
    startedBody.uploadUrl,
    {
      signal: options?.signal,
      onProgress: options?.onProgress,
    },
  )

  options?.onDriveUploaded?.({
    fileId,
    ticket: startedBody.ticket,
    name: input.fileName,
    ...(input.frames ? { frames: input.frames } : {}),
  })

  try {
    return await completeUploadedFile({ ticket: startedBody.ticket, fileId, frames: input.frames }, deps)
  } catch (error) {
    throw new CompletionUploadError(
      error instanceof Error && error.message ? error.message : 'The file could not be saved to Drive.',
      { fileId, ticket: startedBody.ticket, fileName: input.fileName, ...(input.frames ? { frames: input.frames } : {}) },
    )
  }
}

export async function finalizeUploadBatch(
  pending: PendingFinalization,
  deps?: UploadOrchestratorDeps,
): Promise<{ ok: true; pending: PendingFinalization } | { ok: false; error: string; pending: PendingFinalization }> {
  const coverFn = deps?.setCollectionCover ?? setCollectionCover
  const mapsFn = deps?.saveCollectionMaps ?? saveCollectionMaps
  const finishFn = deps?.finishUploadBatch ?? finishUploadBatch

  const remainingCompletions: PendingCompletion[] = []
  let firstError = ''

  for (const item of pending.pendingCompletions) {
    try {
      await completeUploadedFile({ ticket: item.ticket, fileId: item.fileId, frames: item.frames }, deps)
    } catch (error) {
      remainingCompletions.push(item)
      if (!firstError) {
        firstError = error instanceof Error && error.message ? error.message : 'The file could not be saved to Drive.'
      }
    }
  }

  let coverApplied = pending.coverApplied
  let mapsApplied = pending.mapsApplied

  if (pending.completeBatch && remainingCompletions.length === 0) {
    if (pending.coverFileId && !coverApplied) {
      try {
        const savedCover = await coverFn({
          accountId: pending.accountId,
          folderId: pending.destinationId,
          fileId: pending.coverFileId,
          refresh: false,
        })
        if (savedCover.ok) coverApplied = true
        else if (!firstError) firstError = savedCover.message
      } catch (error) {
        if (!firstError) firstError = error instanceof Error && error.message ? error.message : 'The cover could not be saved.'
      }
    }

    if (pending.maps.length > 0 && !mapsApplied) {
      try {
        const savedMaps = await mapsFn({
          accountId: pending.accountId,
          folderId: pending.destinationId,
          maps: pending.maps,
          refresh: false,
        })
        if (savedMaps.ok) mapsApplied = true
        else if (!firstError) firstError = savedMaps.message
      } catch (error) {
        if (!firstError) {
          firstError = error instanceof Error && error.message ? error.message : 'The content maps could not be saved.'
        }
      }
    }
  }

  let batchFinished = pending.uploadedIds.length === 0
  if (pending.uploadedIds.length > 0) {
    const finished = await finishBatchChunked(pending.accountId, pending.uploadedIds, finishFn)
    if (finished.ok) batchFinished = true
    else if (!firstError) firstError = finished.message
  }

  const nextPending: PendingFinalization = {
    ...pending,
    pendingCompletions: remainingCompletions,
    coverApplied,
    mapsApplied,
  }

  const coverDone = !pending.completeBatch || !pending.coverFileId || coverApplied
  const mapsDone = !pending.completeBatch || pending.maps.length === 0 || mapsApplied
  if (remainingCompletions.length === 0 && coverDone && mapsDone && batchFinished) {
    return { ok: true, pending: nextPending }
  }

  return {
    ok: false,
    error: firstError || 'The upload could not be finalized.',
    pending: nextPending,
  }
}

export async function runSingleFormatUpload(
  params: {
    accountId: string
    destination: string
    collectionName: string
    collectionDescription: string
    tags: string
    suggestedUse: string
    useMode: 'shared' | 'each'
    fileUses: string[]
    standardNames: boolean
    picked: File[]
    maps: DraftMap[]
    coverIndex: number
    signal?: AbortSignal
    onProgress?: (label: string) => void
  },
  deps?: UploadOrchestratorDeps,
): Promise<UploadBatchResult> {
  const controller = new AbortController()
  const cleanupSignal = linkAbortSignal(params.signal, controller)
  let destinationId = params.destination === 'new' ? '' : params.destination
  const namedCollection = params.destination === 'new' ? params.collectionName : ''
  const canMap = params.destination !== '' && params.picked.length > 1

  const uploadedIds: string[] = []
  const savedNames: string[] = []
  const pendingCompletions: PendingCompletion[] = []
  const failedItems: FailedUploadItem[] = []
  const savedByIndex = new Array<string>(params.picked.length).fill('')
  let firstError = ''

  try {
    const batch = await prepareUpload(
      {
        accountId: params.accountId,
        destinationId,
        collectionName: namedCollection,
        collectionDescription: params.collectionDescription,
        includeStandardStarts: params.standardNames,
      },
      { signal: controller.signal },
      deps,
    )
    destinationId = batch.destinationId
    const names = params.standardNames
      ? buildStandardFileNames(params.picked, batch.standardStarts ?? { photo: 1, video: 1 })
      : params.picked.map((file) => file.name)

    const limit = limiter(UPLOAD_SLOTS)
    const totalBytes = params.picked.reduce((sum, file) => sum + file.size, 0)
    const loadedByIndex = new Array<number>(params.picked.length).fill(0)
    let done = 0
    let lastLabel = ''
    const updateProgress = () => {
      const label = formatUploadProgress(loadedByIndex, totalBytes, done, params.picked.length)
      if (label !== lastLabel) {
        lastLabel = label
        params.onProgress?.(label)
      }
    }
    updateProgress()

    const results = await Promise.allSettled(
      params.picked.map(async (file, index) => {
        const targetName = names[index] ?? file.name
        try {
          const saved = await limit(() =>
            uploadOne(
              {
                file,
                fileName: targetName,
                accountId: params.accountId,
                batchToken: batch.batchToken,
                tags: params.tags,
                suggestedUse: params.picked.length > 1 && params.useMode === 'each' ? (params.fileUses[index] ?? '') : params.suggestedUse,
                formats: [],
              },
              {
                signal: controller.signal,
                onProgress: (loadedBytes) => {
                  loadedByIndex[index] = Math.min(file.size, loadedBytes)
                  updateProgress()
                },
                onDriveUploaded: (entry) => {
                  recordUploaded(uploadedIds, savedNames, entry.fileId, entry.name)
                  savedByIndex[index] = entry.fileId
                },
              },
              deps,
            ),
          )
          loadedByIndex[index] = file.size
          done += 1
          updateProgress()
          return saved.fileId
        } catch (error) {
          const message = error instanceof Error && error.message ? error.message : 'The file could not be saved to Drive.'
          if (error instanceof CompletionUploadError) {
            recordPendingCompletion(pendingCompletions, {
              fileId: error.fileId,
              ticket: error.ticket,
              name: error.fileName,
            })
          } else {
            failedItems.push({ name: targetName, reason: message })
          }
          if (!firstError) firstError = message
          throw error
        }
      }),
    )

    void results

    const completeBatch = failedItems.length === 0 && pendingCompletions.length === 0
    const coverFileId =
      completeBatch && params.destination === 'new' && destinationId && uploadedIds.length > 0
        ? (savedByIndex[params.coverIndex] || uploadedIds[0] || null)
        : null
    const readyMaps =
      completeBatch && canMap && destinationId
        ? params.maps
            .map((map) => ({
              description: map.description,
              fileIds: map.order.map((index) => savedByIndex[index] ?? '').filter((id) => id.length > 0),
            }))
            .filter((map) => map.fileIds.length >= 2)
        : []

    return settleBatchResult({
      accountId: params.accountId,
      destinationId,
      uploadedIds,
      savedNames,
      pendingCompletions,
      failedItems,
      coverFileId,
      maps: readyMaps,
      completeBatch,
      firstError,
      deps,
    })
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : 'The upload could not be started.'
    return {
      ok: false,
      status: 'failed',
      error: message,
      destinationId,
      uploadedIds,
      savedNames,
      failedItems: failedItems.length > 0 ? failedItems : [{ name: 'Upload', reason: message }],
      finalizationOk: false,
      finalizationError: null,
      pendingFinalization: null,
    }
  } finally {
    cleanupSignal()
  }
}

export async function runSeveralFormatUpload(
  params: {
    accountId: string
    destination: string
    collectionName: string
    collectionDescription: string
    tags: string
    suggestedUse: string
    standardNames: boolean
    severalMode: 'ready' | 'make'
    prepared: Array<{ photo: PhotoDraft; customs: ReadyCustomSize[] }>
    coverIndex: number
    signal?: AbortSignal
    onProgress?: (label: string) => void
  },
  deps?: UploadOrchestratorDeps,
): Promise<UploadBatchResult> {
  const controller = new AbortController()
  const cleanupSignal = linkAbortSignal(params.signal, controller)
  let destinationId = params.destination === 'new' ? '' : params.destination
  const namedCollection = params.destination === 'new' ? params.collectionName : ''

  const uploadedIds: string[] = []
  const savedNames: string[] = []
  const pendingCompletions: PendingCompletion[] = []
  const failedItems: FailedUploadItem[] = []
  const savedByIndex = new Array<string>(params.prepared.length).fill('')
  let firstError = ''

  try {
    const batch = await prepareUpload(
      {
        accountId: params.accountId,
        destinationId,
        collectionName: namedCollection,
        collectionDescription: params.collectionDescription,
        includeStandardStarts: params.standardNames,
      },
      { signal: controller.signal },
      deps,
    )
    destinationId = batch.destinationId
    const names = params.standardNames
      ? buildStandardFileNames(
          params.prepared.map((item) => item.photo.file),
          batch.standardStarts ?? { photo: 1, video: 1 },
        )
      : params.prepared.map((item) => item.photo.file.name)

    const limit = limiter(UPLOAD_SLOTS)
    let done = 0
    const steps = params.prepared.reduce(
      (sum, item) =>
        sum + 1 + (params.severalMode === 'ready' ? EXPORT_FORMATS.filter((format) => item.photo.readyFiles[format.id]).length : 0),
      0,
    )
    const totalBytes = params.prepared.reduce((sum, item) => {
      const extras =
        params.severalMode === 'ready'
          ? EXPORT_FORMATS.reduce((acc, format) => acc + (item.photo.readyFiles[format.id]?.size ?? 0), 0)
          : 0
      return sum + item.photo.file.size + extras
    }, 0)
    const loadedByKey = new Map<string, number>()
    let lastLabel = ''
    const updateProgress = () => {
      const label = formatUploadProgress([...loadedByKey.values()], totalBytes, done, steps)
      if (label !== lastLabel) {
        lastLabel = label
        params.onProgress?.(label)
      }
    }
    updateProgress()

    await Promise.allSettled(
      params.prepared.map(async (item, index) => {
        const defaultName = names[index] ?? item.photo.file.name
        const mainKey = `main:${index}`
        let primaryId = ''
        let frames: PhotoFramesInput | undefined
        if (params.severalMode === 'make') {
          const crops: Partial<Record<ExportId, { x: number; y: number; zoom: number }>> = {}
          for (const format of EXPORT_FORMATS) {
            if (!item.photo.makeFormats.includes(format.id)) continue
            crops[format.id] = item.photo.cropFrames[format.id] ?? CENTER_CROP
          }
          const customs = item.customs.map((custom, customIndex) => ({
            id: customFormatId(custom.name, customIndex),
            label: custom.name,
            width: custom.width,
            height: custom.height,
            frame: custom.frame,
          }))
          if (item.photo.makeFormats.length > 0 || customs.length > 0) {
            frames = {
              formats: item.photo.makeFormats,
              crops,
              customs,
            }
          }
        }
        try {
          const saved = await limit(() =>
            uploadOne(
              {
                file: item.photo.file,
                fileName: defaultName,
                accountId: params.accountId,
                batchToken: batch.batchToken,
                tags: params.tags,
                suggestedUse: params.suggestedUse,
                formats: [],
                ...(frames ? { frames } : {}),
              },
              {
                signal: controller.signal,
                onProgress: (loadedBytes) => {
                  loadedByKey.set(mainKey, Math.min(item.photo.file.size, loadedBytes))
                  updateProgress()
                },
                onDriveUploaded: (entry) => {
                  primaryId = entry.fileId
                  recordUploaded(uploadedIds, savedNames, entry.fileId, entry.name)
                  savedByIndex[index] = entry.fileId
                },
              },
              deps,
            ),
          )
          primaryId = saved.fileId
          loadedByKey.set(mainKey, item.photo.file.size)
          done += 1
          updateProgress()
        } catch (error) {
          const message = error instanceof Error && error.message ? error.message : 'The photo could not be saved to Drive.'
          if (error instanceof CompletionUploadError) {
            recordPendingCompletion(pendingCompletions, {
              fileId: error.fileId,
              ticket: error.ticket,
              name: error.fileName,
              ...(error.frames ? { frames: error.frames } : {}),
            })
          } else {
            failedItems.push({ name: defaultName, reason: message })
          }
          if (!firstError) firstError = message
          return
        }

        switch (params.severalMode) {
          case 'ready': {
            await Promise.allSettled(
              EXPORT_FORMATS.map(async (format) => {
                const extra = item.photo.readyFiles[format.id]
                if (!extra) return
                const extraKey = `extra:${index}:${format.id}`
                const extraName = variantFileName(defaultName, format.id)
                try {
                  await limit(() =>
                    uploadOne(
                      {
                        file: extra,
                        fileName: extraName,
                        accountId: params.accountId,
                        batchToken: batch.batchToken,
                        tags: '',
                        suggestedUse: '',
                        formats: [],
                        variant: {
                          parentId: primaryId,
                          format: format.id,
                        },
                      },
                      {
                        signal: controller.signal,
                        onProgress: (loadedBytes) => {
                          loadedByKey.set(extraKey, Math.min(extra.size, loadedBytes))
                          updateProgress()
                        },
                        onDriveUploaded: (entry) => {
                          recordUploaded(uploadedIds, savedNames, entry.fileId, entry.name)
                        },
                      },
                      deps,
                    ),
                  )
                  loadedByKey.set(extraKey, extra.size)
                  done += 1
                  updateProgress()
                } catch (error) {
                  const message =
                    error instanceof Error && error.message ? error.message : 'The extra format could not be saved to Drive.'
                  if (error instanceof CompletionUploadError) {
                    recordPendingCompletion(pendingCompletions, {
                      fileId: error.fileId,
                      ticket: error.ticket,
                      name: error.fileName,
                    })
                  } else {
                    failedItems.push({ name: extraName, reason: message })
                  }
                  if (!firstError) firstError = message
                }
              }),
            )
            break
          }
          case 'make': {
            break
          }
          default: {
            const unreachable: never = params.severalMode
            throw new Error(unreachable)
          }
        }
      }),
    )

    const completeBatch = failedItems.length === 0 && pendingCompletions.length === 0
    const coverFileId =
      completeBatch && params.destination === 'new' && destinationId && uploadedIds.length > 0
        ? (savedByIndex[params.coverIndex] || uploadedIds[0] || null)
        : null

    return settleBatchResult({
      accountId: params.accountId,
      destinationId,
      uploadedIds,
      savedNames,
      pendingCompletions,
      failedItems,
      coverFileId,
      maps: [],
      completeBatch,
      firstError,
      deps,
    })
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : 'The upload could not be started.'
    return {
      ok: false,
      status: 'failed',
      error: message,
      destinationId,
      uploadedIds,
      savedNames,
      failedItems: failedItems.length > 0 ? failedItems : [{ name: 'Upload', reason: message }],
      finalizationOk: false,
      finalizationError: null,
      pendingFinalization: null,
    }
  } finally {
    cleanupSignal()
  }
}

async function settleBatchResult(input: {
  accountId: string
  destinationId: string
  uploadedIds: string[]
  savedNames: string[]
  pendingCompletions: PendingCompletion[]
  failedItems: FailedUploadItem[]
  coverFileId: string | null
  maps: Array<{ fileIds: string[]; description: string }>
  completeBatch: boolean
  firstError: string
  deps?: UploadOrchestratorDeps
}): Promise<UploadBatchResult> {
  if (input.uploadedIds.length === 0) {
    return {
      ok: false,
      status: 'failed',
      error: input.firstError || 'The file could not be saved to Drive.',
      destinationId: input.destinationId,
      uploadedIds: [],
      savedNames: [],
      failedItems: input.failedItems,
      finalizationOk: false,
      finalizationError: null,
      pendingFinalization: null,
    }
  }

  const pending: PendingFinalization = {
    accountId: input.accountId,
    destinationId: input.destinationId,
    uploadedIds: [...input.uploadedIds],
    pendingCompletions: [...input.pendingCompletions],
    coverFileId: input.coverFileId,
    coverApplied: false,
    maps: input.maps,
    mapsApplied: false,
    completeBatch: input.completeBatch,
  }

  const finalized = await finalizeUploadBatch(pending, input.deps)

  if (input.completeBatch && finalized.ok) {
    return {
      ok: true,
      status: 'completed',
      destinationId: input.destinationId,
      uploadedIds: input.uploadedIds,
      savedNames: input.savedNames,
    }
  }

  if (input.completeBatch && !finalized.ok) {
    return {
      ok: false,
      status: 'finalization_failed',
      error: finalized.error,
      destinationId: input.destinationId,
      uploadedIds: input.uploadedIds,
      savedNames: input.savedNames,
      failedItems: input.failedItems,
      finalizationOk: false,
      finalizationError: finalized.error,
      pendingFinalization: finalized.pending,
    }
  }

  const finalizationError = finalized.ok ? null : finalized.error
  return {
    ok: false,
    status: 'partial',
    error: input.firstError || finalizationError || 'Some files could not be uploaded.',
    destinationId: input.destinationId,
    uploadedIds: input.uploadedIds,
    savedNames: input.savedNames,
    failedItems: input.failedItems,
    finalizationOk: finalized.ok,
    finalizationError,
    pendingFinalization: finalized.ok ? null : finalized.pending,
  }
}

function recordUploaded(ids: string[], names: string[], fileId: string, name: string) {
  if (!fileId || ids.includes(fileId)) return
  ids.push(fileId)
  names.push(name)
}

function recordPendingCompletion(items: PendingCompletion[], entry: PendingCompletion) {
  if (items.some((item) => item.fileId === entry.fileId)) return
  items.push(entry)
}

function linkAbortSignal(outer: AbortSignal | undefined, inner: AbortController): () => void {
  if (!outer) return () => undefined
  if (outer.aborted) {
    inner.abort()
    return () => undefined
  }
  const onAbort = () => inner.abort()
  outer.addEventListener('abort', onAbort, { once: true })
  return () => outer.removeEventListener('abort', onAbort)
}

function isSavedFile(value: unknown): value is { fileId: string } {
  if (!value || typeof value !== 'object' || !('fileId' in value)) return false
  return typeof (value as { fileId?: unknown }).fileId === 'string'
}

function isPreparedUpload(value: unknown): value is { batchToken: string; destinationId: string; standardStarts?: StandardStarts } {
  if (!value || typeof value !== 'object') return false
  const body = value as Record<string, unknown>
  if (typeof body.batchToken !== 'string' || typeof body.destinationId !== 'string') return false
  if (body.standardStarts !== undefined) {
    if (!body.standardStarts || typeof body.standardStarts !== 'object') return false
    const starts = body.standardStarts as Record<string, unknown>
    if (typeof starts.photo !== 'number' || typeof starts.video !== 'number') return false
  }
  return true
}

function isUploadSession(value: unknown): value is { ticket: string; uploadUrl: string; mimeType: string } {
  if (!value || typeof value !== 'object') return false
  const body = value as Record<string, unknown>
  return (
    typeof body.ticket === 'string' &&
    typeof body.uploadUrl === 'string' &&
    body.uploadUrl.startsWith('https://www.googleapis.com/upload/drive/') &&
    typeof body.mimeType === 'string'
  )
}

function messageFrom(value: unknown, fallback: string): string {
  if (!value || typeof value !== 'object' || !('error' in value)) return fallback
  const error = (value as { error?: unknown }).error
  return typeof error === 'string' && error ? error : fallback
}
