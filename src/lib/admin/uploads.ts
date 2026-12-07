import 'server-only'
import { isCustomFormatId, pixelSize, type ExportId } from '@/data/exports'
import { persistPhotoFrames } from '@/lib/admin/photo-frames'
import type { ValidatedPhotoFrames } from '@/lib/admin/photo-frames-validation'
import { parseRole } from '@/lib/auth'
import { sealBatchTicket, sealUploadTicket, openBatchTicket, openUploadTicket } from '@/lib/admin/upload-ticket'
import { parseTags } from '@/lib/tags'
import {
  fileBelongsToFolder,
  isDriveFileId,
  listClientFolder,
  listContainedMedia,
  readDirectChildFolder,
  readFolderName,
  readUploadedMedia,
} from '@/lib/drive/client'
import { beginOwnedUpload, companyFolderName, createOwnedFolder } from '@/lib/drive/owner'
import { writeCollectionState } from '@/lib/drive/publish'
import { attachAssetVariant, attachCustomVariant, saveAssetCopy } from '@/lib/drive/tags'
import { readUserProfile } from '@/lib/firebase/profile'

const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024

const MEDIA_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
  'video/mp4',
  'video/quicktime',
  'video/webm',
])

export type UploadSession = {
  ticket: string
  destinationId: string
  uploadUrl: string
  batchToken: string
  mimeType: string
}

export type PreparedUpload = {
  batchToken: string
  destinationId: string
  standardStarts?: { photo: number; video: number }
}

export async function prepareAdminUpload(
  adminUid: string,
  input: {
    accountId: string
    destinationId: string
    collectionName: string
    collectionDescription: string
    includeStandardStarts?: boolean
  },
): Promise<PreparedUpload> {
  const located = await resolveClientDestination(input, input.includeStandardStarts === true)
  return {
    destinationId: located.destinationId,
    batchToken: sealBatchTicket({
      adminUid,
      accountId: input.accountId,
      clientFolderId: located.clientFolderId,
      destinationId: located.destinationId,
    }),
    ...(located.standardStarts ? { standardStarts: located.standardStarts } : {}),
  }
}

export async function openAdminUpload(
  adminUid: string,
  input: {
    accountId: string
    destinationId: string
    collectionName: string
    collectionDescription: string
    fileName: string
    mimeType: string
    size: number
    tags: string
    suggestedUse: string
    formats: ExportId[]
    variantParentId: string
    variantFormat: ExportId | null
    variantCustomId: string
    variantCustomLabel: string
    variantCustomWidth: number
    variantCustomHeight: number
    batchToken: string
    origin: string
  },
): Promise<UploadSession> {
  const fileName = cleanedFileName(input.fileName)
  if (!fileName) throw new Error('Use a photo or video file.')
  const mimeType = mediaType(input.mimeType, fileName)
  if (!mimeType) throw new Error('Use a photo or video file.')
  if (!Number.isSafeInteger(input.size) || input.size <= 0 || input.size > MAX_UPLOAD_BYTES) {
    throw new Error('Files need to be under 1 GB.')
  }
  const customId = isCustomFormatId(input.variantCustomId) ? input.variantCustomId : ''
  const customLabel = input.variantCustomLabel.trim().slice(0, 40)
  const customWidth = pixelSize(input.variantCustomWidth) ?? 0
  const customHeight = pixelSize(input.variantCustomHeight) ?? 0
  if (input.variantFormat && customId) throw new Error('Choose one format for this photo.')
  if (customId && !customLabel) throw new Error('Name this format.')
  if (customId && (!customWidth || !customHeight)) throw new Error('Enter the width and height for this format.')
  const linked = Boolean(input.variantFormat || customId)
  if (input.variantParentId && !isDriveFileId(input.variantParentId)) throw new Error('The default photo could not be found.')
  if (Boolean(input.variantParentId) !== linked) throw new Error('Choose a format for this photo.')
  if (linked && !mimeType.startsWith('image/')) throw new Error('Each extra format needs to be a photo.')
  if (!isAccountId(input.accountId)) throw new Error('Choose a client account.')
  const origin = uploadOrigin(input.origin)
  const located = await resolveUploadDestination(adminUid, input)
  if (input.variantParentId) {
    const ownsParent = await fileBelongsToFolder(located.clientFolderId, input.variantParentId)
    if (!ownsParent) throw new Error('The default photo could not be found in this client folder.')
  }
  const batchToken = located.batchToken
  const uploadUrl = await beginOwnedUpload({
    parentId: located.destinationId,
    name: fileName,
    mimeType,
    size: input.size,
    origin,
  })
  return {
    ticket: sealUploadTicket({
      uploadUrl,
      mimeType,
      size: input.size,
      adminUid,
      accountId: input.accountId,
      destinationId: located.destinationId,
      tags: parseTags(input.tags),
      suggestedUse: input.suggestedUse.trim().slice(0, 500),
      formats: linked ? [] : input.formats,
      fileName,
      variantParentId: input.variantParentId,
      variantFormat: input.variantFormat,
      variantCustomId: input.variantFormat ? '' : customId,
      variantCustomLabel: input.variantFormat ? '' : customLabel,
      variantCustomWidth: input.variantFormat ? 0 : customWidth,
      variantCustomHeight: input.variantFormat ? 0 : customHeight,
    }),
    destinationId: located.destinationId,
    uploadUrl,
    batchToken,
    mimeType,
  }
}

