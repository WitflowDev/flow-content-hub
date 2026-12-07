import type { MediaItem } from '@/data/types'

type Notify = (message: string, type?: '' | 'success') => void

export const DOWNLOAD_FAILED = 'The download could not be started.'

export function downloadFailureMessage(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (!cleaned || cleaned.startsWith('<') || cleaned.length > 180) return DOWNLOAD_FAILED
  return cleaned
}

export function filenameFromDisposition(header: string | null, fallback: string): string {
  const value = header ?? ''
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(value)
  if (encoded?.[1]) {
    try {
      const name = decodeURIComponent(encoded[1]).trim()
      if (name) return name
    } catch {
      // Fall through to the plain filename or the caller fallback.
    }
  }
  const plain = /filename="([^"]+)"/i.exec(value)
  if (plain?.[1]?.trim()) return plain[1].trim()
  const base = fallback.trim() || 'Flow_Content'
  return base.toLowerCase().endsWith('.zip') ? base : `${base}.zip`
}

export async function saveResponseFile(
  response: Response,
  fallbackName: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    return { ok: false, message: downloadFailureMessage(text) }
  }
  const blob = await response.blob()
  const name = filenameFromDisposition(response.headers.get('Content-Disposition'), fallbackName)
  downloadBlob(blob, name)
  return { ok: true }
}

export async function downloadDriveFiles(
  items: readonly MediaItem[],
  notify?: Notify,
  archiveName?: string,
): Promise<void> {
  const files = items.flatMap((item) => {
    const driveFileId = item.driveFileId
    if (typeof driveFileId !== 'string' || driveFileId.length === 0) return []
    return [{ driveFileId, name: item.file, collection: item.collection }]
  })
  if (files.length === 0) return
  if (files.length === 1) {
    const file = files[0]
    if (!file) return
    clickDownload(`/api/drive/files/${file.driveFileId}`, file.name)
    return
  }

  const label = archiveName || files[0]?.collection || 'Flow_Content'
  try {
    const response = await fetch('/api/drive/download-zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileIds: files.map((file) => file.driveFileId),
        name: label,
      }),
    })
    const saved = await saveResponseFile(response, label)
    if (!saved.ok) notify?.(saved.message)
  } catch {
    notify?.(DOWNLOAD_FAILED)
  }
}

export function downloadNamedFile(href: string, name: string): void {
  clickDownload(href, name)
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  clickDownload(url, name)
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export function downloadPressKit(fileId: string, notify?: Notify): void {
  if (!fileId) return
  notify?.('Starting press kit download…', 'success')
  clickDownload(`/api/drive/press-kit?fileId=${encodeURIComponent(fileId)}`, 'press-kit.zip')
}

function clickDownload(href: string, name: string): void {
  const link = document.createElement('a')
  link.href = href
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
}
