import { exportFormat, isCustomFormatId, parseExportIds, pixelSize, type ExportId } from '@/data/exports'
import { validatePhotoFrames, type ValidatedPhotoFrames } from '@/lib/admin/photo-frames-validation'
import { isDriveFileId } from '@/lib/drive/ids'

export type PrepareUploadPayload = {
  accountId: string
  destinationId: string
  collectionName: string
  collectionDescription: string
  includeStandardStarts: boolean
}

export type StartUploadPayload = {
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
}

export type CompleteUploadPayload = {
  ticket: string
  fileId: string
  frames?: ValidatedPhotoFrames
}

export function parsePrepareUploadRequest(value: unknown): PrepareUploadPayload | null {
  if (!isPlainObject(value)) return null
  if (value.prepare !== true) return null
  if (typeof value.accountId !== 'string' || value.accountId.length === 0 || value.accountId.length > 128) return null
  if (typeof value.destinationId !== 'string' || (value.destinationId !== '' && !isDriveFileId(value.destinationId))) {
    return null
  }
  if (typeof value.collectionName !== 'string' || value.collectionName.length > 180) return null
  if (typeof value.collectionDescription !== 'string' || value.collectionDescription.length > 500) return null
  if (value.includeStandardStarts !== undefined && typeof value.includeStandardStarts !== 'boolean') return null
  return {
    accountId: value.accountId,
    destinationId: value.destinationId,
    collectionName: value.collectionName,
    collectionDescription: value.collectionDescription,
    includeStandardStarts: value.includeStandardStarts ?? false,
  }
}

export function parseStartUploadRequest(value: unknown): StartUploadPayload | null {
  if (!isPlainObject(value)) return null
  if ('prepare' in value && value.prepare !== undefined && value.prepare !== false) return null
  if (typeof value.accountId !== 'string' || value.accountId.length === 0 || value.accountId.length > 128) return null
  if (typeof value.destinationId !== 'string' || (value.destinationId !== '' && !isDriveFileId(value.destinationId))) {
    return null
  }
  if (typeof value.collectionName !== 'string' || value.collectionName.length > 180) return null
  if (typeof value.collectionDescription !== 'string' || value.collectionDescription.length > 500) return null
  if (typeof value.fileName !== 'string' || value.fileName.length === 0 || value.fileName.length > 240) return null
  if (typeof value.mimeType !== 'string' || value.mimeType.length > 120) return null
  if (typeof value.size !== 'number' || !Number.isSafeInteger(value.size) || value.size <= 0) return null
  if (typeof value.tags !== 'string' || value.tags.length > 300) return null
  if (typeof value.suggestedUse !== 'string' || value.suggestedUse.length > 500) return null
  if (value.formats !== undefined && (!Array.isArray(value.formats) || !value.formats.every((item) => typeof item === 'string'))) {
    return null
  }
  if (value.batchToken !== undefined && (typeof value.batchToken !== 'string' || value.batchToken.length > 12000)) {
    return null
  }
  const variant = parseVariantLink(value)
  if (!variant) return null
  return {
    accountId: value.accountId,
    destinationId: value.destinationId,
    collectionName: value.collectionName,
    collectionDescription: value.collectionDescription,
    fileName: value.fileName,
    mimeType: value.mimeType,
    size: value.size,
    tags: value.tags,
    suggestedUse: value.suggestedUse,
    formats: parseExportIds(value.formats),
    variantParentId: variant.parentId,
    variantFormat: variant.format,
    variantCustomId: variant.customId,
    variantCustomLabel: variant.customLabel,
    variantCustomWidth: variant.customWidth,
    variantCustomHeight: variant.customHeight,
    batchToken: value.batchToken ?? '',
  }
}

export function parseCompleteUploadRequest(value: unknown): CompleteUploadPayload | null {
  if (!isPlainObject(value)) return null
  if (typeof value.ticket !== 'string' || value.ticket.length === 0 || value.ticket.length > 8000) return null
  if (value.ticket.trim() !== value.ticket || !value.ticket.includes('.')) return null
  if (typeof value.fileId !== 'string' || !isDriveFileId(value.fileId)) return null
  const hasFrames = value.formats !== undefined || value.crops !== undefined || value.customs !== undefined
  if (!hasFrames) {
    return {
      ticket: value.ticket,
      fileId: value.fileId,
    }
  }
  const validated = validatePhotoFrames({
    formats: value.formats,
    crops: value.crops,
    customs: value.customs,
  })
  if (!validated.ok) return null
  return {
    ticket: value.ticket,
    fileId: value.fileId,
    frames: validated.value,
  }
}

function parseVariantLink(
  body: Record<string, unknown>,
): {
  parentId: string
  format: ExportId | null
  customId: string
  customLabel: string
  customWidth: number
  customHeight: number
} | null {
  if (body.variantParentId !== undefined && typeof body.variantParentId !== 'string') return null
  if (body.variantFormat !== undefined && body.variantFormat !== null && typeof body.variantFormat !== 'string') return null
  if (body.variantCustomId !== undefined && typeof body.variantCustomId !== 'string') return null
  if (body.variantCustomLabel !== undefined && typeof body.variantCustomLabel !== 'string') return null
  if (body.variantCustomWidth !== undefined && typeof body.variantCustomWidth !== 'number') return null
  if (body.variantCustomHeight !== undefined && typeof body.variantCustomHeight !== 'number') return null

  const parentId = typeof body.variantParentId === 'string' ? body.variantParentId : ''
  const rawFormat = typeof body.variantFormat === 'string' ? body.variantFormat : ''
  const format = rawFormat ? (exportFormat(rawFormat)?.id ?? null) : null
  if (rawFormat && !format) return null

  const rawCustomId = typeof body.variantCustomId === 'string' ? body.variantCustomId : ''
  const customId = rawCustomId ? (isCustomFormatId(rawCustomId) ? rawCustomId : '') : ''
  if (rawCustomId && !customId) return null

  const customLabel = typeof body.variantCustomLabel === 'string' ? body.variantCustomLabel.trim().slice(0, 40) : ''
  const customWidth = body.variantCustomWidth !== undefined ? (pixelSize(body.variantCustomWidth) ?? 0) : 0
  const customHeight = body.variantCustomHeight !== undefined ? (pixelSize(body.variantCustomHeight) ?? 0) : 0

  if (!parentId && !format && !customId && !customLabel) {
    return { parentId: '', format: null, customId: '', customLabel: '', customWidth: 0, customHeight: 0 }
  }
  if (!parentId || !isDriveFileId(parentId)) return null
  if (format && customId) return null
  if (format) {
    return { parentId, format, customId: '', customLabel: '', customWidth: 0, customHeight: 0 }
  }
  if (!customId || !customLabel || !customWidth || !customHeight) return null
  return { parentId, format: null, customId, customLabel, customWidth, customHeight }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