export async function completeAdminUpload(
  adminUid: string,
  token: string,
  fileId: string,
  frames?: ValidatedPhotoFrames,
): Promise<string> {
  const ticket = openUploadTicket(token, adminUid)
  if (!ticket || !isDriveFileId(fileId)) throw new Error('The file could not be saved to Drive.')
  const media = await readUploadedMedia(fileId)
  if (!media || media.parentId !== ticket.destinationId || !sameKind(ticket.mimeType, media.mimeType)) {
    throw new Error('The file could not be saved to Drive.')
  }
  if (media.bytes <= 0 || media.bytes !== ticket.size) throw new Error('The file could not be saved to Drive.')
  const variantUpload = Boolean(ticket.variantParentId)
  const customUpload = Boolean(ticket.variantCustomId && ticket.variantCustomLabel)
  if (frames && !media.mimeType.startsWith('image/')) {
    throw new Error('The photo formats could not be saved.')
  }
  if (variantUpload && frames) {
    throw new Error('The photo formats could not be saved.')
  }
  if (variantUpload && ticket.variantFormat) {
    await attachAssetVariant(ticket.variantParentId, ticket.accountId, ticket.variantFormat, {
      fileId,
      name: ticket.fileName,
      bytes: ticket.size,
      mimeType: ticket.mimeType,
    })
  } else if (variantUpload && customUpload) {
    await attachCustomVariant(
      ticket.variantParentId,
      ticket.accountId,
      ticket.variantCustomId,
      ticket.variantCustomLabel,
      {
        fileId,
        name: ticket.fileName,
        bytes: ticket.size,
        mimeType: ticket.mimeType,
      },
      { width: ticket.variantCustomWidth, height: ticket.variantCustomHeight },
    )
  } else if (!variantUpload) {
    await saveAssetCopy(fileId, ticket.accountId, ticket.tags, ticket.suggestedUse, ticket.formats)
    if (frames) {
      const savedFrames = await persistPhotoFrames({
        accountId: ticket.accountId,
        fileId,
        formats: frames.formats,
        crops: frames.crops,
        customs: frames.customs,
        verifiedMedia: media,
      })
      if (!savedFrames.ok) throw new Error(savedFrames.message)
    }
  } else {
    throw new Error('The extra format could not be linked to the photo.')
  }
  return fileId
}

