import { afterEach, expect, test, vi } from 'vitest'
import { putResumableToDrive } from '@/lib/admin/driveResumablePut'

const UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&id=1'
const FILE_ID = 'driveFileOk1'

type Sent = {
  headers: Record<string, string>
  body: Blob | null
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('probes the resumable offset before resending a small file when the first response is lost', async () => {
  vi.useFakeTimers()
  const calls = installXhr((sent) => {
    if (sent.headers['content-range'] === 'bytes */32') {
      return { status: 200, body: JSON.stringify({ id: FILE_ID }) }
    }
    return { status: 503, body: '' }
  })

  const pending = putResumableToDrive(new File([new Uint8Array(32)], 'a.jpg', { type: 'image/jpeg' }), 'image/jpeg', UPLOAD_URL)
  await vi.runAllTimersAsync()

  await expect(pending).resolves.toBe(FILE_ID)
  expect(calls).toHaveLength(2)
  expect(calls[0]?.headers['content-range']).toBe('bytes 0-31/32')
  expect(calls[0]?.body).toBeInstanceOf(Blob)
  expect(calls[1]?.headers['content-range']).toBe('bytes */32')
  expect(calls[1]?.body).toBeNull()
})

test('resumes a small file from the probed offset instead of starting over', async () => {
  vi.useFakeTimers()
  const calls = installXhr((sent) => {
    if (sent.headers['content-range'] === 'bytes */32') {
      return { status: 308, body: '', range: 'bytes=0-15' }
    }
    if (sent.headers['content-range'] === 'bytes 16-31/32') {
      return { status: 200, body: JSON.stringify({ id: FILE_ID }) }
    }
    return { status: 503, body: '' }
  })

  const pending = putResumableToDrive(new File([new Uint8Array(32)], 'a.jpg', { type: 'image/jpeg' }), 'image/jpeg', UPLOAD_URL)
  await vi.runAllTimersAsync()

  await expect(pending).resolves.toBe(FILE_ID)
  expect(calls.map((call) => call.headers['content-range'])).toEqual(['bytes 0-31/32', 'bytes */32', 'bytes 16-31/32'])
  expect(calls[2]?.body?.size).toBe(16)
})

test('advances a small upload when the first response is 308', async () => {
  const calls = installXhr((sent) => {
    if (sent.headers['content-range'] === 'bytes 0-31/32') {
      return { status: 308, body: '', range: 'bytes=0-15' }
    }
    if (sent.headers['content-range'] === 'bytes 16-31/32') {
      return { status: 200, body: JSON.stringify({ id: FILE_ID }) }
    }
    return { status: 500, body: '' }
  })

  await expect(
    putResumableToDrive(new File([new Uint8Array(32)], 'a.jpg', { type: 'image/jpeg' }), 'image/jpeg', UPLOAD_URL),
  ).resolves.toBe(FILE_ID)
  expect(calls.map((call) => call.headers['content-range'])).toEqual(['bytes 0-31/32', 'bytes 16-31/32'])
  expect(calls[1]?.body?.size).toBe(16)
})

test('does not probe after a non-retryable upload status', async () => {
  const calls = installXhr(() => ({ status: 400, body: '' }))
  const pending = putResumableToDrive(new File([new Uint8Array(8)], 'a.jpg', { type: 'image/jpeg' }), 'image/jpeg', UPLOAD_URL)
  await expect(pending).rejects.toThrow('The file could not be saved to Drive (400).')
  expect(calls).toHaveLength(1)
})

function installXhr(
  handler: (sent: Sent) => { status: number; body: string; range?: string; error?: boolean },
): Sent[] {
  const calls: Sent[] = []
  class XHR {
    status = 0
    responseText = ''
    upload = { onprogress: null as ((event: { lengthComputable: boolean; loaded: number }) => void) | null }
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    onabort: (() => void) | null = null
    private headers: Record<string, string> = {}
    private responseHeaders: Record<string, string> = {}

    open(): void {}

    setRequestHeader(name: string, value: string): void {
      this.headers[name.toLowerCase()] = value
    }

    getResponseHeader(name: string): string | null {
      return this.responseHeaders[name.toLowerCase()] ?? null
    }

    send(body: Blob | null): void {
      const sent = { headers: { ...this.headers }, body }
      calls.push(sent)
      const result = handler(sent)
      if (result.error) {
        this.onerror?.()
        return
      }
      this.status = result.status
      this.responseText = result.body
      if (result.range) this.responseHeaders.range = result.range
      this.onload?.()
    }
  }

  vi.stubGlobal('XMLHttpRequest', XHR)
  return calls
}
