import { afterEach, expect, test, vi } from 'vitest'
import type { MediaItem } from '@/data/types'
import {
  DOWNLOAD_FAILED,
  downloadDriveFiles,
  downloadFailureMessage,
  filenameFromDisposition,
  saveResponseFile,
} from '@/lib/downloadDriveFiles'

const clicked: Array<{ href: string; download: string }> = []

afterEach(() => {
  clicked.length = 0
  vi.unstubAllGlobals()
})

function installDownloadDom() {
  vi.stubGlobal('URL', {
    createObjectURL: () => 'blob:zip',
    revokeObjectURL: () => undefined,
  })
  vi.stubGlobal('window', { setTimeout: () => 0 })
  vi.stubGlobal('document', {
    body: {
      appendChild() {},
    },
    createElement() {
      const link = { href: '', download: '', click() { clicked.push({ href: link.href, download: link.download }) }, remove() {} }
      return link
    },
  })
}

function item(id: string): MediaItem {
  return {
    id,
    title: id,
    type: 'Photography',
    file: `${id}.jpg`,
    size: '1 MB',
    src: `/api/drive/files/${id}/thumbnail`,
    channel: '',
    orientation: 'Square',
    collection: 'Spring',
    position: '50% 50%',
    description: '',
    driveFileId: id,
  }
}

test('download errors stay short plain text', () => {
  expect(downloadFailureMessage('Too many downloads in progress.')).toBe('Too many downloads in progress.')
  expect(downloadFailureMessage('<html>bad gateway</html>')).toBe(DOWNLOAD_FAILED)
  expect(downloadFailureMessage('   ')).toBe(DOWNLOAD_FAILED)
})

test('filename prefers the UTF-8 content disposition name', () => {
  expect(filenameFromDisposition(`attachment; filename="Flow.zip"; filename*=UTF-8''Spring_Kit.zip`, 'fallback')).toBe('Spring_Kit.zip')
  expect(filenameFromDisposition(null, 'Spring')).toBe('Spring.zip')
})

test('a failed zip response reports the server message and does not start a download', async () => {
  installDownloadDom()
  const messages: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => 'Too many downloads in progress.',
      headers: { get: () => null },
    }),
  )

  await downloadDriveFiles([item('file1234567890'), item('file0987654321')], (message) => {
    messages.push(message)
  }, 'Spring')

  expect(messages).toEqual(['Too many downloads in progress.'])
  expect(clicked).toEqual([])
  expect(fetch).toHaveBeenCalledWith('/api/drive/download-zip', expect.objectContaining({ method: 'POST' }))
})

test('a ready zip is saved through a temporary download link', async () => {
  installDownloadDom()
  const response = new Response(new Blob(['zip']), {
    status: 200,
    headers: { 'Content-Disposition': `attachment; filename="Spring.zip"; filename*=UTF-8''Spring.zip` },
  })

  const saved = await saveResponseFile(response, 'Spring')
  expect(saved).toEqual({ ok: true })
  expect(clicked).toEqual([{ href: 'blob:zip', download: 'Spring.zip' }])
})