async function resolveUploadDestination(
  adminUid: string,
  input: {
    accountId: string
    destinationId: string
    collectionName: string
    collectionDescription: string
    batchToken: string
  },
): Promise<{ clientFolderId: string; destinationId: string; batchToken: string }> {
  const providedBatch = input.batchToken.trim()
  if (providedBatch) {
    const batch = openBatchTicket(providedBatch, adminUid)
    if (!batch || batch.accountId !== input.accountId) {
      throw new Error('The upload session expired. Start the upload again.')
    }
    return {
      clientFolderId: batch.clientFolderId,
      destinationId: batch.destinationId,
      batchToken: providedBatch,
    }
  }
  const located = await resolveClientDestination(input)
  return {
    clientFolderId: located.clientFolderId,
    destinationId: located.destinationId,
    batchToken: sealBatchTicket({
      adminUid,
      accountId: input.accountId,
      clientFolderId: located.clientFolderId,
      destinationId: located.destinationId,
    }),
  }
}

async function resolveClientDestination(
  input: {
    accountId: string
    destinationId: string
    collectionName: string
    collectionDescription: string
  },
  includeStandardStarts = false,
): Promise<{ clientFolderId: string; destinationId: string; standardStarts?: { photo: number; video: number } }> {
  if (!isAccountId(input.accountId)) throw new Error('Choose a client account.')
  const profile = await readUserProfile(input.accountId)
  const clientFolderId = profile?.driveFolderId ?? ''
  if (!profile || !clientFolderId || parseRole(profile.role) !== 'client') {
    throw new Error('This account has no Drive folder.')
  }
  await readFolderName(clientFolderId)
  const destination = await destinationFolder(
    clientFolderId,
    input.accountId,
    input.destinationId,
    input.collectionName,
    input.collectionDescription,
    includeStandardStarts,
  )
  return {
    clientFolderId,
    destinationId: destination.destinationId,
    ...(destination.standardStarts ? { standardStarts: destination.standardStarts } : {}),
  }
}

function uploadOrigin(value: string): string {
  if (/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(value)) return value
  throw new Error('The upload could not be started.')
}

function sameKind(expected: string, actual: string): boolean {
  const expectedKind = expected.split('/')[0]
  const actualKind = actual.split('/')[0]
  return (expectedKind === 'image' || expectedKind === 'video') && expectedKind === actualKind
}

async function destinationFolder(
  clientFolderId: string,
  accountId: string,
  destinationId: string,
  collectionName: string,
  collectionDescription: string,
  includeStandardStarts = false,
): Promise<{ destinationId: string; standardStarts?: { photo: number; video: number } }> {
  if (destinationId) {
    if (!isDriveFileId(destinationId)) throw new Error('That collection is not in this client folder.')
    if (destinationId === clientFolderId) {
      if (!includeStandardStarts) return { destinationId: clientFolderId }
      const listed = await listClientFolder(clientFolderId)
      return {
        destinationId: clientFolderId,
        standardStarts: nextStandardNumbers(listed.files.filter((file) => file.collectionId === null)),
      }
    }
    const child = await readDirectChildFolder(clientFolderId, destinationId)
    if (!child) throw new Error('That collection is not in this client folder.')
    if (!includeStandardStarts) return { destinationId: child.id }
    const files = await listContainedMedia(child.id)
    return {
      destinationId: child.id,
      standardStarts: nextStandardNumbers(files),
    }
  }

  const trimmed = collectionName.trim()
  if (!trimmed) {
    if (!includeStandardStarts) return { destinationId: clientFolderId }
    const listed = await listClientFolder(clientFolderId)
    return {
      destinationId: clientFolderId,
      standardStarts: nextStandardNumbers(listed.files.filter((file) => file.collectionId === null)),
    }
  }
  const name = companyFolderName(trimmed)
  if (!name) throw new Error('Enter a collection name.')
  const listed = await listClientFolder(clientFolderId)
  const existing = listed.collections.find((collection) => sameName(collection.name, name))
  if (existing) {
    return {
      destinationId: existing.id,
      ...(includeStandardStarts
        ? { standardStarts: nextStandardNumbers(listed.files.filter((file) => file.collectionId === existing.id)) }
        : {}),
    }
  }

  const created = await createOwnedFolder(clientFolderId, name)
  await writeCollectionState({
    folderId: created.id,
    accountId,
    title: created.name,
    published: false,
    description: collectionDescription,
    tags: [],
  })
  return {
    destinationId: created.id,
    ...(includeStandardStarts ? { standardStarts: { photo: 1, video: 1 } } : {}),
  }
}

