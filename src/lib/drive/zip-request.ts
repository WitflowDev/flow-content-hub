export const MAX_ZIP_FILES = 150

export type ZipSelection =
  | { ok: true; fileIds: string[]; name: string }
  | { ok: false; reason: 'too-many' | 'invalid' }

export function selectZipFiles(fileIds: unknown, name: unknown, max = MAX_ZIP_FILES): ZipSelection {
  if (!Array.isArray(fileIds)) return { ok: false, reason: 'invalid' }
  if (fileIds.length > max) return { ok: false, reason: 'too-many' }
  return {
    ok: true,
    fileIds: fileIds.map(String),
    name: typeof name === 'string' ? name : '',
  }
}
