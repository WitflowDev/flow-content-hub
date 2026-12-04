import { isCustomFormatId, parseExportIds, pixelSize, type CropFrame, type ExportId } from '@/data/exports'

export type CustomCropInput = {
  id: string
  label: string
  width: number
  height: number
  frame: CropFrame
}

export type PhotoFramesInput = {
  formats: string[]
  crops: Partial<Record<string, CropFrame>>
  customs: CustomCropInput[]
}

export type ValidatedPhotoFrames = {
  formats: ExportId[]
  crops: Partial<Record<ExportId, CropFrame>>
  customs: CustomCropInput[]
}

export type PhotoFramesValidationResult =
  | { ok: true; value: ValidatedPhotoFrames }
  | { ok: false; message: string }

export function validatePhotoFrames(input: {
  formats?: unknown
  crops?: unknown
  customs?: unknown
}): PhotoFramesValidationResult {
  if (
    input.formats !== undefined &&
    (!Array.isArray(input.formats) || !input.formats.every((item) => typeof item === 'string'))
  ) {
    return { ok: false, message: 'Invalid photo formats.' }
  }
  const formats = parseExportIds(input.formats ?? [])

  if (input.crops !== undefined && !isPlainObject(input.crops)) {
    return { ok: false, message: 'Each format needs a visible area.' }
  }
  const cropsRecord = isPlainObject(input.crops) ? input.crops : {}
  const crops: Partial<Record<ExportId, CropFrame>> = {}
  for (const id of formats) {
    const frame = readCropFrame(cropsRecord[id])
    if (!frame) return { ok: false, message: 'Each format needs a visible area.' }
    crops[id] = frame
  }

  if (input.customs !== undefined && (!Array.isArray(input.customs) || input.customs.length > 8)) {
    return { ok: false, message: 'Use at most 8 custom sizes.' }
  }
  const customs: CustomCropInput[] = []
  for (const entry of input.customs ?? []) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string' || typeof entry.label !== 'string') {
      return { ok: false, message: 'Name each custom size.' }
    }
    if (!isCustomFormatId(entry.id) || customs.some((item) => item.id === entry.id)) {
      return { ok: false, message: 'Name each custom size.' }
    }
    const label = entry.label.trim().slice(0, 40)
    const width = pixelSize(entry.width)
    const height = pixelSize(entry.height)
    const frame = readCropFrame(entry.frame)
    if (!label || !width || !height || !frame) {
      return { ok: false, message: 'Enter a name, width, and height for each custom size.' }
    }
    customs.push({ id: entry.id, label, width, height, frame })
  }

  return {
    ok: true,
    value: { formats, crops, customs },
  }
}

function readCropFrame(value: unknown): CropFrame | null {
  if (!isPlainObject(value)) return null
  if (typeof value.x !== 'number' || typeof value.y !== 'number' || typeof value.zoom !== 'number') return null
  if (!Number.isFinite(value.x) || !Number.isFinite(value.y) || !Number.isFinite(value.zoom)) return null
  return {
    x: Math.min(1, Math.max(0, value.x)),
    y: Math.min(1, Math.max(0, value.y)),
    zoom: Math.min(3, Math.max(1, value.zoom)),
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