export async function lookupStandardStarts(input: {
  accountId: string
  destinationId: string
  collectionName: string
}): Promise<{ photo: number; video: number }> {
  if (!isAccountId(input.accountId)) throw new Error('Choose a client account.')
  const profile = await readUserProfile(input.accountId)
  const clientFolderId = profile?.driveFolderId ?? ''
  if (!profile || !clientFolderId || parseRole(profile.role) !== 'client') {
    throw new Error('This account has no Drive folder.')
  }
  await readFolderName(clientFolderId)
  const listed = await listClientFolder(clientFolderId)
  if (input.destinationId) {
    if (!isDriveFileId(input.destinationId)) throw new Error('That collection is not in this client folder.')
    if (input.destinationId === clientFolderId) return nextStandardNumbers(listed.files.filter((file) => file.collectionId === null))
    const child = listed.collections.find((collection) => collection.id === input.destinationId)
    if (!child) throw new Error('That collection is not in this client folder.')
    return nextStandardNumbers(listed.files.filter((file) => file.collectionId === child.id))
  }
  const trimmed = input.collectionName.trim()
  if (!trimmed) return nextStandardNumbers(listed.files.filter((file) => file.collectionId === null))
  const name = companyFolderName(trimmed)
  const existing = name ? listed.collections.find((collection) => sameName(collection.name, name)) : undefined
  if (!existing) return { photo: 1, video: 1 }
  return nextStandardNumbers(listed.files.filter((file) => file.collectionId === existing.id))
}

function nextStandardNumbers(files: Array<{ name: string }>): { photo: number; video: number } {
  return {
    photo: nextStandardNumber(files, /^Photo #(\d+)(?:\.[^.]+)?$/),
    video: nextStandardNumber(files, /^Video #(\d+)(?:\.[^.]+)?$/),
  }
}

function nextStandardNumber(files: Array<{ name: string }>, pattern: RegExp): number {
  let max = 0
  for (const file of files) {
    const match = pattern.exec(file.name)
    const value = match?.[1] ? Number(match[1]) : 0
    if (Number.isInteger(value) && value > max) max = value
  }
  return max + 1
}

function cleanedFileName(value: string): string | null {
  const base = value.split(/[/\\]/).pop() ?? ''
  const cleaned = base.replace(/[\u0000-\u001F\u007F]/g, '').trim()
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.length > 180) return null
  return cleaned
}

function mediaType(mimeType: string, fileName: string): string | null {
  const normalized = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType.toLowerCase()
  if (MEDIA_TYPES.has(normalized)) return normalized
  const extension = fileName.slice(fileName.lastIndexOf('.')).toLowerCase()
  switch (extension) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.png':
      return 'image/png'
    case '.webp':
      return 'image/webp'
    case '.gif':
      return 'image/gif'
    case '.heic':
      return 'image/heic'
    case '.heif':
      return 'image/heif'
    case '.mp4':
      return 'video/mp4'
    case '.mov':
      return 'video/quicktime'
    case '.webm':
      return 'video/webm'
    default:
      return null
  }
}

function sameName(left: string, right: string): boolean {
  return normalize(left) === normalize(right)
}

function normalize(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

function isAccountId(value: string): boolean {
  return /^[A-Za-z0-9]{10,128}$/.test(value)
}
